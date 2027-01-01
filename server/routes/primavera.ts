import { Router } from 'express';
import { z } from 'zod';
import {
  SALES_DOC_LABELS,
  SALES_DOC_PREFIX,
  type SalesDocType,
} from '../../shared/commercialSchemas.ts';
import {
  buildCashFlowForecast,
  calculateCogsTotal,
  calculateInventoryVariance,
  chequeStatusUpdateSchema,
  computeLedgerRunningBalance,
  creditNoteFromInvoiceSchema,
  documentSeriesSchema,
  formatSeriesDocNumber,
  purchaseOrderSchema,
  purchaseReturnSchema,
  receivePurchaseOrderSchema,
  stockInventoryCountSchema,
  stockInventorySchema,
  stockLotSchema,
  treasuryChequeSchema,
  treasuryTransferSchema,
} from '../../shared/erpCoreEngine.ts';
import { calculateDocumentTotals } from '../../shared/mozambiqueCommercialEngine.ts';
import { validateDoubleEntry } from '../../shared/mozambiqueFinanceEngine.ts';
import {
  requirePermission,
  requireTenant,
  type AuthenticatedRequest,
} from '../auth.ts';
import { writeAuditLog } from '../audit.ts';
import { withTenantTransaction } from '../db.ts';
import { postAutoJournalEntry, recordAutoTreasuryMovement } from '../erpAutomation.ts';
import { applyStockDelta, getDefaultWarehouseId, nextDocumentNumber } from './commercial.ts';

const router = Router();

function isUuid(v: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

// =========================================================================
// 1. SERIES DOCUMENTAIS CONFIGURAVEIS (Vendas / Comercial)
// =========================================================================

router.get('/sales/series', requireTenant, requirePermission('vendas', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    return (
      await client.query(
        `SELECT s.*, e.name AS establishment_name
         FROM document_series s
         LEFT JOIN establishments e ON e.id = s.establishment_id
         ORDER BY s.fiscal_year DESC, s.doc_type ASC, s.series_code ASC`
      )
    ).rows;
  });
  return res.json(rows);
});

router.post('/sales/series', requireTenant, requirePermission('vendas', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const parsed = documentSeriesSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Série inválida.' });
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      if (d.is_default) {
        await client.query(
          `UPDATE document_series SET is_default = false
           WHERE doc_type = $1 AND fiscal_year = $2`,
          [d.doc_type, d.fiscal_year]
        );
      }
      const r = await client.query(
        `INSERT INTO document_series (
          company_id, establishment_id, doc_type, series_code, fiscal_year, next_number, is_default, is_active
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
        RETURNING *`,
        [
          t.companyId, d.establishment_id || null, d.doc_type, d.series_code.toUpperCase(),
          d.fiscal_year, d.next_number, d.is_default, d.is_active,
        ]
      );
      await writeAuditLog(client, {
        companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
        action: 'document_series.create', entityType: 'document_series', entityId: r.rows[0].id,
        after: r.rows[0], ipPrefix: req.ipPrefix, requestId: req.requestId,
      });
      return r.rows[0];
    });
    return res.status(201).json(created);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') {
      return res.status(409).json({ error: 'Já existe uma série com este código para o mesmo tipo e ano.' });
    }
    return res.status(500).json({ error: 'Erro ao criar série documental.' });
  }
});

router.patch('/sales/series/:id', requireTenant, requirePermission('vendas', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const schema = z.object({ is_default: z.boolean().optional(), is_active: z.boolean().optional() });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Parâmetros inválidos.' });
  const t = req.tenant!;

  const updated = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const curRes = await client.query(`SELECT * FROM document_series WHERE id = $1 FOR UPDATE`, [id]);
    const cur = curRes.rows[0];
    if (!cur) return null;
    if (parsed.data.is_default) {
      await client.query(
        `UPDATE document_series SET is_default = false WHERE doc_type = $1 AND fiscal_year = $2`,
        [cur.doc_type, cur.fiscal_year]
      );
    }
    const r = await client.query(
      `UPDATE document_series
       SET is_default = COALESCE($2, is_default),
           is_active = COALESCE($3, is_active)
       WHERE id = $1
       RETURNING *`,
      [id, parsed.data.is_default ?? null, parsed.data.is_active ?? null]
    );
    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'document_series.update', entityType: 'document_series', entityId: id,
      before: cur, after: r.rows[0], ipPrefix: req.ipPrefix, requestId: req.requestId,
    });
    return r.rows[0];
  });
  if (!updated) return res.status(404).json({ error: 'Série não encontrada.' });
  return res.json(updated);
});

// =========================================================================
// 2. NOTA DE CREDITO LIGADA A FACTURA (total ou parcial, com motivo legal)
// =========================================================================

router.post('/sales/documents/:id/credit-note', requireTenant, requirePermission('vendas', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const invoiceId = req.params.id;
  if (!isUuid(invoiceId)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = creditNoteFromInvoiceSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const invRes = await client.query(`SELECT * FROM sales_documents WHERE id = $1 FOR UPDATE`, [invoiceId]);
    const inv = invRes.rows[0];
    if (!inv) return { status: 404, error: 'Documento de origem não encontrado.' };
    if (inv.status !== 'issued') return { status: 400, error: 'Apenas documentos emitidos e não anulados podem gerar nota de crédito.' };
    if (!['factura', 'factura_recibo', 'talao_venda', 'nota_debito'].includes(inv.doc_type)) {
      return { status: 400, error: 'Este tipo de documento não suporta nota de crédito.' };
    }

    const linesRes = await client.query(
      `SELECT l.*, i.track_stock, i.cost_price
       FROM sales_document_lines l
       LEFT JOIN catalog_items i ON i.id = l.item_id
       WHERE l.document_id = $1 ORDER BY l.sort_order ASC`,
      [invoiceId]
    );

    const invTotal = Number(inv.grand_total);
    const invSub = Number(inv.subtotal);
    const invTax = Number(inv.tax_total);

    let ncSubtotal = invSub;
    let ncTax = invTax;
    let ncTotal = invTotal;
    let ratio = 1;

    if (d.mode === 'parcial') {
      if (!d.partial_amount || d.partial_amount <= 0) {
        return { status: 400, error: 'Indique o valor da nota de crédito parcial.' };
      }
      if (d.partial_amount > invTotal + 0.01) {
        return { status: 400, error: 'O valor da nota de crédito não pode exceder o total da factura.' };
      }
      ratio = d.partial_amount / invTotal;
      ncTotal = round2(d.partial_amount);
      ncSubtotal = round2(invSub * ratio);
      ncTax = round2(ncTotal - ncSubtotal);
    }

    const fiscalYear = Number(d.issue_date.slice(0, 4));
    const warehouseId = inv.warehouse_id || (await getDefaultWarehouseId(client));
    const docNumber = d.auto_issue
      ? await nextDocumentNumber(client, t.companyId, 'nota_credito', fiscalYear)
      : null;

    const fxRate = Number(inv.fx_rate ?? 1);
    const ncRes = await client.query(
      `INSERT INTO sales_documents (
        company_id, doc_type, doc_number, fiscal_year, customer_id, establishment_id, warehouse_id,
        related_doc_id, company_tax_regime, status, payment_status, issue_date, due_date,
        currency, fx_rate, subtotal, tax_total, grand_total, grand_total_mzn, amount_paid,
        notes, credit_reason, explanation_json, issued_at, created_by_membership_id
      ) VALUES ($1,'nota_credito',$2,$3,$4,$5,$6,$7,$8,$9,'paid',$10,$10,$11,$12,$13,$14,$15,$16,$15,$17,$18,$19::jsonb,$20,$21)
      RETURNING *`,
      [
        t.companyId, docNumber, fiscalYear, inv.customer_id, inv.establishment_id, warehouseId,
        invoiceId, inv.company_tax_regime, d.auto_issue ? 'issued' : 'draft',
        d.issue_date, inv.currency, fxRate, ncSubtotal, ncTax, ncTotal, round2(ncTotal * fxRate),
        `Nota de crédito referente a ${inv.doc_number}: ${d.reason}`,
        d.reason,
        JSON.stringify({ originDocNumber: inv.doc_number, mode: d.mode, reason: d.reason, ratio: round2(ratio * 100) / 100 }),
        d.auto_issue ? new Date().toISOString() : null,
        t.membershipId,
      ]
    );
    const nc = ncRes.rows[0];

    if (d.mode === 'total') {
      for (let i = 0; i < linesRes.rows.length; i++) {
        const l = linesRes.rows[i];
        await client.query(
          `INSERT INTO sales_document_lines (
            company_id, document_id, item_id, description, quantity, unit_price,
            discount_amount, tax_code, tax_rate_percent, exemption_reason, line_net, line_vat, line_total, sort_order
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [
            t.companyId, nc.id, l.item_id, l.description, l.quantity, l.unit_price,
            l.discount_amount, l.tax_code, l.tax_rate_percent, l.exemption_reason,
            l.line_net, l.line_vat, l.line_total, i,
          ]
        );
      }
    } else {
      await client.query(
        `INSERT INTO sales_document_lines (
          company_id, document_id, item_id, description, quantity, unit_price,
          discount_amount, tax_code, tax_rate_percent, exemption_reason, line_net, line_vat, line_total, sort_order
        ) VALUES ($1,$2,NULL,$3,1,$4,0,$5,$6,NULL,$4,$7,$8,0)`,
        [
          t.companyId, nc.id, `Rectificação parcial de ${inv.doc_number} — ${d.reason}`,
          ncSubtotal, inv.company_tax_regime === 'ispc' ? 'ispc_nao_sujeito' : 'normal_16',
          invSub > 0 ? round2((ncTax / Math.max(0.01, ncSubtotal)) * 100) : 0,
          ncTax, ncTotal,
        ]
      );
    }

    if (d.auto_issue) {
      if (d.mode === 'total') {
        await client.query(`UPDATE sales_documents SET status = 'void_by_credit' WHERE id = $1`, [invoiceId]);
      }

      if (d.restore_stock && warehouseId && d.mode === 'total') {
        const cogsItems: Array<{ quantity: number; avgUnitCost: number }> = [];
        for (const l of linesRes.rows) {
          if (l.item_id && l.track_stock) {
            const qty = Number(l.quantity);
            const cost = Number(l.cost_price ?? 0);
            cogsItems.push({ quantity: qty, avgUnitCost: cost });
            await applyStockDelta(client, {
              companyId: t.companyId, warehouseId, itemId: l.item_id,
              qtyDelta: qty, incomingUnitCost: cost, movementType: 'devolucao',
              reference: docNumber!, sourceEntity: 'sales_documents', sourceId: nc.id,
              notes: `Devolução de stock por NC ${docNumber}`, actorMembershipId: t.membershipId,
            });
          }
        }
        const cogsTotal = calculateCogsTotal(cogsItems);
        if (cogsTotal > 0) {
          await postAutoJournalEntry(client, {
            companyId: t.companyId, membershipId: t.membershipId, journalCode: 'STOCK',
            entryDate: d.issue_date, description: `Reversão CMV — ${docNumber}`,
            reference: docNumber, sourceEntity: 'sales_documents', sourceId: nc.id,
            lines: [
              { mappingKey: 'mercadorias_stock', debit: cogsTotal },
              { mappingKey: 'cmv_gasto', credit: cogsTotal },
            ],
          });
        }
      }

      await postAutoJournalEntry(client, {
        companyId: t.companyId, membershipId: t.membershipId, journalCode: 'VENDAS',
        entryDate: d.issue_date, description: `Nota de crédito ${docNumber} (ref. ${inv.doc_number})`,
        reference: docNumber, sourceEntity: 'sales_documents', sourceId: nc.id,
        lines: [
          { mappingKey: 'vendas_mercadorias', debit: round2(ncSubtotal * fxRate) },
          { mappingKey: 'iva_liquidado', debit: round2(ncTax * fxRate) },
          { mappingKey: 'clientes', credit: round2(ncTotal * fxRate) },
        ],
      });
    }

    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'sales_doc.credit_note_from_invoice', entityType: 'sales_documents', entityId: nc.id,
      after: { origin: inv.doc_number, doc_number: docNumber, mode: d.mode, grand_total: ncTotal, reason: d.reason },
      ipPrefix: req.ipPrefix, requestId: req.requestId,
    });

    return { status: 201, creditNote: nc };
  });

  if (out.status !== 201) return res.status(out.status).json({ error: out.error });
  return res.status(201).json(out.creditNote);
});

// =========================================================================
// 3. ENCOMENDAS A FORNECEDOR (recepção parcial/total + conversão factura)
// =========================================================================

router.get('/purchases/orders', requireTenant, requirePermission('compras', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const ordersRes = await client.query(
      `SELECT o.*, s.name AS supplier_name, w.name AS warehouse_name
       FROM purchase_orders o
       JOIN suppliers s ON s.id = o.supplier_id
       LEFT JOIN warehouses w ON w.id = o.warehouse_id
       ORDER BY o.order_date DESC, o.created_at DESC`
    );
    if (!ordersRes.rowCount) return [];
    const ids = ordersRes.rows.map((o) => o.id);
    const linesRes = await client.query(
      `SELECT * FROM purchase_order_lines WHERE order_id = ANY($1::uuid[]) ORDER BY sort_order ASC`,
      [ids]
    );
    return ordersRes.rows.map((o) => ({
      ...o,
      lines: linesRes.rows.filter((l) => l.order_id === o.id),
    }));
  });
  return res.json(data);
});

router.post('/purchases/orders', requireTenant, requirePermission('compras', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = purchaseOrderSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Encomenda inválida.' });
  const t = req.tenant!;
  const d = parsed.data;

  const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const warehouseId = d.warehouse_id || (await getDefaultWarehouseId(client));
    const fiscalYear = Number(d.order_date.slice(0, 4));
    const orderNumber = await nextDocumentNumber(client, t.companyId, 'encomenda_compra' as SalesDocType, fiscalYear);

    const calc = calculateDocumentTotals(
      'Encomenda a fornecedor',
      d.lines.map((l) => ({
        description: l.description,
        quantity: l.qty_ordered,
        unitPrice: l.unit_price,
        discountAmount: 0,
        taxCode: l.tax_code,
        priceIncludesVat: false,
      })),
      'geral'
    );

    const ordRes = await client.query(
      `INSERT INTO purchase_orders (
        company_id, order_number, supplier_id, warehouse_id, order_date, expected_date,
        status, subtotal, tax_total, grand_total, notes, created_by_membership_id
      ) VALUES ($1,$2,$3,$4,$5,$6,'draft',$7,$8,$9,$10,$11)
      RETURNING *`,
      [
        t.companyId, orderNumber.replace(/^DOC /, 'ENC '), d.supplier_id, warehouseId,
        d.order_date, d.expected_date || null, calc.subtotal, calc.taxTotal, calc.grandTotal,
        d.notes ?? null, t.membershipId,
      ]
    );
    const ord = ordRes.rows[0];

    for (let i = 0; i < d.lines.length; i++) {
      const l = d.lines[i];
      const cl = calc.lines[i];
      await client.query(
        `INSERT INTO purchase_order_lines (
          company_id, order_id, item_id, description, qty_ordered, qty_received,
          unit_price, tax_code, tax_rate_percent, line_net, line_vat, line_total, sort_order
        ) VALUES ($1,$2,$3,$4,$5,0,$6,$7,$8,$9,$10,$11,$12)`,
        [
          t.companyId, ord.id, l.item_id || null, l.description, l.qty_ordered, l.unit_price,
          l.tax_code, cl.taxRatePercent, cl.lineNet, cl.lineVat, cl.lineTotal, i,
        ]
      );
    }

    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'purchase_order.create', entityType: 'purchase_orders', entityId: ord.id,
      after: { order_number: ord.order_number, grand_total: ord.grand_total },
      ipPrefix: req.ipPrefix, requestId: req.requestId,
    });
    return ord;
  });

  return res.status(201).json(created);
});

router.post('/purchases/orders/:id/approve', requireTenant, requirePermission('compras', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(
      `UPDATE purchase_orders
       SET status = 'approved', approved_by_membership_id = $2, approved_at = now()
       WHERE id = $1 AND status = 'draft'
       RETURNING *`,
      [id, t.membershipId]
    );
    if (!r.rowCount) return null;
    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'purchase_order.approve', entityType: 'purchase_orders', entityId: id,
      after: { order_number: r.rows[0].order_number }, ipPrefix: req.ipPrefix, requestId: req.requestId,
    });
    return r.rows[0];
  });
  if (!out) return res.status(404).json({ error: 'Encomenda não encontrada ou já aprovada.' });
  return res.json(out);
});

router.post('/purchases/orders/:id/receive', requireTenant, requirePermission('compras', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = receivePurchaseOrderSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Recepção inválida.' });
  const t = req.tenant!;
  const d = parsed.data;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const ordRes = await client.query(`SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE`, [id]);
    const ord = ordRes.rows[0];
    if (!ord) return { status: 404, error: 'Encomenda não encontrada.' };
    if (!['approved', 'partial_received'].includes(ord.status)) {
      return { status: 400, error: 'Aprove a encomenda antes de registar recepção de mercadoria.' };
    }

    const warehouseId = d.warehouse_id || ord.warehouse_id || (await getDefaultWarehouseId(client));
    if (!warehouseId) return { status: 400, error: 'Crie primeiro um armazém em Stock e armazéns.' };

    const linesRes = await client.query(`SELECT * FROM purchase_order_lines WHERE order_id = $1 FOR UPDATE`, [id]);
    let receivedAny = false;

    for (const item of d.items) {
      if (item.qty_to_receive <= 0) continue;
      const line = linesRes.rows.find((l) => l.id === item.line_id);
      if (!line) continue;

      const remaining = round3(Number(line.qty_ordered) - Number(line.qty_received));
      const receiveQty = Math.min(remaining, item.qty_to_receive);
      if (receiveQty <= 0) continue;

      receivedAny = true;
      const newReceived = round3(Number(line.qty_received) + receiveQty);
      await client.query(`UPDATE purchase_order_lines SET qty_received = $2 WHERE id = $1`, [line.id, newReceived]);
      line.qty_received = newReceived;

      if (line.item_id) {
        await applyStockDelta(client, {
          companyId: t.companyId, warehouseId, itemId: line.item_id,
          qtyDelta: receiveQty, incomingUnitCost: Number(line.unit_price),
          movementType: 'compra', reference: d.reference || ord.order_number,
          sourceEntity: 'purchase_orders', sourceId: id,
          notes: `Recepção da encomenda ${ord.order_number}`, actorMembershipId: t.membershipId,
        });

        if (item.lot_number && item.lot_number.trim()) {
          await client.query(
            `INSERT INTO stock_lots (
              company_id, warehouse_id, item_id, lot_number, expiry_date, qty_on_hand, unit_cost, source_entity, source_id
            ) VALUES ($1,$2,$3,$4,$5,$6,$7,'purchase_orders',$8)
            ON CONFLICT (company_id, warehouse_id, item_id, lot_number)
            DO UPDATE SET qty_on_hand = stock_lots.qty_on_hand + EXCLUDED.qty_on_hand,
                          expiry_date = COALESCE(EXCLUDED.expiry_date, stock_lots.expiry_date)`,
            [
              t.companyId, warehouseId, line.item_id, item.lot_number.trim().toUpperCase(),
              item.expiry_date || null, receiveQty, Number(line.unit_price), id,
            ]
          );
        }
      }
    }

    if (!receivedAny) return { status: 400, error: 'Nenhuma quantidade pendente foi indicada para recepção.' };

    const allDone = linesRes.rows.every((l) => Number(l.qty_received) >= Number(l.qty_ordered) - 0.0005);
    const nextStatus = allDone ? 'received' : 'partial_received';
    const upd = await client.query(`UPDATE purchase_orders SET status = $2 WHERE id = $1 RETURNING *`, [id, nextStatus]);

    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'purchase_order.receive', entityType: 'purchase_orders', entityId: id,
      after: { status: nextStatus, reference: d.reference ?? null }, ipPrefix: req.ipPrefix, requestId: req.requestId,
    });

    return { status: 200, order: upd.rows[0] };
  });

  if (out.status !== 200) return res.status(out.status).json({ error: out.error });
  return res.json(out.order);
});

router.post('/purchases/orders/:id/convert-invoice', requireTenant, requirePermission('compras', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const ordRes = await client.query(`SELECT * FROM purchase_orders WHERE id = $1 FOR UPDATE`, [id]);
    const ord = ordRes.rows[0];
    if (!ord) return { status: 404, error: 'Encomenda não encontrada.' };
    if (!['approved', 'partial_received', 'received'].includes(ord.status)) {
      return { status: 400, error: 'Esta encomenda não pode ser convertida em factura de compra.' };
    }

    const linesRes = await client.query(`SELECT * FROM purchase_order_lines WHERE order_id = $1 ORDER BY sort_order ASC`, [id]);
    const todayIso = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Maputo' });

    const docRes = await client.query(
      `INSERT INTO purchase_documents (
        company_id, doc_type, supplier_id, warehouse_id, source_order_id, supplier_doc_number,
        category, status, issue_date, due_date, subtotal, raw_vat_total, deductible_vat,
        non_deductible_vat, wht_rate_percent, wht_amount, gross_total, net_payable, amount_paid,
        notes, created_by_membership_id
      ) VALUES ($1,'factura_compra',$2,$3,$4,$5,'Mercadorias','draft',$6,$6,$7,$8,$8,0,0,0,$9,$9,0,$10,$11)
      RETURNING *`,
      [
        t.companyId, ord.supplier_id, ord.warehouse_id, id, ord.order_number,
        todayIso, ord.subtotal, ord.tax_total, ord.grand_total,
        `Convertida da encomenda ${ord.order_number}`, t.membershipId,
      ]
    );
    const doc = docRes.rows[0];

    for (const l of linesRes.rows) {
      const qty = Number(l.qty_received) > 0 ? Number(l.qty_received) : Number(l.qty_ordered);
      await client.query(
        `INSERT INTO purchase_document_lines (
          company_id, document_id, item_id, description, quantity, unit_price,
          discount_amount, tax_code, tax_rate_percent, line_net, line_vat, line_total, sort_order
        ) VALUES ($1,$2,$3,$4,$5,$6,0,$7,$8,$9,$10,$11,$12)`,
        [
          t.companyId, doc.id, l.item_id, l.description, qty, l.unit_price,
          l.tax_code, l.tax_rate_percent, l.line_net, l.line_vat, l.line_total, l.sort_order,
        ]
      );
    }

    await client.query(`UPDATE purchase_orders SET status = 'invoiced' WHERE id = $1`, [id]);

    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'purchase_order.convert_invoice', entityType: 'purchase_documents', entityId: doc.id,
      after: { source_order_id: id, order_number: ord.order_number }, ipPrefix: req.ipPrefix, requestId: req.requestId,
    });
    return { status: 201, document: doc };
  });

  if (out.status !== 201) return res.status(out.status).json({ error: out.error });
  return res.status(201).json(out.document);
});

// =========================================================================
// 4. DEVOLUCOES DE COMPRA / NC FORNECEDOR
// =========================================================================

router.post('/purchases/documents/:id/return', requireTenant, requirePermission('compras', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = purchaseReturnSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const origRes = await client.query(`SELECT * FROM purchase_documents WHERE id = $1 FOR UPDATE`, [id]);
    const orig = origRes.rows[0];
    if (!orig) return { status: 404, error: 'Documento de compra não encontrado.' };
    if (!['approved', 'paid'].includes(orig.status)) {
      return { status: 400, error: 'Apenas compras aprovadas ou pagas podem originar devolução.' };
    }
    const linesRes = await client.query(
      `SELECT l.*, i.track_stock FROM purchase_document_lines l
       LEFT JOIN catalog_items i ON i.id = l.item_id
       WHERE l.document_id = $1 ORDER BY l.sort_order ASC`,
      [id]
    );

    const retRes = await client.query(
      `INSERT INTO purchase_documents (
        company_id, doc_type, supplier_id, warehouse_id, return_of_doc_id, supplier_doc_number,
        category, status, issue_date, due_date, subtotal, raw_vat_total, deductible_vat,
        non_deductible_vat, wht_rate_percent, wht_amount, gross_total, net_payable, amount_paid,
        notes, created_by_membership_id, approved_by_membership_id, approved_at
      ) VALUES ($1,'devolucao_compra',$2,$3,$4,$5,$6,'approved',$7,$7,$8,$9,$10,$11,$12,$13,$14,$15,0,$16,$17,$17,now())
      RETURNING *`,
      [
        t.companyId, orig.supplier_id, orig.warehouse_id, id, `DEV-${orig.supplier_doc_number ?? orig.id.slice(0, 6)}`,
        orig.category, d.issue_date,
        -Math.abs(Number(orig.subtotal)), -Math.abs(Number(orig.raw_vat_total)),
        -Math.abs(Number(orig.deductible_vat)), -Math.abs(Number(orig.non_deductible_vat)),
        Number(orig.wht_rate_percent), -Math.abs(Number(orig.wht_amount)),
        -Math.abs(Number(orig.gross_total)), -Math.abs(Number(orig.net_payable)),
        `Devolução de compra: ${d.reason}`, t.membershipId,
      ]
    );
    const retDoc = retRes.rows[0];

    const warehouseId = orig.warehouse_id || (await getDefaultWarehouseId(client));
    if (d.restore_stock_out && warehouseId) {
      for (const l of linesRes.rows) {
        if (l.item_id && l.track_stock) {
          await applyStockDelta(client, {
            companyId: t.companyId, warehouseId, itemId: l.item_id,
            qtyDelta: -Math.abs(Number(l.quantity)), movementType: 'devolucao',
            reference: retDoc.supplier_doc_number, sourceEntity: 'purchase_documents', sourceId: retDoc.id,
            notes: `Devolução a fornecedor: ${d.reason}`, actorMembershipId: t.membershipId,
          });
        }
      }
    }

    await postAutoJournalEntry(client, {
      companyId: t.companyId, membershipId: t.membershipId, journalCode: 'COMPRAS',
      entryDate: d.issue_date, description: `Devolução a fornecedor — ${d.reason}`,
      reference: retDoc.supplier_doc_number, sourceEntity: 'purchase_documents', sourceId: retDoc.id,
      lines: [
        { mappingKey: 'fornecedores', debit: Math.abs(Number(orig.net_payable)) },
        { mappingKey: 'retencoes_pagar', debit: Math.abs(Number(orig.wht_amount)) },
        { mappingKey: 'compras_gastos', credit: round2(Math.abs(Number(orig.subtotal)) + Math.abs(Number(orig.non_deductible_vat))) },
        { mappingKey: 'iva_dedutivel', credit: Math.abs(Number(orig.deductible_vat)) },
      ],
    });

    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'purchase_doc.return', entityType: 'purchase_documents', entityId: retDoc.id,
      after: { return_of_doc_id: id, reason: d.reason }, ipPrefix: req.ipPrefix, requestId: req.requestId,
    });
    return { status: 201, document: retDoc };
  });

  if (out.status !== 201) return res.status(out.status).json({ error: out.error });
  return res.status(201).json(out.document);
});

// =========================================================================
// 5. LOTES E PRAZOS DE VALIDADE
// =========================================================================

router.get('/stock/lots', requireTenant, requirePermission('compras', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    return (
      await client.query(
        `SELECT l.*, i.code AS item_code, i.name AS item_name, i.unit, w.name AS warehouse_name
         FROM stock_lots l
         JOIN catalog_items i ON i.id = l.item_id
         JOIN warehouses w ON w.id = l.warehouse_id
         ORDER BY l.expiry_date ASC NULLS LAST, l.created_at DESC`
      )
    ).rows;
  });
  return res.json(rows);
});

router.post('/stock/lots', requireTenant, requirePermission('compras', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = stockLotSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Lote inválido.' });
  const t = req.tenant!;
  const d = parsed.data;

  const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(
      `INSERT INTO stock_lots (
        company_id, warehouse_id, item_id, lot_number, expiry_date, qty_on_hand, unit_cost, notes
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8)
      ON CONFLICT (company_id, warehouse_id, item_id, lot_number)
      DO UPDATE SET qty_on_hand = EXCLUDED.qty_on_hand,
                    expiry_date = COALESCE(EXCLUDED.expiry_date, stock_lots.expiry_date),
                    unit_cost = EXCLUDED.unit_cost,
                    notes = EXCLUDED.notes
      RETURNING *`,
      [t.companyId, d.warehouse_id, d.item_id, d.lot_number.toUpperCase(), d.expiry_date || null, d.qty_on_hand, d.unit_cost, d.notes ?? null]
    );
    return r.rows[0];
  });
  return res.status(201).json(created);
});

// =========================================================================
// 6. INVENTARIO FISICO COM APURAMENTO DE QUEBRAS/SOBRAS E ACERTO AUTOMATICO
// =========================================================================

router.get('/stock/inventories', requireTenant, requirePermission('compras', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    return (
      await client.query(
        `SELECT inv.*, w.name AS warehouse_name,
                (SELECT count(*)::int FROM stock_inventory_lines l WHERE l.inventory_id = inv.id) AS line_count
         FROM stock_inventories inv
         JOIN warehouses w ON w.id = inv.warehouse_id
         ORDER BY inv.inventory_date DESC, inv.created_at DESC`
      )
    ).rows;
  });
  return res.json(rows);
});

router.get('/stock/inventories/:id', requireTenant, requirePermission('compras', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;
  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const invRes = await client.query(
      `SELECT inv.*, w.name AS warehouse_name
       FROM stock_inventories inv
       JOIN warehouses w ON w.id = inv.warehouse_id
       WHERE inv.id = $1`,
      [id]
    );
    if (!invRes.rowCount) return null;
    const linesRes = await client.query(
      `SELECT l.*, i.code AS item_code, i.name AS item_name, i.unit
       FROM stock_inventory_lines l
       JOIN catalog_items i ON i.id = l.item_id
       WHERE l.inventory_id = $1
       ORDER BY i.name ASC`,
      [id]
    );
    return { inventory: invRes.rows[0], lines: linesRes.rows };
  });
  if (!data) return res.status(404).json({ error: 'Sessão de inventário não encontrada.' });
  return res.json(data);
});

router.post('/stock/inventories', requireTenant, requirePermission('compras', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = stockInventorySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;

  const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const countRes = await client.query(`SELECT count(*)::int + 1 AS next_num FROM stock_inventories`);
    const invNum = `INV ${d.inventory_date.slice(0, 4)}/${String(countRes.rows[0].next_num).padStart(4, '0')}`;

    const invRes = await client.query(
      `INSERT INTO stock_inventories (
        company_id, inventory_number, warehouse_id, inventory_date, status, notes, created_by_membership_id
      ) VALUES ($1,$2,$3,$4,'draft',$5,$6) RETURNING *`,
      [t.companyId, invNum, d.warehouse_id, d.inventory_date, d.notes ?? null, t.membershipId]
    );
    const inv = invRes.rows[0];

    const itemsRes = await client.query(
      `SELECT i.id, COALESCE(b.qty_on_hand, 0) AS qty, COALESCE(b.avg_unit_cost, i.cost_price, 0) AS unit_cost
       FROM catalog_items i
       LEFT JOIN stock_balances b ON b.item_id = i.id AND b.warehouse_id = $1
       WHERE i.track_stock = true AND i.is_active = true
       ORDER BY i.name ASC`,
      [d.warehouse_id]
    );
    for (const it of itemsRes.rows) {
      await client.query(
        `INSERT INTO stock_inventory_lines (
          company_id, inventory_id, item_id, expected_qty, counted_qty, variance_qty, unit_cost, variance_value
        ) VALUES ($1,$2,$3,$4,NULL,0,$5,0)`,
        [t.companyId, inv.id, it.id, Number(it.qty), Number(it.unit_cost)]
      );
    }

    return inv;
  });

  return res.status(201).json(created);
});

router.put('/stock/inventories/:id/lines', requireTenant, requirePermission('compras', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = stockInventoryCountSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Contagens inválidas.' });
  const t = req.tenant!;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const invRes = await client.query(`SELECT * FROM stock_inventories WHERE id = $1 FOR UPDATE`, [id]);
    const inv = invRes.rows[0];
    if (!inv || inv.status !== 'draft') return { status: 400, error: 'Sessão não encontrada ou já encerrada.' };

    for (const u of parsed.data.lines) {
      const lRes = await client.query(
        `SELECT expected_qty, unit_cost FROM stock_inventory_lines WHERE id = $1 AND inventory_id = $2`,
        [u.line_id, id]
      );
      if (!lRes.rowCount) continue;
      const calc = calculateInventoryVariance(Number(lRes.rows[0].expected_qty), u.counted_qty, Number(lRes.rows[0].unit_cost));
      await client.query(
        `UPDATE stock_inventory_lines
         SET counted_qty = $2, variance_qty = $3, variance_value = $4
         WHERE id = $1`,
        [u.line_id, u.counted_qty, calc.varianceQty, calc.varianceValue]
      );
    }

    const totalRes = await client.query(
      `SELECT COALESCE(SUM(variance_value), 0)::numeric(16,2) AS total FROM stock_inventory_lines WHERE inventory_id = $1`,
      [id]
    );
    await client.query(`UPDATE stock_inventories SET total_variance_value = $2 WHERE id = $1`, [id, totalRes.rows[0].total]);
    return { status: 200, totalVarianceValue: Number(totalRes.rows[0].total) };
  });

  if (out.status !== 200) return res.status(out.status).json({ error: out.error });
  return res.json(out);
});

router.post('/stock/inventories/:id/post', requireTenant, requirePermission('compras', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const invRes = await client.query(`SELECT * FROM stock_inventories WHERE id = $1 FOR UPDATE`, [id]);
    const inv = invRes.rows[0];
    if (!inv || inv.status !== 'draft') return { status: 400, error: 'Sessão de inventário inválida ou já confirmada.' };

    const linesRes = await client.query(`SELECT * FROM stock_inventory_lines WHERE inventory_id = $1`, [id]);
    let adjustments = 0;
    let totalVarianceVal = 0;

    for (const l of linesRes.rows) {
      if (l.counted_qty === null) continue;
      const diff = round3(Number(l.counted_qty) - Number(l.expected_qty));
      if (Math.abs(diff) < 0.0005) continue;

      adjustments++;
      totalVarianceVal = round2(totalVarianceVal + Number(l.variance_value));
      await applyStockDelta(client, {
        companyId: t.companyId, warehouseId: inv.warehouse_id, itemId: l.item_id,
        qtyDelta: diff, incomingUnitCost: diff > 0 ? Number(l.unit_cost) : undefined,
        movementType: 'ajuste_inventario', reference: inv.inventory_number,
        sourceEntity: 'stock_inventories', sourceId: id,
        notes: `Acerto de inventário físico (${diff > 0 ? 'sobra' : 'quebra'})`,
        actorMembershipId: t.membershipId,
      });
    }

    const upd = await client.query(
      `UPDATE stock_inventories
       SET status = 'posted', total_variance_value = $2, posted_by_membership_id = $3, posted_at = now()
       WHERE id = $1 RETURNING *`,
      [id, totalVarianceVal, t.membershipId]
    );

    if (Math.abs(totalVarianceVal) > 0.01) {
      const absVal = Math.abs(totalVarianceVal);
      await postAutoJournalEntry(client, {
        companyId: t.companyId, membershipId: t.membershipId, journalCode: 'STOCK',
        entryDate: String(inv.inventory_date).slice(0, 10),
        description: `Acerto de inventário ${inv.inventory_number}`,
        reference: inv.inventory_number, sourceEntity: 'stock_inventories', sourceId: id,
        lines:
          totalVarianceVal > 0
            ? [
                { mappingKey: 'mercadorias_stock', debit: absVal },
                { mappingKey: 'cmv_gasto', credit: absVal },
              ]
            : [
                { mappingKey: 'cmv_gasto', debit: absVal },
                { mappingKey: 'mercadorias_stock', credit: absVal },
              ],
      });
    }

    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'stock_inventory.post', entityType: 'stock_inventories', entityId: id,
      after: { inventory_number: inv.inventory_number, adjustments, totalVarianceVal },
      ipPrefix: req.ipPrefix, requestId: req.requestId,
    });
    return { status: 200, inventory: upd.rows[0], adjustments };
  });

  if (out.status !== 200) return res.status(out.status).json({ error: out.error });
  return res.json(out);
});

// =========================================================================
// 7. TESOURARIA AVANCADA: TRANSFERENCIAS, CHEQUES PRE-DATADOS, FLUXO PREVISTO
// =========================================================================

router.post('/treasury/transfers', requireTenant, requirePermission('dinheiro', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = treasuryTransferSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Transferência inválida.' });
  const t = req.tenant!;
  const d = parsed.data;
  if (d.source_account_id === d.target_account_id) {
    return res.status(400).json({ error: 'A conta de origem e destino não podem ser iguais.' });
  }

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const [srcRes, dstRes] = await Promise.all([
      client.query(`SELECT id, name FROM treasury_accounts WHERE id = $1 AND is_active = true FOR UPDATE`, [d.source_account_id]),
      client.query(`SELECT id, name FROM treasury_accounts WHERE id = $1 AND is_active = true FOR UPDATE`, [d.target_account_id]),
    ]);
    if (!srcRes.rowCount || !dstRes.rowCount) {
      return { status: 404, error: 'Conta de origem ou destino não encontrada ou inactiva.' };
    }
    const amountMzn = round2(d.amount * d.fx_rate);

    const outMov = await client.query(
      `INSERT INTO treasury_movements (
        company_id, account_id, target_account_id, movement_type, movement_date,
        amount, currency, fx_rate, amount_mzn, description, reference, created_by_membership_id
      ) VALUES ($1,$2,$3,'saida',$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
      [
        t.companyId, d.source_account_id, d.target_account_id, d.transfer_date,
        d.amount, d.currency.toUpperCase(), d.fx_rate, amountMzn,
        `Transferência para ${dstRes.rows[0].name} — ${d.description}`, d.reference ?? null, t.membershipId,
      ]
    );
    await client.query(
      `INSERT INTO treasury_movements (
        company_id, account_id, target_account_id, movement_type, movement_date,
        amount, currency, fx_rate, amount_mzn, description, reference, source_entity, source_id, created_by_membership_id
      ) VALUES ($1,$2,$3,'entrada',$4,$5,$6,$7,$8,$9,$10,'treasury_transfers',$11,$12)`,
      [
        t.companyId, d.target_account_id, d.source_account_id, d.transfer_date,
        d.amount, d.currency.toUpperCase(), d.fx_rate, amountMzn,
        `Transferência de ${srcRes.rows[0].name} — ${d.description}`, d.reference ?? null, outMov.rows[0].id, t.membershipId,
      ]
    );

    await client.query(`UPDATE treasury_accounts SET current_balance = current_balance - $2 WHERE id = $1`, [d.source_account_id, amountMzn]);
    await client.query(`UPDATE treasury_accounts SET current_balance = current_balance + $2 WHERE id = $1`, [d.target_account_id, amountMzn]);

    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'treasury.transfer', entityType: 'treasury_movements', entityId: outMov.rows[0].id,
      after: { from: srcRes.rows[0].name, to: dstRes.rows[0].name, amountMzn },
      ipPrefix: req.ipPrefix, requestId: req.requestId,
    });
    return { status: 201, transfer: outMov.rows[0] };
  });

  if (out.status !== 201) return res.status(out.status).json({ error: out.error });
  return res.status(201).json(out.transfer);
});

router.get('/treasury/cheques', requireTenant, requirePermission('dinheiro', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    return (
      await client.query(
        `SELECT c.*, a.name AS account_name
         FROM treasury_cheques c
         JOIN treasury_accounts a ON a.id = c.account_id
         ORDER BY c.due_date ASC, c.created_at DESC`
      )
    ).rows;
  });
  return res.json(rows);
});

router.post('/treasury/cheques', requireTenant, requirePermission('dinheiro', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = treasuryChequeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Cheque inválido.' });
  const t = req.tenant!;
  const d = parsed.data;
  const amountMzn = round2(d.amount * d.fx_rate);

  const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(
      `INSERT INTO treasury_cheques (
        company_id, account_id, direction, cheque_number, bank_name, counterparty_name,
        issue_date, due_date, amount, currency, fx_rate, amount_mzn, status, notes, created_by_membership_id
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,'em_carteira',$13,$14)
      RETURNING *`,
      [
        t.companyId, d.account_id, d.direction, d.cheque_number, d.bank_name, d.counterparty_name,
        d.issue_date, d.due_date, d.amount, d.currency.toUpperCase(), d.fx_rate, amountMzn,
        d.notes ?? null, t.membershipId,
      ]
    );
    return r.rows[0];
  });
  return res.status(201).json(created);
});

router.patch('/treasury/cheques/:id/status', requireTenant, requirePermission('dinheiro', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = chequeStatusUpdateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Estado inválido.' });
  const t = req.tenant!;
  const d = parsed.data;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const chRes = await client.query(`SELECT * FROM treasury_cheques WHERE id = $1 FOR UPDATE`, [id]);
    const ch = chRes.rows[0];
    if (!ch) return { status: 404, error: 'Cheque não encontrado.' };

    let settledMovementId = ch.settled_movement_id;
    if (d.status === 'compensado' && !ch.settled_movement_id) {
      const mov = await recordAutoTreasuryMovement(client, {
        companyId: t.companyId, membershipId: t.membershipId,
        movementType: ch.direction === 'recebido' ? 'entrada' : 'saida',
        movementDate: d.settlement_date || new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Maputo' }),
        amount: Number(ch.amount_mzn),
        method: 'transferencia',
        preferredAccountId: ch.account_id,
        description: `Compensação cheque ${ch.cheque_number} (${ch.counterparty_name})`,
        reference: ch.cheque_number,
        sourceEntity: 'treasury_cheques',
        sourceId: id,
      });
      if (mov.posted) settledMovementId = mov.id;
    }

    const upd = await client.query(
      `UPDATE treasury_cheques
       SET status = $2, settled_movement_id = $3, notes = COALESCE($4, notes)
       WHERE id = $1 RETURNING *`,
      [id, d.status, settledMovementId, d.notes ?? null]
    );
    return { status: 200, cheque: upd.rows[0] };
  });

  if (out.status !== 200) return res.status(out.status).json({ error: out.error });
  return res.json(out.cheque);
});

router.get('/treasury/cash-flow-forecast', requireTenant, requirePermission('dinheiro', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const todayIso = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Maputo' });

  const forecast = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const [balRes, salesRes, purchRes, chequesRes, payrollRes, taxRes] = await Promise.all([
      client.query(`SELECT COALESCE(SUM(current_balance), 0)::numeric(16,2) AS bal FROM treasury_accounts WHERE is_active = true`),
      client.query(
        `SELECT due_date, (grand_total - amount_paid) * COALESCE(fx_rate, 1) AS amt
         FROM sales_documents
         WHERE status = 'issued' AND doc_type IN ('factura','nota_debito') AND payment_status <> 'paid'`
      ).catch(() => ({ rows: [] })),
      client.query(
        `SELECT COALESCE(due_date, issue_date) AS due_date, (net_payable - amount_paid) AS amt
         FROM purchase_documents
         WHERE status = 'approved' AND doc_type <> 'devolucao_compra'`
      ).catch(() => ({ rows: [] })),
      client.query(
        `SELECT due_date, direction, amount_mzn
         FROM treasury_cheques
         WHERE status IN ('em_carteira', 'depositado')`
      ).catch(() => ({ rows: [] })),
      client.query(
        `SELECT period_month, total_net
         FROM payroll_runs
         WHERE status IN ('approved', 'closed')`
      ).catch(() => ({ rows: [] })),
      client.query(
        `SELECT COALESCE(due_date, CURRENT_DATE) AS due_date, payable_amount
         FROM tax_obligations
         WHERE status IN ('preparado', 'submetido') AND payable_amount > 0`
      ).catch(() => ({ rows: [] })),
    ]);

    const inflows: Array<{ dueDate: string; amount: number }> = [];
    const outflows: Array<{ dueDate: string; amount: number }> = [];

    for (const r of salesRes.rows) inflows.push({ dueDate: String(r.due_date || todayIso), amount: Number(r.amt) });
    for (const r of purchRes.rows) outflows.push({ dueDate: String(r.due_date || todayIso), amount: Number(r.amt) });
    for (const r of chequesRes.rows) {
      const target = r.direction === 'recebido' ? inflows : outflows;
      target.push({ dueDate: String(r.due_date || todayIso), amount: Number(r.amount_mzn) });
    }
    for (const r of payrollRes.rows) {
      outflows.push({ dueDate: `${r.period_month}-28`, amount: Number(r.total_net) });
    }
    for (const r of taxRes.rows) {
      outflows.push({ dueDate: String(r.due_date || todayIso), amount: Number(r.payable_amount) });
    }

    return buildCashFlowForecast({
      openingBalance: Number(balRes.rows[0]?.bal ?? 0),
      referenceDateIso: todayIso,
      inflows,
      outflows,
    });
  });

  return res.json(forecast);
});

// =========================================================================
// 8. CONTABILIDADE PROFUNDA: RAZAO ANALITICO, CENTROS DE CUSTO, IVA, ENCERRAMENTO
// =========================================================================

router.get('/accounting/ledger', requireTenant, requirePermission('contabilidade', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const accountId = typeof req.query.accountId === 'string' ? req.query.accountId : '';
  if (!isUuid(accountId)) return res.status(400).json({ error: 'Seleccione uma conta válida.' });
  const fromDate = typeof req.query.from === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.from) ? req.query.from : '2000-01-01';
  const toDate = typeof req.query.to === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(req.query.to) ? req.query.to : '2099-12-31';
  const costCenterId = typeof req.query.costCenterId === 'string' && isUuid(req.query.costCenterId) ? req.query.costCenterId : null;
  const t = req.tenant!;

  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const accRes = await client.query(`SELECT id, code, name, account_class FROM chart_of_accounts WHERE id = $1`, [accountId]);
    if (!accRes.rowCount) return null;
    const acc = accRes.rows[0];

    const openRes = await client.query(
      `SELECT COALESCE(SUM(l.debit), 0)::numeric(16,2) AS d, COALESCE(SUM(l.credit), 0)::numeric(16,2) AS c
       FROM journal_entry_lines l
       JOIN journal_entries e ON e.id = l.entry_id
       WHERE l.account_id = $1 AND e.entry_date < $2::date
         AND ($3::uuid IS NULL OR l.cost_center_id = $3)`,
      [accountId, fromDate, costCenterId]
    );

    const linesRes = await client.query(
      `SELECT l.id, e.entry_number, e.journal_code, e.entry_date, e.reference,
              COALESCE(l.description, e.description) AS description,
              l.debit, l.credit, cc.name AS cost_center_name
       FROM journal_entry_lines l
       JOIN journal_entries e ON e.id = l.entry_id
       LEFT JOIN cost_centers cc ON cc.id = l.cost_center_id
       WHERE l.account_id = $1
         AND e.entry_date BETWEEN $2::date AND $3::date
         AND ($4::uuid IS NULL OR l.cost_center_id = $4)
       ORDER BY e.entry_date ASC, e.entry_number ASC, l.sort_order ASC`,
      [accountId, fromDate, toDate, costCenterId]
    );

    const summary = computeLedgerRunningBalance(
      acc.account_class,
      Number(openRes.rows[0]?.d ?? 0),
      Number(openRes.rows[0]?.c ?? 0),
      linesRes.rows.map((r) => ({ debit: Number(r.debit), credit: Number(r.credit) }))
    );

    return {
      account: acc,
      fromDate,
      toDate,
      openingBalance: summary.openingBalance,
      totalDebit: summary.totalDebit,
      totalCredit: summary.totalCredit,
      closingBalance: summary.closingBalance,
      lines: linesRes.rows.map((r, i) => ({
        ...r,
        debit: Number(r.debit),
        credit: Number(r.credit),
        runningBalance: summary.runningBalances[i],
      })),
    };
  });

  if (!data) return res.status(404).json({ error: 'Conta não encontrada.' });
  return res.json(data);
});

router.get('/accounting/cost-center-report', requireTenant, requirePermission('contabilidade', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(
      `SELECT cc.id, cc.code, cc.name,
              COALESCE(SUM(CASE WHEN a.account_class = 'rendimento' THEN l.credit - l.debit ELSE 0 END), 0)::numeric(16,2) AS revenues,
              COALESCE(SUM(CASE WHEN a.account_class = 'gasto' THEN l.debit - l.credit ELSE 0 END), 0)::numeric(16,2) AS expenses
       FROM cost_centers cc
       LEFT JOIN journal_entry_lines l ON l.cost_center_id = cc.id
       LEFT JOIN chart_of_accounts a ON a.id = l.account_id
       GROUP BY cc.id, cc.code, cc.name
       ORDER BY cc.code ASC`
    );
    return r.rows.map((row) => ({
      id: row.id,
      code: row.code,
      name: row.name,
      revenues: Number(row.revenues),
      expenses: Number(row.expenses),
      result: round2(Number(row.revenues) - Number(row.expenses)),
    }));
  });
  return res.json(rows);
});

router.post('/accounting/vat-settlement', requireTenant, requirePermission('contabilidade', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const schema = z.object({ period_month: z.string().regex(/^\d{4}-\d{2}$/) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Indique o período no formato AAAA-MM.' });
  const t = req.tenant!;
  const pm = parsed.data.period_month;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const mapRes = await client.query(
      `SELECT mapping_key, account_id FROM accounting_mappings WHERE mapping_key IN ('iva_liquidado', 'iva_dedutivel', 'iva_apuramento')`
    );
    const map = new Map<string, string>(mapRes.rows.map((r) => [r.mapping_key, r.account_id]));
    if (!map.get('iva_liquidado') || !map.get('iva_dedutivel') || !map.get('iva_apuramento')) {
      return {
        status: 400,
        error: 'Configure primeiro as contas «IVA liquidado», «IVA dedutível» e «IVA apuramento» em Ligação ERP.',
      };
    }

    const [liqRes, dedRes] = await Promise.all([
      client.query(
        `SELECT COALESCE(SUM(l.credit - l.debit), 0)::numeric(16,2) AS bal
         FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.entry_id
         WHERE l.account_id = $1 AND e.period_month = $2`,
        [map.get('iva_liquidado'), pm]
      ),
      client.query(
        `SELECT COALESCE(SUM(l.debit - l.credit), 0)::numeric(16,2) AS bal
         FROM journal_entry_lines l JOIN journal_entries e ON e.id = l.entry_id
         WHERE l.account_id = $1 AND e.period_month = $2`,
        [map.get('iva_dedutivel'), pm]
      ),
    ]);
    const liq = round2(Number(liqRes.rows[0]?.bal ?? 0));
    const ded = round2(Number(dedRes.rows[0]?.bal ?? 0));
    const net = round2(liq - ded);
    if (Math.abs(liq) < 0.01 && Math.abs(ded) < 0.01) {
      return { status: 400, error: `Sem saldo de IVA liquidado ou dedutível no período ${pm}.` };
    }

    const entryLines: Array<{ accountId: string; debit: number; credit: number; desc: string }> = [];
    if (liq > 0) entryLines.push({ accountId: map.get('iva_liquidado')!, debit: liq, credit: 0, desc: `Apuramento IVA liquidado ${pm}` });
    if (ded > 0) entryLines.push({ accountId: map.get('iva_dedutivel')!, debit: 0, credit: ded, desc: `Apuramento IVA dedutível ${pm}` });
    if (net > 0) entryLines.push({ accountId: map.get('iva_apuramento')!, debit: 0, credit: net, desc: `IVA a pagar ${pm}` });
    if (net < 0) entryLines.push({ accountId: map.get('iva_apuramento')!, debit: Math.abs(net), credit: 0, desc: `IVA a recuperar ${pm}` });

    const balCheck = validateDoubleEntry(entryLines.map((l) => ({ debit: l.debit, credit: l.credit })));
    if (!balCheck.balanced) return { status: 400, error: 'Erro ao equilibrar lançamento de apuramento de IVA.' };

    const numRes = await client.query(`SELECT COALESCE(MAX(entry_number), 0)::int + 1 AS next_num FROM journal_entries`);
    const entryDate = `${pm}-28`;
    const eRes = await client.query(
      `INSERT INTO journal_entries (
        company_id, entry_number, journal_code, entry_date, period_month,
        description, reference, status, total_debit, total_credit, created_by_membership_id
      ) VALUES ($1,$2,'APUR_IVA',$3,$4,$5,$6,'posted',$7,$8,$9) RETURNING *`,
      [t.companyId, numRes.rows[0].next_num, entryDate, pm, `Apuramento contabilístico do IVA — ${pm}`, `IVA-${pm}`, balCheck.totalDebit, balCheck.totalCredit, t.membershipId]
    );
    for (let i = 0; i < entryLines.length; i++) {
      const l = entryLines[i];
      await client.query(
        `INSERT INTO journal_entry_lines (company_id, entry_id, account_id, description, debit, credit, sort_order)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [t.companyId, eRes.rows[0].id, l.accountId, l.desc, l.debit, l.credit, i]
      );
    }

    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'accounting.vat_settlement', entityType: 'journal_entries', entityId: eRes.rows[0].id,
      after: { period_month: pm, ivaLiquidado: liq, ivaDedutivel: ded, saldoNet: net },
      ipPrefix: req.ipPrefix, requestId: req.requestId,
    });
    return { status: 201, entry: eRes.rows[0], ivaLiquidado: liq, ivaDedutivel: ded, saldoNet: net };
  });

  if (out.status !== 201) return res.status(out.status).json({ error: out.error });
  return res.status(201).json(out);
});

router.post('/accounting/periods/close-year', requireTenant, requirePermission('contabilidade', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const schema = z.object({ fiscal_year: z.number().int().min(2020).max(2100) });
  const parsed = schema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Indique um ano fiscal válido.' });
  const t = req.tenant!;
  const fy = parsed.data.fiscal_year;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const mapRes = await client.query(
      `SELECT mapping_key, account_id FROM accounting_mappings WHERE mapping_key IN ('apuramento_resultados', 'resultados_transitados')`
    );
    const map = new Map<string, string>(mapRes.rows.map((r) => [r.mapping_key, r.account_id]));
    const targetAccId = map.get('resultados_transitados') || map.get('apuramento_resultados');
    if (!targetAccId) {
      return {
        status: 400,
        error: 'Configure primeiro a conta «Resultados transitados» ou «Apuramento de resultados» em Ligação ERP.',
      };
    }

    const balRes = await client.query(
      `SELECT a.id, a.code, a.name, a.account_class,
              COALESCE(SUM(l.debit), 0)::numeric(16,2) AS d,
              COALESCE(SUM(l.credit), 0)::numeric(16,2) AS c
       FROM chart_of_accounts a
       JOIN journal_entry_lines l ON l.account_id = a.id
       JOIN journal_entries e ON e.id = l.entry_id
       WHERE a.account_class IN ('rendimento', 'gasto')
         AND LEFT(e.period_month, 4) = $1
       GROUP BY a.id, a.code, a.name, a.account_class`,
      [String(fy)]
    );

    const closingLines: Array<{ accountId: string; debit: number; credit: number; desc: string }> = [];
    let netResult = 0;

    for (const row of balRes.rows) {
      const diff = round2(Number(row.c) - Number(row.d)); // positivo = lucro/rendimento
      if (Math.abs(diff) < 0.01) continue;
      netResult = round2(netResult + diff);
      if (diff > 0) {
        closingLines.push({ accountId: row.id, debit: diff, credit: 0, desc: `Encerramento ${fy} — ${row.code}` });
      } else {
        closingLines.push({ accountId: row.id, debit: 0, credit: Math.abs(diff), desc: `Encerramento ${fy} — ${row.code}` });
      }
    }

    let entryId: string | null = null;
    if (closingLines.length > 0 && Math.abs(netResult) > 0.005) {
      if (netResult > 0) {
        closingLines.push({ accountId: targetAccId, debit: 0, credit: netResult, desc: `Resultado líquido ${fy} (Lucro)` });
      } else {
        closingLines.push({ accountId: targetAccId, debit: Math.abs(netResult), credit: 0, desc: `Resultado líquido ${fy} (Prejuízo)` });
      }
      const bal = validateDoubleEntry(closingLines.map((l) => ({ debit: l.debit, credit: l.credit })));
      if (bal.balanced) {
        const numRes = await client.query(`SELECT COALESCE(MAX(entry_number), 0)::int + 1 AS next_num FROM journal_entries`);
        const eRes = await client.query(
          `INSERT INTO journal_entries (
            company_id, entry_number, journal_code, entry_date, period_month,
            description, reference, status, total_debit, total_credit, created_by_membership_id
          ) VALUES ($1,$2,'ENCERRAMENTO',$3,$4,$5,$6,'posted',$7,$8,$9) RETURNING id`,
          [t.companyId, numRes.rows[0].next_num, `${fy}-12-31`, `${fy}-12`, `Encerramento anual de resultados — ${fy}`, `ENC-${fy}`, bal.totalDebit, bal.totalCredit, t.membershipId]
        );
        entryId = eRes.rows[0].id;
        for (let i = 0; i < closingLines.length; i++) {
          const l = closingLines[i];
          await client.query(
            `INSERT INTO journal_entry_lines (company_id, entry_id, account_id, description, debit, credit, sort_order)
             VALUES ($1,$2,$3,$4,$5,$6,$7)`,
            [t.companyId, entryId, l.accountId, l.desc, l.debit, l.credit, i]
          );
        }
      }
    }

    for (let m = 1; m <= 12; m++) {
      const pm = `${fy}-${String(m).padStart(2, '0')}`;
      await client.query(
        `INSERT INTO accounting_period_closures (company_id, period_month, is_annual_close, status, notes, closed_by_membership_id)
         VALUES ($1,$2,$3,'closed',$4,$5)
         ON CONFLICT (company_id, period_month) DO NOTHING`,
        [t.companyId, pm, m === 12, `Encerramento anual ${fy}`, t.membershipId]
      );
    }

    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'accounting.close_year', entityType: 'accounting_period_closures',
      after: { fiscal_year: fy, netResult, entryId }, ipPrefix: req.ipPrefix, requestId: req.requestId,
    });
    return { status: 200, fiscalYear: fy, netResult, entryId };
  });

  if (out.status !== 200) return res.status(out.status).json({ error: out.error });
  return res.json(out);
});

export default router;

// Exportar helper de formatacao para reutilizacao
export { formatSeriesDocNumber, SALES_DOC_PREFIX, SALES_DOC_LABELS };
