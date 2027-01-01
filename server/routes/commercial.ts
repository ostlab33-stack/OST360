import { Router } from 'express';
import multer from 'multer';
import type { PoolClient } from 'pg';
import {
  SALES_DOC_LABELS,
  SALES_DOC_PREFIX,
  catalogItemSchema,
  createPurchaseDocSchema,
  createSalesDocSchema,
  customerSchema,
  purchaseBudgetSchema,
  recurringInvoiceSchema,
  salesPaymentSchema,
  stockMovementSchema,
  supplierSchema,
  warehouseSchema,
  type SalesDocType,
} from '../../shared/commercialSchemas.ts';
import { calculateCogsTotal, formatSeriesDocNumber } from '../../shared/erpCoreEngine.ts';
import {
  calculateAgingBucket,
  calculateDocumentTotals,
  calculatePurchaseTaxes,
  calculateWeightedAverageCost,
  formatSequenceNumber,
  type AgingBucket,
} from '../../shared/mozambiqueCommercialEngine.ts';
import {
  evaluateSegregationOfDuties,
  requirePermission,
  requireTenant,
  type AuthenticatedRequest,
} from '../auth.ts';
import { writeAuditLog } from '../audit.ts';
import { sha256Hex } from '../crypto.ts';
import { advanceRecurringDate } from '../../shared/accountingMappings.ts';
import { postAutoJournalEntry, recordAutoTreasuryMovement } from '../erpAutomation.ts';
import { withTenantTransaction } from '../db.ts';

const router = Router();

const ALLOWED_ATTACHMENT_MIMES = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp']);
const uploadAttachment = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (ALLOWED_ATTACHMENT_MIMES.has(file.mimetype)) cb(null, true);
    else cb(new Error('Apenas PDF, PNG, JPEG ou WEBP até 5 MB são permitidos.'));
  },
});

function isUuid(v: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

function csvCell(value: unknown): string {
  const raw = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

export async function nextDocumentNumber(
  client: PoolClient,
  companyId: string,
  docType: SalesDocType,
  fiscalYear: number,
  seriesId?: string | null
): Promise<string> {
  // Usar série configurável (document_series) quando especificada ou activa por omissão
  const seriesRes = seriesId
    ? await client.query(
        `UPDATE document_series
         SET last_number = last_number + 1
         WHERE id = $1 AND company_id = $2 AND is_active = true
         RETURNING series_code, fiscal_year, last_number`,
        [seriesId, companyId]
      )
    : await client.query(
        `UPDATE document_series
         SET last_number = last_number + 1
         WHERE id = (
           SELECT id FROM document_series
           WHERE company_id = $1 AND doc_type = $2 AND fiscal_year = $3 AND is_active = true AND is_default = true
           ORDER BY created_at ASC LIMIT 1
         )
         RETURNING series_code, fiscal_year, last_number`,
        [companyId, docType, fiscalYear]
      );

  if (seriesRes.rowCount) {
    const s = seriesRes.rows[0];
    const prefix = SALES_DOC_PREFIX[docType] ?? 'DOC';
    return formatSeriesDocNumber(prefix, s.series_code, Number(s.fiscal_year), Number(s.last_number));
  }

  await client.query(
    `INSERT INTO document_sequences (company_id, doc_type, fiscal_year, last_number)
     VALUES ($1, $2, $3, 0)
     ON CONFLICT (company_id, doc_type, fiscal_year) DO NOTHING`,
    [companyId, docType, fiscalYear]
  );
  const r = await client.query(
    `UPDATE document_sequences
     SET last_number = last_number + 1, updated_at = now()
     WHERE company_id = $1 AND doc_type = $2 AND fiscal_year = $3
     RETURNING last_number`,
    [companyId, docType, fiscalYear]
  );
  return formatSequenceNumber(docType, fiscalYear, Number(r.rows[0].last_number));
}

export async function getDefaultWarehouseId(client: PoolClient): Promise<string | null> {
  const r = await client.query(
    `SELECT id FROM warehouses WHERE is_active = true ORDER BY is_default DESC, created_at ASC LIMIT 1`
  );
  return r.rows[0]?.id ?? null;
}

export async function applyStockDelta(
  client: PoolClient,
  params: {
    companyId: string;
    warehouseId: string;
    itemId: string;
    qtyDelta: number;
    incomingUnitCost?: number;
    movementType: 'entrada' | 'saida' | 'transferencia' | 'contagem' | 'venda' | 'compra' | 'devolucao' | 'ajuste_inventario';
    reference?: string | null;
    sourceEntity?: string | null;
    sourceId?: string | null;
    targetWarehouseId?: string | null;
    notes?: string | null;
    actorMembershipId: string;
  }
) {
  await client.query(
    `INSERT INTO stock_balances (company_id, warehouse_id, item_id, qty_on_hand, avg_unit_cost)
     VALUES ($1, $2, $3, 0, 0)
     ON CONFLICT (company_id, warehouse_id, item_id) DO NOTHING`,
    [params.companyId, params.warehouseId, params.itemId]
  );

  const balRes = await client.query(
    `SELECT qty_on_hand, avg_unit_cost FROM stock_balances
     WHERE warehouse_id = $1 AND item_id = $2 FOR UPDATE`,
    [params.warehouseId, params.itemId]
  );
  const currentQty = Number(balRes.rows[0].qty_on_hand);
  const currentAvg = Number(balRes.rows[0].avg_unit_cost);

  let newQty = currentQty + params.qtyDelta;
  let newAvg = currentAvg;

  if (params.qtyDelta > 0 && params.incomingUnitCost !== undefined && params.incomingUnitCost >= 0) {
    const wac = calculateWeightedAverageCost(currentQty, currentAvg, params.qtyDelta, params.incomingUnitCost);
    newQty = wac.newQty;
    newAvg = wac.newAvgCost;
  } else {
    newQty = Math.round(newQty * 1000) / 1000;
  }

  await client.query(
    `UPDATE stock_balances SET qty_on_hand = $3, avg_unit_cost = $4 WHERE warehouse_id = $1 AND item_id = $2`,
    [params.warehouseId, params.itemId, newQty, newAvg]
  );

  if (params.qtyDelta > 0 && params.incomingUnitCost !== undefined && params.incomingUnitCost > 0) {
    await client.query(`UPDATE catalog_items SET cost_price = $2 WHERE id = $1`, [params.itemId, newAvg]);
  }

  await client.query(
    `INSERT INTO stock_movements (
      company_id, movement_type, warehouse_id, target_warehouse_id, item_id,
      quantity, unit_cost, avg_cost_after, qty_after, reference, source_entity, source_id, notes, created_by_membership_id
    ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
    [
      params.companyId,
      params.movementType,
      params.warehouseId,
      params.targetWarehouseId ?? null,
      params.itemId,
      params.qtyDelta,
      params.incomingUnitCost ?? currentAvg,
      newAvg,
      newQty,
      params.reference ?? null,
      params.sourceEntity ?? null,
      params.sourceId ?? null,
      params.notes ?? null,
      params.actorMembershipId,
    ]
  );

  return { newQty, newAvg };
}

// =========================================================================
// M8. CLIENTES E CATALOGO DE PRODUTOS / SERVICOS
// =========================================================================

router.get('/sales/customers', requireTenant, requirePermission('vendas', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    return (await client.query(`SELECT * FROM customers ORDER BY name ASC`)).rows;
  });
  return res.json(rows);
});

router.post('/sales/customers', requireTenant, requirePermission('vendas', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = customerSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const r = await client.query(
        `INSERT INTO customers (company_id, code, name, nuit, email, phone, address, province, payment_terms_days, is_active)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) RETURNING *`,
        [t.companyId, d.code.toUpperCase(), d.name, d.nuit || null, d.email || null, d.phone ?? null, d.address ?? null, d.province ?? null, d.payment_terms_days, d.is_active]
      );
      await writeAuditLog(client, {
        companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
        action: 'customer.create', entityType: 'customers', entityId: r.rows[0].id, after: r.rows[0],
        ipPrefix: req.ipPrefix, requestId: req.requestId,
      });
      return r.rows[0];
    });
    return res.status(201).json(created);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') return res.status(409).json({ error: 'Código de cliente já existe.' });
    return res.status(500).json({ error: 'Erro ao criar cliente.' });
  }
});

router.patch('/sales/customers/:id', requireTenant, requirePermission('vendas', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = customerSchema.partial().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const beforeRes = await client.query(`SELECT * FROM customers WHERE id = $1`, [id]);
      if (!beforeRes.rowCount) return null;
      const before = beforeRes.rows[0];
      const r = await client.query(
        `UPDATE customers
         SET code = COALESCE($2, code),
             name = COALESCE($3, name),
             nuit = CASE WHEN $4::boolean THEN $5 ELSE nuit END,
             email = CASE WHEN $6::boolean THEN $7 ELSE email END,
             phone = CASE WHEN $8::boolean THEN $9 ELSE phone END,
             address = CASE WHEN $10::boolean THEN $11 ELSE address END,
             province = CASE WHEN $12::boolean THEN $13 ELSE province END,
             payment_terms_days = COALESCE($14, payment_terms_days),
             is_active = COALESCE($15, is_active)
         WHERE id = $1
         RETURNING *`,
        [
          id,
          d.code ? d.code.toUpperCase() : null,
          d.name ?? null,
          d.nuit !== undefined,
          d.nuit || null,
          d.email !== undefined,
          d.email || null,
          d.phone !== undefined,
          d.phone ?? null,
          d.address !== undefined,
          d.address ?? null,
          d.province !== undefined,
          d.province ?? null,
          d.payment_terms_days ?? null,
          d.is_active ?? null,
        ]
      );
      await writeAuditLog(client, {
        companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
        action: 'customer.update', entityType: 'customers', entityId: id, before, after: r.rows[0],
        ipPrefix: req.ipPrefix, requestId: req.requestId,
      });
      return r.rows[0];
    });
    if (!out) return res.status(404).json({ error: 'Cliente não encontrado.' });
    return res.json(out);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') return res.status(409).json({ error: 'Código de cliente já existe.' });
    return res.status(500).json({ error: 'Erro ao actualizar cliente.' });
  }
});

router.get('/catalog/items', requireTenant, async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  if (!t.permissions.vendas.can_view && !t.permissions.compras.can_view) {
    return res.status(403).json({ error: 'Sem permissão para ver produtos e serviços.' });
  }
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    return (await client.query(`SELECT * FROM catalog_items ORDER BY name ASC`)).rows;
  });
  return res.json(rows);
});

router.post('/catalog/items', requireTenant, async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  if (!t.permissions.vendas.can_create && !t.permissions.compras.can_create) {
    return res.status(403).json({ error: 'Sem permissão para criar artigos.' });
  }
  const parsed = catalogItemSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const d = parsed.data;
  try {
    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const r = await client.query(
        `INSERT INTO catalog_items (
          company_id, code, barcode, category, name, item_kind, unit, unit_price, cost_price,
          tax_code, exemption_reason, track_stock, min_stock, is_active
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14) RETURNING *`,
        [
          t.companyId, d.code.toUpperCase(), d.barcode || null, d.category || null, d.name, d.item_kind, d.unit, d.unit_price, d.cost_price,
          d.tax_code, d.exemption_reason ?? null, d.item_kind === 'servico' ? false : d.track_stock, d.min_stock, d.is_active,
        ]
      );
      await writeAuditLog(client, {
        companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
        action: 'catalog_item.create', entityType: 'catalog_items', entityId: r.rows[0].id, after: r.rows[0],
        ipPrefix: req.ipPrefix, requestId: req.requestId,
      });
      return r.rows[0];
    });
    return res.status(201).json(created);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') return res.status(409).json({ error: 'Código de produto ou código de barras já existe.' });
    return res.status(500).json({ error: 'Erro ao criar artigo.' });
  }
});

router.patch('/catalog/items/:id', requireTenant, async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  if (!t.permissions.vendas.can_edit && !t.permissions.compras.can_edit) {
    return res.status(403).json({ error: 'Sem permissão para editar artigos.' });
  }
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = catalogItemSchema.partial().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const d = parsed.data;
  try {
    const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const beforeRes = await client.query(`SELECT * FROM catalog_items WHERE id = $1`, [id]);
      if (!beforeRes.rowCount) return null;
      const before = beforeRes.rows[0];
      const nextKind = d.item_kind ?? before.item_kind;
      const nextTrackStock = nextKind === 'servico' ? false : (d.track_stock ?? Boolean(before.track_stock));
      const r = await client.query(
        `UPDATE catalog_items
         SET code = COALESCE($2, code),
             barcode = CASE WHEN $3::boolean THEN $4 ELSE barcode END,
             category = CASE WHEN $5::boolean THEN $6 ELSE category END,
             name = COALESCE($7, name),
             item_kind = $8,
             unit = COALESCE($9, unit),
             unit_price = COALESCE($10, unit_price),
             cost_price = COALESCE($11, cost_price),
             tax_code = COALESCE($12, tax_code),
             exemption_reason = CASE WHEN $13::boolean THEN $14 ELSE exemption_reason END,
             track_stock = $15,
             min_stock = COALESCE($16, min_stock),
             is_active = COALESCE($17, is_active)
         WHERE id = $1
         RETURNING *`,
        [
          id,
          d.code ? d.code.toUpperCase() : null,
          d.barcode !== undefined,
          d.barcode || null,
          d.category !== undefined,
          d.category || null,
          d.name ?? null,
          nextKind,
          d.unit ?? null,
          d.unit_price ?? null,
          d.cost_price ?? null,
          d.tax_code ?? null,
          d.exemption_reason !== undefined,
          d.exemption_reason ?? null,
          nextTrackStock,
          d.min_stock ?? null,
          d.is_active ?? null,
        ]
      );
      await writeAuditLog(client, {
        companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
        action: 'catalog_item.update', entityType: 'catalog_items', entityId: id, before, after: r.rows[0],
        ipPrefix: req.ipPrefix, requestId: req.requestId,
      });
      return r.rows[0];
    });
    if (!out) return res.status(404).json({ error: 'Artigo não encontrado.' });
    return res.json(out);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') return res.status(409).json({ error: 'Código de produto ou código de barras já existe.' });
    return res.status(500).json({ error: 'Erro ao actualizar artigo.' });
  }
});

// =========================================================================
// M8. DOCUMENTOS DE VENDA, EMISSAO IMUTAVEL, PAGAMENTOS, ANTIGUIDADE E AT
// =========================================================================

router.get('/sales/documents', requireTenant, requirePermission('vendas', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    return (
      await client.query(
        `SELECT d.*, c.name AS customer_name, c.nuit AS customer_nuit
         FROM sales_documents d
         JOIN customers c ON c.id = d.customer_id
         ORDER BY d.issue_date DESC, d.created_at DESC`
      )
    ).rows;
  });
  return res.json(rows);
});

router.post('/sales/documents', requireTenant, requirePermission('vendas', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = createSalesDocSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Documento inválido.' });
  const t = req.tenant!;
  const d = parsed.data;

  const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const compRes = await client.query(`SELECT tax_regime FROM companies WHERE id = $1`, [t.companyId]);
    const regime: 'geral' | 'ispc' = compRes.rows[0]?.tax_regime === 'ispc' ? 'ispc' : 'geral';
    const fiscalYear = Number(d.issue_date.slice(0, 4));
    const warehouseId = d.warehouse_id || (await getDefaultWarehouseId(client));

    const calc = calculateDocumentTotals(
      SALES_DOC_LABELS[d.doc_type],
      d.lines.map((l) => ({
        description: l.description,
        quantity: l.quantity,
        unitPrice: l.unit_price,
        discountAmount: l.discount_amount,
        taxCode: l.tax_code,
        exemptionReason: l.exemption_reason,
        priceIncludesVat: l.price_includes_vat,
      })),
      regime
    );

    const currencyCode = d.currency.toUpperCase();
    const fxRate = currencyCode === 'MZN' ? 1 : Number(d.fx_rate ?? 1);
    const grandTotalMzn = Math.round(calc.grandTotal * fxRate * 100) / 100;

    const docRes = await client.query(
      `INSERT INTO sales_documents (
        company_id, doc_type, fiscal_year, series_id, customer_id, establishment_id, warehouse_id,
        related_doc_id, company_tax_regime, status, payment_status, issue_date, due_date,
        currency, fx_rate, subtotal, tax_total, grand_total, grand_total_mzn, amount_paid, notes, explanation_json, created_by_membership_id
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'draft','unpaid',$10,$11,$12,$13,$14,$15,$16,$17,0,$18,$19::jsonb,$20)
      RETURNING *`,
      [
        t.companyId, d.doc_type, fiscalYear, d.series_id || null, d.customer_id, d.establishment_id || null, warehouseId,
        d.related_doc_id || null, regime, d.issue_date, d.due_date || d.issue_date,
        currencyCode, fxRate, calc.subtotal, calc.taxTotal, calc.grandTotal, grandTotalMzn,
        d.notes ?? null, JSON.stringify(calc.explanation), t.membershipId,
      ]
    );
    const doc = docRes.rows[0];

    for (let i = 0; i < d.lines.length; i++) {
      const l = d.lines[i];
      const cl = calc.lines[i];
      await client.query(
        `INSERT INTO sales_document_lines (
          company_id, document_id, item_id, description, quantity, unit_price,
          discount_amount, tax_code, tax_rate_percent, exemption_reason, line_net, line_vat, line_total, sort_order
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [
          t.companyId, doc.id, l.item_id || null, l.description, l.quantity, l.unit_price,
          l.discount_amount, cl.effectiveTaxCode, cl.taxRatePercent, cl.exemptionReason,
          cl.lineNet, cl.lineVat, cl.lineTotal, i,
        ]
      );
    }

    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'sales_doc.create_draft', entityType: 'sales_documents', entityId: doc.id,
      after: { doc_type: doc.doc_type, grand_total: doc.grand_total },
      ipPrefix: req.ipPrefix, requestId: req.requestId,
    });
    return doc;
  });

  return res.status(201).json(created);
});

router.get('/sales/documents/:id', requireTenant, requirePermission('vendas', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;

  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const docRes = await client.query(
      `SELECT d.*, c.name AS customer_name, c.nuit AS customer_nuit, c.address AS customer_address, c.province AS customer_province,
              comp.name AS company_name, comp.nuit AS company_nuit, comp.address AS company_address, comp.province AS company_province
       FROM sales_documents d
       JOIN customers c ON c.id = d.customer_id
       JOIN companies comp ON comp.id = d.company_id
       WHERE d.id = $1`,
      [id]
    );
    if (!docRes.rowCount) return null;
    const [linesRes, paymentsRes] = await Promise.all([
      client.query(`SELECT * FROM sales_document_lines WHERE document_id = $1 ORDER BY sort_order ASC`, [id]),
      client.query(`SELECT * FROM sales_payments WHERE document_id = $1 ORDER BY payment_date DESC`, [id]),
    ]);
    return { document: docRes.rows[0], lines: linesRes.rows, payments: paymentsRes.rows };
  });
  if (!data) return res.status(404).json({ error: 'Documento não encontrado.' });
  return res.json(data);
});

router.post('/sales/documents/:id/issue', requireTenant, requirePermission('vendas', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const docRes = await client.query(`SELECT * FROM sales_documents WHERE id = $1 FOR UPDATE`, [id]);
    const doc = docRes.rows[0];
    if (!doc) return { status: 404, error: 'Documento não encontrado.' };
    if (doc.status !== 'draft') return { status: 400, error: 'Este documento já foi emitido.' };

    const docNumber = await nextDocumentNumber(
      client,
      t.companyId,
      doc.doc_type as SalesDocType,
      Number(doc.fiscal_year),
      doc.series_id
    );
    const isInstantPaid = ['factura_recibo', 'talao_venda', 'recibo'].includes(doc.doc_type);
    const fxRate = Number(doc.fx_rate ?? 1) > 0 ? Number(doc.fx_rate) : 1;
    const toMzn = (v: unknown) => Math.round(Number(v ?? 0) * fxRate * 100) / 100;

    const upd = await client.query(
      `UPDATE sales_documents
       SET doc_number = $2,
           status = 'issued',
           issued_at = now(),
           amount_paid = CASE WHEN $3 THEN grand_total ELSE amount_paid END,
           payment_status = CASE WHEN $3 THEN 'paid' ELSE 'unpaid' END
       WHERE id = $1 RETURNING *`,
      [id, docNumber, isInstantPaid]
    );

    if (isInstantPaid && Number(doc.grand_total) > 0) {
      await client.query(
        `INSERT INTO sales_payments (company_id, document_id, payment_date, amount, method, reference, recorded_by_membership_id)
         VALUES ($1,$2,$3,$4,'numerario',$5,$6)`,
        [t.companyId, id, doc.issue_date, doc.grand_total, docNumber, t.membershipId]
      );
      await recordAutoTreasuryMovement(client, {
        companyId: t.companyId,
        membershipId: t.membershipId,
        movementType: 'entrada',
        movementDate: String(doc.issue_date).slice(0, 10),
        amount: toMzn(doc.grand_total),
        method: 'numerario',
        description: `Recebimento ${SALES_DOC_LABELS[doc.doc_type as SalesDocType]} ${docNumber}`,
        reference: docNumber,
        sourceEntity: 'sales_documents',
        sourceId: id,
      });
    }

    // Lancamento contabilistico automatico em MZN (apenas se PGC estiver mapeado)
    if (['factura', 'factura_recibo', 'talao_venda', 'nota_debito'].includes(doc.doc_type) && Number(doc.grand_total) > 0) {
      await postAutoJournalEntry(client, {
        companyId: t.companyId,
        membershipId: t.membershipId,
        journalCode: 'VENDAS',
        entryDate: String(doc.issue_date).slice(0, 10),
        description: `${SALES_DOC_LABELS[doc.doc_type as SalesDocType]} ${docNumber}${doc.currency !== 'MZN' ? ` (${doc.currency} x${fxRate})` : ''}`,
        reference: docNumber,
        sourceEntity: 'sales_documents',
        sourceId: id,
        lines: [
          { mappingKey: isInstantPaid ? 'caixa_bancos' : 'clientes', debit: toMzn(doc.grand_total) },
          { mappingKey: 'vendas_mercadorias', credit: toMzn(doc.subtotal) },
          { mappingKey: 'iva_liquidado', credit: toMzn(doc.tax_total) },
        ],
      });
    } else if (doc.doc_type === 'nota_credito' && Number(doc.grand_total) > 0) {
      await postAutoJournalEntry(client, {
        companyId: t.companyId,
        membershipId: t.membershipId,
        journalCode: 'VENDAS',
        entryDate: String(doc.issue_date).slice(0, 10),
        description: `Nota de crédito ${docNumber}${doc.currency !== 'MZN' ? ` (${doc.currency} x${fxRate})` : ''}`,
        reference: docNumber,
        sourceEntity: 'sales_documents',
        sourceId: id,
        lines: [
          { mappingKey: 'vendas_mercadorias', debit: toMzn(doc.subtotal) },
          { mappingKey: 'iva_liquidado', debit: toMzn(doc.tax_total) },
          { mappingKey: 'clientes', credit: toMzn(doc.grand_total) },
        ],
      });
    }

    // Actualizacao automatica de stock (M10) e apuramento CMV
    const warehouseId = doc.warehouse_id || (await getDefaultWarehouseId(client));
    if (warehouseId && ['factura', 'factura_recibo', 'talao_venda', 'guia_remessa', 'nota_credito'].includes(doc.doc_type)) {
      const linesRes = await client.query(
        `SELECT l.item_id, l.quantity, i.track_stock,
                COALESCE(NULLIF(b.avg_unit_cost, 0), i.cost_price, 0)::numeric AS unit_cost
         FROM sales_document_lines l
         JOIN catalog_items i ON i.id = l.item_id
         LEFT JOIN stock_balances b ON b.item_id = l.item_id AND b.warehouse_id = $2
         WHERE l.document_id = $1 AND i.track_stock = true`,
        [id, warehouseId]
      );
      const isCredit = doc.doc_type === 'nota_credito';
      const cogsItems: Array<{ quantity: number; avgUnitCost: number }> = [];
      for (const l of linesRes.rows) {
        const qty = Number(l.quantity);
        const unitCost = Number(l.unit_cost);
        cogsItems.push({ quantity: qty, avgUnitCost: unitCost });
        await applyStockDelta(client, {
          companyId: t.companyId,
          warehouseId,
          itemId: l.item_id,
          qtyDelta: isCredit ? qty : -qty,
          incomingUnitCost: isCredit ? unitCost : undefined,
          movementType: isCredit ? 'devolucao' : 'venda',
          reference: docNumber,
          sourceEntity: 'sales_documents',
          sourceId: id,
          notes: isCredit ? 'Devolução por nota de crédito' : 'Saída automática por venda',
          actorMembershipId: t.membershipId,
        });
      }

      if (['factura', 'factura_recibo', 'talao_venda', 'nota_credito'].includes(doc.doc_type)) {
        const cogsTotal = calculateCogsTotal(cogsItems);
        if (cogsTotal > 0) {
          await postAutoJournalEntry(client, {
            companyId: t.companyId,
            membershipId: t.membershipId,
            journalCode: 'STOCK',
            entryDate: String(doc.issue_date).slice(0, 10),
            description: isCredit ? `Reversão CMV ${docNumber}` : `CMV venda ${docNumber}`,
            reference: docNumber,
            sourceEntity: 'sales_documents_cogs',
            sourceId: id,
            lines: isCredit
              ? [
                  { mappingKey: 'mercadorias_stock', debit: cogsTotal },
                  { mappingKey: 'cmv_gasto', credit: cogsTotal },
                ]
              : [
                  { mappingKey: 'cmv_gasto', debit: cogsTotal },
                  { mappingKey: 'mercadorias_stock', credit: cogsTotal },
                ],
          });
        }
      }
    }

    // Se for nota de credito ligada a uma factura, marca a original
    if (doc.doc_type === 'nota_credito' && doc.related_doc_id) {
      await client.query(
        `UPDATE sales_documents SET status = 'void_by_credit' WHERE id = $1 AND status = 'issued'`,
        [doc.related_doc_id]
      );
    }

    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'sales_doc.issue', entityType: 'sales_documents', entityId: id,
      after: { doc_number: docNumber, grand_total: doc.grand_total },
      ipPrefix: req.ipPrefix, requestId: req.requestId,
    });

    return { status: 200, document: upd.rows[0] };
  });

  if (out.status !== 200) return res.status(out.status).json({ error: out.error });
  return res.json(out.document);
});

router.post('/sales/documents/:id/payments', requireTenant, requirePermission('vendas', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = salesPaymentSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Pagamento inválido.' });
  const t = req.tenant!;
  const d = parsed.data;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const docRes = await client.query(`SELECT * FROM sales_documents WHERE id = $1 FOR UPDATE`, [id]);
    const doc = docRes.rows[0];
    if (!doc || doc.status !== 'issued') return { status: 400, error: 'Apenas documentos emitidos aceitam pagamentos.' };

    const remaining = Math.round((Number(doc.grand_total) - Number(doc.amount_paid)) * 100) / 100;
    if (d.amount > remaining + 0.01) {
      return { status: 400, error: `Valor excede o saldo em dívida (${remaining.toFixed(2)} MZN).` };
    }

    const payRes = await client.query(
      `INSERT INTO sales_payments (company_id, document_id, payment_date, amount, method, reference, notes, recorded_by_membership_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [t.companyId, id, d.payment_date, d.amount, d.method, d.reference ?? null, d.notes ?? null, t.membershipId]
    );

    const newPaid = Math.round((Number(doc.amount_paid) + d.amount) * 100) / 100;
    const newStatus = newPaid >= Number(doc.grand_total) - 0.01 ? 'paid' : 'partial';
    await client.query(`UPDATE sales_documents SET amount_paid = $2, payment_status = $3 WHERE id = $1`, [id, newPaid, newStatus]);

    const autoTreasury = await recordAutoTreasuryMovement(client, {
      companyId: t.companyId,
      membershipId: t.membershipId,
      movementType: 'entrada',
      movementDate: d.payment_date,
      amount: d.amount,
      method: d.method,
      description: `Recebimento cliente — ${doc.doc_number ?? 'Venda'}`,
      reference: d.reference ?? doc.doc_number ?? null,
      sourceEntity: 'sales_payments',
      sourceId: payRes.rows[0].id,
    });

    const autoJournal = await postAutoJournalEntry(client, {
      companyId: t.companyId,
      membershipId: t.membershipId,
      journalCode: 'TESOURARIA',
      entryDate: d.payment_date,
      description: `Recebimento cliente — ${doc.doc_number ?? 'Venda'}`,
      reference: d.reference ?? doc.doc_number ?? null,
      sourceEntity: 'sales_payments',
      sourceId: payRes.rows[0].id,
      lines: [
        { mappingKey: 'caixa_bancos', debit: d.amount },
        { mappingKey: 'clientes', credit: d.amount },
      ],
    });

    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'sales_payment.create', entityType: 'sales_payments', entityId: payRes.rows[0].id,
      after: { document_id: id, amount: d.amount, method: d.method, new_status: newStatus, autoTreasury, autoJournal },
      ipPrefix: req.ipPrefix, requestId: req.requestId,
    });
    return { status: 201, payment: payRes.rows[0], amount_paid: newPaid, payment_status: newStatus, autoTreasury, autoJournal };
  });

  if (out.status !== 201) return res.status(out.status).json({ error: out.error });
  return res.status(201).json(out);
});

router.get('/sales/aging', requireTenant, requirePermission('vendas', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const todayIso = new Date().toISOString().slice(0, 10);

  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(
      `SELECT d.id, d.doc_number, d.doc_type, d.issue_date, d.due_date, d.grand_total, d.amount_paid,
              c.name AS customer_name, c.nuit AS customer_nuit
       FROM sales_documents d
       JOIN customers c ON c.id = d.customer_id
       WHERE d.status = 'issued'
         AND d.doc_type IN ('factura', 'nota_debito')
         AND d.payment_status <> 'paid'
       ORDER BY d.due_date ASC NULLS LAST`
    );

    const buckets: Record<AgingBucket, number> = { corrente: 0, '1-30': 0, '31-60': 0, '61-90': 0, '>90': 0 };
    const items = r.rows.map((row) => {
      const balance = Math.round((Number(row.grand_total) - Number(row.amount_paid)) * 100) / 100;
      const bucket = calculateAgingBucket(String(row.due_date ?? row.issue_date).slice(0, 10), todayIso);
      buckets[bucket] = Math.round((buckets[bucket] + balance) * 100) / 100;
      return { ...row, balance, bucket };
    });

    return { referenceDate: todayIso, buckets, items };
  });
  return res.json(data);
});

// Exportacao AT (CSV UTF-8; integracao directa marcada como Nao integrado)
router.get('/sales/export-at', requireTenant, requirePermission('vendas', 'can_export'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const month = typeof req.query.month === 'string' && /^\d{4}-\d{2}$/.test(req.query.month) ? req.query.month : null;

  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const compRes = await client.query(`SELECT name, nuit FROM companies WHERE id = $1`, [t.companyId]);
    const comp = compRes.rows[0];
    const r = await client.query(
      `SELECT d.doc_number, d.doc_type, d.issue_date, d.company_tax_regime,
              d.subtotal, d.tax_total, d.grand_total, d.status,
              c.name AS customer_name, c.nuit AS customer_nuit
       FROM sales_documents d
       JOIN customers c ON c.id = d.customer_id
       WHERE d.status IN ('issued', 'void_by_credit')
         AND ($1::text IS NULL OR to_char(d.issue_date, 'YYYY-MM') = $1)
       ORDER BY d.issue_date ASC, d.doc_number ASC`,
      [month]
    );
    const header = [
      'Emitente', 'NUIT Emitente', 'N.º Documento', 'Tipo', 'Data Emissão',
      'Regime', 'Cliente', 'NUIT Cliente', 'Base Tributável (MZN)', 'IVA (MZN)', 'Total (MZN)', 'Estado',
    ];
    const lines = r.rows.map((row) =>
      [
        comp?.name ?? '', comp?.nuit ?? '', row.doc_number, row.doc_type, String(row.issue_date).slice(0, 10),
        row.company_tax_regime, row.customer_name, row.customer_nuit ?? '',
        Number(row.subtotal).toFixed(2), Number(row.tax_total).toFixed(2), Number(row.grand_total).toFixed(2), row.status,
      ].map(csvCell).join(';')
    );
    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'sales.export_at', entityType: 'sales_documents',
      after: { month, rows: r.rows.length }, ipPrefix: req.ipPrefix, requestId: req.requestId,
    });
    return '\uFEFF' + [header.map(csvCell).join(';'), ...lines].join('\n');
  });

  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="ost-exportacao-at-${month ?? 'todos'}.csv"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.send(data);
});

// Recorrentes
router.get('/sales/recurring', requireTenant, requirePermission('vendas', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    return (
      await client.query(
        `SELECT r.*, c.name AS customer_name
         FROM recurring_invoices r
         JOIN customers c ON c.id = r.customer_id
         ORDER BY r.next_run_date ASC`
      )
    ).rows;
  });
  return res.json(rows);
});

router.post('/sales/recurring', requireTenant, requirePermission('vendas', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = recurringInvoiceSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;
  const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(
      `INSERT INTO recurring_invoices (company_id, customer_id, frequency, next_run_date, description, lines_json, is_active)
       VALUES ($1,$2,$3,$4,$5,$6::jsonb,$7) RETURNING *`,
      [t.companyId, d.customer_id, d.frequency, d.next_run_date, d.description, JSON.stringify(d.lines), d.is_active]
    );
    return r.rows[0];
  });
  return res.status(201).json(created);
});

router.patch('/sales/recurring/:id', requireTenant, requirePermission('vendas', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = recurringInvoiceSchema.partial().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;
  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const beforeRes = await client.query(`SELECT * FROM recurring_invoices WHERE id = $1`, [id]);
    if (!beforeRes.rowCount) return null;
    const before = beforeRes.rows[0];
    const r = await client.query(
      `UPDATE recurring_invoices
       SET customer_id = COALESCE($2, customer_id),
           frequency = COALESCE($3, frequency),
           next_run_date = COALESCE($4, next_run_date),
           description = COALESCE($5, description),
           lines_json = CASE WHEN $6::boolean THEN $7::jsonb ELSE lines_json END,
           is_active = COALESCE($8, is_active)
       WHERE id = $1
       RETURNING *`,
      [
        id,
        d.customer_id ?? null,
        d.frequency ?? null,
        d.next_run_date ?? null,
        d.description ?? null,
        d.lines !== undefined,
        d.lines !== undefined ? JSON.stringify(d.lines) : null,
        d.is_active ?? null,
      ]
    );
    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'sales_recurring.update', entityType: 'recurring_invoices', entityId: id, before, after: r.rows[0],
      ipPrefix: req.ipPrefix, requestId: req.requestId,
    });
    return r.rows[0];
  });
  if (!out) return res.status(404).json({ error: 'Plano recorrente não encontrado.' });
  return res.json(out);
});

router.post('/sales/recurring/run-due', requireTenant, requirePermission('vendas', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const todayIso = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Maputo' });

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const compRes = await client.query(`SELECT tax_regime FROM companies WHERE id = $1`, [t.companyId]);
    const regime: 'geral' | 'ispc' = compRes.rows[0]?.tax_regime === 'ispc' ? 'ispc' : 'geral';
    const warehouseId = await getDefaultWarehouseId(client);

    const dueRes = await client.query(
      `SELECT * FROM recurring_invoices
       WHERE is_active = true AND next_run_date <= $1::date
       ORDER BY next_run_date ASC FOR UPDATE`,
      [todayIso]
    );

    const generated: Array<{ recurringId: string; documentId: string; nextRunDate: string; grandTotal: number }> = [];

    for (const plan of dueRes.rows) {
      const rawLines = Array.isArray(plan.lines_json) ? plan.lines_json : [];
      if (rawLines.length === 0) continue;

      const issueDate = String(plan.next_run_date).slice(0, 10);
      const fiscalYear = Number(issueDate.slice(0, 4));
      const calc = calculateDocumentTotals(
        'Factura (Recorrente)',
        rawLines.map((l: Record<string, unknown>) => ({
          description: String(l.description ?? plan.description),
          quantity: Number(l.quantity ?? 1),
          unitPrice: Number(l.unit_price ?? 0),
          discountAmount: Number(l.discount_amount ?? 0),
          taxCode: (l.tax_code as 'normal_16' | 'reduzida_5' | 'isento' | 'ispc_nao_sujeito') ?? (regime === 'ispc' ? 'ispc_nao_sujeito' : 'normal_16'),
          exemptionReason: l.exemption_reason ? String(l.exemption_reason) : null,
          priceIncludesVat: Boolean(l.price_includes_vat),
        })),
        regime
      );

      const docRes = await client.query(
        `INSERT INTO sales_documents (
          company_id, doc_type, fiscal_year, customer_id, warehouse_id,
          company_tax_regime, status, payment_status, issue_date, due_date,
          currency, subtotal, tax_total, grand_total, amount_paid, notes, explanation_json, created_by_membership_id
        ) VALUES ($1,'factura',$2,$3,$4,$5,'draft','unpaid',$6,$6,'MZN',$7,$8,$9,0,$10,$11::jsonb,$12)
        RETURNING id`,
        [
          t.companyId, fiscalYear, plan.customer_id, warehouseId, regime, issueDate,
          calc.subtotal, calc.taxTotal, calc.grandTotal,
          `Gerado automaticamente do plano recorrente: ${plan.description}`,
          JSON.stringify(calc.explanation), t.membershipId,
        ]
      );
      const docId = docRes.rows[0].id;

      for (let i = 0; i < rawLines.length; i++) {
        const l = rawLines[i] as Record<string, unknown>;
        const cl = calc.lines[i];
        await client.query(
          `INSERT INTO sales_document_lines (
            company_id, document_id, item_id, description, quantity, unit_price,
            discount_amount, tax_code, tax_rate_percent, exemption_reason, line_net, line_vat, line_total, sort_order
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [
            t.companyId, docId, l.item_id ? String(l.item_id) : null,
            String(l.description ?? plan.description), Number(l.quantity ?? 1), Number(l.unit_price ?? 0),
            Number(l.discount_amount ?? 0), cl.effectiveTaxCode, cl.taxRatePercent, cl.exemptionReason,
            cl.lineNet, cl.lineVat, cl.lineTotal, i,
          ]
        );
      }

      const nextDate = advanceRecurringDate(issueDate, plan.frequency as 'monthly' | 'quarterly' | 'annual');
      await client.query(
        `UPDATE recurring_invoices SET last_generated_at = now(), next_run_date = $2 WHERE id = $1`,
        [plan.id, nextDate]
      );

      generated.push({ recurringId: plan.id, documentId: docId, nextRunDate: nextDate, grandTotal: calc.grandTotal });
    }

    if (generated.length > 0) {
      await writeAuditLog(client, {
        companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
        action: 'sales_recurring.run_due', entityType: 'recurring_invoices',
        after: { count: generated.length, referenceDate: todayIso },
        ipPrefix: req.ipPrefix, requestId: req.requestId,
      });
    }

    return { referenceDate: todayIso, generatedCount: generated.length, generated };
  });

  return res.json(out);
});

// =========================================================================
// M9. FORNECEDORES, ORCAMENTOS, COMPRAS E DESPESAS
// =========================================================================

router.get('/purchases/suppliers', requireTenant, requirePermission('compras', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    return (await client.query(`SELECT * FROM suppliers ORDER BY name ASC`)).rows;
  });
  return res.json(rows);
});

router.post('/purchases/suppliers', requireTenant, requirePermission('compras', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = supplierSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const r = await client.query(
        `INSERT INTO suppliers (
          company_id, code, name, nuit, email, phone, address,
          is_vat_registered, is_unregistered_individual, default_wht_rate, is_active
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING *`,
        [
          t.companyId, d.code.toUpperCase(), d.name, d.nuit || null, d.email || null, d.phone ?? null, d.address ?? null,
          d.is_vat_registered, d.is_unregistered_individual, d.default_wht_rate, d.is_active,
        ]
      );
      await writeAuditLog(client, {
        companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
        action: 'supplier.create', entityType: 'suppliers', entityId: r.rows[0].id, after: r.rows[0],
        ipPrefix: req.ipPrefix, requestId: req.requestId,
      });
      return r.rows[0];
    });
    return res.status(201).json(created);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') return res.status(409).json({ error: 'Código de fornecedor já existe.' });
    return res.status(500).json({ error: 'Erro ao criar fornecedor.' });
  }
});

router.patch('/purchases/suppliers/:id', requireTenant, requirePermission('compras', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = supplierSchema.partial().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const beforeRes = await client.query(`SELECT * FROM suppliers WHERE id = $1`, [id]);
      if (!beforeRes.rowCount) return null;
      const before = beforeRes.rows[0];
      const r = await client.query(
        `UPDATE suppliers
         SET code = COALESCE($2, code),
             name = COALESCE($3, name),
             nuit = CASE WHEN $4::boolean THEN $5 ELSE nuit END,
             email = CASE WHEN $6::boolean THEN $7 ELSE email END,
             phone = CASE WHEN $8::boolean THEN $9 ELSE phone END,
             address = CASE WHEN $10::boolean THEN $11 ELSE address END,
             is_vat_registered = COALESCE($12, is_vat_registered),
             is_unregistered_individual = COALESCE($13, is_unregistered_individual),
             default_wht_rate = COALESCE($14, default_wht_rate),
             is_active = COALESCE($15, is_active)
         WHERE id = $1
         RETURNING *`,
        [
          id,
          d.code ? d.code.toUpperCase() : null,
          d.name ?? null,
          d.nuit !== undefined,
          d.nuit || null,
          d.email !== undefined,
          d.email || null,
          d.phone !== undefined,
          d.phone ?? null,
          d.address !== undefined,
          d.address ?? null,
          d.is_vat_registered ?? null,
          d.is_unregistered_individual ?? null,
          d.default_wht_rate ?? null,
          d.is_active ?? null,
        ]
      );
      await writeAuditLog(client, {
        companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
        action: 'supplier.update', entityType: 'suppliers', entityId: id, before, after: r.rows[0],
        ipPrefix: req.ipPrefix, requestId: req.requestId,
      });
      return r.rows[0];
    });
    if (!out) return res.status(404).json({ error: 'Fornecedor não encontrado.' });
    return res.json(out);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') return res.status(409).json({ error: 'Código de fornecedor já existe.' });
    return res.status(500).json({ error: 'Erro ao actualizar fornecedor.' });
  }
});

router.get('/purchases/budgets', requireTenant, requirePermission('compras', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const year = Number(req.query.year ?? new Date().getFullYear());
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(
      `SELECT b.*,
              COALESCE((
                SELECT SUM(p.gross_total)
                FROM purchase_documents p
                WHERE p.category = b.category
                  AND to_char(p.issue_date, 'YYYY') = $1::text
                  AND p.status IN ('approved', 'paid')
              ), 0)::numeric(16,2) AS spent_year
       FROM purchase_budgets b
       WHERE b.period_year = $1
       ORDER BY b.category ASC`,
      [year]
    );
    return r.rows;
  });
  return res.json(rows);
});

router.post('/purchases/budgets', requireTenant, requirePermission('compras', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = purchaseBudgetSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;
  const saved = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(
      `INSERT INTO purchase_budgets (company_id, category, period_year, monthly_limit, notes)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (company_id, category, period_year)
       DO UPDATE SET monthly_limit = EXCLUDED.monthly_limit, notes = EXCLUDED.notes
       RETURNING *`,
      [t.companyId, d.category, d.period_year, d.monthly_limit, d.notes ?? null]
    );
    return r.rows[0];
  });
  return res.status(201).json(saved);
});

router.get('/purchases/documents', requireTenant, requirePermission('compras', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    return (
      await client.query(
        `SELECT p.*, s.name AS supplier_name, s.nuit AS supplier_nuit, f.original_name AS attachment_name
         FROM purchase_documents p
         JOIN suppliers s ON s.id = p.supplier_id
         LEFT JOIN company_files f ON f.id = p.attachment_file_id
         ORDER BY p.issue_date DESC, p.created_at DESC`
      )
    ).rows;
  });
  return res.json(rows);
});

router.post('/purchases/documents', requireTenant, requirePermission('compras', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = createPurchaseDocSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Documento de compra inválido.' });
  const t = req.tenant!;
  const d = parsed.data;

  const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const supRes = await client.query(`SELECT * FROM suppliers WHERE id = $1`, [d.supplier_id]);
    const sup = supRes.rows[0];
    if (!sup) throw new Error('Fornecedor não encontrado.');

    const lineCalc = calculateDocumentTotals(
      d.doc_type,
      d.lines.map((l) => ({
        description: l.description,
        quantity: l.quantity,
        unitPrice: l.unit_price,
        discountAmount: l.discount_amount,
        taxCode: l.tax_code,
        exemptionReason: l.exemption_reason,
        priceIncludesVat: l.price_includes_vat,
      })),
      'geral' // Compras registam o IVA do documento do fornecedor (se houver)
    );

    const year = d.issue_date.slice(0, 4);
    const ytdRes = await client.query(
      `SELECT COALESCE(SUM(subtotal), 0)::numeric(16,2) AS total
       FROM purchase_documents
       WHERE doc_type = 'auto_factura_ispc' AND to_char(issue_date, 'YYYY') = $1`,
      [year]
    );
    const ytdUnreg = Number(ytdRes.rows[0]?.total ?? 0);

    const taxCalc = calculatePurchaseTaxes({
      docType: d.doc_type,
      subtotal: lineCalc.subtotal,
      rawVatTotal: lineCalc.taxTotal,
      supplierIsVatRegistered: Boolean(sup.is_vat_registered),
      supplierIsUnregisteredIndividual: Boolean(sup.is_unregistered_individual),
      hasImportDeclaration: d.has_import_declaration,
      requestedWhtRatePercent: d.wht_rate_percent || Number(sup.default_wht_rate ?? 0),
      ytdUnregisteredPurchasesMzn: ytdUnreg,
    });

    const warehouseId = d.warehouse_id || (await getDefaultWarehouseId(client));
    const docRes = await client.query(
      `INSERT INTO purchase_documents (
        company_id, doc_type, supplier_id, warehouse_id, supplier_doc_number, category,
        status, issue_date, due_date, has_import_declaration,
        subtotal, raw_vat_total, deductible_vat, non_deductible_vat,
        wht_rate_percent, wht_amount, wht_trigger_reason, gross_total, net_payable,
        notes, warnings_json, explanation_json, created_by_membership_id
      ) VALUES ($1,$2,$3,$4,$5,$6,'draft',$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20::jsonb,$21::jsonb,$22)
      RETURNING *`,
      [
        t.companyId, d.doc_type, d.supplier_id, warehouseId, d.supplier_doc_number ?? null, d.category,
        d.issue_date, d.due_date || d.issue_date, d.has_import_declaration,
        lineCalc.subtotal, lineCalc.taxTotal, taxCalc.deductibleVat, taxCalc.nonDeductibleVat,
        taxCalc.whtRatePercent, taxCalc.whtAmount, d.wht_trigger_reason ?? 'reconhecimento_custo',
        taxCalc.grossTotal, taxCalc.netPayable, d.notes ?? null,
        JSON.stringify(taxCalc.warnings), JSON.stringify(taxCalc.explanation), t.membershipId,
      ]
    );
    const doc = docRes.rows[0];

    for (let i = 0; i < d.lines.length; i++) {
      const l = d.lines[i];
      const cl = lineCalc.lines[i];
      await client.query(
        `INSERT INTO purchase_document_lines (
          company_id, document_id, item_id, description, quantity, unit_price,
          discount_amount, tax_code, tax_rate_percent, line_net, line_vat, line_total, sort_order
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`,
        [
          t.companyId, doc.id, l.item_id || null, l.description, l.quantity, l.unit_price,
          l.discount_amount, cl.effectiveTaxCode, cl.taxRatePercent, cl.lineNet, cl.lineVat, cl.lineTotal, i,
        ]
      );
    }

    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'purchase_doc.create', entityType: 'purchase_documents', entityId: doc.id,
      after: { doc_type: doc.doc_type, net_payable: doc.net_payable, wht_amount: doc.wht_amount },
      ipPrefix: req.ipPrefix, requestId: req.requestId,
    });
    return doc;
  });
  return res.status(201).json(created);
});

router.post('/purchases/documents/:id/attachment', requireTenant, requirePermission('compras', 'can_edit'), uploadAttachment.single('file'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const file = req.file;
  if (!file) return res.status(400).json({ error: 'Envie um PDF ou imagem válida.' });
  const t = req.tenant!;
  const checksum = sha256Hex(file.buffer);

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const chk = await client.query(`SELECT id FROM purchase_documents WHERE id = $1`, [id]);
    if (!chk.rowCount) return null;
    const fRes = await client.query(
      `INSERT INTO company_files (
        company_id, storage_driver, storage_key, original_name, mime_type, size_bytes, sha256, category, blob_data, uploaded_by_membership_id
      ) VALUES ($1,'pg',$2,$3,$4,$5,$6,'purchase_attachment',$7,$8)
      RETURNING id, original_name`,
      [t.companyId, `purchases/${t.companyId}/${checksum.slice(0, 16)}`, file.originalname, file.mimetype, file.size, checksum, file.buffer, t.membershipId]
    );
    await client.query(`UPDATE purchase_documents SET attachment_file_id = $2 WHERE id = $1`, [id, fRes.rows[0].id]);
    return fRes.rows[0];
  });
  if (!out) return res.status(404).json({ error: 'Documento de compra não encontrado.' });
  return res.status(201).json(out);
});

router.post('/purchases/documents/:id/approve', requireTenant, requirePermission('compras', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const docRes = await client.query(`SELECT * FROM purchase_documents WHERE id = $1 FOR UPDATE`, [id]);
    const doc = docRes.rows[0];
    if (!doc) return { status: 404, error: 'Documento não encontrado.' };
    if (doc.status !== 'draft') return { status: 400, error: 'Documento já aprovado ou pago.' };

    const sod = await evaluateSegregationOfDuties(client, t.companyId, doc.created_by_membership_id, t.membershipId);
    if (!sod.allowed) return { status: 403, error: sod.reason };

    const upd = await client.query(
      `UPDATE purchase_documents SET status = 'approved', approved_by_membership_id = $2, approved_at = now() WHERE id = $1 RETURNING *`,
      [id, t.membershipId]
    );

    // Actualizacao automatica de stock (entrada e custo medio ponderado)
    const warehouseId = doc.warehouse_id || (await getDefaultWarehouseId(client));
    if (warehouseId && ['factura_compra', 'auto_factura_ispc'].includes(doc.doc_type)) {
      const linesRes = await client.query(
        `SELECT l.item_id, l.quantity, l.line_net, i.track_stock
         FROM purchase_document_lines l
         JOIN catalog_items i ON i.id = l.item_id
         WHERE l.document_id = $1 AND i.track_stock = true`,
        [id]
      );
      for (const l of linesRes.rows) {
        const unitCost = Number(l.quantity) > 0 ? Number(l.line_net) / Number(l.quantity) : 0;
        await applyStockDelta(client, {
          companyId: t.companyId,
          warehouseId,
          itemId: l.item_id,
          qtyDelta: Number(l.quantity),
          incomingUnitCost: unitCost,
          movementType: 'compra',
          reference: doc.supplier_doc_number ?? doc.doc_type,
          sourceEntity: 'purchase_documents',
          sourceId: id,
          notes: 'Entrada automática por compra aprovada',
          actorMembershipId: t.membershipId,
        });
      }
    }

    const autoJournal = await postAutoJournalEntry(client, {
      companyId: t.companyId,
      membershipId: t.membershipId,
      journalCode: 'COMPRAS',
      entryDate: String(doc.issue_date).slice(0, 10),
      description: `Compra/Despesa aprovada — ${doc.supplier_doc_number ?? doc.doc_type}`,
      reference: doc.supplier_doc_number ?? null,
      sourceEntity: 'purchase_documents',
      sourceId: id,
      lines: [
        { mappingKey: 'compras_gastos', debit: Number(doc.subtotal) + Number(doc.non_deductible_vat) },
        { mappingKey: 'iva_dedutivel', debit: Number(doc.deductible_vat) },
        { mappingKey: 'retencoes_pagar', credit: Number(doc.wht_amount) },
        { mappingKey: 'fornecedores', credit: Number(doc.net_payable) },
      ],
    });

    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: sod.singleUserOverride ? 'purchase_doc.approve_single_user_override' : 'purchase_doc.approve',
      entityType: 'purchase_documents', entityId: id,
      after: { status: 'approved', single_user_override: sod.singleUserOverride, autoJournal },
      reason: sod.reason ?? null, ipPrefix: req.ipPrefix, requestId: req.requestId,
    });
    return { status: 200, document: upd.rows[0], singleUserOverride: sod.singleUserOverride, autoJournal };
  });

  if (out.status !== 200) return res.status(out.status).json({ error: out.error });
  return res.json(out);
});

router.post('/purchases/documents/:id/mark-paid', requireTenant, requirePermission('compras', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const docRes = await client.query(`SELECT * FROM purchase_documents WHERE id = $1 FOR UPDATE`, [id]);
    const doc = docRes.rows[0];
    if (!doc || doc.status !== 'approved') return { status: 400, error: 'Apenas compras aprovadas podem ser marcadas como pagas.' };

    const upd = await client.query(
      `UPDATE purchase_documents SET status = 'paid', amount_paid = net_payable, paid_at = now() WHERE id = $1 RETURNING *`,
      [id]
    );
    await client.query(
      `INSERT INTO purchase_payments (company_id, document_id, payment_date, amount, method, reference, recorded_by_membership_id)
       VALUES ($1,$2,CURRENT_DATE,$3,'transferencia',$4,$5)`,
      [t.companyId, id, doc.net_payable, doc.supplier_doc_number ?? 'Pagamento', t.membershipId]
    );

    const todayIso = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Maputo' });
    const autoTreasury = await recordAutoTreasuryMovement(client, {
      companyId: t.companyId,
      membershipId: t.membershipId,
      movementType: 'saida',
      movementDate: todayIso,
      amount: Number(doc.net_payable),
      method: 'transferencia',
      description: `Pagamento fornecedor — ${doc.supplier_doc_number ?? doc.doc_type}`,
      reference: doc.supplier_doc_number ?? null,
      sourceEntity: 'purchase_documents',
      sourceId: id,
    });

    const autoJournal = await postAutoJournalEntry(client, {
      companyId: t.companyId,
      membershipId: t.membershipId,
      journalCode: 'TESOURARIA',
      entryDate: todayIso,
      description: `Pagamento fornecedor — ${doc.supplier_doc_number ?? doc.doc_type}`,
      reference: doc.supplier_doc_number ?? null,
      sourceEntity: 'purchase_documents_payment',
      sourceId: id,
      lines: [
        { mappingKey: 'fornecedores', debit: Number(doc.net_payable) },
        { mappingKey: 'caixa_bancos', credit: Number(doc.net_payable) },
      ],
    });

    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'purchase_doc.mark_paid', entityType: 'purchase_documents', entityId: id,
      after: { status: 'paid', amount_paid: doc.net_payable, autoTreasury, autoJournal },
      ipPrefix: req.ipPrefix, requestId: req.requestId,
    });
    return { status: 200, document: upd.rows[0], autoTreasury, autoJournal };
  });
  if (out.status !== 200) return res.status(out.status).json({ error: out.error });
  return res.json(out.document);
});

// =========================================================================
// M10. ARMAZENS, SALDOS, CUSTO MEDIO E MOVIMENTOS DE STOCK
// =========================================================================

router.get('/stock/overview', requireTenant, requirePermission('compras', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const [warehouses, balances, movements] = await Promise.all([
      client.query(`SELECT * FROM warehouses ORDER BY is_default DESC, name ASC`),
      client.query(
        `SELECT b.*, w.name AS warehouse_name, w.code AS warehouse_code,
                i.code AS item_code, i.name AS item_name, i.unit, i.min_stock
         FROM stock_balances b
         JOIN warehouses w ON w.id = b.warehouse_id
         JOIN catalog_items i ON i.id = b.item_id
         ORDER BY i.name ASC, w.name ASC`
      ),
      client.query(
        `SELECT m.*, w.name AS warehouse_name, i.code AS item_code, i.name AS item_name
         FROM stock_movements m
         JOIN warehouses w ON w.id = m.warehouse_id
         JOIN catalog_items i ON i.id = m.item_id
         ORDER BY m.created_at DESC
         LIMIT 50`
      ),
    ]);
    return { warehouses: warehouses.rows, balances: balances.rows, movements: movements.rows };
  });
  return res.json(data);
});

router.post('/stock/warehouses', requireTenant, requirePermission('compras', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = warehouseSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      if (d.is_default) {
        await client.query(`UPDATE warehouses SET is_default = false`);
      }
      const r = await client.query(
        `INSERT INTO warehouses (company_id, code, name, establishment_id, is_default)
         VALUES ($1,$2,$3,$4,$5) RETURNING *`,
        [t.companyId, d.code.toUpperCase(), d.name, d.establishment_id || null, d.is_default]
      );
      return r.rows[0];
    });
    return res.status(201).json(created);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') return res.status(409).json({ error: 'Código de armazém já existe.' });
    return res.status(500).json({ error: 'Erro ao criar armazém.' });
  }
});

router.patch('/stock/warehouses/:id', requireTenant, requirePermission('compras', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = warehouseSchema.partial().safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const beforeRes = await client.query(`SELECT * FROM warehouses WHERE id = $1 FOR UPDATE`, [id]);
      if (!beforeRes.rowCount) return null;
      const before = beforeRes.rows[0];
      if (d.is_default === true) {
        await client.query(`UPDATE warehouses SET is_default = false WHERE id <> $1`, [id]);
      }
      const r = await client.query(
        `UPDATE warehouses
         SET code = COALESCE($2, code),
             name = COALESCE($3, name),
             establishment_id = CASE WHEN $4 THEN $5 ELSE establishment_id END,
             is_default = COALESCE($6, is_default)
         WHERE id = $1
         RETURNING *`,
        [
          id,
          d.code ? d.code.toUpperCase() : null,
          d.name ?? null,
          d.establishment_id !== undefined,
          d.establishment_id || null,
          d.is_default ?? null,
        ]
      );
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'warehouse.update',
        entityType: 'warehouses',
        entityId: id,
        before,
        after: r.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return r.rows[0];
    });
    if (!out) return res.status(404).json({ error: 'Armazém não encontrado.' });
    return res.json(out);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') return res.status(409).json({ error: 'Código de armazém já existe.' });
    return res.status(500).json({ error: 'Erro ao actualizar armazém.' });
  }
});

router.post('/stock/movements', requireTenant, requirePermission('compras', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = stockMovementSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Movimento inválido.' });
  const t = req.tenant!;
  const d = parsed.data;

  if (d.movement_type === 'transferencia' && (!d.target_warehouse_id || d.target_warehouse_id === d.warehouse_id)) {
    return res.status(400).json({ error: 'Seleccione um armazém de destino diferente do armazém de origem.' });
  }

  try {
    const result = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      if (d.movement_type === 'transferencia' && d.target_warehouse_id) {
        const outBal = await applyStockDelta(client, {
          companyId: t.companyId, warehouseId: d.warehouse_id, itemId: d.item_id,
          qtyDelta: -d.quantity, movementType: 'transferencia', targetWarehouseId: d.target_warehouse_id,
          reference: d.reference, notes: d.notes ?? 'Transferência (saída)', actorMembershipId: t.membershipId,
        });
        const inBal = await applyStockDelta(client, {
          companyId: t.companyId, warehouseId: d.target_warehouse_id, itemId: d.item_id,
          qtyDelta: d.quantity, incomingUnitCost: outBal.newAvg, movementType: 'transferencia',
          reference: d.reference, notes: d.notes ?? 'Transferência (entrada)', actorMembershipId: t.membershipId,
        });
        return { outBal, inBal };
      }

      if (d.movement_type === 'contagem') {
        const curRes = await client.query(
          `SELECT qty_on_hand, avg_unit_cost FROM stock_balances WHERE warehouse_id = $1 AND item_id = $2`,
          [d.warehouse_id, d.item_id]
        );
        const curQty = Number(curRes.rows[0]?.qty_on_hand ?? 0);
        const delta = Math.round((d.quantity - curQty) * 1000) / 1000;
        const bal = await applyStockDelta(client, {
          companyId: t.companyId, warehouseId: d.warehouse_id, itemId: d.item_id,
          qtyDelta: delta, incomingUnitCost: d.unit_cost ?? undefined, movementType: 'contagem',
          reference: d.reference, notes: d.notes ?? `Contagem física (antes: ${curQty}, contado: ${d.quantity})`,
          actorMembershipId: t.membershipId,
        });
        return { bal };
      }

      const qtyDelta = d.movement_type === 'saida' ? -d.quantity : d.quantity;
      const bal = await applyStockDelta(client, {
        companyId: t.companyId, warehouseId: d.warehouse_id, itemId: d.item_id,
        qtyDelta, incomingUnitCost: d.movement_type === 'entrada' ? (d.unit_cost ?? 0) : undefined,
        movementType: d.movement_type, reference: d.reference, notes: d.notes,
        actorMembershipId: t.membershipId,
      });
      return { bal };
    });

    return res.status(201).json(result);
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao registar movimento de stock.' });
  }
});

export default router;
