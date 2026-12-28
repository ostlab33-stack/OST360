import { Router } from 'express';
import {
  createPayrollRunSchema,
  payrollAdjustmentSchema,
  payrollItemSchema,
} from '../../shared/payrollSchemas.ts';
import { calculateEmployeeMonthlyPayroll } from '../../shared/mozambiquePayrollEngine.ts';
import {
  evaluateSegregationOfDuties,
  requirePermission,
  requireTenant,
  type AuthenticatedRequest,
} from '../auth.ts';
import { writeAuditLog } from '../audit.ts';
import { decryptSensitive } from '../crypto.ts';
import { postAutoJournalEntry, recordAutoTreasuryMovement } from '../erpAutomation.ts';
import { withTenantTransaction } from '../db.ts';
import type { LegalIrpsBracket } from '../../shared/types.ts';

const router = Router();

function isUuid(v: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

/**
 * Neutraliza formula injection em ficheiros CSV abertos em Excel/Calc.
 */
function csvCell(value: unknown): string {
  const raw = String(value ?? '');
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

function getPreviousPeriodMonth(periodMonth: string): string {
  const [yStr, mStr] = periodMonth.split('-');
  const y = Number(yStr);
  const m = Number(mStr);
  if (m === 1) return `${y - 1}-12`;
  return `${y}-${String(m - 1).padStart(2, '0')}`;
}

function getMonthEndIso(periodMonth: string): string {
  const [yStr, mStr] = periodMonth.split('-');
  const d = new Date(Date.UTC(Number(yStr), Number(mStr), 0));
  return d.toISOString().slice(0, 10);
}

function ensureNonEmployeeManager(req: AuthenticatedRequest, res: import('express').Response): boolean {
  if (req.tenant?.role === 'colaborador') {
    res.status(403).json({ error: 'Acesso restrito. Utilize o Portal do Colaborador para ver os seus recibos.' });
    return false;
  }
  return true;
}

// =========================================================================
// RUBRICAS SALARIAIS (payroll_items)
// =========================================================================

router.get('/payroll/items', requireTenant, requirePermission('salarios', 'can_view'), async (req: AuthenticatedRequest, res) => {
  if (!ensureNonEmployeeManager(req, res)) return;
  const t = req.tenant!;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    return (await client.query(`SELECT * FROM payroll_items ORDER BY kind ASC, code ASC`)).rows;
  });
  return res.json(rows);
});

router.post('/payroll/items', requireTenant, requirePermission('salarios', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = payrollItemSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Rubrica inválida.' });
  }
  const t = req.tenant!;
  const d = parsed.data;

  try {
    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const r = await client.query(
        `INSERT INTO payroll_items (
          company_id, code, name, item_type, kind,
          subject_to_irps, subject_to_inss, is_regular, is_active
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
        RETURNING *`,
        [
          t.companyId,
          d.code.toUpperCase(),
          d.name,
          d.item_type,
          d.kind,
          d.subject_to_irps,
          d.subject_to_inss,
          d.is_regular,
          d.is_active,
        ]
      );
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'payroll_item.create',
        entityType: 'payroll_items',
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
      return res.status(409).json({ error: 'Já existe uma rubrica com este código.' });
    }
    return res.status(500).json({ error: 'Erro ao criar rubrica salarial.' });
  }
});

router.post('/payroll/items/seed-defaults', requireTenant, requirePermission('salarios', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const defaults = [
    { code: 'SUB_ALIM', name: 'Subsídio de alimentação', item_type: 'subsidio', kind: 'earning', subject_to_irps: true, subject_to_inss: false, is_regular: true },
    { code: 'SUB_TRANSP', name: 'Subsídio de transporte', item_type: 'subsidio', kind: 'earning', subject_to_irps: true, subject_to_inss: false, is_regular: true },
    { code: 'BONUS', name: 'Bónus / prémio de produtividade', item_type: 'bonus', kind: 'earning', subject_to_irps: true, subject_to_inss: true, is_regular: false },
    { code: 'COMISSAO', name: 'Comissão de vendas', item_type: 'comissao', kind: 'earning', subject_to_irps: true, subject_to_inss: true, is_regular: false },
    { code: 'ADIANT', name: 'Adiantamento salarial', item_type: 'adiantamento', kind: 'deduction', subject_to_irps: false, subject_to_inss: false, is_regular: false },
    { code: 'EMPREST', name: 'Desconto de empréstimo', item_type: 'emprestimo', kind: 'deduction', subject_to_irps: false, subject_to_inss: false, is_regular: true },
    { code: 'OUT_DESC', name: 'Outro desconto autorizado', item_type: 'desconto', kind: 'deduction', subject_to_irps: false, subject_to_inss: false, is_regular: false },
  ] as const;

  const inserted = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    let count = 0;
    for (const item of defaults) {
      const r = await client.query(
        `INSERT INTO payroll_items (
          company_id, code, name, item_type, kind, subject_to_irps, subject_to_inss, is_regular, is_active
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,true)
        ON CONFLICT (company_id, code) DO NOTHING
        RETURNING id`,
        [
          t.companyId,
          item.code,
          item.name,
          item.item_type,
          item.kind,
          item.subject_to_irps,
          item.subject_to_inss,
          item.is_regular,
        ]
      );
      if (r.rowCount) count += 1;
    }
    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: 'payroll_item.seed_defaults',
      entityType: 'payroll_items',
      after: { createdCount: count },
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });
    return { createdCount: count };
  });

  return res.status(201).json(inserted);
});

// =========================================================================
// FOLHAS DE SALARIO (payroll_runs)
// =========================================================================

router.get('/payroll/runs', requireTenant, requirePermission('salarios', 'can_view'), async (req: AuthenticatedRequest, res) => {
  if (!ensureNonEmployeeManager(req, res)) return;
  const t = req.tenant!;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    return (
      await client.query(
        `SELECT * FROM payroll_runs ORDER BY period_month DESC, created_at DESC`
      )
    ).rows;
  });
  return res.json(rows);
});

router.post('/payroll/runs', requireTenant, requirePermission('salarios', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = createPayrollRunSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  }
  const t = req.tenant!;
  const d = parsed.data;

  if (d.run_type === 'rectification' && !d.rectifies_run_id) {
    return res.status(400).json({ error: 'Para criar uma folha de rectificação, indique a folha fechada original.' });
  }

  try {
    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      if (d.run_type === 'rectification' && d.rectifies_run_id) {
        const orig = await client.query(`SELECT id, status, period_month FROM payroll_runs WHERE id = $1`, [d.rectifies_run_id]);
        if (!orig.rowCount) {
          throw new Error('Folha original não encontrada.');
        }
        if (!['closed', 'paid'].includes(orig.rows[0].status)) {
          throw new Error('Apenas folhas fechadas ou pagas precisam de folha de rectificação.');
        }
      }

      const r = await client.query(
        `INSERT INTO payroll_runs (
          company_id, period_month, run_type, rectifies_run_id, status, notes, created_by_membership_id
        ) VALUES ($1,$2,$3,$4,'draft',$5,$6)
        RETURNING *`,
        [
          t.companyId,
          d.period_month,
          d.run_type,
          d.run_type === 'rectification' ? d.rectifies_run_id : null,
          d.notes ?? null,
          t.membershipId,
        ]
      );

      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: d.run_type === 'rectification' ? 'payroll_run.create_rectification' : 'payroll_run.create',
        entityType: 'payroll_runs',
        entityId: r.rows[0].id,
        after: r.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });

      return r.rows[0];
    });
    return res.status(201).json(created);
  } catch (err: unknown) {
    const pgErr = err as { code?: string; message?: string };
    if (pgErr.code === '23505') {
      return res.status(409).json({
        error: `Já existe uma folha regular para ${d.period_month}. Use "Rectificar" numa folha fechada para correcções.`,
      });
    }
    return res.status(400).json({ error: pgErr.message ?? 'Erro ao criar folha de salários.' });
  }
});

router.get('/payroll/runs/:id', requireTenant, requirePermission('salarios', 'can_view'), async (req: AuthenticatedRequest, res) => {
  if (!ensureNonEmployeeManager(req, res)) return;
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;

  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const runRes = await client.query(`SELECT * FROM payroll_runs WHERE id = $1`, [id]);
    const run = runRes.rows[0];
    if (!run) return null;

    const [linesRes, adjRes, attClosureRes, empsRes] = await Promise.all([
      client.query(
        `SELECT * FROM payroll_lines WHERE run_id = $1 ORDER BY employee_name ASC`,
        [id]
      ),
      client.query(
        `SELECT a.id, a.employee_id, e.full_name AS employee_name, e.employee_code,
                a.payroll_item_id, i.code AS item_code, i.name AS item_name, i.kind,
                i.subject_to_irps, i.subject_to_inss, a.amount, a.notes, a.created_at
         FROM payroll_adjustments a
         JOIN employees e ON e.id = a.employee_id
         JOIN payroll_items i ON i.id = a.payroll_item_id
         WHERE a.run_id = $1
         ORDER BY a.created_at DESC`,
        [id]
      ),
      client.query(`SELECT * FROM attendance_closures WHERE period_month = $1`, [run.period_month]),
      client.query(
        `SELECT id, employee_code, full_name, base_salary
         FROM employees
         WHERE status = 'active'
         ORDER BY full_name ASC`
      ),
    ]);

    return {
      run,
      lines: linesRes.rows,
      adjustments: adjRes.rows,
      attendanceClosure: attClosureRes.rows[0] ?? null,
      activeEmployees: empsRes.rows,
    };
  });

  if (!data) return res.status(404).json({ error: 'Folha de salários não encontrada.' });
  return res.json(data);
});

router.post('/payroll/runs/:id/adjustments', requireTenant, requirePermission('salarios', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = payrollAdjustmentSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Lançamento inválido.' });
  }
  const t = req.tenant!;
  const d = parsed.data;

  try {
    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const runRes = await client.query(`SELECT id, status FROM payroll_runs WHERE id = $1 FOR UPDATE`, [id]);
      const run = runRes.rows[0];
      if (!run) throw new Error('Folha não encontrada.');
      if (['approved', 'closed', 'paid'].includes(run.status)) {
        throw new Error('Não é possível alterar lançamentos numa folha aprovada, fechada ou paga.');
      }

      const r = await client.query(
        `INSERT INTO payroll_adjustments (company_id, run_id, employee_id, payroll_item_id, amount, notes)
         VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
        [t.companyId, id, d.employee_id, d.payroll_item_id, d.amount, d.notes ?? null]
      );

      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'payroll_adjustment.create',
        entityType: 'payroll_adjustments',
        entityId: r.rows[0].id,
        after: r.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });

      return r.rows[0];
    });
    return res.status(201).json(created);
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao registar lançamento.' });
  }
});

router.delete('/payroll/runs/:id/adjustments/:adjId', requireTenant, requirePermission('salarios', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const { id, adjId } = req.params;
  if (!isUuid(id) || !isUuid(adjId)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;

  try {
    const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const runRes = await client.query(`SELECT id, status FROM payroll_runs WHERE id = $1 FOR UPDATE`, [id]);
      const run = runRes.rows[0];
      if (!run) return { status: 404, error: 'Folha não encontrada.' };
      if (['approved', 'closed', 'paid'].includes(run.status)) {
        return { status: 400, error: 'Não é possível remover lançamentos numa folha aprovada, fechada ou paga.' };
      }

      const del = await client.query(
        `DELETE FROM payroll_adjustments WHERE id = $1 AND run_id = $2 RETURNING *`,
        [adjId, id]
      );
      if (!del.rowCount) return { status: 404, error: 'Lançamento não encontrado.' };

      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'payroll_adjustment.delete',
        entityType: 'payroll_adjustments',
        entityId: adjId,
        before: del.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return { status: 200, ok: true };
    });
    if (out.status !== 200) return res.status(out.status).json({ error: out.error });
    return res.json({ ok: true });
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao remover lançamento.' });
  }
});

// =========================================================================
// CALCULO E FLUXO DE ESTADOS (calcular -> revisao -> aprovar -> fechar -> pagar)
// =========================================================================

router.post('/payroll/runs/:id/calculate', requireTenant, requirePermission('salarios', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;

  try {
    const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const runRes = await client.query(`SELECT * FROM payroll_runs WHERE id = $1 FOR UPDATE`, [id]);
      const run = runRes.rows[0];
      if (!run) return { status: 404, error: 'Folha não encontrada.' };
      if (['approved', 'closed', 'paid'].includes(run.status)) {
        return { status: 400, error: 'Folhas aprovadas, fechadas ou pagas não podem ser recalculadas.' };
      }

      const periodMonth: string = run.period_month;
      const monthEndIso = getMonthEndIso(periodMonth);
      const prevMonth = getPreviousPeriodMonth(periodMonth);

      const companyRes = await client.query(`SELECT sector_code, subsector_code FROM companies WHERE id = $1`, [t.companyId]);
      const company = companyRes.rows[0];

      // 1. Tabela IRPS vigente no final do periodo
      const irpsSetRes = await client.query(
        `SELECT * FROM legal_rule_sets
         WHERE rule_code = 'irps_salary_table'
           AND status IN ('active', 'superseded')
           AND (company_id IS NULL OR company_id = $1)
           AND effective_from <= $2::date
           AND (effective_to IS NULL OR effective_to >= $2::date)
         ORDER BY company_id NULLS LAST, effective_from DESC
         LIMIT 1`,
        [t.companyId, monthEndIso]
      );
      const irpsSet = irpsSetRes.rows[0] ?? null;
      let irpsBrackets: LegalIrpsBracket[] | undefined;
      if (irpsSet) {
        const bRes = await client.query(
          `SELECT lower_limit, fixed_dep_0, fixed_dep_1, fixed_dep_2, fixed_dep_3, fixed_dep_4_plus, coefficient, sort_order
           FROM legal_irps_brackets WHERE rule_set_id = $1 ORDER BY sort_order ASC`,
          [irpsSet.id]
        );
        irpsBrackets = bRes.rows as LegalIrpsBracket[];
      }

      // 2. Taxas INSS vigentes
      const inssRes = await client.query(
        `SELECT tr.rate_code, tr.rate_percent
         FROM legal_tax_rates tr
         JOIN legal_rule_sets rs ON rs.id = tr.rule_set_id
         WHERE rs.rule_code = 'inss_rates'
           AND rs.status IN ('active', 'superseded')
           AND (rs.company_id IS NULL OR rs.company_id = $1)
           AND rs.effective_from <= $2::date
           AND (rs.effective_to IS NULL OR rs.effective_to >= $2::date)
         ORDER BY rs.company_id NULLS LAST, rs.effective_from DESC`,
        [t.companyId, monthEndIso]
      );
      let inssEmpRate = 0.03;
      let inssCompRate = 0.04;
      for (const r of inssRes.rows) {
        if (r.rate_code === 'inss_employee') inssEmpRate = Number(r.rate_percent) / 100;
        if (r.rate_code === 'inss_employer') inssCompRate = Number(r.rate_percent) / 100;
      }

      // 3. Salario minimo de referencia do sector da empresa
      let minWageAmount: number | null = null;
      if (company?.sector_code) {
        const mwRes = await client.query(
          `SELECT mw.monthly_amount
           FROM legal_min_wages mw
           JOIN legal_rule_sets rs ON rs.id = mw.rule_set_id
           WHERE rs.rule_code = 'min_wage'
             AND rs.status IN ('active', 'superseded')
             AND (rs.company_id IS NULL OR rs.company_id = $1)
             AND rs.effective_from <= $2::date
             AND (rs.effective_to IS NULL OR rs.effective_to >= $2::date)
             AND mw.sector_code = $3
             AND (mw.subsector_code = $4 OR mw.subsector_code = 'geral')
           ORDER BY (CASE WHEN mw.subsector_code = $4 THEN 0 ELSE 1 END), rs.company_id NULLS LAST, rs.effective_from DESC
           LIMIT 1`,
          [t.companyId, monthEndIso, company.sector_code, company.subsector_code ?? 'geral']
        );
        if (mwRes.rowCount) minWageAmount = Number(mwRes.rows[0].monthly_amount);
      }

      // 4. Fecho de assiduidade (opcional, mas registado para rastreabilidade)
      const closureRes = await client.query(`SELECT id FROM attendance_closures WHERE period_month = $1`, [periodMonth]);
      const attendanceClosureId: string | null = closureRes.rows[0]?.id ?? null;

      // 5. Colaboradores activos, assiduidade, horas extra, ajustes e mes anterior
      const [empsRes, attRes, otRes, adjRes, prevLinesRes] = await Promise.all([
        client.query(
          `SELECT e.id, e.employee_code, e.full_name, d.name AS department_name,
                  e.nuit, e.inss_number, e.bank_name, e.bank_account_last4,
                  e.dependents_count, e.hire_date, e.base_salary
           FROM employees e
           LEFT JOIN departments d ON d.id = e.department_id
           WHERE e.status = 'active'
           ORDER BY e.full_name ASC`
        ),
        client.query(
          `SELECT employee_id,
                  count(*) FILTER (WHERE status = 'falta_injustificada')::numeric(6,2) AS unjustified_absences,
                  COALESCE(SUM(night_hours), 0)::numeric(6,2) AS night_hours
           FROM attendance_records
           WHERE to_char(work_date, 'YYYY-MM') = $1
           GROUP BY employee_id`,
          [periodMonth]
        ),
        client.query(
          `SELECT employee_id,
                  COALESCE(SUM(hours) FILTER (WHERE category = 'normal_50'), 0)::numeric(6,2) AS ot50,
                  COALESCE(SUM(hours) FILTER (WHERE category IN ('apos_20h_100', 'excepcional_100')), 0)::numeric(6,2) AS ot100
           FROM overtime_requests
           WHERE to_char(work_date, 'YYYY-MM') = $1 AND status = 'approved'
           GROUP BY employee_id`,
          [periodMonth]
        ),
        client.query(
          `SELECT a.employee_id, a.amount, a.notes, i.name, i.kind, i.subject_to_irps, i.subject_to_inss, i.is_regular
           FROM payroll_adjustments a
           JOIN payroll_items i ON i.id = a.payroll_item_id
           WHERE a.run_id = $1`,
          [id]
        ),
        client.query(
          `SELECT l.employee_id, l.net_total
           FROM payroll_lines l
           JOIN payroll_runs r ON r.id = l.run_id
           WHERE r.period_month = $1 AND r.status IN ('closed', 'paid')
           ORDER BY r.created_at DESC`,
          [prevMonth]
        ),
      ]);

      if (empsRes.rows.length === 0) {
        return {
          status: 400,
          error: 'Não existem colaboradores activos registados na área Pessoas para calcular a folha.',
        };
      }

      const attMap = new Map(attRes.rows.map((r) => [r.employee_id as string, r]));
      const otMap = new Map(otRes.rows.map((r) => [r.employee_id as string, r]));
      const prevNetMap = new Map<string, number>();
      for (const r of prevLinesRes.rows) {
        if (!prevNetMap.has(r.employee_id)) prevNetMap.set(r.employee_id, Number(r.net_total));
      }
      const adjByEmp = new Map<string, typeof adjRes.rows>();
      for (const a of adjRes.rows) {
        const list = adjByEmp.get(a.employee_id) ?? [];
        list.push(a);
        adjByEmp.set(a.employee_id, list);
      }

      await client.query(`DELETE FROM payroll_lines WHERE run_id = $1`, [id]);

      let totalGross = 0;
      let totalIrps = 0;
      let totalInssEmp = 0;
      let totalInssComp = 0;
      let totalDeductions = 0;
      let totalNet = 0;
      let alertsCount = 0;

      for (const emp of empsRes.rows) {
        const att = attMap.get(emp.id);
        const ot = otMap.get(emp.id);
        const empsAdj = adjByEmp.get(emp.id) ?? [];
        const prevNet = prevNetMap.has(emp.id) ? prevNetMap.get(emp.id)! : null;

        const calc = calculateEmployeeMonthlyPayroll({
          employeeId: emp.id,
          employeeName: emp.full_name,
          hireDateIso: String(emp.hire_date).slice(0, 10),
          periodMonth,
          baseSalary: Number(emp.base_salary),
          dependentsCount: Number(emp.dependents_count ?? 0),
          unjustifiedAbsencesDays: Number(att?.unjustified_absences ?? 0),
          overtime50Hours: Number(ot?.ot50 ?? 0),
          overtime100Hours: Number(ot?.ot100 ?? 0),
          nightHours: Number(att?.night_hours ?? 0),
          extras: empsAdj.map((a) => ({
            label: a.notes ? `${a.name} (${a.notes})` : a.name,
            kind: a.kind,
            amount: Number(a.amount),
            subjectToIrps: Boolean(a.subject_to_irps),
            subjectToInss: Boolean(a.subject_to_inss),
            isRegular: Boolean(a.is_regular),
          })),
          minWageAmount,
          previousNetSalary: prevNet,
          hasNuit: Boolean(emp.nuit),
          hasInss: Boolean(emp.inss_number),
          hasBankAccount: Boolean(emp.bank_account_last4),
          irpsBrackets,
          inssEmployeeRate: inssEmpRate,
          inssEmployerRate: inssCompRate,
          legalSource: irpsSet?.legal_source,
          verificationStatus: irpsSet?.verification_status,
        });

        await client.query(
          `INSERT INTO payroll_lines (
            company_id, run_id, employee_id, employee_code, employee_name, department_name,
            nuit, inss_number, bank_name, bank_account_last4, dependents_count,
            base_salary, worked_days, unjustified_absences,
            overtime_50_hours, overtime_100_hours, night_hours,
            gross_total, irps_taxable_base, inss_taxable_base,
            irps_amount, inss_employee, inss_employer, other_deductions, net_total,
            alerts_json, explanation_json
          ) VALUES (
            $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20,$21,$22,$23,$24,$25,$26::jsonb,$27::jsonb
          )`,
          [
            t.companyId,
            id,
            emp.id,
            emp.employee_code,
            emp.full_name,
            emp.department_name ?? null,
            emp.nuit ?? null,
            emp.inss_number ?? null,
            emp.bank_name ?? null,
            emp.bank_account_last4 ?? null,
            Number(emp.dependents_count ?? 0),
            Number(emp.base_salary),
            calc.workedDays,
            Number(att?.unjustified_absences ?? 0),
            Number(ot?.ot50 ?? 0),
            Number(ot?.ot100 ?? 0),
            Number(att?.night_hours ?? 0),
            calc.grossTotal,
            calc.irpsTaxableBase,
            calc.inssTaxableBase,
            calc.irpsAmount,
            calc.inssEmployee,
            calc.inssEmployer,
            calc.otherDeductions,
            calc.netTotal,
            JSON.stringify(calc.alerts),
            JSON.stringify(calc.explanation),
          ]
        );

        totalGross += calc.grossTotal;
        totalIrps += calc.irpsAmount;
        totalInssEmp += calc.inssEmployee;
        totalInssComp += calc.inssEmployer;
        totalDeductions += calc.otherDeductions;
        totalNet += calc.netTotal;
        alertsCount += calc.alerts.length;
      }

      const updRes = await client.query(
        `UPDATE payroll_runs
         SET status = 'calculated',
             total_gross = $2,
             total_irps = $3,
             total_inss_employee = $4,
             total_inss_employer = $5,
             total_deductions = $6,
             total_net = $7,
             employee_count = $8,
             alerts_count = $9,
             attendance_closure_id = $10,
             legal_rule_set_id = $11
         WHERE id = $1
         RETURNING *`,
        [
          id,
          Math.round(totalGross * 100) / 100,
          Math.round(totalIrps * 100) / 100,
          Math.round(totalInssEmp * 100) / 100,
          Math.round(totalInssComp * 100) / 100,
          Math.round(totalDeductions * 100) / 100,
          Math.round(totalNet * 100) / 100,
          empsRes.rows.length,
          alertsCount,
          attendanceClosureId,
          irpsSet?.id ?? null,
        ]
      );

      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'payroll_run.calculate',
        entityType: 'payroll_runs',
        entityId: id,
        after: updRes.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });

      return { status: 200, run: updRes.rows[0] };
    });

    if (out.status !== 200) return res.status(out.status).json({ error: out.error });
    return res.json(out.run);
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'Erro ao calcular folha salarial.' });
  }
});

router.post('/payroll/runs/:id/submit-review', requireTenant, requirePermission('salarios', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(`SELECT * FROM payroll_runs WHERE id = $1 FOR UPDATE`, [id]);
    const run = r.rows[0];
    if (!run) return { status: 404, error: 'Folha não encontrada.' };
    if (run.status !== 'calculated') {
      return { status: 400, error: 'Calcule a folha antes de submeter para revisão.' };
    }
    const u = await client.query(`UPDATE payroll_runs SET status = 'in_review' WHERE id = $1 RETURNING *`, [id]);
    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: 'payroll_run.submit_review',
      entityType: 'payroll_runs',
      entityId: id,
      after: u.rows[0],
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });
    return { status: 200, run: u.rows[0] };
  });

  if (out.status !== 200) return res.status(out.status).json({ error: out.error });
  return res.json(out.run);
});

router.post('/payroll/runs/:id/approve', requireTenant, requirePermission('salarios', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(`SELECT * FROM payroll_runs WHERE id = $1 FOR UPDATE`, [id]);
    const run = r.rows[0];
    if (!run) return { status: 404, error: 'Folha não encontrada.' };
    if (run.status !== 'in_review') {
      return { status: 400, error: 'Apenas folhas em revisão podem ser aprovadas.' };
    }

    const sod = await evaluateSegregationOfDuties(client, t.companyId, run.created_by_membership_id, t.membershipId);
    if (!sod.allowed) return { status: 403, error: sod.reason };

    const u = await client.query(
      `UPDATE payroll_runs
       SET status = 'approved', approved_by_membership_id = $2, approved_at = now()
       WHERE id = $1 RETURNING *`,
      [id, t.membershipId]
    );
    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: sod.singleUserOverride ? 'payroll_run.approve_single_user_override' : 'payroll_run.approve',
      entityType: 'payroll_runs',
      entityId: id,
      after: { ...u.rows[0], single_user_override: sod.singleUserOverride },
      reason: sod.reason ?? null,
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });
    return { status: 200, run: u.rows[0], singleUserOverride: sod.singleUserOverride };
  });

  if (out.status !== 200) return res.status(out.status).json({ error: out.error });
  return res.json(out);
});

router.post('/payroll/runs/:id/close', requireTenant, requirePermission('salarios', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(`SELECT * FROM payroll_runs WHERE id = $1 FOR UPDATE`, [id]);
    const run = r.rows[0];
    if (!run) return { status: 404, error: 'Folha não encontrada.' };
    if (run.status !== 'approved') {
      return { status: 400, error: 'Apenas folhas aprovadas podem ser fechadas (imutáveis).' };
    }
    const u = await client.query(
      `UPDATE payroll_runs SET status = 'closed', closed_at = now() WHERE id = $1 RETURNING *`,
      [id]
    );
    const totalNet = Number(run.total_net ?? 0);
    const totalIrps = Number(run.total_irps ?? 0);
    const totalInssEmp = Number(run.total_inss_employee ?? 0);
    const totalInssEr = Number(run.total_inss_employer ?? 0);
    const salaryExpense = Math.round((totalNet + totalIrps + totalInssEmp) * 100) / 100;
    const totalInss = Math.round((totalInssEmp + totalInssEr) * 100) / 100;

    const autoJournal = await postAutoJournalEntry(client, {
      companyId: t.companyId,
      membershipId: t.membershipId,
      journalCode: 'SALARIOS',
      entryDate: `${run.period_month}-28`,
      description: `Processamento salarial ${run.period_month} (${run.run_type})`,
      reference: `FOLHA-${run.period_month}`,
      sourceEntity: 'payroll_runs',
      sourceId: id,
      lines: [
        { mappingKey: 'salarios_gasto', debit: salaryExpense },
        { mappingKey: 'inss_gasto_empresa', debit: totalInssEr },
        { mappingKey: 'salarios_pagar', credit: totalNet },
        { mappingKey: 'irps_pagar', credit: totalIrps },
        { mappingKey: 'inss_pagar', credit: totalInss },
      ],
    });

    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: 'payroll_run.close',
      entityType: 'payroll_runs',
      entityId: id,
      after: { ...u.rows[0], autoJournal },
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });
    return { status: 200, run: u.rows[0] };
  });

  if (out.status !== 200) return res.status(out.status).json({ error: out.error });
  return res.json(out.run);
});

router.post('/payroll/runs/:id/mark-paid', requireTenant, requirePermission('salarios', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(`SELECT * FROM payroll_runs WHERE id = $1 FOR UPDATE`, [id]);
    const run = r.rows[0];
    if (!run) return { status: 404, error: 'Folha não encontrada.' };
    if (run.status !== 'closed') {
      return { status: 400, error: 'Apenas folhas fechadas podem ser marcadas como pagas.' };
    }
    const u = await client.query(
      `UPDATE payroll_runs SET status = 'paid', paid_at = now() WHERE id = $1 RETURNING *`,
      [id]
    );
    const todayIso = new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Maputo' });
    const netAmount = Number(run.total_net ?? 0);

    const autoTreasury = await recordAutoTreasuryMovement(client, {
      companyId: t.companyId,
      membershipId: t.membershipId,
      movementType: 'saida',
      movementDate: todayIso,
      amount: netAmount,
      method: 'transferencia',
      description: `Pagamento de salários — ${run.period_month}`,
      reference: `FOLHA-${run.period_month}`,
      sourceEntity: 'payroll_runs',
      sourceId: id,
    });

    const autoJournal = await postAutoJournalEntry(client, {
      companyId: t.companyId,
      membershipId: t.membershipId,
      journalCode: 'TESOURARIA',
      entryDate: todayIso,
      description: `Liquidação salarial ${run.period_month}`,
      reference: `FOLHA-${run.period_month}`,
      sourceEntity: 'payroll_runs_payment',
      sourceId: id,
      lines: [
        { mappingKey: 'salarios_pagar', debit: netAmount },
        { mappingKey: 'caixa_bancos', credit: netAmount },
      ],
    });

    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: 'payroll_run.mark_paid',
      entityType: 'payroll_runs',
      entityId: id,
      after: { ...u.rows[0], autoTreasury, autoJournal },
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });
    return { status: 200, run: u.rows[0] };
  });

  if (out.status !== 200) return res.status(out.status).json({ error: out.error });
  return res.json(out.run);
});

// =========================================================================
// EXPORTACOES CSV (Mapa bancario, Mapa INSS dia 10, Mapa IRPS dia 20)
// =========================================================================

router.get('/payroll/runs/:id/export/:type', requireTenant, requirePermission('salarios', 'can_export'), async (req: AuthenticatedRequest, res) => {
  if (!ensureNonEmployeeManager(req, res)) return;
  const { id, type } = req.params;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  if (!['bank_csv', 'mobile_money_csv', 'inss_csv', 'irps_csv'].includes(type)) {
    return res.status(400).json({ error: 'Tipo de mapa inválido.' });
  }
  const t = req.tenant!;

  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const runRes = await client.query(`SELECT * FROM payroll_runs WHERE id = $1`, [id]);
    const run = runRes.rows[0];
    if (!run) return null;
    const linesRes = await client.query(
      `SELECT pl.*, e.bank_account_enc, e.bank_nib_enc, e.payment_method, e.mobile_money_number
       FROM payroll_lines pl
       JOIN employees e ON e.id = pl.employee_id
       WHERE pl.run_id = $1
       ORDER BY pl.employee_name ASC`,
      [id]
    );

    let header: string[] = [];
    let bodyLines: string[] = [];
    let filename = `ost-salarios-${run.period_month}.csv`;

    if (type === 'bank_csv') {
      filename = `ost-mapa-bancario-${run.period_month}.csv`;
      header = ['Código', 'Colaborador', 'Banco', 'Conta completa', 'NIB completo', 'Líquido (MZN)', 'Período'];
      bodyLines = linesRes.rows
        .filter((l) => l.payment_method === 'transferencia')
        .map((l) =>
        [
          l.employee_code,
          l.employee_name,
          l.bank_name ?? 'Por preencher',
          l.bank_account_enc ? decryptSensitive(l.bank_account_enc) : 'Por preencher',
          l.bank_nib_enc ? decryptSensitive(l.bank_nib_enc) : 'Por preencher',
          Number(l.net_total).toFixed(2),
          run.period_month,
        ]
          .map(csvCell)
          .join(';')
      );
    } else if (type === 'mobile_money_csv') {
      filename = `ost-mapa-carteiras-moveis-${run.period_month}.csv`;
      header = ['Código', 'Colaborador', 'Carteira', 'N.º móvel', 'Líquido (MZN)', 'Período'];
      bodyLines = linesRes.rows
        .filter((l) => ['mpesa', 'emola', 'mkesh'].includes(l.payment_method))
        .map((l) =>
          [
            l.employee_code,
            l.employee_name,
            l.payment_method,
            l.mobile_money_number ?? 'Por preencher',
            Number(l.net_total).toFixed(2),
            run.period_month,
          ]
            .map(csvCell)
            .join(';')
        );
    } else if (type === 'inss_csv') {
      filename = `ost-mapa-inss-${run.period_month}.csv`;
      header = [
        'Período',
        'Prazo entrega',
        'Código',
        'Colaborador',
        'N.º INSS',
        'Base INSS (MZN)',
        'Trabalhador 3% (MZN)',
        'Entidade Empregadora 4% (MZN)',
        'Total INSS (MZN)',
      ];
      bodyLines = linesRes.rows.map((l) => {
        const emp = Number(l.inss_employee);
        const comp = Number(l.inss_employer);
        return [
          run.period_month,
          'Dia 10 do mês seguinte',
          l.employee_code,
          l.employee_name,
          l.inss_number ?? 'EM FALTA',
          Number(l.inss_taxable_base).toFixed(2),
          emp.toFixed(2),
          comp.toFixed(2),
          (emp + comp).toFixed(2),
        ]
          .map(csvCell)
          .join(';');
      });
    } else {
      filename = `ost-mapa-irps-${run.period_month}.csv`;
      header = [
        'Período',
        'Prazo entrega',
        'Código',
        'Colaborador',
        'NUIT',
        'Dependentes',
        'Base IRPS (MZN)',
        'IRPS Retido (MZN)',
      ];
      bodyLines = linesRes.rows.map((l) =>
        [
          run.period_month,
          'Dia 20 do mês seguinte',
          l.employee_code,
          l.employee_name,
          l.nuit ?? 'EM FALTA',
          l.dependents_count,
          Number(l.irps_taxable_base).toFixed(2),
          Number(l.irps_amount).toFixed(2),
        ]
          .map(csvCell)
          .join(';')
      );
    }

    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: 'payroll_export',
      entityType: 'payroll_runs',
      entityId: id,
      after: {
        type,
        rows: bodyLines.length,
        period_month: run.period_month,
        sensitive_bank_data: type === 'bank_csv',
      },
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });

    return {
      filename,
      csv: '\uFEFF' + [header.map(csvCell).join(';'), ...bodyLines].join('\n'),
    };
  });

  if (!data) return res.status(404).json({ error: 'Folha de salários não encontrada.' });
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="${data.filename}"`);
  res.setHeader('X-Content-Type-Options', 'nosniff');
  return res.send(data.csv);
});

// =========================================================================
// PORTAL DO COLABORADOR, RECIBO INDIVIDUAL E DECLARACAO ANUAL
// =========================================================================

router.get('/payroll/my-payslips', requireTenant, async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const empRes = await client.query(
      `SELECT id, employee_code, full_name, nuit, inss_number, department_id
       FROM employees WHERE membership_id = $1 LIMIT 1`,
      [t.membershipId]
    );
    const emp = empRes.rows[0] ?? null;
    if (!emp) {
      return { linkedEmployee: null, payslips: [], emailDeliveryStatus: 'Não integrado' };
    }

    const linesRes = await client.query(
      `SELECT l.*, r.period_month, r.run_type, r.status AS run_status, r.closed_at, r.paid_at
       FROM payroll_lines l
       JOIN payroll_runs r ON r.id = l.run_id
       WHERE l.employee_id = $1 AND r.status IN ('closed', 'paid')
       ORDER BY r.period_month DESC, r.created_at DESC`,
      [emp.id]
    );

    return {
      linkedEmployee: emp,
      payslips: linesRes.rows,
      emailDeliveryStatus: 'Não integrado',
    };
  });
  return res.json(data);
});

router.get('/payroll/lines/:lineId', requireTenant, async (req: AuthenticatedRequest, res) => {
  const lineId = req.params.lineId;
  if (!isUuid(lineId)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(
      `SELECT l.*, r.period_month, r.run_type, r.status AS run_status, r.closed_at, r.paid_at,
              e.membership_id AS employee_membership_id,
              c.name AS company_name, c.nuit AS company_nuit, c.address AS company_address, c.province AS company_province
       FROM payroll_lines l
       JOIN payroll_runs r ON r.id = l.run_id
       JOIN employees e ON e.id = l.employee_id
       JOIN companies c ON c.id = l.company_id
       WHERE l.id = $1`,
      [lineId]
    );
    const line = r.rows[0];
    if (!line) return { status: 404, error: 'Recibo não encontrado.' };

    // Seguranca estrita: colaborador so acede ao proprio recibo fechado/pago
    if (t.role === 'colaborador') {
      if (line.employee_membership_id !== t.membershipId || !['closed', 'paid'].includes(line.run_status)) {
        return { status: 403, error: 'Sem permissão para aceder a este recibo.' };
      }
    } else if (!t.permissions.salarios.can_view) {
      return { status: 403, error: 'Sem permissão para visualizar recibos salariais.' };
    }

    return { status: 200, line };
  });

  if (out.status !== 200) return res.status(out.status).json({ error: out.error });
  return res.json(out.line);
});

router.get('/payroll/annual-statement/:employeeId', requireTenant, async (req: AuthenticatedRequest, res) => {
  const employeeId = req.params.employeeId;
  const yearParam = String(req.query.year ?? new Date().getFullYear());
  if (!isUuid(employeeId) || !/^\d{4}$/.test(yearParam)) {
    return res.status(400).json({ error: 'Colaborador ou ano inválido.' });
  }
  const t = req.tenant!;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const empRes = await client.query(
      `SELECT e.id, e.employee_code, e.full_name, e.nuit, e.inss_number, e.membership_id,
              d.name AS department_name,
              c.name AS company_name, c.nuit AS company_nuit, c.address AS company_address, c.province AS company_province
       FROM employees e
       LEFT JOIN departments d ON d.id = e.department_id
       JOIN companies c ON c.id = e.company_id
       WHERE e.id = $1`,
      [employeeId]
    );
    const emp = empRes.rows[0];
    if (!emp) return { status: 404, error: 'Colaborador não encontrado.' };

    if (t.role === 'colaborador') {
      if (emp.membership_id !== t.membershipId) {
        return { status: 403, error: 'Sem permissão para aceder à declaração de outro colaborador.' };
      }
    } else if (!t.permissions.salarios.can_view) {
      return { status: 403, error: 'Sem permissão para emitir declarações anuais.' };
    }

    const linesRes = await client.query(
      `SELECT r.period_month, r.run_type, l.gross_total, l.irps_taxable_base, l.irps_amount,
              l.inss_employee, l.inss_employer, l.other_deductions, l.net_total
       FROM payroll_lines l
       JOIN payroll_runs r ON r.id = l.run_id
       WHERE l.employee_id = $1
         AND r.status IN ('closed', 'paid')
         AND r.period_month LIKE $2
       ORDER BY r.period_month ASC, r.created_at ASC`,
      [employeeId, `${yearParam}-%`]
    );

    const totals = linesRes.rows.reduce(
      (acc, l) => ({
        gross: acc.gross + Number(l.gross_total),
        irpsTaxable: acc.irpsTaxable + Number(l.irps_taxable_base),
        irps: acc.irps + Number(l.irps_amount),
        inssEmployee: acc.inssEmployee + Number(l.inss_employee),
        inssEmployer: acc.inssEmployer + Number(l.inss_employer),
        otherDeductions: acc.otherDeductions + Number(l.other_deductions),
        net: acc.net + Number(l.net_total),
      }),
      { gross: 0, irpsTaxable: 0, irps: 0, inssEmployee: 0, inssEmployer: 0, otherDeductions: 0, net: 0 }
    );

    return {
      status: 200,
      data: {
        year: Number(yearParam),
        employee: emp,
        months: linesRes.rows,
        totals,
        generatedAt: new Date().toISOString(),
      },
    };
  });

  if (out.status !== 200) return res.status(out.status).json({ error: out.error });
  return res.json(out.data);
});

export default router;
