import { Router } from 'express';
import multer from 'multer';
import ExcelJS from 'exceljs';
import {
  cashClosureSchema,
  chartAccountSchema,
  closeAccountingPeriodSchema,
  createJournalEntrySchema,
  disposeAssetSchema,
  exchangeRateSchema,
  fixedAssetSchema,
  treasuryAccountSchema,
  treasuryMovementSchema,
  updateChartAccountSchema,
  updateFixedAssetSchema,
  updateTreasuryAccountSchema,
  type AccountClass,
} from '../../shared/financeSchemas.ts';
import {
  calculateAssetDisposalGainLoss,
  calculateCashClosureVariance,
  calculateMonthlyDepreciation,
  computeFinancialStatements,
  validateDoubleEntry,
} from '../../shared/mozambiqueFinanceEngine.ts';
import {
  requirePermission,
  requireTenant,
  type AuthenticatedRequest,
} from '../auth.ts';
import { writeAuditLog } from '../audit.ts';
import { z } from 'zod';
import { ACCOUNTING_MAPPING_DEFINITIONS, ACCOUNTING_MAPPING_KEYS } from '../../shared/accountingMappings.ts';
import { postAutoJournalEntry } from '../erpAutomation.ts';
import { withTenantTransaction } from '../db.ts';

const router = Router();
const uploadSheet = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

function isUuid(v: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

// =========================================================================
// M11. TESOURARIA (Caixa, Bancos, Carteiras Moveis, Fecho, Reconciliacao, Cambios)
// =========================================================================

router.get('/treasury/overview', requireTenant, requirePermission('dinheiro', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const [accounts, movements, closures, rates, statementLines] = await Promise.all([
      client.query(`SELECT * FROM treasury_accounts ORDER BY account_type ASC, name ASC`),
      client.query(
        `SELECT m.*, a.name AS account_name, a.code AS account_code
         FROM treasury_movements m
         JOIN treasury_accounts a ON a.id = m.account_id
         ORDER BY m.movement_date DESC, m.created_at DESC
         LIMIT 100`
      ),
      client.query(
        `SELECT c.*, a.name AS account_name
         FROM cash_closures c
         JOIN treasury_accounts a ON a.id = c.account_id
         ORDER BY c.closure_date DESC, c.created_at DESC
         LIMIT 30`
      ),
      client.query(`SELECT * FROM exchange_rates ORDER BY effective_date DESC, currency ASC LIMIT 30`),
      client.query(
        `SELECT s.*, a.name AS account_name
         FROM bank_statement_lines s
         JOIN treasury_accounts a ON a.id = s.account_id
         ORDER BY s.line_date DESC, s.created_at DESC
         LIMIT 60`
      ),
    ]);

    // Previsao real baseada nos saldos actuais + documentos abertos (M8/M9)
    const [receivablesRes, payablesRes] = await Promise.all([
      client.query(
        `SELECT COALESCE(SUM(grand_total - amount_paid), 0)::numeric(16,2) AS total
         FROM sales_documents
         WHERE status = 'issued' AND doc_type IN ('factura','nota_debito') AND payment_status <> 'paid'`
      ).catch(() => ({ rows: [{ total: '0' }] })),
      client.query(
        `SELECT COALESCE(SUM(net_payable - amount_paid), 0)::numeric(16,2) AS total
         FROM purchase_documents
         WHERE status = 'approved'`
      ).catch(() => ({ rows: [{ total: '0' }] })),
    ]);

    const currentBalanceTotal = accounts.rows.reduce((s, a) => s + Number(a.current_balance), 0);
    const openReceivables = Number(receivablesRes.rows[0]?.total ?? 0);
    const openPayables = Number(payablesRes.rows[0]?.total ?? 0);

    return {
      accounts: accounts.rows,
      movements: movements.rows,
      closures: closures.rows,
      exchangeRates: rates.rows,
      statementLines: statementLines.rows,
      forecast: {
        currentBalance: Math.round(currentBalanceTotal * 100) / 100,
        openReceivables,
        openPayables,
        projectedBalance: Math.round((currentBalanceTotal + openReceivables - openPayables) * 100) / 100,
      },
      fxApiStatus: 'Actualização futura (API pública indisponível — registo manual)',
    };
  });
  return res.json(data);
});

router.post('/treasury/accounts', requireTenant, requirePermission('dinheiro', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = treasuryAccountSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const r = await client.query(
        `INSERT INTO treasury_accounts (company_id, code, name, account_type, currency, opening_balance, current_balance)
         VALUES ($1,$2,$3,$4,$5,$6,$6) RETURNING *`,
        [t.companyId, d.code.toUpperCase(), d.name, d.account_type, d.currency.toUpperCase(), d.opening_balance]
      );
      await writeAuditLog(client, {
        companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
        action: 'treasury_account.create', entityType: 'treasury_accounts', entityId: r.rows[0].id, after: r.rows[0],
        ipPrefix: req.ipPrefix, requestId: req.requestId,
      });
      return r.rows[0];
    });
    return res.status(201).json(created);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') return res.status(409).json({ error: 'Código de conta já existe.' });
    return res.status(500).json({ error: 'Erro ao criar conta de tesouraria.' });
  }
});

router.patch('/treasury/accounts/:id', requireTenant, requirePermission('dinheiro', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = String(req.params.id);
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = updateTreasuryAccountSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const cur = await client.query(`SELECT * FROM treasury_accounts WHERE id = $1 FOR UPDATE`, [id]);
      if (!cur.rowCount) return null;
      const old = cur.rows[0];
      const r = await client.query(
        `UPDATE treasury_accounts
         SET code = $2, name = $3, account_type = $4, is_active = $5
         WHERE id = $1 RETURNING *`,
        [
          id,
          d.code !== undefined ? d.code.toUpperCase() : old.code,
          d.name ?? old.name,
          d.account_type ?? old.account_type,
          d.is_active !== undefined ? d.is_active : old.is_active,
        ]
      );
      await writeAuditLog(client, {
        companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
        action: 'treasury_account.update', entityType: 'treasury_accounts', entityId: id,
        before: old, after: r.rows[0], ipPrefix: req.ipPrefix, requestId: req.requestId,
      });
      return r.rows[0];
    });
    if (!out) return res.status(404).json({ error: 'Conta de tesouraria não encontrada.' });
    return res.json(out);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') return res.status(409).json({ error: 'Código de conta já existe.' });
    return res.status(500).json({ error: 'Erro ao actualizar conta de tesouraria.' });
  }
});

router.post('/treasury/movements', requireTenant, requirePermission('dinheiro', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = treasuryMovementSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Movimento inválido.' });
  const t = req.tenant!;
  const d = parsed.data;
  if (d.movement_type === 'transferencia' && (!d.target_account_id || d.target_account_id === d.account_id)) {
    return res.status(400).json({ error: 'Seleccione uma conta de destino diferente da origem.' });
  }
  const amountMzn = Math.round(d.amount * d.fx_rate * 100) / 100;

  try {
    const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const accCheck = await client.query(`SELECT id, is_active FROM treasury_accounts WHERE id = $1 FOR UPDATE`, [d.account_id]);
      if (!accCheck.rowCount) return { status: 404, error: 'Conta de tesouraria não encontrada.' };
      if (!accCheck.rows[0].is_active) return { status: 400, error: 'A conta de tesouraria seleccionada está inactiva.' };

      if (d.movement_type === 'transferencia' && d.target_account_id) {
        const dstCheck = await client.query(`SELECT id, is_active FROM treasury_accounts WHERE id = $1 FOR UPDATE`, [d.target_account_id]);
        if (!dstCheck.rowCount) return { status: 404, error: 'Conta de destino não encontrada.' };
        if (!dstCheck.rows[0].is_active) return { status: 400, error: 'A conta de destino está inactiva.' };
      }

      const r = await client.query(
        `INSERT INTO treasury_movements (
          company_id, account_id, target_account_id, movement_type, movement_date,
          amount, currency, fx_rate, amount_mzn, description, reference, created_by_membership_id
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) RETURNING *`,
        [
          t.companyId, d.account_id, d.target_account_id || null, d.movement_type, d.movement_date,
          d.amount, d.currency.toUpperCase(), d.fx_rate, amountMzn, d.description, d.reference ?? null, t.membershipId,
        ]
      );

      if (d.movement_type === 'entrada') {
        await client.query(`UPDATE treasury_accounts SET current_balance = current_balance + $2 WHERE id = $1`, [d.account_id, amountMzn]);
      } else if (d.movement_type === 'saida') {
        await client.query(`UPDATE treasury_accounts SET current_balance = current_balance - $2 WHERE id = $1`, [d.account_id, amountMzn]);
      } else if (d.target_account_id) {
        await client.query(`UPDATE treasury_accounts SET current_balance = current_balance - $2 WHERE id = $1`, [d.account_id, amountMzn]);
        await client.query(`UPDATE treasury_accounts SET current_balance = current_balance + $2 WHERE id = $1`, [d.target_account_id, amountMzn]);
      }

      await writeAuditLog(client, {
        companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
        action: 'treasury_movement.create', entityType: 'treasury_movements', entityId: r.rows[0].id,
        after: r.rows[0], ipPrefix: req.ipPrefix, requestId: req.requestId,
      });
      return { status: 201, movement: r.rows[0] };
    });
    if (out.status !== 201) return res.status(out.status).json({ error: out.error });
    return res.status(201).json(out.movement);
  } catch (err: unknown) {
    const code = (err as { code?: string }).code;
    if (code === '23503') return res.status(400).json({ error: 'Conta de tesouraria inválida.' });
    return res.status(500).json({ error: 'Erro ao registar movimento de tesouraria.' });
  }
});

router.post('/treasury/cash-closures', requireTenant, requirePermission('dinheiro', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const parsed = cashClosureSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const accRes = await client.query(`SELECT current_balance FROM treasury_accounts WHERE id = $1`, [d.account_id]);
    if (!accRes.rowCount) return { status: 404, error: 'Conta não encontrada.' };
    const expected = Number(accRes.rows[0].current_balance);
    const variance = calculateCashClosureVariance(expected, d.counted_balance);
    const r = await client.query(
      `INSERT INTO cash_closures (company_id, account_id, closure_date, expected_balance, counted_balance, variance, notes, closed_by_membership_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
      [t.companyId, d.account_id, d.closure_date, expected, d.counted_balance, variance, d.notes ?? null, t.membershipId]
    );
    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'cash_closure.create', entityType: 'cash_closures', entityId: r.rows[0].id, after: r.rows[0],
      ipPrefix: req.ipPrefix, requestId: req.requestId,
    });
    return { status: 201, closure: r.rows[0] };
  });
  if (out.status !== 201) return res.status(out.status).json({ error: out.error });
  return res.status(201).json(out.closure);
});

router.post('/treasury/exchange-rates', requireTenant, requirePermission('dinheiro', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = exchangeRateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;

  const saved = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(
      `INSERT INTO exchange_rates (company_id, currency, rate_to_mzn, effective_date, source_note)
       VALUES ($1,$2,$3,$4,$5)
       ON CONFLICT (company_id, currency, effective_date)
       DO UPDATE SET rate_to_mzn = EXCLUDED.rate_to_mzn, source_note = EXCLUDED.source_note
       RETURNING *`,
      [t.companyId, d.currency.toUpperCase(), d.rate_to_mzn, d.effective_date, d.source_note]
    );
    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'exchange_rate.upsert', entityType: 'exchange_rates', entityId: r.rows[0].id,
      after: r.rows[0], ipPrefix: req.ipPrefix, requestId: req.requestId,
    });
    return r.rows[0];
  });
  return res.status(201).json(saved);
});

router.post('/treasury/statements/import', requireTenant, requirePermission('dinheiro', 'can_create'), uploadSheet.single('file'), async (req: AuthenticatedRequest, res) => {
  const accountId = String(req.body?.account_id ?? '');
  const file = req.file;
  if (!isUuid(accountId) || !file) return res.status(400).json({ error: 'Seleccione a conta e envie um ficheiro Excel/CSV.' });
  const t = req.tenant!;

  try {
    const wb = new ExcelJS.Workbook();
    if (file.originalname.toLowerCase().endsWith('.csv')) {
      const ws = wb.addWorksheet('Extracto');
      for (const line of file.buffer.toString('utf8').split(/\r?\n/).filter((l) => l.trim())) {
        ws.addRow(line.split(/[,;]/).map((c) => c.trim().replace(/^"|"$/g, '')));
      }
    } else {
      await wb.xlsx.load(file.buffer as unknown as ArrayBuffer);
    }
    const ws = wb.worksheets[0];
    if (!ws) return res.status(400).json({ error: 'Ficheiro sem folhas.' });

    const linesToInsert: Array<{ date: string; description: string; amount: number; reference: string | null }> = [];
    ws.eachRow((row, n) => {
      if (n === 1) return;
      const date = String(row.getCell(1).value ?? '').trim().slice(0, 10);
      const description = String(row.getCell(2).value ?? '').trim();
      const amount = Number(String(row.getCell(3).value ?? '0').replace(',', '.'));
      const ref = String(row.getCell(4).value ?? '').trim() || null;
      if (/^\d{4}-\d{2}-\d{2}$/.test(date) && description && Number.isFinite(amount) && amount !== 0) {
        linesToInsert.push({ date, description, amount, reference: ref });
      }
    });

    const imported = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const accCheck = await client.query(`SELECT id FROM treasury_accounts WHERE id = $1`, [accountId]);
      if (!accCheck.rowCount) return null;
      let count = 0;
      for (const l of linesToInsert) {
        await client.query(
          `INSERT INTO bank_statement_lines (company_id, account_id, line_date, description, amount, reference)
           VALUES ($1,$2,$3,$4,$5,$6)`,
          [t.companyId, accountId, l.date, l.description, l.amount, l.reference]
        );
        count++;
      }
      await writeAuditLog(client, {
        companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
        action: 'bank_statement.import', entityType: 'bank_statement_lines',
        after: { account_id: accountId, importedCount: count }, ipPrefix: req.ipPrefix, requestId: req.requestId,
      });
      return { importedCount: count };
    });
    if (!imported) return res.status(404).json({ error: 'Conta bancária não encontrada.' });
    return res.status(201).json(imported);
  } catch {
    return res.status(400).json({ error: 'Não foi possível importar o extracto. Use colunas: Data (AAAA-MM-DD); Descrição; Valor; Referência.' });
  }
});

router.post('/treasury/statements/:lineId/reconcile', requireTenant, requirePermission('dinheiro', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const lineId = req.params.lineId;
  const movementId = String(req.body?.movement_id ?? '');
  if (!isUuid(lineId) || !isUuid(movementId)) return res.status(400).json({ error: 'Identificadores inválidos.' });
  const t = req.tenant!;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const mov = await client.query(`SELECT id FROM treasury_movements WHERE id = $1`, [movementId]);
    if (!mov.rowCount) return { status: 404, error: 'Movimento não encontrado.' };
    const l = await client.query(
      `UPDATE bank_statement_lines SET matched_movement_id = $2, reconciled_at = now() WHERE id = $1 RETURNING id`,
      [lineId, movementId]
    );
    if (!l.rowCount) return { status: 404, error: 'Linha de extracto não encontrada.' };
    await client.query(`UPDATE treasury_movements SET reconciled = true WHERE id = $1`, [movementId]);
    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'bank_statement.reconcile', entityType: 'bank_statement_lines', entityId: lineId,
      after: { matched_movement_id: movementId }, ipPrefix: req.ipPrefix, requestId: req.requestId,
    });
    return { status: 200 };
  });
  if (out.status !== 200) return res.status(out.status).json({ error: out.error });
  return res.json({ ok: true });
});

// =========================================================================
// M12. CONTABILIDADE (PGC-NIRF/PE importado, Partidas Dobradas, Estorno, Fecho, Activos)
// =========================================================================

router.get('/accounting/overview', requireTenant, requirePermission('contabilidade', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const [accounts, entries, closures, assets, trialRes, mappingsRes, costCentersRes] = await Promise.all([
      client.query(`SELECT * FROM chart_of_accounts ORDER BY code ASC`),
      client.query(`SELECT * FROM journal_entries ORDER BY entry_date DESC, entry_number DESC LIMIT 50`),
      client.query(`SELECT * FROM accounting_period_closures ORDER BY period_month DESC`),
      client.query(`SELECT * FROM fixed_assets ORDER BY code ASC`),
      client.query(
        `SELECT a.id, a.code, a.name, a.account_class,
                COALESCE(SUM(l.debit), 0)::numeric(16,2) AS total_debit,
                COALESCE(SUM(l.credit), 0)::numeric(16,2) AS total_credit
         FROM chart_of_accounts a
         LEFT JOIN journal_entry_lines l ON l.account_id = a.id
         GROUP BY a.id, a.code, a.name, a.account_class
         HAVING COALESCE(SUM(l.debit), 0) <> 0 OR COALESCE(SUM(l.credit), 0) <> 0
         ORDER BY a.code ASC`
      ),
      client.query(
        `SELECT m.mapping_key, m.account_id, a.code AS account_code, a.name AS account_name
         FROM accounting_mappings m
         JOIN chart_of_accounts a ON a.id = m.account_id`
      ),
      client.query(`SELECT id, code, name FROM cost_centers ORDER BY code ASC`),
    ]);

    const trialBalance = trialRes.rows.map((r) => ({
      id: r.id,
      code: r.code,
      name: r.name,
      accountClass: r.account_class as AccountClass,
      totalDebit: Number(r.total_debit),
      totalCredit: Number(r.total_credit),
    }));

    return {
      chartOfAccounts: accounts.rows,
      entries: entries.rows,
      closures: closures.rows,
      assets: assets.rows,
      mappings: mappingsRes.rows,
      costCenters: costCentersRes.rows,
      trialBalance,
      statements: computeFinancialStatements(trialBalance),
    };
  });
  return res.json(data);
});

router.get('/accounting/mappings', requireTenant, requirePermission('contabilidade', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    return (
      await client.query(
        `SELECT m.mapping_key, m.account_id, a.code AS account_code, a.name AS account_name
         FROM accounting_mappings m
         JOIN chart_of_accounts a ON a.id = m.account_id`
      )
    ).rows;
  });
  return res.json({ definitions: ACCOUNTING_MAPPING_DEFINITIONS, mappings: rows });
});

router.put('/accounting/mappings', requireTenant, requirePermission('contabilidade', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const mappingSchema = z.object({
    mappings: z.array(
      z.object({
        mapping_key: z.string().refine((k) => (ACCOUNTING_MAPPING_KEYS as string[]).includes(k), 'Chave de mapeamento inválida.'),
        account_id: z.string().uuid().nullable(),
      })
    ),
  });
  const parsed = mappingSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Mapeamento inválido.' });
  const t = req.tenant!;

  const saved = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    for (const item of parsed.data.mappings) {
      if (!item.account_id) {
        await client.query(`DELETE FROM accounting_mappings WHERE mapping_key = $1`, [item.mapping_key]);
      } else {
        const chk = await client.query(`SELECT id FROM chart_of_accounts WHERE id = $1 LIMIT 1`, [item.account_id]);
        if (!chk.rowCount) continue;
        await client.query(
          `INSERT INTO accounting_mappings (company_id, mapping_key, account_id)
           VALUES ($1,$2,$3)
           ON CONFLICT (company_id, mapping_key)
           DO UPDATE SET account_id = EXCLUDED.account_id, updated_at = now()`,
          [t.companyId, item.mapping_key, item.account_id]
        );
      }
    }
    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'accounting_mappings.update', entityType: 'accounting_mappings',
      after: { updatedCount: parsed.data.mappings.length },
      ipPrefix: req.ipPrefix, requestId: req.requestId,
    });
    return (
      await client.query(
        `SELECT m.mapping_key, m.account_id, a.code AS account_code, a.name AS account_name
         FROM accounting_mappings m
         JOIN chart_of_accounts a ON a.id = m.account_id`
      )
    ).rows;
  });
  return res.json({ mappings: saved });
});

router.post('/accounting/accounts', requireTenant, requirePermission('contabilidade', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = chartAccountSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Conta inválida.' });
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const r = await client.query(
        `INSERT INTO chart_of_accounts (company_id, code, name, account_class, parent_code, is_postable, standard)
         VALUES ($1,$2,$3,$4,$5,$6,$7) RETURNING *`,
        [t.companyId, d.code, d.name, d.account_class, d.parent_code || null, d.is_postable, d.standard]
      );
      await writeAuditLog(client, {
        companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
        action: 'chart_account.create', entityType: 'chart_of_accounts', entityId: r.rows[0].id,
        after: r.rows[0], ipPrefix: req.ipPrefix, requestId: req.requestId,
      });
      return r.rows[0];
    });
    return res.status(201).json(created);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') return res.status(409).json({ error: 'Código de conta já existe.' });
    return res.status(500).json({ error: 'Erro ao criar conta.' });
  }
});

router.patch('/accounting/accounts/:id', requireTenant, requirePermission('contabilidade', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = String(req.params.id);
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = updateChartAccountSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const updated = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const cur = await client.query(`SELECT * FROM chart_of_accounts WHERE id = $1 FOR UPDATE`, [id]);
      if (!cur.rowCount) return null;
      const old = cur.rows[0];
      const r = await client.query(
        `UPDATE chart_of_accounts
         SET name = $2, account_class = $3, parent_code = $4, is_postable = $5, is_active = $6
         WHERE id = $1 RETURNING *`,
        [
          id,
          d.name ?? old.name,
          d.account_class ?? old.account_class,
          d.parent_code !== undefined ? (d.parent_code || null) : old.parent_code,
          d.is_postable !== undefined ? d.is_postable : old.is_postable,
          d.is_active !== undefined ? d.is_active : old.is_active,
        ]
      );
      await writeAuditLog(client, {
        companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
        action: 'chart_account.update', entityType: 'chart_of_accounts', entityId: id,
        before: old, after: r.rows[0], ipPrefix: req.ipPrefix, requestId: req.requestId,
      });
      return r.rows[0];
    });
    if (!updated) return res.status(404).json({ error: 'Conta não encontrada.' });
    return res.json(updated);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') return res.status(409).json({ error: 'Código de conta já existe.' });
    return res.status(500).json({ error: 'Erro ao actualizar conta.' });
  }
});

// Importacao do ficheiro oficial PGC-NIRF / PGC-PE (Excel ou CSV)
router.post('/accounting/accounts/import', requireTenant, requirePermission('contabilidade', 'can_create'), uploadSheet.single('file'), async (req: AuthenticatedRequest, res) => {
  const file = req.file;
  const standard = req.body?.standard === 'pgc_nirf' ? 'pgc_nirf' : 'pgc_pe';
  if (!file) return res.status(400).json({ error: 'Envie o ficheiro oficial PGC-NIRF/PGC-PE em Excel (.xlsx) ou CSV.' });
  const t = req.tenant!;

  const allowedClasses = new Set<string>(['ativo', 'passivo', 'capital_proprio', 'rendimento', 'gasto']);
  try {
    const wb = new ExcelJS.Workbook();
    if (file.originalname.toLowerCase().endsWith('.csv')) {
      const ws = wb.addWorksheet('PGC');
      for (const line of file.buffer.toString('utf8').split(/\r?\n/).filter((l) => l.trim())) {
        ws.addRow(line.split(/[,;]/).map((c) => c.trim().replace(/^"|"$/g, '')));
      }
    } else {
      await wb.xlsx.load(file.buffer as unknown as ArrayBuffer);
    }
    const ws = wb.worksheets[0];
    if (!ws) return res.status(400).json({ error: 'Ficheiro sem folhas.' });

    const rowsToImport: Array<{ code: string; name: string; accountClass: string; postable: boolean }> = [];
    ws.eachRow((row, n) => {
      if (n === 1) return;
      const code = String(row.getCell(1).value ?? '').trim();
      const name = String(row.getCell(2).value ?? '').trim();
      const clsRaw = String(row.getCell(3).value ?? 'ativo').trim().toLowerCase();
      const cls = allowedClasses.has(clsRaw) ? clsRaw : 'ativo';
      const postRaw = String(row.getCell(4).value ?? 'sim').trim().toLowerCase();
      if (code && name) {
        rowsToImport.push({ code, name, accountClass: cls, postable: postRaw !== 'nao' && postRaw !== 'não' && postRaw !== 'false' });
      }
    });

    const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      let count = 0;
      for (const r of rowsToImport) {
        const ins = await client.query(
          `INSERT INTO chart_of_accounts (company_id, code, name, account_class, is_postable, standard)
           VALUES ($1,$2,$3,$4,$5,$6)
           ON CONFLICT (company_id, code) DO NOTHING
           RETURNING id`,
          [t.companyId, r.code, r.name, r.accountClass, r.postable, standard]
        );
        if (ins.rowCount) count++;
      }
      await writeAuditLog(client, {
        companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
        action: 'pgc_chart.import', entityType: 'chart_of_accounts',
        after: { standard, importedCount: count }, ipPrefix: req.ipPrefix, requestId: req.requestId,
      });
      return { importedCount: count };
    });

    return res.status(201).json(out);
  } catch {
    return res.status(400).json({ error: 'Erro ao ler ficheiro PGC. Colunas esperadas: Código; Designação; Tipo de conta (ativo/passivo/capital próprio/rendimento/gasto); Movimento (sim/não).' });
  }
});

router.post('/accounting/entries', requireTenant, requirePermission('contabilidade', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = createJournalEntrySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Lançamento inválido.' });
  const t = req.tenant!;
  const d = parsed.data;

  const balance = validateDoubleEntry(d.lines.map((l) => ({ debit: l.debit, credit: l.credit })));
  if (!balance.balanced) {
    return res.status(400).json({
      error: `Lançamento desequilibrado: Débito (${balance.totalDebit.toFixed(2)}) ≠ Crédito (${balance.totalCredit.toFixed(2)}).`,
    });
  }

  try {
    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const numRes = await client.query(`SELECT COALESCE(MAX(entry_number), 0)::int + 1 AS next_num FROM journal_entries`);
      const nextNum = Number(numRes.rows[0].next_num);
      const periodMonth = d.entry_date.slice(0, 7);

      const eRes = await client.query(
        `INSERT INTO journal_entries (
          company_id, entry_number, journal_code, entry_date, period_month,
          description, reference, status, total_debit, total_credit, created_by_membership_id
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,'posted',$8,$9,$10) RETURNING *`,
        [t.companyId, nextNum, d.journal_code.toUpperCase(), d.entry_date, periodMonth, d.description, d.reference ?? null, balance.totalDebit, balance.totalCredit, t.membershipId]
      );
      const entry = eRes.rows[0];

      for (let i = 0; i < d.lines.length; i++) {
        const l = d.lines[i];
        await client.query(
          `INSERT INTO journal_entry_lines (company_id, entry_id, account_id, cost_center_id, description, debit, credit, sort_order)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [t.companyId, entry.id, l.account_id, l.cost_center_id || null, l.description ?? d.description, l.debit, l.credit, i]
        );
      }

      await writeAuditLog(client, {
        companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
        action: 'journal_entry.post', entityType: 'journal_entries', entityId: entry.id,
        after: { entry_number: entry.entry_number, total_debit: entry.total_debit },
        ipPrefix: req.ipPrefix, requestId: req.requestId,
      });
      return entry;
    });
    return res.status(201).json(created);
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao gravar lançamento.' });
  }
});

router.post('/accounting/entries/:id/reverse', requireTenant, requirePermission('contabilidade', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;

  try {
    const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const origRes = await client.query(`SELECT * FROM journal_entries WHERE id = $1 FOR UPDATE`, [id]);
      const orig = origRes.rows[0];
      if (!orig) return { status: 404, error: 'Lançamento não encontrado.' };
      if (orig.status === 'reversed') return { status: 400, error: 'Este lançamento já foi estornado.' };

      const linesRes = await client.query(`SELECT * FROM journal_entry_lines WHERE entry_id = $1`, [id]);
      const numRes = await client.query(`SELECT COALESCE(MAX(entry_number), 0)::int + 1 AS next_num FROM journal_entries`);
      const nextNum = Number(numRes.rows[0].next_num);
      const todayIso = new Date().toISOString().slice(0, 10);

      const revRes = await client.query(
        `INSERT INTO journal_entries (
          company_id, entry_number, journal_code, entry_date, period_month,
          description, reference, status, reversal_of_entry_id, total_debit, total_credit, created_by_membership_id
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,'posted',$8,$9,$10,$11) RETURNING *`,
        [
          t.companyId, nextNum, orig.journal_code, todayIso, todayIso.slice(0, 7),
          `Estorno do lançamento #${orig.entry_number} — ${orig.description}`, orig.reference, orig.id,
          orig.total_credit, orig.total_debit, t.membershipId,
        ]
      );
      const rev = revRes.rows[0];

      for (const l of linesRes.rows) {
        await client.query(
          `INSERT INTO journal_entry_lines (company_id, entry_id, account_id, cost_center_id, description, debit, credit, sort_order)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
          [t.companyId, rev.id, l.account_id, l.cost_center_id ?? null, `Estorno: ${l.description ?? ''}`, l.credit, l.debit, l.sort_order]
        );
      }

      await client.query(`UPDATE journal_entries SET status = 'reversed' WHERE id = $1`, [id]);
      await writeAuditLog(client, {
        companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
        action: 'journal_entry.reverse', entityType: 'journal_entries', entityId: rev.id,
        after: { reversed_entry_id: id, reversal_entry_number: rev.entry_number },
        ipPrefix: req.ipPrefix, requestId: req.requestId,
      });
      return { status: 201, entry: rev };
    });
    if (out.status !== 201) return res.status(out.status).json({ error: out.error });
    return res.status(201).json(out.entry);
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao estornar lançamento.' });
  }
});

router.post('/accounting/periods/close', requireTenant, requirePermission('contabilidade', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const parsed = closeAccountingPeriodSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Período inválido.' });
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const r = await client.query(
        `INSERT INTO accounting_period_closures (company_id, period_month, is_annual_close, status, notes, closed_by_membership_id)
         VALUES ($1,$2,$3,'closed',$4,$5) RETURNING *`,
        [t.companyId, d.period_month, d.is_annual_close, d.notes ?? null, t.membershipId]
      );
      await writeAuditLog(client, {
        companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
        action: 'accounting_period.close', entityType: 'accounting_period_closures', entityId: r.rows[0].id,
        after: r.rows[0], ipPrefix: req.ipPrefix, requestId: req.requestId,
      });
      return r.rows[0];
    });
    return res.status(201).json(created);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') return res.status(409).json({ error: `O período ${d.period_month} já está fechado.` });
    return res.status(500).json({ error: 'Erro ao fechar período contabilístico.' });
  }
});

// Activos fixos
router.post('/accounting/assets', requireTenant, requirePermission('contabilidade', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = fixedAssetSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;
  if (d.residual_value > d.acquisition_cost) {
    return res.status(400).json({ error: 'O valor residual não pode exceder o custo de aquisição.' });
  }
  try {
    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const r = await client.query(
        `INSERT INTO fixed_assets (company_id, code, name, category, acquisition_date, acquisition_cost, residual_value, useful_life_months)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [t.companyId, d.code.toUpperCase(), d.name, d.category, d.acquisition_date, d.acquisition_cost, d.residual_value, d.useful_life_months]
      );
      await writeAuditLog(client, {
        companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
        action: 'fixed_asset.create', entityType: 'fixed_assets', entityId: r.rows[0].id,
        after: r.rows[0], ipPrefix: req.ipPrefix, requestId: req.requestId,
      });
      return r.rows[0];
    });
    return res.status(201).json(created);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') return res.status(409).json({ error: 'Código de activo já existe.' });
    return res.status(500).json({ error: 'Erro ao registar activo.' });
  }
});

router.patch('/accounting/assets/:id', requireTenant, requirePermission('contabilidade', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = String(req.params.id);
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = updateFixedAssetSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const cur = await client.query(`SELECT * FROM fixed_assets WHERE id = $1 FOR UPDATE`, [id]);
    if (!cur.rowCount) return { status: 404, error: 'Activo não encontrado.' };
    const old = cur.rows[0];
    if (old.status !== 'active') return { status: 409, error: 'Não é possível editar um activo já vendido ou abatido.' };
    const nextResidual = d.residual_value !== undefined ? d.residual_value : Number(old.residual_value);
    if (nextResidual > Number(old.acquisition_cost)) {
      return { status: 400, error: 'O valor residual não pode exceder o custo de aquisição.' };
    }
    const r = await client.query(
      `UPDATE fixed_assets
       SET name = $2, category = $3, residual_value = $4, useful_life_months = $5, notes = $6
       WHERE id = $1 RETURNING *`,
      [
        id,
        d.name ?? old.name,
        d.category ?? old.category,
        nextResidual,
        d.useful_life_months ?? old.useful_life_months,
        d.notes !== undefined ? d.notes : old.notes,
      ]
    );
    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'fixed_asset.update', entityType: 'fixed_assets', entityId: id,
      before: old, after: r.rows[0], ipPrefix: req.ipPrefix, requestId: req.requestId,
    });
    return { status: 200, asset: r.rows[0] };
  });
  if (out.status !== 200) return res.status(out.status).json({ error: out.error });
  return res.json(out.asset);
});

router.post('/accounting/assets/depreciate-all', requireTenant, requirePermission('contabilidade', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const todayIso = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Maputo' });

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const assetsRes = await client.query(`SELECT * FROM fixed_assets WHERE status = 'active' FOR UPDATE`);
    let count = 0;
    let totalAmount = 0;

    for (const a of assetsRes.rows) {
      const maxDep = Math.max(0, Number(a.acquisition_cost) - Number(a.residual_value));
      const curAcc = Number(a.accumulated_depreciation);
      if (curAcc >= maxDep - 0.01) continue;
      const monthly = calculateMonthlyDepreciation(Number(a.acquisition_cost), Number(a.residual_value), Number(a.useful_life_months));
      const actualDelta = Math.min(maxDep - curAcc, monthly);
      if (actualDelta <= 0) continue;

      const newAcc = Math.round((curAcc + actualDelta) * 100) / 100;
      await client.query(`UPDATE fixed_assets SET accumulated_depreciation = $2 WHERE id = $1`, [a.id, newAcc]);

      await postAutoJournalEntry(client, {
        companyId: t.companyId,
        membershipId: t.membershipId,
        journalCode: 'AMORTIZACOES',
        entryDate: todayIso,
        description: `Amortização mensal — ${a.code} ${a.name}`,
        reference: `AMORT-${todayIso.slice(0, 7)}`,
        sourceEntity: 'fixed_assets',
        sourceId: a.id,
        lines: [
          { mappingKey: 'amortizacoes_gasto', debit: actualDelta },
          { mappingKey: 'amortizacoes_acumuladas', credit: actualDelta },
        ],
      });

      count++;
      totalAmount = Math.round((totalAmount + actualDelta) * 100) / 100;
    }

    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'fixed_assets.depreciate_all', entityType: 'fixed_assets',
      after: { count, totalAmount, period: todayIso.slice(0, 7) },
      ipPrefix: req.ipPrefix, requestId: req.requestId,
    });

    return { count, totalAmount };
  });
  return res.json(out);
});

router.post('/accounting/assets/:id/depreciate', requireTenant, requirePermission('contabilidade', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const aRes = await client.query(`SELECT * FROM fixed_assets WHERE id = $1 FOR UPDATE`, [id]);
    const a = aRes.rows[0];
    if (!a || a.status !== 'active') return { status: 400, error: 'Activo não encontrado ou inactivo.' };

    const monthly = calculateMonthlyDepreciation(Number(a.acquisition_cost), Number(a.residual_value), Number(a.useful_life_months));
    const maxDep = Math.max(0, Number(a.acquisition_cost) - Number(a.residual_value));
    const actualDelta = Math.max(0, Math.min(maxDep - Number(a.accumulated_depreciation), monthly));
    const newAcc = Math.round((Number(a.accumulated_depreciation) + actualDelta) * 100) / 100;

    const upd = await client.query(`UPDATE fixed_assets SET accumulated_depreciation = $2 WHERE id = $1 RETURNING *`, [id, newAcc]);
    const todayIso = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Maputo' });
    let autoJournal = null;
    if (actualDelta > 0) {
      autoJournal = await postAutoJournalEntry(client, {
        companyId: t.companyId,
        membershipId: t.membershipId,
        journalCode: 'AMORTIZACOES',
        entryDate: todayIso,
        description: `Amortização mensal — ${a.code} ${a.name}`,
        reference: `AMORT-${todayIso.slice(0, 7)}`,
        sourceEntity: 'fixed_assets',
        sourceId: id,
        lines: [
          { mappingKey: 'amortizacoes_gasto', debit: actualDelta },
          { mappingKey: 'amortizacoes_acumuladas', credit: actualDelta },
        ],
      });
    }
    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'fixed_asset.depreciate', entityType: 'fixed_assets', entityId: id,
      after: { monthlyAmount: actualDelta, accumulated_depreciation: newAcc },
      ipPrefix: req.ipPrefix, requestId: req.requestId,
    });
    return { status: 200, asset: upd.rows[0], monthlyAmount: actualDelta, autoJournal };
  });
  if (out.status !== 200) return res.status(out.status).json({ error: out.error });
  return res.json(out);
});

router.post('/accounting/assets/:id/dispose', requireTenant, requirePermission('contabilidade', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = disposeAssetSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const aRes = await client.query(`SELECT * FROM fixed_assets WHERE id = $1 FOR UPDATE`, [id]);
    const a = aRes.rows[0];
    if (!a || a.status !== 'active') return { status: 400, error: 'Activo não encontrado ou já baixado.' };

    const calc = calculateAssetDisposalGainLoss(Number(a.acquisition_cost), Number(a.accumulated_depreciation), d.disposal_type === 'venda' ? d.sale_proceeds : 0);
    const upd = await client.query(
      `UPDATE fixed_assets
       SET status = $2, disposal_date = $3, sale_proceeds = $4, disposal_gain_loss = $5, notes = $6
       WHERE id = $1 RETURNING *`,
      [id, d.disposal_type === 'venda' ? 'sold' : 'disposed', d.disposal_date, d.sale_proceeds, calc.gainOrLoss, d.notes ?? null]
    );
    await writeAuditLog(client, {
      companyId: t.companyId, actorMembershipId: t.membershipId, actorEmail: t.email,
      action: 'fixed_asset.dispose', entityType: 'fixed_assets', entityId: id,
      before: { status: a.status },
      after: { status: upd.rows[0].status, disposal_type: d.disposal_type, sale_proceeds: d.sale_proceeds, gainOrLoss: calc.gainOrLoss },
      ipPrefix: req.ipPrefix, requestId: req.requestId,
    });
    return { status: 200, asset: upd.rows[0], ...calc };
  });
  if (out.status !== 200) return res.status(out.status).json({ error: out.error });
  return res.json(out);
});

export default router;
