import { Router } from 'express';
import type { PoolClient } from 'pg';
import QRCode from 'qrcode';
import { SALES_DOC_LABELS, type SalesDocType } from '../../shared/commercialSchemas.ts';
import {
  ALLOWED_SALES_CONVERSIONS,
  POS_PAYMENT_METHOD_LABELS,
  calculatePosCheckoutSummary,
  calculateShiftExpectedCash,
  closePosShiftSchema,
  convertSalesDocSchema,
  openPosShiftSchema,
  posCashMovementSchema,
  posCheckoutSchema,
  posRegisterSchema,
  updatePosRegisterSchema,
  type PosPaymentMethod,
} from '../../shared/posSchemas.ts';
import { calculateCogsTotal } from '../../shared/erpCoreEngine.ts';
import { formatMzn } from '../../shared/mozambiqueTaxEngine.ts';
import {
  requirePermission,
  requireTenant,
  type AuthenticatedRequest,
} from '../auth.ts';
import { writeAuditLog } from '../audit.ts';
import { sha256Hex } from '../crypto.ts';
import { postAutoJournalEntry, recordAutoTreasuryMovement } from '../erpAutomation.ts';
import { withTenantTransaction } from '../db.ts';
import { applyStockDelta, getDefaultWarehouseId, nextDocumentNumber } from './commercial.ts';

const router = Router();

function isUuid(v: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

async function getOrCreateWalkInCustomer(client: PoolClient, companyId: string): Promise<{ id: string; name: string; nuit: string | null }> {
  const existing = await client.query(
    `SELECT id, name, nuit FROM customers WHERE code = 'CF' LIMIT 1`
  );
  if (existing.rowCount && existing.rows[0]) {
    return existing.rows[0];
  }
  const inserted = await client.query(
    `INSERT INTO customers (company_id, code, name, nuit, payment_terms_days, is_active)
     VALUES ($1, 'CF', 'Consumidor Final', NULL, 0, true)
     ON CONFLICT (company_id, code) DO UPDATE SET is_active = true
     RETURNING id, name, nuit`,
    [companyId]
  );
  return inserted.rows[0];
}

async function buildShiftReportData(client: PoolClient, shiftId: string) {
  const shiftRes = await client.query(
    `SELECT s.*, r.code AS register_code, r.name AS register_name,
            r.warehouse_id, r.default_doc_type,
            op.full_name AS opened_by_name,
            cl.full_name AS closed_by_name
     FROM pos_shifts s
     JOIN pos_registers r ON r.id = s.register_id
     LEFT JOIN company_memberships op ON op.id = s.opened_by_membership_id
     LEFT JOIN company_memberships cl ON cl.id = s.closed_by_membership_id
     WHERE s.id = $1`,
    [shiftId]
  );
  if (!shiftRes.rowCount) return null;
  const shift = shiftRes.rows[0];

  const [docsRes, paymentsRes, movementsRes, taxRes] = await Promise.all([
    client.query(
      `SELECT d.id, d.doc_number, d.doc_type, d.issue_date, d.created_at,
              d.subtotal, d.tax_total, d.grand_total, d.status,
              c.name AS customer_name
       FROM sales_documents d
       JOIN customers c ON c.id = d.customer_id
       WHERE d.pos_shift_id = $1
       ORDER BY d.created_at DESC`,
      [shiftId]
    ),
    client.query(
      `SELECT p.method, COALESCE(SUM(p.amount), 0)::numeric(16,2) AS total, COUNT(*)::int AS count
       FROM sales_payments p
       JOIN sales_documents d ON d.id = p.document_id
       WHERE d.pos_shift_id = $1 AND d.status = 'issued'
       GROUP BY p.method`,
      [shiftId]
    ),
    client.query(
      `SELECT m.*, cm.full_name AS created_by_name
       FROM pos_cash_movements m
       LEFT JOIN company_memberships cm ON cm.id = m.created_by_membership_id
       WHERE m.shift_id = $1
       ORDER BY m.created_at DESC`,
      [shiftId]
    ),
    client.query(
      `SELECT l.tax_rate_percent,
              COALESCE(SUM(l.line_net), 0)::numeric(16,2) AS base_amount,
              COALESCE(SUM(l.line_vat), 0)::numeric(16,2) AS vat_amount,
              COALESCE(SUM(l.line_total), 0)::numeric(16,2) AS total_amount
       FROM sales_document_lines l
       JOIN sales_documents d ON d.id = l.document_id
       WHERE d.pos_shift_id = $1 AND d.status = 'issued'
       GROUP BY l.tax_rate_percent
       ORDER BY l.tax_rate_percent DESC`,
      [shiftId]
    ),
  ]);

  const totalsByMethod: Record<string, number> = {};
  let cashSalesTotal = 0;
  for (const row of paymentsRes.rows) {
    const val = round2(Number(row.total));
    totalsByMethod[row.method] = val;
    if (row.method === 'numerario') cashSalesTotal = val;
  }

  let cashAdditions = 0;
  let cashDrops = 0;
  for (const m of movementsRes.rows) {
    const val = round2(Number(m.amount));
    if (m.movement_type === 'reforco') cashAdditions = round2(cashAdditions + val);
    else cashDrops = round2(cashDrops + val);
  }

  const totalSales = round2(
    docsRes.rows
      .filter((d) => d.status === 'issued')
      .reduce((acc, d) => acc + Number(d.grand_total), 0)
  );
  const taxTotal = round2(
    docsRes.rows
      .filter((d) => d.status === 'issued')
      .reduce((acc, d) => acc + Number(d.tax_total), 0)
  );
  const salesCount = docsRes.rows.filter((d) => d.status === 'issued').length;

  const cashCalc = calculateShiftExpectedCash({
    openingFloat: Number(shift.opening_float),
    cashSalesTotal,
    cashAdditions,
    cashDrops,
    countedCash: shift.counted_cash !== null ? Number(shift.counted_cash) : null,
  });

  return {
    reportType: shift.status === 'closed' ? 'Z' : 'X',
    shift: {
      ...shift,
      expected_cash: cashCalc.expectedCash,
      cash_variance: cashCalc.cashVariance,
      total_sales: totalSales,
      sales_count: salesCount,
    },
    totalsByMethod,
    paymentBreakdown: paymentsRes.rows.map((r) => ({
      method: r.method as PosPaymentMethod,
      label: POS_PAYMENT_METHOD_LABELS[r.method as PosPaymentMethod] ?? r.method,
      total: round2(Number(r.total)),
      count: Number(r.count),
    })),
    taxBreakdown: taxRes.rows.map((r) => ({
      rate: Number(r.tax_rate_percent),
      base: round2(Number(r.base_amount)),
      vat: round2(Number(r.vat_amount)),
      total: round2(Number(r.total_amount)),
    })),
    taxTotal,
    cashSummary: {
      openingFloat: round2(Number(shift.opening_float)),
      cashSalesTotal,
      cashAdditions,
      cashDrops,
      expectedCash: cashCalc.expectedCash,
      countedCash: shift.counted_cash !== null ? round2(Number(shift.counted_cash)) : null,
      variance: cashCalc.cashVariance,
    },
    cashMovements: movementsRes.rows,
    sales: docsRes.rows,
  };
}

async function buildReceiptPayload(client: PoolClient, documentId: string) {
  const docRes = await client.query(
    `SELECT d.*,
            c.name AS customer_name, c.nuit AS customer_nuit, c.address AS customer_address,
            comp.name AS company_name, comp.nuit AS company_nuit,
            comp.address AS company_address, comp.province AS company_province,
            comp.phone AS company_phone, comp.email AS company_email,
            r.code AS register_code, r.name AS register_name,
            cm.full_name AS operator_name
     FROM sales_documents d
     JOIN customers c ON c.id = d.customer_id
     JOIN companies comp ON comp.id = d.company_id
     LEFT JOIN pos_shifts s ON s.id = d.pos_shift_id
     LEFT JOIN pos_registers r ON r.id = s.register_id
     LEFT JOIN company_memberships cm ON cm.id = d.created_by_membership_id
     WHERE d.id = $1`,
    [documentId]
  );
  if (!docRes.rowCount) return null;
  const doc = docRes.rows[0];

  const [linesRes, paymentsRes] = await Promise.all([
    client.query(
      `SELECT id, description, quantity, unit_price, discount_amount, tax_code, tax_rate_percent, exemption_reason, line_net, line_vat, line_total
       FROM sales_document_lines WHERE document_id = $1 ORDER BY sort_order ASC`,
      [documentId]
    ),
    client.query(
      `SELECT id, payment_date, amount, method, reference
       FROM sales_payments WHERE document_id = $1 ORDER BY created_at ASC`,
      [documentId]
    ),
  ]);

  const verificationInput = [
    doc.company_nuit ?? '',
    doc.doc_number ?? doc.id,
    String(doc.issue_date).slice(0, 10),
    Number(doc.grand_total).toFixed(2),
    Number(doc.tax_total).toFixed(2),
  ].join('|');
  const hashFull = sha256Hex(verificationInput);
  const hashShort = hashFull.slice(0, 12).toUpperCase();
  const qrText = `OST360|${doc.doc_number ?? 'RASC'}|NUIT:${doc.company_nuit ?? ''}|${String(doc.issue_date).slice(0, 10)}|${Number(doc.grand_total).toFixed(2)}MZN|H:${hashShort}`;
  const qrDataUrl = await QRCode.toDataURL(qrText, { width: 168, margin: 1 });

  return {
    document: doc,
    lines: linesRes.rows,
    payments: paymentsRes.rows,
    verificationHash: hashFull,
    verificationCode: hashShort,
    qrDataUrl,
  };
}

// =========================================================================
// 1. CAIXAS POS (REGISTERS) E CATALOGO COM STOCK EM TEMPO REAL
// =========================================================================

router.get('/pos/registers', requireTenant, requirePermission('pos', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const includeInactive = req.query.include_inactive === '1' || req.query.include_inactive === 'true';
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    return (
      await client.query(
        `SELECT r.*, w.name AS warehouse_name, w.code AS warehouse_code,
                ta.name AS treasury_account_name,
                (SELECT s.id FROM pos_shifts s WHERE s.register_id = r.id AND s.status = 'open' LIMIT 1) AS open_shift_id
         FROM pos_registers r
         LEFT JOIN warehouses w ON w.id = r.warehouse_id
         LEFT JOIN treasury_accounts ta ON ta.id = r.treasury_account_id
         ${includeInactive ? '' : 'WHERE r.is_active = true'}
         ORDER BY r.is_active DESC, r.code ASC`
      )
    ).rows;
  });
  return res.json(rows);
});

router.post('/pos/registers', requireTenant, requirePermission('pos', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = posRegisterSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const warehouseId = d.warehouse_id || (await getDefaultWarehouseId(client));
      const r = await client.query(
        `INSERT INTO pos_registers (
          company_id, code, name, establishment_id, warehouse_id, treasury_account_id, default_doc_type, is_active
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [
          t.companyId,
          d.code.toUpperCase(),
          d.name,
          d.establishment_id || null,
          warehouseId,
          d.treasury_account_id || null,
          d.default_doc_type,
          d.is_active,
        ]
      );
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'pos_register.create',
        entityType: 'pos_registers',
        entityId: r.rows[0].id,
        after: r.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return r.rows[0];
    });
    return res.status(201).json(created);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') {
      return res.status(409).json({ error: 'Código de caixa POS já existe.' });
    }
    return res.status(500).json({ error: 'Não foi possível criar a caixa POS.' });
  }
});

router.patch('/pos/registers/:id', requireTenant, requirePermission('pos', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = String(req.params.id);
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = updatePosRegisterSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const cur = await client.query(`SELECT * FROM pos_registers WHERE id = $1 FOR UPDATE`, [id]);
      if (!cur.rowCount) return { status: 404, error: 'Caixa POS não encontrada.' };
      const old = cur.rows[0];

      if (d.is_active === false) {
        const openShift = await client.query(`SELECT id FROM pos_shifts WHERE register_id = $1 AND status = 'open' LIMIT 1`, [id]);
        if (openShift.rowCount) {
          return { status: 409, error: 'Feche o turno aberto desta caixa antes de a desactivar.' };
        }
      }

      const r = await client.query(
        `UPDATE pos_registers
         SET code = $2, name = $3, establishment_id = $4, warehouse_id = $5,
             treasury_account_id = $6, default_doc_type = $7, is_active = $8
         WHERE id = $1 RETURNING *`,
        [
          id,
          d.code !== undefined ? d.code.toUpperCase() : old.code,
          d.name ?? old.name,
          d.establishment_id !== undefined ? (d.establishment_id || null) : old.establishment_id,
          d.warehouse_id !== undefined ? (d.warehouse_id || null) : old.warehouse_id,
          d.treasury_account_id !== undefined ? (d.treasury_account_id || null) : old.treasury_account_id,
          d.default_doc_type ?? old.default_doc_type,
          d.is_active !== undefined ? d.is_active : old.is_active,
        ]
      );
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'pos_register.update',
        entityType: 'pos_registers',
        entityId: id,
        before: old,
        after: r.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return { status: 200, register: r.rows[0] };
    });
    if (out.status !== 200) return res.status(out.status).json({ error: out.error });
    return res.json(out.register);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') {
      return res.status(409).json({ error: 'Código de caixa POS já existe.' });
    }
    return res.status(500).json({ error: 'Não foi possível actualizar a caixa POS.' });
  }
});

router.get('/pos/catalog', requireTenant, requirePermission('pos', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const warehouseParam = typeof req.query.warehouse_id === 'string' && isUuid(req.query.warehouse_id) ? req.query.warehouse_id : null;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const whId = warehouseParam || (await getDefaultWarehouseId(client));
    const r = await client.query(
      `SELECT i.id, i.code, i.barcode, i.category, i.name, i.item_kind, i.unit,
              i.unit_price, i.cost_price, i.tax_code, i.exemption_reason, i.track_stock, i.min_stock,
              COALESCE(sb.qty_on_hand, 0)::numeric(14,3) AS qty_on_hand
       FROM catalog_items i
       LEFT JOIN stock_balances sb
         ON sb.item_id = i.id AND sb.warehouse_id = $1
       WHERE i.is_active = true
       ORDER BY i.category NULLS LAST, i.name ASC`,
      [whId]
    );
    return { warehouseId: whId, items: r.rows };
  });
  return res.json(rows);
});

// =========================================================================
// 2. TURNOS / SESSOES DE CAIXA, REFORCOS, SANGRIAS E FECHO X / Z
// =========================================================================

router.get('/pos/shifts/current', requireTenant, requirePermission('pos', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const registerId = typeof req.query.register_id === 'string' && isUuid(req.query.register_id) ? req.query.register_id : null;
  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(
      `SELECT s.id
       FROM pos_shifts s
       WHERE s.status = 'open'
         AND ($1::uuid IS NULL OR s.register_id = $1)
       ORDER BY s.opened_at DESC
       LIMIT 1`,
      [registerId]
    );
    if (!r.rowCount) return null;
    return buildShiftReportData(client, r.rows[0].id);
  });
  return res.json(data);
});

router.get('/pos/shifts', requireTenant, requirePermission('pos', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    return (
      await client.query(
        `SELECT s.*, r.code AS register_code, r.name AS register_name,
                op.full_name AS opened_by_name, cl.full_name AS closed_by_name
         FROM pos_shifts s
         JOIN pos_registers r ON r.id = s.register_id
         LEFT JOIN company_memberships op ON op.id = s.opened_by_membership_id
         LEFT JOIN company_memberships cl ON cl.id = s.closed_by_membership_id
         ORDER BY s.opened_at DESC
         LIMIT 40`
      )
    ).rows;
  });
  return res.json(rows);
});

router.post('/pos/shifts/open', requireTenant, requirePermission('pos', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = openPosShiftSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const regRes = await client.query(`SELECT id, name FROM pos_registers WHERE id = $1 AND is_active = true`, [d.register_id]);
      if (!regRes.rowCount) return { status: 404, error: 'Caixa POS não encontrada ou inactiva.' };

      const openCheck = await client.query(`SELECT id FROM pos_shifts WHERE register_id = $1 AND status = 'open'`, [d.register_id]);
      if (openCheck.rowCount) return { status: 409, error: 'Esta caixa já tem um turno aberto.' };

      const ins = await client.query(
        `INSERT INTO pos_shifts (
          company_id, register_id, opened_by_membership_id, status, opening_float, expected_cash, notes
        ) VALUES ($1,$2,$3,'open',$4,$4,$5) RETURNING *`,
        [t.companyId, d.register_id, t.membershipId, d.opening_float, d.notes ?? null]
      );
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'pos_shift.open',
        entityType: 'pos_shifts',
        entityId: ins.rows[0].id,
        after: { register_id: d.register_id, opening_float: d.opening_float },
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      const report = await buildShiftReportData(client, ins.rows[0].id);
      return { status: 201, report };
    });
    if (out.status !== 201) return res.status(out.status).json({ error: out.error });
    return res.status(201).json(out.report);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') {
      return res.status(409).json({ error: 'Esta caixa já tem um turno aberto.' });
    }
    return res.status(500).json({ error: 'Erro ao abrir turno de caixa.' });
  }
});

router.post('/pos/shifts/:id/cash-movement', requireTenant, requirePermission('pos', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const shiftId = req.params.id;
  if (!isUuid(shiftId)) return res.status(400).json({ error: 'Identificador de turno inválido.' });
  const parsed = posCashMovementSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Movimento inválido.' });
  const t = req.tenant!;
  const d = parsed.data;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const sRes = await client.query(`SELECT id, status FROM pos_shifts WHERE id = $1 FOR UPDATE`, [shiftId]);
    if (!sRes.rowCount) return { status: 404, error: 'Turno não encontrado.' };
    if (sRes.rows[0].status !== 'open') return { status: 400, error: 'Apenas turnos abertos aceitam reforços ou sangrias.' };

    const ins = await client.query(
      `INSERT INTO pos_cash_movements (company_id, shift_id, movement_type, amount, reason, created_by_membership_id)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [t.companyId, shiftId, d.movement_type, d.amount, d.reason, t.membershipId]
    );

    const report = await buildShiftReportData(client, shiftId);
    if (report) {
      await client.query(
        `UPDATE pos_shifts SET expected_cash = $2 WHERE id = $1`,
        [shiftId, report.cashSummary.expectedCash]
      );
    }

    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: `pos_shift.${d.movement_type}`,
      entityType: 'pos_cash_movements',
      entityId: ins.rows[0].id,
      after: { shift_id: shiftId, movement_type: d.movement_type, amount: d.amount, reason: d.reason },
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });

    return { status: 201, movement: ins.rows[0], report };
  });

  if (out.status !== 201) return res.status(out.status).json({ error: out.error });
  return res.status(201).json(out);
});

router.get('/pos/shifts/:id/report', requireTenant, requirePermission('pos', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const shiftId = req.params.id;
  if (!isUuid(shiftId)) return res.status(400).json({ error: 'Identificador de turno inválido.' });
  const t = req.tenant!;
  const report = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    return buildShiftReportData(client, shiftId);
  });
  if (!report) return res.status(404).json({ error: 'Turno não encontrado.' });
  return res.json(report);
});

router.post('/pos/shifts/:id/close', requireTenant, requirePermission('pos', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const shiftId = req.params.id;
  if (!isUuid(shiftId)) return res.status(400).json({ error: 'Identificador de turno inválido.' });
  const parsed = closePosShiftSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const sRes = await client.query(`SELECT id, status FROM pos_shifts WHERE id = $1 FOR UPDATE`, [shiftId]);
    if (!sRes.rowCount) return { status: 404, error: 'Turno não encontrado.' };
    if (sRes.rows[0].status !== 'open') return { status: 400, error: 'Este turno já se encontra fechado.' };

    const preReport = await buildShiftReportData(client, shiftId);
    if (!preReport) return { status: 404, error: 'Turno não encontrado.' };

    const finalCash = calculateShiftExpectedCash({
      openingFloat: preReport.cashSummary.openingFloat,
      cashSalesTotal: preReport.cashSummary.cashSalesTotal,
      cashAdditions: preReport.cashSummary.cashAdditions,
      cashDrops: preReport.cashSummary.cashDrops,
      countedCash: d.counted_cash,
    });

    await client.query(
      `UPDATE pos_shifts
       SET status = 'closed',
           closed_by_membership_id = $2,
           closed_at = now(),
           expected_cash = $3,
           counted_cash = $4,
           cash_variance = $5,
           total_sales = $6,
           sales_count = $7,
           totals_by_method_json = $8::jsonb,
           notes = COALESCE($9, notes)
       WHERE id = $1`,
      [
        shiftId,
        t.membershipId,
        finalCash.expectedCash,
        d.counted_cash,
        finalCash.cashVariance,
        preReport.shift.total_sales,
        preReport.shift.sales_count,
        JSON.stringify(preReport.totalsByMethod),
        d.notes ?? null,
      ]
    );

    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: 'pos_shift.close_z',
      entityType: 'pos_shifts',
      entityId: shiftId,
      after: {
        expected_cash: finalCash.expectedCash,
        counted_cash: d.counted_cash,
        cash_variance: finalCash.cashVariance,
        total_sales: preReport.shift.total_sales,
        sales_count: preReport.shift.sales_count,
      },
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });

    const report = await buildShiftReportData(client, shiftId);
    return { status: 200, report };
  });

  if (out.status !== 200) return res.status(out.status).json({ error: out.error });
  return res.json(out.report);
});

// =========================================================================
// 3. CHECKOUT POS (FACTURA-RECIBO / TALAO, PAGAMENTO MISTO, STOCK, QR)
// =========================================================================

router.post('/pos/checkout', requireTenant, requirePermission('pos', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = posCheckoutSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Venda inválida.' });
  const t = req.tenant!;
  const d = parsed.data;

  try {
    const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const shiftRes = await client.query(
        `SELECT s.id, s.status, s.register_id, r.warehouse_id, r.establishment_id, r.treasury_account_id
         FROM pos_shifts s
         JOIN pos_registers r ON r.id = s.register_id
         WHERE s.id = $1 FOR UPDATE OF s`,
        [d.shift_id]
      );
      if (!shiftRes.rowCount) return { status: 404, error: 'Turno de caixa não encontrado.' };
      const shift = shiftRes.rows[0];
      if (shift.status !== 'open') return { status: 400, error: 'O turno seleccionado está fechado. Abra um turno para registar vendas.' };

      const compRes = await client.query(`SELECT tax_regime FROM companies WHERE id = $1`, [t.companyId]);
      const regime: 'geral' | 'ispc' = compRes.rows[0]?.tax_regime === 'ispc' ? 'ispc' : 'geral';

      const summary = calculatePosCheckoutSummary(
        d.lines.map((l) => ({
          description: l.description,
          quantity: l.quantity,
          unitPrice: l.unit_price,
          discountPercent: l.discount_percent,
          taxCode: l.tax_code,
          exemptionReason: l.exemption_reason,
          priceIncludesVat: l.price_includes_vat,
        })),
        d.payments.map((p) => ({
          method: p.method,
          amount: p.amount,
          reference: p.reference,
        })),
        regime
      );

      if (!summary.isValidPayment) {
        return { status: 400, error: summary.validationError ?? 'Pagamento inválido.' };
      }

      let customerId = d.customer_id ?? null;
      if (!customerId) {
        const walkIn = await getOrCreateWalkInCustomer(client, t.companyId);
        customerId = walkIn.id;
      } else {
        const chk = await client.query(`SELECT id FROM customers WHERE id = $1`, [customerId]);
        if (!chk.rowCount) return { status: 404, error: 'Cliente seleccionado não encontrado.' };
      }

      const todayIso = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Maputo' });
      const fiscalYear = Number(todayIso.slice(0, 4));
      const docNumber = await nextDocumentNumber(client, t.companyId, d.doc_type as SalesDocType, fiscalYear);
      const warehouseId = shift.warehouse_id || (await getDefaultWarehouseId(client));

      const explanation = {
        title: `Venda POS — ${SALES_DOC_LABELS[d.doc_type]} ${docNumber}`,
        formula:
          regime === 'ispc'
            ? 'Regime ISPC: Total = Soma das linhas com desconto (sem IVA — Lei 9/2025)'
            : 'Total = Base líquida + IVA (16% / 5% / isento)',
        legalBasis: regime === 'ispc' ? 'Lei 9/2025 (ISPC)' : 'Lei 10/2025 e Código do IVA',
        verificationStatus: 'confirmado',
        inputs: [
          { label: 'Regime da empresa', value: regime === 'ispc' ? 'ISPC' : 'Geral' },
          { label: 'Linhas', value: String(d.lines.length) },
          { label: 'Meios de pagamento', value: d.payments.map((p) => POS_PAYMENT_METHOD_LABELS[p.method]).join(' + ') },
        ],
        steps: [
          { label: 'Desconto total', detail: 'Soma de descontos por linha', value: `−${formatMzn(summary.discountTotal)}` },
          { label: 'Base tributável', detail: 'Valor líquido sem IVA', value: formatMzn(summary.subtotal) },
          { label: 'IVA liquidado', detail: regime === 'ispc' ? 'Não aplicável (ISPC)' : 'Conforme taxa da linha', value: formatMzn(summary.taxTotal) },
          { label: 'Troco entregue', detail: 'Apenas sobre numerário', value: formatMzn(summary.changeDue) },
        ],
        result: { label: 'Total pago', value: formatMzn(summary.grandTotal) },
        notes: ['Venda POS emitida e liquidada no acto. Submissão directa à AT: Actualização futura (exporte o ficheiro mensal e-Declaração em Vendas).'],
      };

      // Inserir primeiro como draft para que o trigger protect_issued_sales_lines permita inserir linhas
      const docIns = await client.query(
        `INSERT INTO sales_documents (
          company_id, doc_type, doc_number, fiscal_year, customer_id, establishment_id, warehouse_id,
          pos_shift_id, company_tax_regime, status, payment_status, issue_date, due_date, currency,
          subtotal, tax_total, grand_total, amount_paid, notes, explanation_json, created_by_membership_id
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,'draft','unpaid',$10,$10,'MZN',$11,$12,$13,0,$14,$15::jsonb,$16)
        RETURNING *`,
        [
          t.companyId,
          d.doc_type,
          docNumber,
          fiscalYear,
          customerId,
          shift.establishment_id || null,
          warehouseId,
          shift.id,
          regime,
          todayIso,
          summary.subtotal,
          summary.taxTotal,
          summary.grandTotal,
          d.notes ?? null,
          JSON.stringify(explanation),
          t.membershipId,
        ]
      );
      const doc = docIns.rows[0];

      for (let i = 0; i < d.lines.length; i++) {
        const rawLine = d.lines[i];
        const compLine = summary.lines[i];
        await client.query(
          `INSERT INTO sales_document_lines (
            company_id, document_id, item_id, description, quantity, unit_price,
            discount_amount, tax_code, tax_rate_percent, exemption_reason, line_net, line_vat, line_total, sort_order
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
          [
            t.companyId,
            doc.id,
            rawLine.item_id || null,
            rawLine.description,
            rawLine.quantity,
            rawLine.unit_price,
            compLine.discountAmount,
            compLine.effectiveTaxCode,
            compLine.taxRatePercent,
            compLine.exemptionReason,
            compLine.lineNet,
            compLine.lineVat,
            compLine.lineTotal,
            i,
          ]
        );
      }

      // Emitir e marcar como totalmente pago (imutavel a partir daqui)
      await client.query(
        `UPDATE sales_documents
         SET status = 'issued', issued_at = now(), amount_paid = $2, payment_status = 'paid'
         WHERE id = $1`,
        [doc.id, summary.grandTotal]
      );

      // Registar pagamentos mistos liquidos (descontando o troco da parcela em numerario)
      for (const p of summary.appliedPayments) {
        const payIns = await client.query(
          `INSERT INTO sales_payments (
            company_id, document_id, payment_date, amount, method, reference, notes, recorded_by_membership_id
          ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
          [
            t.companyId,
            doc.id,
            todayIso,
            p.amount,
            p.method,
            p.reference ?? docNumber,
            'Recebimento POS',
            t.membershipId,
          ]
        );
        await recordAutoTreasuryMovement(client, {
          companyId: t.companyId,
          membershipId: t.membershipId,
          movementType: 'entrada',
          movementDate: todayIso,
          amount: p.amount,
          method: p.method,
          preferredAccountId: p.method === 'numerario' ? shift.treasury_account_id : null,
          description: `Venda POS ${docNumber} (${POS_PAYMENT_METHOD_LABELS[p.method]})`,
          reference: p.reference ?? docNumber,
          sourceEntity: 'sales_payments',
          sourceId: payIns.rows[0].id,
        });
      }

      // Contabilizacao automatica da venda POS (apenas se PGC mapeado)
      await postAutoJournalEntry(client, {
        companyId: t.companyId,
        membershipId: t.membershipId,
        journalCode: 'POS',
        entryDate: todayIso,
        description: `Venda POS ${docNumber}`,
        reference: docNumber,
        sourceEntity: 'sales_documents',
        sourceId: doc.id,
        lines: [
          { mappingKey: 'caixa_bancos', debit: summary.grandTotal },
          { mappingKey: 'vendas_mercadorias', credit: summary.subtotal },
          { mappingKey: 'iva_liquidado', credit: summary.taxTotal },
        ],
      });

      // Baixa automatica de stock no armazem da caixa e apuramento CMV
      if (warehouseId) {
        const stockLinesRes = await client.query(
          `SELECT l.item_id, l.quantity,
                  COALESCE(NULLIF(b.avg_unit_cost, 0), i.cost_price, 0)::numeric AS unit_cost
           FROM sales_document_lines l
           JOIN catalog_items i ON i.id = l.item_id
           LEFT JOIN stock_balances b ON b.item_id = l.item_id AND b.warehouse_id = $2
           WHERE l.document_id = $1 AND i.track_stock = true`,
          [doc.id, warehouseId]
        );
        const cogsItems: Array<{ quantity: number; avgUnitCost: number }> = [];
        for (const sl of stockLinesRes.rows) {
          const qty = Number(sl.quantity);
          cogsItems.push({ quantity: qty, avgUnitCost: Number(sl.unit_cost) });
          await applyStockDelta(client, {
            companyId: t.companyId,
            warehouseId,
            itemId: sl.item_id,
            qtyDelta: -qty,
            movementType: 'venda',
            reference: docNumber,
            sourceEntity: 'sales_documents',
            sourceId: doc.id,
            notes: 'Saída automática por venda POS',
            actorMembershipId: t.membershipId,
          });
        }
        const cogsTotal = calculateCogsTotal(cogsItems);
        if (cogsTotal > 0) {
          await postAutoJournalEntry(client, {
            companyId: t.companyId,
            membershipId: t.membershipId,
            journalCode: 'STOCK',
            entryDate: todayIso,
            description: `CMV venda POS ${docNumber}`,
            reference: docNumber,
            sourceEntity: 'sales_documents_cogs',
            sourceId: doc.id,
            lines: [
              { mappingKey: 'cmv_gasto', debit: cogsTotal },
              { mappingKey: 'mercadorias_stock', credit: cogsTotal },
            ],
          });
        }
      }

      // Actualizar resumo do turno
      const updatedShift = await buildShiftReportData(client, shift.id);
      if (updatedShift) {
        await client.query(
          `UPDATE pos_shifts
           SET expected_cash = $2,
               total_sales = $3,
               sales_count = $4,
               totals_by_method_json = $5::jsonb
           WHERE id = $1`,
          [
            shift.id,
            updatedShift.cashSummary.expectedCash,
            updatedShift.shift.total_sales,
            updatedShift.shift.sales_count,
            JSON.stringify(updatedShift.totalsByMethod),
          ]
        );
      }

      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'pos.checkout',
        entityType: 'sales_documents',
        entityId: doc.id,
        after: {
          doc_number: docNumber,
          doc_type: d.doc_type,
          shift_id: shift.id,
          grand_total: summary.grandTotal,
          change_due: summary.changeDue,
          payments: summary.appliedPayments,
        },
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });

      const receipt = await buildReceiptPayload(client, doc.id);
      return {
        status: 201,
        payload: {
          receipt,
          changeDue: summary.changeDue,
          totalTendered: summary.totalTendered,
          shiftSummary: updatedShift?.cashSummary ?? null,
        },
      };
    });

    if (out.status !== 201) return res.status(out.status).json({ error: out.error });
    return res.status(201).json(out.payload);
  } catch (err) {
    console.error('Erro checkout POS:', err instanceof Error ? err.message : err);
    return res.status(500).json({ error: 'Não foi possível concluir a venda POS.' });
  }
});

router.get('/pos/receipt/:documentId', requireTenant, requirePermission('pos', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const documentId = req.params.documentId;
  if (!isUuid(documentId)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;
  const receipt = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    return buildReceiptPayload(client, documentId);
  });
  if (!receipt) return res.status(404).json({ error: 'Recibo não encontrado.' });
  return res.json(receipt);
});

// =========================================================================
// 4. CONVERSAO 1-CLIQUE DE DOCUMENTOS (ESTILO PRIMAVERA)
//    Cotacao -> Guia de remessa / Factura | Guia de remessa -> Factura
// =========================================================================

router.post('/sales/documents/:id/convert', requireTenant, requirePermission('vendas', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = convertSalesDocSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Conversão inválida.' });
  const t = req.tenant!;
  const d = parsed.data;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const srcRes = await client.query(`SELECT * FROM sales_documents WHERE id = $1`, [id]);
    if (!srcRes.rowCount) return { status: 404, error: 'Documento de origem não encontrado.' };
    const src = srcRes.rows[0];

    const allowedTargets = ALLOWED_SALES_CONVERSIONS[src.doc_type] ?? [];
    if (!allowedTargets.includes(d.target_doc_type)) {
      return {
        status: 400,
        error: `Não é possível converter ${SALES_DOC_LABELS[src.doc_type as SalesDocType] ?? src.doc_type} em ${SALES_DOC_LABELS[d.target_doc_type]}.`,
      };
    }

    const linesRes = await client.query(
      `SELECT * FROM sales_document_lines WHERE document_id = $1 ORDER BY sort_order ASC`,
      [id]
    );
    if (!linesRes.rowCount) return { status: 400, error: 'O documento de origem não possui linhas para converter.' };

    const todayIso = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Maputo' });
    const issueDate = d.issue_date ?? todayIso;
    const dueDate = d.due_date ?? issueDate;
    const fiscalYear = Number(issueDate.slice(0, 4));
    const originRef = src.doc_number ?? 'Rascunho';

    const notes = d.notes?.trim()
      ? d.notes.trim()
      : `Convertido de ${SALES_DOC_LABELS[src.doc_type as SalesDocType]} (${originRef}).`;

    const newDocRes = await client.query(
      `INSERT INTO sales_documents (
        company_id, doc_type, fiscal_year, customer_id, establishment_id, warehouse_id,
        related_doc_id, company_tax_regime, status, payment_status, issue_date, due_date,
        currency, subtotal, tax_total, grand_total, amount_paid, notes, explanation_json, created_by_membership_id
      ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,'draft','unpaid',$9,$10,$11,$12,$13,$14,0,$15,$16::jsonb,$17)
      RETURNING *`,
      [
        t.companyId,
        d.target_doc_type,
        fiscalYear,
        src.customer_id,
        src.establishment_id,
        src.warehouse_id,
        src.id,
        src.company_tax_regime,
        issueDate,
        dueDate,
        src.currency,
        src.subtotal,
        src.tax_total,
        src.grand_total,
        notes,
        JSON.stringify(src.explanation_json ?? {}),
        t.membershipId,
      ]
    );
    const newDoc = newDocRes.rows[0];

    for (const l of linesRes.rows) {
      await client.query(
        `INSERT INTO sales_document_lines (
          company_id, document_id, item_id, description, quantity, unit_price,
          discount_amount, tax_code, tax_rate_percent, exemption_reason, line_net, line_vat, line_total, sort_order
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)`,
        [
          t.companyId,
          newDoc.id,
          l.item_id,
          l.description,
          l.quantity,
          l.unit_price,
          l.discount_amount,
          l.tax_code,
          l.tax_rate_percent,
          l.exemption_reason,
          l.line_net,
          l.line_vat,
          l.line_total,
          l.sort_order,
        ]
      );
    }

    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: 'sales_doc.convert',
      entityType: 'sales_documents',
      entityId: newDoc.id,
      after: {
        from_id: src.id,
        from_type: src.doc_type,
        from_number: src.doc_number,
        target_type: d.target_doc_type,
        grand_total: newDoc.grand_total,
      },
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });

    return { status: 201, document: newDoc };
  });

  if (out.status !== 201) return res.status(out.status).json({ error: out.error });
  return res.status(201).json(out.document);
});

// =========================================================================
// 5. CONTA CORRENTE (EXTRACTO) DE CLIENTES E FORNECEDORES
// =========================================================================

router.get('/sales/customers/:id/statement', requireTenant, requirePermission('vendas', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const customerId = req.params.id;
  if (!isUuid(customerId)) return res.status(400).json({ error: 'Identificador de cliente inválido.' });
  const t = req.tenant!;

  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const custRes = await client.query(`SELECT id, code, name, nuit, payment_terms_days FROM customers WHERE id = $1`, [customerId]);
    if (!custRes.rowCount) return null;

    const docsRes = await client.query(
      `SELECT id, doc_number, doc_type, issue_date, due_date, grand_total, created_at
       FROM sales_documents
       WHERE customer_id = $1
         AND status IN ('issued', 'void_by_credit')
         AND doc_type IN ('factura', 'factura_recibo', 'talao_venda', 'nota_debito', 'nota_credito')
       ORDER BY issue_date ASC, created_at ASC`,
      [customerId]
    );
    const payRes = await client.query(
      `SELECT p.id, p.payment_date, p.amount, p.method, p.reference, p.created_at,
              d.doc_number
       FROM sales_payments p
       JOIN sales_documents d ON d.id = p.document_id
       WHERE d.customer_id = $1
         AND d.status IN ('issued', 'void_by_credit')
       ORDER BY p.payment_date ASC, p.created_at ASC`,
      [customerId]
    );

    type RawEntry = {
      sortDate: string;
      sortTs: string;
      id: string;
      date: string;
      kind: 'documento' | 'pagamento';
      reference: string;
      description: string;
      debit: number;
      credit: number;
    };

    const entries: RawEntry[] = [];
    for (const d of docsRes.rows) {
      const amount = round2(Number(d.grand_total));
      const isCredit = d.doc_type === 'nota_credito';
      entries.push({
        sortDate: String(d.issue_date).slice(0, 10),
        sortTs: String(d.created_at),
        id: `doc-${d.id}`,
        date: String(d.issue_date).slice(0, 10),
        kind: 'documento',
        reference: d.doc_number ?? '—',
        description: SALES_DOC_LABELS[d.doc_type as SalesDocType] ?? d.doc_type,
        debit: isCredit ? 0 : amount,
        credit: isCredit ? amount : 0,
      });
    }
    for (const p of payRes.rows) {
      const amount = round2(Number(p.amount));
      entries.push({
        sortDate: String(p.payment_date).slice(0, 10),
        sortTs: String(p.created_at),
        id: `pay-${p.id}`,
        date: String(p.payment_date).slice(0, 10),
        kind: 'pagamento',
        reference: p.reference ?? p.doc_number ?? '—',
        description: `Pagamento (${POS_PAYMENT_METHOD_LABELS[p.method as PosPaymentMethod] ?? p.method}) — ${p.doc_number ?? ''}`,
        debit: 0,
        credit: amount,
      });
    }

    entries.sort((a, b) => (a.sortDate !== b.sortDate ? a.sortDate.localeCompare(b.sortDate) : a.sortTs.localeCompare(b.sortTs)));

    let balance = 0;
    let totalDebit = 0;
    let totalCredit = 0;
    const lines = entries.map((e) => {
      totalDebit = round2(totalDebit + e.debit);
      totalCredit = round2(totalCredit + e.credit);
      balance = round2(balance + e.debit - e.credit);
      return {
        id: e.id,
        date: e.date,
        kind: e.kind,
        reference: e.reference,
        description: e.description,
        debit: e.debit,
        credit: e.credit,
        runningBalance: balance,
      };
    });

    return {
      customer: custRes.rows[0],
      totalDebit,
      totalCredit,
      currentBalance: balance,
      lines,
    };
  });

  if (!data) return res.status(404).json({ error: 'Cliente não encontrado.' });
  return res.json(data);
});

router.get('/purchases/suppliers/:id/statement', requireTenant, requirePermission('compras', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const supplierId = req.params.id;
  if (!isUuid(supplierId)) return res.status(400).json({ error: 'Identificador de fornecedor inválido.' });
  const t = req.tenant!;

  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const supRes = await client.query(`SELECT id, code, name, nuit FROM suppliers WHERE id = $1`, [supplierId]);
    if (!supRes.rowCount) return null;

    const docsRes = await client.query(
      `SELECT id, doc_type, supplier_doc_number, issue_date, net_payable, created_at
       FROM purchase_documents
       WHERE supplier_id = $1 AND status IN ('approved', 'paid')
       ORDER BY issue_date ASC, created_at ASC`,
      [supplierId]
    );
    const payRes = await client.query(
      `SELECT p.id, p.payment_date, p.amount, p.method, p.reference, p.created_at
       FROM purchase_payments p
       JOIN purchase_documents d ON d.id = p.document_id
       WHERE d.supplier_id = $1
       ORDER BY p.payment_date ASC, p.created_at ASC`,
      [supplierId]
    );

    type RawEntry = {
      sortDate: string;
      sortTs: string;
      id: string;
      date: string;
      kind: 'documento' | 'pagamento';
      reference: string;
      description: string;
      debit: number;
      credit: number;
    };

    const entries: RawEntry[] = [];
    for (const d of docsRes.rows) {
      entries.push({
        sortDate: String(d.issue_date).slice(0, 10),
        sortTs: String(d.created_at),
        id: `pdoc-${d.id}`,
        date: String(d.issue_date).slice(0, 10),
        kind: 'documento',
        reference: d.supplier_doc_number ?? d.doc_type,
        description: `Compra (${d.doc_type})`,
        debit: round2(Number(d.net_payable)),
        credit: 0,
      });
    }
    for (const p of payRes.rows) {
      entries.push({
        sortDate: String(p.payment_date).slice(0, 10),
        sortTs: String(p.created_at),
        id: `ppay-${p.id}`,
        date: String(p.payment_date).slice(0, 10),
        kind: 'pagamento',
        reference: p.reference ?? 'Pagamento',
        description: `Pagamento (${POS_PAYMENT_METHOD_LABELS[p.method as PosPaymentMethod] ?? p.method})`,
        debit: 0,
        credit: round2(Number(p.amount)),
      });
    }

    entries.sort((a, b) => (a.sortDate !== b.sortDate ? a.sortDate.localeCompare(b.sortDate) : a.sortTs.localeCompare(b.sortTs)));

    let balance = 0;
    let totalDebit = 0;
    let totalCredit = 0;
    const lines = entries.map((e) => {
      totalDebit = round2(totalDebit + e.debit);
      totalCredit = round2(totalCredit + e.credit);
      balance = round2(balance + e.debit - e.credit);
      return {
        id: e.id,
        date: e.date,
        kind: e.kind,
        reference: e.reference,
        description: e.description,
        debit: e.debit,
        credit: e.credit,
        runningBalance: balance,
      };
    });

    return {
      supplier: supRes.rows[0],
      totalDebit,
      totalCredit,
      currentBalance: balance,
      lines,
    };
  });

  if (!data) return res.status(404).json({ error: 'Fornecedor não encontrado.' });
  return res.json(data);
});

export default router;
