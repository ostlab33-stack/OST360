import crypto from 'node:crypto';
import { Router } from 'express';
import multer from 'multer';
import ExcelJS from 'exceljs';
import QRCode from 'qrcode';
import { z } from 'zod';
import {
  ALLOWED_TEMPLATE_VARIABLES,
  REPORT_CATEGORIES,
  REPORT_CATEGORY_LABELS,
  createDocumentTemplateSchema,
  issueReportDocumentSchema,
  prepareTaxObligationSchema,
  updateDocumentTemplateSchema,
  updateTaxStatusSchema,
  type ReportCategory,
  type TaxObligationType,
} from '../../shared/taxReportSchemas.ts';
import {
  computeIspcQuarterSummary,
  computeVatPeriodSummary,
  computeWithholdingSummary,
  getApplicableTaxTypes,
  getPeriodDateRange,
  renderDocumentTemplate,
  sanitizeCsvCell,
} from '../../shared/mozambiqueTaxReportEngine.ts';
import { buildAtMonthlyXml } from '../../shared/attendanceHelpers.ts';
import {
  buildSingleObligationPdf,
  buildSingleObligationWorkbook,
  buildTaxSummaryPdf,
  buildTaxSummaryWorkbook,
  type TaxExportAtDocument,
  type TaxExportCompany,
  type TaxExportItem,
  type TaxExportObligation,
} from '../taxExportBuilders.ts';
import { formatMzn } from '../../shared/mozambiqueTaxEngine.ts';
import type { IspcActivityType, ModuleKey, TaxRegime } from '../../shared/constants.ts';
import {
  evaluateSegregationOfDuties,
  requirePermission,
  requireTenant,
  type AuthenticatedRequest,
} from '../auth.ts';
import { writeAuditLog } from '../audit.ts';
import { sha256Hex } from '../crypto.ts';
import { recordAutoTreasuryMovement } from '../erpAutomation.ts';
import { withTenantTransaction } from '../db.ts';

const router = Router();
const uploadDoc = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

const confirmCalendarRuleSchema = z.object({
  legalReference: z.string().trim().min(3, 'Informe a referência legal.').max(500),
});

const ALLOWED_ATTACHMENT_MIMES = new Set([
  'application/pdf',
  'image/png',
  'image/jpeg',
  'image/webp',
]);

function isUuid(v: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

function defaultPeriodForTax(taxType: TaxObligationType): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = now.getMonth() + 1;
  if (taxType === 'ISPC') {
    const q = Math.floor((m - 1) / 3) + 1;
    return `${y}-Q${q}`;
  }
  if (taxType === 'IRPC') {
    return String(y);
  }
  return `${y}-${String(m).padStart(2, '0')}`;
}

interface ComputedObligationPayload {
  frequency: 'monthly' | 'quarterly' | 'annual';
  taxBaseAmount: number;
  computedAmount: number;
  creditAmount: number;
  payableAmount: number;
  dueDateIso: string | null;
  verificationStatus: 'confirmado' | 'por_confirmar';
  sourceSummary: Record<string, unknown>;
  explanation: Record<string, unknown>;
  items: Array<{
    sourceType: 'sales_document' | 'purchase_document' | 'payroll_run' | 'fixed_asset_disposal' | 'journal_account';
    sourceId: string | null;
    sourceRef: string;
    sourceDate: string | null;
    description: string;
    baseAmount: number;
    taxAmount: number;
  }>;
}

async function computeObligationFromDb(
  client: import('pg').PoolClient,
  company: {
    id: string;
    tax_regime: TaxRegime;
    ispc_activity_type: IspcActivityType | null;
    ispc_start_date: string | null;
  },
  taxType: TaxObligationType,
  periodKey: string
): Promise<ComputedObligationPayload> {
  const { startDate, endDate, frequency } = getPeriodDateRange(periodKey);
  const yearPrefix = periodKey.slice(0, 4);

  if (taxType === 'IVA') {
    const [salesRes, purchRes] = await Promise.all([
      client.query(
        `SELECT s.id, COALESCE(s.doc_number, s.doc_type) AS doc_number, s.doc_type,
                s.issue_date::text AS issue_date, s.establishment_id,
                COALESCE(e.name, 'Estabelecimento principal') AS establishment_name,
                s.subtotal, s.tax_total, s.grand_total
         FROM sales_documents s
         LEFT JOIN establishments e ON e.id = s.establishment_id
         WHERE s.status IN ('issued', 'void_by_credit')
           AND s.doc_type IN ('factura', 'factura_recibo', 'talao_venda', 'nota_credito', 'nota_debito')
           AND s.issue_date BETWEEN $1 AND $2
         ORDER BY s.issue_date ASC, s.doc_number ASC`,
        [startDate, endDate]
      ),
      client.query(
        `SELECT p.id, COALESCE(p.doc_number, p.supplier_doc_number, p.doc_type) AS doc_number, p.doc_type,
                p.issue_date::text AS issue_date, sup.name AS supplier_name,
                p.subtotal, p.deductible_vat, p.non_deductible_vat
         FROM purchase_documents p
         JOIN suppliers sup ON sup.id = p.supplier_id
         WHERE p.status IN ('approved', 'paid')
           AND p.issue_date BETWEEN $1 AND $2
         ORDER BY p.issue_date ASC`,
        [startDate, endDate]
      ),
    ]);

    const summary = computeVatPeriodSummary(
      periodKey,
      salesRes.rows.map((r) => ({
        id: r.id,
        docNumber: r.doc_number,
        docType: r.doc_type,
        issueDate: r.issue_date,
        establishmentId: r.establishment_id,
        establishmentName: r.establishment_name,
        subtotal: Number(r.subtotal),
        taxTotal: Number(r.tax_total),
        grandTotal: Number(r.grand_total),
      })),
      purchRes.rows.map((r) => ({
        id: r.id,
        docNumber: r.doc_number,
        docType: r.doc_type,
        issueDate: r.issue_date,
        supplierName: r.supplier_name,
        subtotal: Number(r.subtotal),
        deductibleVat: Number(r.deductible_vat),
        nonDeductibleVat: Number(r.non_deductible_vat),
      }))
    );

    return {
      frequency: 'monthly',
      taxBaseAmount: summary.totalSalesNet,
      computedAmount: summary.netVat,
      creditAmount: summary.creditAmount,
      payableAmount: summary.payableAmount,
      dueDateIso: summary.dueDateIso,
      verificationStatus: 'confirmado',
      sourceSummary: {
        outputVat: summary.outputVat,
        deductibleInputVat: summary.deductibleInputVat,
        nonDeductibleInputVat: summary.nonDeductibleInputVat,
        totalSalesNet: summary.totalSalesNet,
        totalPurchasesNet: summary.totalPurchasesNet,
        byEstablishment: summary.byEstablishment,
        dueRuleLabel: summary.dueRuleLabel,
        salesCount: salesRes.rows.length,
        purchaseCount: purchRes.rows.length,
      },
      explanation: summary.explanation as unknown as Record<string, unknown>,
      items: summary.traceItems,
    };
  }

  if (taxType === 'ISPC') {
    const activity: IspcActivityType = company.ispc_activity_type ?? 'comercio_industria_agraria';
    const [qSalesRes, ySalesRes] = await Promise.all([
      client.query(
        `SELECT id, COALESCE(doc_number, doc_type) AS doc_number, doc_type,
                issue_date::text AS issue_date, grand_total
         FROM sales_documents
         WHERE status IN ('issued', 'void_by_credit')
           AND doc_type IN ('factura', 'factura_recibo', 'talao_venda', 'nota_credito', 'nota_debito')
           AND issue_date BETWEEN $1 AND $2
         ORDER BY issue_date ASC`,
        [startDate, endDate]
      ),
      client.query(
        `SELECT COALESCE(SUM(CASE WHEN doc_type = 'nota_credito' THEN -grand_total ELSE grand_total END), 0)::numeric(16,2) AS total
         FROM sales_documents
         WHERE status IN ('issued', 'void_by_credit')
           AND doc_type IN ('factura', 'factura_recibo', 'talao_venda', 'nota_credito', 'nota_debito')
           AND issue_date BETWEEN $1 AND $2`,
        [`${yearPrefix}-01-01`, endDate]
      ),
    ]);

    const quarterlyTurnover = qSalesRes.rows.reduce((sum, r) => {
      const sign = r.doc_type === 'nota_credito' ? -1 : 1;
      return Math.round((sum + sign * Number(r.grand_total)) * 100) / 100;
    }, 0);
    const annualCumulative = Number(ySalesRes.rows[0]?.total ?? 0);
    const summary = computeIspcQuarterSummary(periodKey, Math.max(0, quarterlyTurnover), Math.max(0, annualCumulative), activity);

    return {
      frequency: 'quarterly',
      taxBaseAmount: summary.quarterlyTurnover,
      computedAmount: summary.rawTotal,
      creditAmount: 0,
      payableAmount: summary.payableAmount,
      dueDateIso: null,
      verificationStatus: 'por_confirmar',
      sourceSummary: {
        activityType: summary.activityType,
        ratePercent: summary.ratePercent,
        annualCumulativeTurnover: summary.annualCumulativeTurnover,
        excessAmount: summary.excessAmount,
        excessTax: summary.excessTax,
        paymentRequired: summary.paymentRequired,
        declarationRequired: summary.declarationRequired,
        exceedsAnnualLimit: summary.exceedsAnnualLimit,
        salesCount: qSalesRes.rows.length,
        dueRuleLabel: 'Trimestral (prazo exacto por confirmar no regulamento)',
      },
      explanation: summary.explanation as unknown as Record<string, unknown>,
      items: qSalesRes.rows.map((r) => {
        const sign = r.doc_type === 'nota_credito' ? -1 : 1;
        const base = Math.round(sign * Number(r.grand_total) * 100) / 100;
        return {
          sourceType: 'sales_document' as const,
          sourceId: r.id,
          sourceRef: r.doc_number,
          sourceDate: r.issue_date,
          description: `${r.doc_type} (regime ISPC)`,
          baseAmount: base,
          taxAmount: Math.round(base * (summary.ratePercent / 100) * 100) / 100,
        };
      }),
    };
  }

  if (taxType === 'IRPS' || taxType === 'INSS') {
    const [yearStr, monthStr] = periodKey.split('-');
    const dueDay = taxType === 'INSS' ? 10 : 20;
    const dueDateIso = new Date(Date.UTC(Number(yearStr), Number(monthStr), dueDay)).toISOString().slice(0, 10);

    const runsRes = await client.query(
      `SELECT id, period_month, run_type, status, employee_count,
              total_gross, total_irps, total_inss_employee, total_inss_employer,
              COALESCE(closed_at::date::text, created_at::date::text) AS ref_date
       FROM payroll_runs
       WHERE period_month = $1
         AND status IN ('closed', 'paid')
       ORDER BY created_at ASC`,
      [periodKey]
    );

    const totalBase = runsRes.rows.reduce((s, r) => s + Number(r.total_gross), 0);
    const totalEmployees = runsRes.rows.reduce((s, r) => s + Number(r.employee_count), 0);
    const totalIrps = runsRes.rows.reduce((s, r) => s + Number(r.total_irps), 0);
    const totalInssEmp = runsRes.rows.reduce((s, r) => s + Number(r.total_inss_employee), 0);
    const totalInssEmpr = runsRes.rows.reduce((s, r) => s + Number(r.total_inss_employer), 0);
    const totalAmount = taxType === 'IRPS' ? totalIrps : Math.round((totalInssEmp + totalInssEmpr) * 100) / 100;

    return {
      frequency: 'monthly',
      taxBaseAmount: Math.round(totalBase * 100) / 100,
      computedAmount: Math.round(totalAmount * 100) / 100,
      creditAmount: 0,
      payableAmount: Math.round(totalAmount * 100) / 100,
      dueDateIso,
      verificationStatus: taxType === 'IRPS' ? 'confirmado' : 'por_confirmar',
      sourceSummary: {
        payrollRunsCount: runsRes.rows.length,
        employeeCount: totalEmployees,
        inssEmployee: Math.round(totalInssEmp * 100) / 100,
        inssEmployer: Math.round(totalInssEmpr * 100) / 100,
        dueRuleLabel: taxType === 'INSS' ? 'Entrega até ao dia 10 do mês seguinte' : 'Entrega até ao dia 20 do mês seguinte',
      },
      explanation: {
        title: taxType === 'IRPS' ? `IRPS sobre salários (${periodKey})` : `Contribuições INSS (${periodKey})`,
        formula:
          taxType === 'IRPS'
            ? 'Soma do IRPS retido nas folhas de salários fechadas/pagas do mês'
            : 'INSS total = 3% trabalhador + 4% entidade empregadora sobre folhas fechadas/pagas',
        legalBasis:
          taxType === 'IRPS'
            ? 'Lei 11/2025, art. 65-A (BR I Série n.º 248, 29/12/2025)'
            : 'Regulamento INSS (confirmar texto oficial)',
        verificationStatus: taxType === 'IRPS' ? 'confirmado' : 'por_confirmar',
        inputs: [
          { label: 'Folhas fechadas/pagas consideradas', value: String(runsRes.rows.length) },
          { label: 'Total bruto salarial', value: formatMzn(totalBase) },
          { label: 'Total colaboradores', value: String(totalEmployees) },
        ],
        steps:
          taxType === 'IRPS'
            ? [{ label: 'IRPS retido nas folhas', detail: `Prazo legal: ${dueDateIso}`, value: formatMzn(totalIrps) }]
            : [
                { label: 'INSS trabalhador (3%)', detail: 'Descontado no recibo', value: formatMzn(totalInssEmp) },
                { label: 'INSS entidade empregadora (4%)', detail: 'Encargo da empresa', value: formatMzn(totalInssEmpr) },
              ],
        result: {
          label: taxType === 'IRPS' ? 'IRPS a entregar' : 'INSS total a entregar',
          value: formatMzn(totalAmount),
        },
        notes: [
          'Submissão electrónica directa à AT / INSS (SISSMO): Actualização futura (exporte o ficheiro oficial para carregamento no portal e anexe aqui o comprovativo).',
        ],
      },
      items: runsRes.rows.map((r) => ({
        sourceType: 'payroll_run' as const,
        sourceId: r.id,
        sourceRef: `FOLHA-${r.period_month} (${r.run_type})`,
        sourceDate: r.ref_date,
        description: `${r.employee_count} colaborador(es) · ${r.status}`,
        baseAmount: Number(r.total_gross),
        taxAmount:
          taxType === 'IRPS'
            ? Number(r.total_irps)
            : Math.round((Number(r.total_inss_employee) + Number(r.total_inss_employer)) * 100) / 100,
      })),
    };
  }

  if (taxType === 'RETENCOES') {
    const [purchRes, ispcAnnualRes] = await Promise.all([
      client.query(
        `SELECT p.id, COALESCE(p.doc_number, p.supplier_doc_number, p.doc_type) AS doc_number,
                p.doc_type, p.issue_date::text AS issue_date, sup.name AS supplier_name,
                p.subtotal, p.wht_rate_percent, p.wht_amount, p.wht_trigger_reason
         FROM purchase_documents p
         JOIN suppliers sup ON sup.id = p.supplier_id
         WHERE p.status IN ('approved', 'paid')
           AND p.wht_amount > 0
           AND p.issue_date BETWEEN $1 AND $2
         ORDER BY p.issue_date ASC`,
        [startDate, endDate]
      ),
      client.query(
        `SELECT COALESCE(SUM(subtotal), 0)::numeric(16,2) AS total
         FROM purchase_documents
         WHERE status IN ('approved', 'paid')
           AND doc_type = 'auto_factura_ispc'
           AND issue_date BETWEEN $1 AND $2`,
        [`${yearPrefix}-01-01`, `${yearPrefix}-12-31`]
      ),
    ]);

    const summary = computeWithholdingSummary(
      periodKey,
      company.tax_regime,
      purchRes.rows.map((r) => ({
        docType: r.doc_type,
        subtotal: Number(r.subtotal),
        whtRatePercent: Number(r.wht_rate_percent),
        whtAmount: Number(r.wht_amount),
      })),
      Number(ispcAnnualRes.rows[0]?.total ?? 0)
    );

    return {
      frequency,
      taxBaseAmount: summary.totalBase,
      computedAmount: summary.totalWithheld,
      creditAmount: 0,
      payableAmount: summary.totalWithheld,
      dueDateIso: null,
      verificationStatus: 'por_confirmar',
      sourceSummary: {
        byRate: summary.byRate,
        annualIspcAutoInvoiceTotal: summary.annualIspcAutoInvoiceTotal,
        ispcCapExceeded: summary.ispcCapExceeded,
        documentCount: purchRes.rows.length,
        dueRuleLabel: 'Prazo específico por confirmar na regulamentação',
      },
      explanation: summary.explanation as unknown as Record<string, unknown>,
      items: purchRes.rows.map((r) => ({
        sourceType: 'purchase_document' as const,
        sourceId: r.id,
        sourceRef: r.doc_number,
        sourceDate: r.issue_date,
        description: `${r.supplier_name} · ${r.wht_rate_percent}%${r.wht_trigger_reason ? ` (${r.wht_trigger_reason})` : ''}`,
        baseAmount: Number(r.subtotal),
        taxAmount: Number(r.wht_amount),
      })),
    };
  }

  // IRPC anual (apenas regime geral)
  const [pgcCountRes, pnlRes, disposalsRes] = await Promise.all([
    client.query(`SELECT count(*)::int AS c FROM chart_of_accounts`),
    client.query(
      `SELECT a.account_class,
              COALESCE(SUM(l.credit - l.debit), 0)::numeric(16,2) AS net_credit
       FROM chart_of_accounts a
       LEFT JOIN journal_entry_lines l ON l.account_id = a.id
       LEFT JOIN journal_entries e ON e.id = l.entry_id AND e.status = 'posted' AND e.entry_date BETWEEN $1 AND $2
       WHERE a.account_class IN ('rendimento', 'gasto')
       GROUP BY a.account_class`,
      [startDate, endDate]
    ),
    client.query(
      `SELECT id, asset_code, name, disposal_date::text AS disposal_date,
              COALESCE(disposal_proceeds, 0) AS proceeds,
              COALESCE(acquisition_cost - accumulated_depreciation, 0) AS nbv,
              COALESCE(disposal_gain_loss, 0) AS gain_loss
       FROM fixed_assets
       WHERE status = 'disposed' AND disposal_date BETWEEN $1 AND $2`,
      [startDate, endDate]
    ),
  ]);

  const pgcLoaded = Number(pgcCountRes.rows[0]?.c ?? 0) > 0;
  let revenue = 0;
  let expenses = 0;
  for (const row of pnlRes.rows) {
    if (row.account_class === 'rendimento') revenue = Math.round(Number(row.net_credit) * 100) / 100;
    if (row.account_class === 'gasto') expenses = Math.round(-Number(row.net_credit) * 100) / 100;
  }
  const accountingProfit = Math.round((revenue - expenses) * 100) / 100;
  const irpcGeneral = accountingProfit > 0 ? Math.round(accountingProfit * 0.32 * 100) / 100 : 0;

  const totalCapitalGains = disposalsRes.rows.reduce((s, d) => {
    const g = Number(d.gain_loss);
    return g > 0 ? Math.round((s + g) * 100) / 100 : s;
  }, 0);
  const capitalGainsTax = Math.round(totalCapitalGains * 0.32 * 100) / 100;
  const totalIrpcEstimate = Math.round((irpcGeneral + capitalGainsTax) * 100) / 100;

  return {
    frequency: 'annual',
    taxBaseAmount: accountingProfit,
    computedAmount: totalIrpcEstimate,
    creditAmount: 0,
    payableAmount: totalIrpcEstimate,
    dueDateIso: `${Number(yearPrefix) + 1}-05-31`,
    verificationStatus: 'por_confirmar',
    sourceSummary: {
      pgcLoaded,
      revenue,
      expenses,
      accountingProfit,
      irpcRatePercent: 32,
      irpcGeneralEstimate: irpcGeneral,
      capitalGains: totalCapitalGains,
      capitalGainsAutonomousTax: capitalGainsTax,
      note: pgcLoaded
        ? 'Estimativa contabilística preliminar (correcções fiscais do quadro de apuramento do Modelo 22 são manuais / por confirmar).'
        : 'Plano de contas PGC ainda não importado — impossível apurar lucro contabilístico.',
      deadlinesPorConfirmar: [
        'Modelos 20H / 20I: 31/03',
        'Modelo 22: 31/05',
        'Modelo 20: 30/06',
        'Pagamentos por conta: 31/05, 31/07, 30/09',
        'Pagamentos especiais por conta: 30/06, 31/08, 31/10',
      ],
    },
    explanation: {
      title: `Estimativa anual IRPC (${periodKey})`,
      formula: 'IRPC estimado = max(0, Lucro contabilístico) × 32% + Mais-valias positivas × 32%',
      legalBasis: 'Lei 12/2025 e Código do IRPC (BR I Série n.º 248, 29/12/2025)',
      verificationStatus: 'por_confirmar',
      inputs: [
        { label: 'Plano PGC carregado?', value: pgcLoaded ? 'Sim' : 'Não (pendente importação)' },
        { label: 'Rendimentos lançados', value: formatMzn(revenue) },
        { label: 'Gastos lançados', value: formatMzn(expenses) },
        { label: 'Mais-valias em alienação de activos', value: formatMzn(totalCapitalGains) },
      ],
      steps: [
        { label: 'Lucro/Prejuízo contabilístico', detail: 'Rendimentos − Gastos (diários lançados)', value: formatMzn(accountingProfit) },
        { label: 'Taxa geral IRPC (32%)', detail: 'Apenas se resultado positivo', value: formatMzn(irpcGeneral) },
        { label: 'Tributação autónoma de mais-valias (32%)', detail: `${disposalsRes.rows.length} alienação(ões)`, value: formatMzn(capitalGainsTax) },
      ],
      result: { label: 'IRPC estimado (preliminar)', value: formatMzn(totalIrpcEstimate) },
      notes: [
        'Datas oficiais de entrega (Modelos 20, 22, 20H/20I e pagamentos por conta) permanecem marcadas "Por confirmar".',
        'Ajustamentos extracontabilísticos (ex.: despesas não documentadas 35%) devem ser revistos pelo contabilista.',
      ],
    },
    items: [
      ...(pgcLoaded
        ? [
            {
              sourceType: 'journal_account' as const,
              sourceId: null,
              sourceRef: `DR-${periodKey}`,
              sourceDate: endDate,
              description: `Resultado contabilístico (${formatMzn(revenue)} − ${formatMzn(expenses)})`,
              baseAmount: accountingProfit,
              taxAmount: irpcGeneral,
            },
          ]
        : []),
      ...disposalsRes.rows
        .filter((d) => Number(d.gain_loss) > 0)
        .map((d) => ({
          sourceType: 'fixed_asset_disposal' as const,
          sourceId: d.id,
          sourceRef: d.asset_code,
          sourceDate: d.disposal_date,
          description: `Mais-valia: ${d.name}`,
          baseAmount: Number(d.gain_loss),
          taxAmount: Math.round(Number(d.gain_loss) * 0.32 * 100) / 100,
        })),
    ],
  };
}

// =========================================================================
// M13. IMPOSTOS
// =========================================================================

router.post('/taxes/calendar-rules/:id/confirm', requireTenant, async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  if (t.role !== 'admin' && t.role !== 'contabilista') {
    return res.status(403).json({ error: 'Apenas Administrador ou Contabilista pode confirmar prazos fiscais.' });
  }

  const id = String(req.params.id);
  if (!/^[0-9a-f-]{36}$/i.test(id)) {
    return res.status(400).json({ error: 'Identificador inválido.' });
  }

  const parsed = confirmCalendarRuleSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Referência legal inválida.' });
  }

  try {
    const confirmed = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const sourceRes = await client.query(
        `SELECT * FROM legal_calendar_rules
         WHERE id = $1 AND (company_id IS NULL OR company_id = $2)
         FOR UPDATE`,
        [id, t.companyId]
      );
      const source = sourceRes.rows[0];
      if (!source) throw Object.assign(new Error('Prazo fiscal não encontrado.'), { status: 404 });
      if (source.tax_type !== 'IRPC') {
        throw Object.assign(new Error('A confirmação está disponível apenas para prazos IRPC.'), { status: 400 });
      }

      const existingRes = await client.query(
        `SELECT * FROM legal_calendar_rules
         WHERE company_id = $1
           AND tax_type = $2
           AND obligation_name = $3
         FOR UPDATE`,
        [t.companyId, source.tax_type, source.obligation_name]
      );

      let result;
      if (existingRes.rowCount) {
        result = await client.query(
          `UPDATE legal_calendar_rules
           SET verification_status = 'confirmado',
               legal_reference = $2,
               confirmed_by_membership_id = $3,
               confirmed_at = now()
           WHERE id = $1
           RETURNING *`,
          [existingRes.rows[0].id, parsed.data.legalReference, t.membershipId]
        );
      } else {
        result = await client.query(
          `INSERT INTO legal_calendar_rules (
             rule_set_id, company_id, tax_type, obligation_name, applies_to_regime,
             frequency, due_rule, verification_status, legal_reference,
             confirmed_by_membership_id, confirmed_at
           )
           VALUES ($1,$2,$3,$4,$5,$6,$7,'confirmado',$8,$9,now())
           RETURNING *`,
          [
            source.rule_set_id,
            t.companyId,
            source.tax_type,
            source.obligation_name,
            source.applies_to_regime,
            source.frequency,
            source.due_rule,
            parsed.data.legalReference,
            t.membershipId,
          ]
        );
      }

      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'tax_calendar.confirm',
        entityType: 'legal_calendar_rules',
        entityId: result.rows[0].id,
        before: source,
        after: result.rows[0],
        reason: parsed.data.legalReference,
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });

      return result.rows[0];
    });

    return res.json(confirmed);
  } catch (err) {
    const e = err as Error & { status?: number };
    return res.status(e.status ?? 500).json({
      error: e.status ? e.message : 'Não foi possível confirmar o prazo fiscal.',
    });
  }
});

router.get('/taxes/overview', requireTenant, requirePermission('impostos', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const companyRes = await client.query(
      `SELECT id, tax_regime, ispc_activity_type, ispc_start_date::text AS ispc_start_date FROM companies WHERE id = $1`,
      [t.companyId]
    );
    const company = companyRes.rows[0];
    const applicableTaxTypes = getApplicableTaxTypes(company.tax_regime);

    const [obligationsRes, unconfirmedRes] = await Promise.all([
      client.query(
        `SELECT o.*,
                g.original_name AS guide_file_name,
                r.original_name AS receipt_file_name,
                (SELECT count(*)::int FROM tax_obligation_items i WHERE i.obligation_id = o.id) AS items_count
         FROM tax_obligations o
         LEFT JOIN company_files g ON g.id = o.guide_file_id
         LEFT JOIN company_files r ON r.id = o.receipt_file_id
         WHERE o.tax_type = ANY($1::text[])
         ORDER BY o.period_key DESC, o.tax_type ASC
         LIMIT 120`,
        [applicableTaxTypes]
      ),
      client.query(
        `SELECT count(*)::int AS c FROM legal_rule_sets WHERE verification_status = 'por_confirmar' AND status = 'active'`
      ),
    ]);

    return {
      taxRegime: company.tax_regime,
      ispcActivityType: company.ispc_activity_type,
      ispcStartDate: company.ispc_start_date,
      applicableTaxTypes,
      defaultPeriods: Object.fromEntries(applicableTaxTypes.map((k) => [k, defaultPeriodForTax(k)])),
      obligations: obligationsRes.rows,
      unconfirmedLegalCount: Number(unconfirmedRes.rows[0]?.c ?? 0),
      integrations: {
        atSubmission: 'Actualização futura (exportação mensal e-Declaração disponível)',
        inssSubmission: 'Actualização futura (carregamento manual no SISSMO)',
        saftExport: 'Exportação mensal e-Declaração XML/XLSX/CSV (Aviso 40/AT/DGI/2025)',
      },
    };
  });

  res.json(data);
});

router.post('/taxes/obligations/prepare', requireTenant, requirePermission('impostos', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = prepareTaxObligationSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  }
  const t = req.tenant!;
  const { taxType, periodKey, notes } = parsed.data;

  try {
    const result = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const companyRes = await client.query(
        `SELECT id, tax_regime, ispc_activity_type, ispc_start_date::text AS ispc_start_date FROM companies WHERE id = $1`,
        [t.companyId]
      );
      const company = companyRes.rows[0];
      const applicable = getApplicableTaxTypes(company.tax_regime);
      if (!applicable.includes(taxType)) {
        throw Object.assign(
          new Error(`O imposto ${taxType} não se aplica ao regime ${company.tax_regime.toUpperCase()} da empresa.`),
          { status: 400 }
        );
      }

      // Valida formato do periodo de acordo com a periodicidade do imposto
      if ((taxType === 'ISPC' && !/^\d{4}-Q[1-4]$/.test(periodKey))) {
        throw Object.assign(new Error('O ISPC é apurado trimestralmente (use o formato AAAA-Q1..Q4).'), { status: 400 });
      }
      if (taxType === 'IRPC' && !/^\d{4}$/.test(periodKey)) {
        throw Object.assign(new Error('O IRPC é apurado anualmente (use o formato AAAA).'), { status: 400 });
      }
      if (['IVA', 'IRPS', 'INSS'].includes(taxType) && !/^\d{4}-\d{2}$/.test(periodKey)) {
        throw Object.assign(new Error(`${taxType} é apurado mensalmente (use o formato AAAA-MM).`), { status: 400 });
      }

      const existingRes = await client.query(
        `SELECT id, status FROM tax_obligations WHERE tax_type = $1 AND period_key = $2`,
        [taxType, periodKey]
      );
      if (existingRes.rowCount && existingRes.rowCount > 0 && ['submetido', 'pago'].includes(existingRes.rows[0].status)) {
        throw Object.assign(
          new Error('Esta obrigação já foi submetida ou paga e não pode ser recalculada.'),
          { status: 409 }
        );
      }

      const computed = await computeObligationFromDb(client, company, taxType, periodKey);

      const upsertRes = await client.query(
        `INSERT INTO tax_obligations (
           company_id, tax_type, frequency, period_key, status,
           tax_base_amount, computed_amount, credit_amount, payable_amount,
           due_date, verification_status, notes, source_summary_json, explanation_json,
           prepared_by_membership_id
         ) VALUES (
           $1, $2, $3, $4, 'preparado',
           $5, $6, $7, $8,
           $9, $10, $11, $12::jsonb, $13::jsonb,
           $14
         )
         ON CONFLICT (company_id, tax_type, period_key)
         DO UPDATE SET
           tax_base_amount = EXCLUDED.tax_base_amount,
           computed_amount = EXCLUDED.computed_amount,
           credit_amount = EXCLUDED.credit_amount,
           payable_amount = EXCLUDED.payable_amount,
           due_date = EXCLUDED.due_date,
           verification_status = EXCLUDED.verification_status,
           status = 'preparado',
           notes = COALESCE(EXCLUDED.notes, tax_obligations.notes),
           source_summary_json = EXCLUDED.source_summary_json,
           explanation_json = EXCLUDED.explanation_json,
           prepared_by_membership_id = EXCLUDED.prepared_by_membership_id
         RETURNING *`,
        [
          t.companyId,
          taxType,
          computed.frequency,
          periodKey,
          computed.taxBaseAmount,
          computed.computedAmount,
          computed.creditAmount,
          computed.payableAmount,
          computed.dueDateIso,
          computed.verificationStatus,
          notes ?? null,
          JSON.stringify(computed.sourceSummary),
          JSON.stringify(computed.explanation),
          t.membershipId,
        ]
      );

      const obligation = upsertRes.rows[0];
      await client.query(`DELETE FROM tax_obligation_items WHERE obligation_id = $1`, [obligation.id]);

      for (const item of computed.items) {
        await client.query(
          `INSERT INTO tax_obligation_items (
             company_id, obligation_id, source_type, source_id, source_ref, source_date, description, base_amount, tax_amount
           ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
          [
            t.companyId,
            obligation.id,
            item.sourceType,
            item.sourceId,
            item.sourceRef,
            item.sourceDate,
            item.description,
            item.baseAmount,
            item.taxAmount,
          ]
        );
      }

      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'tax_obligation.prepare',
        entityType: 'tax_obligation',
        entityId: obligation.id,
        after: {
          tax_type: taxType,
          period_key: periodKey,
          tax_base_amount: computed.taxBaseAmount,
          payable_amount: computed.payableAmount,
          items_count: computed.items.length,
        },
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });

      return { obligation, itemsCount: computed.items.length };
    });

    res.status(201).json(result);
  } catch (err) {
    const e = err as Error & { status?: number };
    res.status(e.status ?? 400).json({ error: e.message });
  }
});

router.get('/taxes/obligations/:id/items', requireTenant, requirePermission('impostos', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const id = String(req.params.id);
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;
  const items = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(
      `SELECT * FROM tax_obligation_items WHERE obligation_id = $1 ORDER BY source_date ASC NULLS LAST, source_ref ASC`,
      [id]
    );
    return r.rows;
  });
  res.json(items);
});

router.patch('/taxes/obligations/:id/status', requireTenant, requirePermission('impostos', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const id = String(req.params.id);
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = updateTaxStatusSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  }
  const t = req.tenant!;

  try {
    const updated = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const curRes = await client.query(`SELECT * FROM tax_obligations WHERE id = $1`, [id]);
      if (!curRes.rowCount) {
        throw Object.assign(new Error('Obrigação fiscal não encontrada.'), { status: 404 });
      }
      const cur = curRes.rows[0];

      const { status, externalReference, submittedDate, paidDate, notes } = parsed.data;
      if (cur.status === 'pago') {
        throw Object.assign(new Error('Obrigação já paga e bloqueada para alteração.'), { status: 409 });
      }
      if (status === 'por_preparar' && cur.status !== 'por_preparar') {
        throw Object.assign(new Error('Não é possível recuar para "Por preparar".'), { status: 409 });
      }

      let singleUserOverride = false;
      if (['submetido', 'pago'].includes(status) && cur.prepared_by_membership_id) {
        const sod = await evaluateSegregationOfDuties(client, t.companyId, cur.prepared_by_membership_id, t.membershipId);
        if (!sod.allowed) {
          throw Object.assign(new Error(sod.reason ?? 'Quem preparou a obrigação não pode aprovar a submissão/pagamento.'), { status: 403 });
        }
        singleUserOverride = sod.singleUserOverride;
      }

      const updRes = await client.query(
        `UPDATE tax_obligations
         SET status = $2,
             external_reference = COALESCE($3, external_reference),
             submitted_date = CASE WHEN $2 = 'submetido' THEN COALESCE($4::date, CURRENT_DATE) ELSE submitted_date END,
             paid_date = CASE WHEN $2 = 'pago' THEN COALESCE($5::date, CURRENT_DATE) ELSE paid_date END,
             notes = COALESCE($6, notes),
             submitted_by_membership_id = CASE WHEN $2 = 'submetido' THEN $7 ELSE submitted_by_membership_id END,
             paid_by_membership_id = CASE WHEN $2 = 'pago' THEN $7 ELSE paid_by_membership_id END
         WHERE id = $1
         RETURNING *`,
        [id, status, externalReference ?? null, submittedDate ?? null, paidDate ?? null, notes ?? null, t.membershipId]
      );

      let autoTreasury = null;
      if (status === 'pago' && Number(updRes.rows[0].payable_amount ?? 0) > 0) {
        const payDate = String(updRes.rows[0].paid_date ?? new Date().toLocaleDateString('en-CA', { timeZone: 'Africa/Maputo' })).slice(0, 10);
        autoTreasury = await recordAutoTreasuryMovement(client, {
          companyId: t.companyId,
          membershipId: t.membershipId,
          movementType: 'saida',
          movementDate: payDate,
          amount: Number(updRes.rows[0].payable_amount),
          method: 'transferencia',
          description: `Pagamento fiscal ${cur.tax_type} (${cur.period_key})`,
          reference: updRes.rows[0].external_reference ?? `${cur.tax_type}-${cur.period_key}`,
          sourceEntity: 'tax_obligations',
          sourceId: id,
        });
      }

      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: `tax_obligation.status_${status}`,
        entityType: 'tax_obligation',
        entityId: id,
        before: { status: cur.status, external_reference: cur.external_reference },
        after: { status, external_reference: updRes.rows[0].external_reference, single_user_override: singleUserOverride, autoTreasury },
        reason: singleUserOverride ? 'Excepção auditada: único utilizador activo.' : null,
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });

      return updRes.rows[0];
    });

    res.json(updated);
  } catch (err) {
    const e = err as Error & { status?: number };
    res.status(e.status ?? 400).json({ error: e.message });
  }
});

router.post(
  '/taxes/obligations/:id/attachment/:kind',
  requireTenant,
  requirePermission('impostos', 'can_edit'),
  uploadDoc.single('file'),
  async (req: AuthenticatedRequest, res) => {
    const id = String(req.params.id);
    const kind = String(req.params.kind);
    if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
    if (kind !== 'guide' && kind !== 'receipt') {
      return res.status(400).json({ error: 'Tipo de anexo inválido (use guide ou receipt).' });
    }
    const file = req.file;
    if (!file) return res.status(400).json({ error: 'Envie um ficheiro (PDF, PNG, JPEG ou WEBP).' });
    if (!ALLOWED_ATTACHMENT_MIMES.has(file.mimetype)) {
      return res.status(400).json({ error: 'Formato não permitido. Aceites: PDF, PNG, JPEG e WEBP.' });
    }
    const t = req.tenant!;

    try {
      const result = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
        const curRes = await client.query(`SELECT id, tax_type, period_key FROM tax_obligations WHERE id = $1`, [id]);
        if (!curRes.rowCount) throw Object.assign(new Error('Obrigação fiscal não encontrada.'), { status: 404 });

        const storageKey = `tax/${t.companyId}/${id}/${kind}-${crypto.randomUUID()}`;
        const sha = sha256Hex(file.buffer);
        const fRes = await client.query(
          `INSERT INTO company_files (
             company_id, storage_driver, storage_key, original_name, mime_type, size_bytes, sha256, category, blob_data, uploaded_by_membership_id
           ) VALUES ($1, 'pg', $2, $3, $4, $5, $6, 'legal_doc', $7, $8)
           RETURNING id, original_name`,
          [t.companyId, storageKey, file.originalname, file.mimetype, file.size, sha, file.buffer, t.membershipId]
        );
        const fileId = fRes.rows[0].id;

        const column = kind === 'guide' ? 'guide_file_id' : 'receipt_file_id';
        await client.query(`UPDATE tax_obligations SET ${column} = $2 WHERE id = $1`, [id, fileId]);

        await writeAuditLog(client, {
          companyId: t.companyId,
          actorMembershipId: t.membershipId,
          actorEmail: t.email,
          action: `tax_obligation.attach_${kind}`,
          entityType: 'tax_obligation',
          entityId: id,
          after: { file_id: fileId, filename: file.originalname, sha256: sha },
          ipPrefix: req.ipPrefix,
          requestId: req.requestId,
        });

        return { fileId, fileName: fRes.rows[0].original_name };
      });
      res.status(201).json(result);
    } catch (err) {
      const e = err as Error & { status?: number };
      res.status(e.status ?? 400).json({ error: e.message });
    }
  }
);

router.get('/taxes/obligations/:id/export-csv', requireTenant, requirePermission('impostos', 'can_export'), async (req: AuthenticatedRequest, res) => {
  const id = String(req.params.id);
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;

  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const oRes = await client.query(`SELECT * FROM tax_obligations WHERE id = $1`, [id]);
    if (!oRes.rowCount) return null;
    const iRes = await client.query(
      `SELECT source_type, source_ref, source_date::text AS source_date, description, base_amount, tax_amount
       FROM tax_obligation_items WHERE obligation_id = $1 ORDER BY source_date ASC NULLS LAST, source_ref ASC`,
      [id]
    );
    return { obligation: oRes.rows[0], items: iRes.rows };
  });

  if (!data) return res.status(404).json({ error: 'Obrigação fiscal não encontrada.' });

  const header = ['Imposto', 'Período', 'Estado', 'Origem', 'Referência', 'Data', 'Descrição', 'Base (MT)', 'Imposto (MT)'].map(sanitizeCsvCell).join(';');
  const rows = data.items.map((it) =>
    [
      data.obligation.tax_type,
      data.obligation.period_key,
      data.obligation.status,
      it.source_type,
      it.source_ref,
      it.source_date ?? '',
      it.description,
      Number(it.base_amount).toFixed(2),
      Number(it.tax_amount).toFixed(2),
    ].map(sanitizeCsvCell).join(';')
  );
  const csv = '\uFEFF' + [header, ...rows].join('\r\n');
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="mapa-${data.obligation.tax_type}-${data.obligation.period_key}.csv"`);
  res.send(csv);
});

const ALLOWED_TAX_EXPORT_TYPES = new Set<string>(['IVA', 'ISPC', 'IRPS', 'IRPC', 'INSS', 'RETENCAO']);
const ALLOWED_TAX_EXPORT_STATUSES = new Set<string>(['por_preparar', 'preparado', 'submetido', 'pago']);

// Exportação avançada consolidada (Excel .xlsx / PDF .pdf) do resumo de impostos e obrigações AT
router.get('/taxes/summary/export', requireTenant, requirePermission('impostos', 'can_export'), async (req: AuthenticatedRequest, res) => {
  const rawFormat = String(req.query.format ?? 'pdf').trim().toLowerCase();
  const format: 'xlsx' | 'pdf' = rawFormat === 'xlsx' ? 'xlsx' : 'pdf';
  const year = typeof req.query.year === 'string' && /^\d{4}$/.test(req.query.year.trim())
    ? req.query.year.trim()
    : null;
  const period = typeof req.query.period === 'string' && /^\d{4}-(0[1-9]|1[0-2])$/.test(req.query.period.trim())
    ? req.query.period.trim()
    : null;
  const taxType = typeof req.query.taxType === 'string' && ALLOWED_TAX_EXPORT_TYPES.has(req.query.taxType.trim())
    ? req.query.taxType.trim()
    : null;
  const status = typeof req.query.status === 'string' && ALLOWED_TAX_EXPORT_STATUSES.has(req.query.status.trim())
    ? req.query.status.trim()
    : null;

  const t = req.tenant!;

  const whereClauses: string[] = [];
  const params: unknown[] = [];
  if (period) {
    params.push(`${period}%`);
    whereClauses.push(`o.period_key LIKE $${params.length}`);
  } else if (year) {
    params.push(`${year}%`);
    whereClauses.push(`o.period_key LIKE $${params.length}`);
  }
  if (taxType) {
    params.push(taxType);
    whereClauses.push(`o.tax_type = $${params.length}`);
  }
  if (status) {
    params.push(status);
    whereClauses.push(`o.status = $${params.length}`);
  }
  const whereSql = whereClauses.length > 0 ? `WHERE ${whereClauses.join(' AND ')}` : '';

  // Intervalo de datas para o resumo de facturação e-Declaração AT
  let atStart = `${new Date().getFullYear()}-01-01`;
  let atEnd = `${new Date().getFullYear()}-12-31`;
  if (period) {
    const [yy, mm] = period.split('-').map(Number);
    const lastDay = new Date(Date.UTC(yy, mm, 0)).getUTCDate();
    atStart = `${period}-01`;
    atEnd = `${period}-${String(lastDay).padStart(2, '0')}`;
  } else if (year) {
    atStart = `${year}-01-01`;
    atEnd = `${year}-12-31`;
  }

  const filterParts: string[] = [];
  if (period) filterParts.push(`Período: ${period}`);
  else if (year) filterParts.push(`Ano: ${year}`);
  else filterParts.push('Todos os períodos');
  if (taxType) filterParts.push(`Imposto: ${taxType}`);
  if (status) filterParts.push(`Estado: ${status}`);
  const filterLabel = filterParts.join(' · ');

  try {
    const exportPayload = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const [compRes, oblRes, atRes] = await Promise.all([
        client.query<TaxExportCompany>(
          `SELECT name, legal_name, nuit, tax_regime, address, city, province
           FROM companies WHERE id = $1`,
          [t.companyId]
        ),
        client.query(
          `SELECT o.id, o.tax_type, o.frequency, o.period_key, o.status,
                  o.tax_base_amount, o.computed_amount, o.credit_amount, o.payable_amount,
                  o.due_date::text AS due_date, o.verification_status,
                  o.external_reference, o.submitted_date::text AS submitted_date,
                  o.paid_date::text AS paid_date, o.notes,
                  (SELECT count(*)::int FROM tax_obligation_items i WHERE i.obligation_id = o.id) AS items_count
           FROM tax_obligations o
           ${whereSql}
           ORDER BY o.period_key DESC, o.tax_type ASC`,
          params
        ),
        client.query(
          `SELECT COALESCE(s.doc_number, s.doc_type) AS doc_number,
                  s.doc_type,
                  s.issue_date::text AS issue_date,
                  s.status,
                  s.currency,
                  c.name AS customer_name,
                  c.nuit AS customer_nuit,
                  s.subtotal,
                  s.tax_total,
                  s.grand_total
           FROM sales_documents s
           JOIN customers c ON c.id = s.customer_id
           WHERE s.status IN ('issued', 'void_by_credit')
             AND s.doc_type IN ('factura', 'factura_recibo', 'talao_venda', 'nota_credito', 'nota_debito')
             AND s.issue_date BETWEEN $1 AND $2
           ORDER BY s.issue_date ASC, s.doc_number ASC`,
          [atStart, atEnd]
        ),
      ]);

      const company = compRes.rows[0];
      if (!company) throw new Error('Empresa não encontrada.');

      const obligations: TaxExportObligation[] = oblRes.rows.map((r) => ({
        id: String(r.id),
        tax_type: r.tax_type,
        frequency: r.frequency,
        period_key: String(r.period_key),
        status: r.status,
        tax_base_amount: Number(r.tax_base_amount ?? 0),
        computed_amount: Number(r.computed_amount ?? 0),
        credit_amount: Number(r.credit_amount ?? 0),
        payable_amount: Number(r.payable_amount ?? 0),
        due_date: r.due_date ? String(r.due_date) : null,
        verification_status: r.verification_status,
        external_reference: r.external_reference ? String(r.external_reference) : null,
        submitted_date: r.submitted_date ? String(r.submitted_date) : null,
        paid_date: r.paid_date ? String(r.paid_date) : null,
        notes: r.notes ? String(r.notes) : null,
        items_count: Number(r.items_count ?? 0),
      }));

      let items: TaxExportItem[] = [];
      if (obligations.length > 0) {
        const oblIds = obligations.map((o) => o.id);
        const itemsRes = await client.query(
          `SELECT i.obligation_id, o.tax_type, o.period_key,
                  i.source_type, i.source_ref, i.source_date::text AS source_date,
                  i.description, i.base_amount, i.tax_amount
           FROM tax_obligation_items i
           JOIN tax_obligations o ON o.id = i.obligation_id
           WHERE i.obligation_id = ANY($1::uuid[])
           ORDER BY o.period_key DESC, o.tax_type ASC, i.source_date ASC NULLS LAST, i.source_ref ASC`,
          [oblIds]
        );
        items = itemsRes.rows.map((it) => ({
          obligation_id: String(it.obligation_id),
          tax_type: String(it.tax_type),
          period_key: String(it.period_key),
          source_type: String(it.source_type),
          source_ref: String(it.source_ref),
          source_date: it.source_date ? String(it.source_date) : null,
          description: String(it.description ?? ''),
          base_amount: Number(it.base_amount ?? 0),
          tax_amount: Number(it.tax_amount ?? 0),
        }));
      }

      const atDocuments: TaxExportAtDocument[] = atRes.rows.map((d) => ({
        doc_number: String(d.doc_number),
        doc_type: String(d.doc_type),
        issue_date: String(d.issue_date),
        status: String(d.status),
        currency: String(d.currency || 'MZN'),
        customer_name: String(d.customer_name),
        customer_nuit: d.customer_nuit ? String(d.customer_nuit) : null,
        subtotal: Number(d.subtotal ?? 0),
        tax_total: Number(d.tax_total ?? 0),
        grand_total: Number(d.grand_total ?? 0),
      }));

      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: `tax_summary.export_${format}`,
        entityType: 'tax_obligations',
        entityId: null,
        after: { format, year, period, taxType, status, obligationsCount: obligations.length, atDocsCount: atDocuments.length },
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });

      return {
        company,
        filterLabel,
        generatedAtIso: new Date().toISOString(),
        obligations,
        items,
        atDocuments,
      };
    });

    const slug = period ?? year ?? 'todos';
    if (format === 'xlsx') {
      const buffer = await buildTaxSummaryWorkbook(exportPayload);
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
      res.setHeader('Content-Disposition', `attachment; filename="resumo-fiscal-at-${exportPayload.company.nuit}-${slug}.xlsx"`);
      return res.send(buffer);
    }

    const pdfBuffer = buildTaxSummaryPdf(exportPayload);
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `attachment; filename="resumo-fiscal-at-${exportPayload.company.nuit}-${slug}.pdf"`);
    return res.send(pdfBuffer);
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao exportar resumo fiscal.' });
  }
});

// Exportação avançada (Excel .xlsx) de uma obrigação fiscal individual
router.get('/taxes/obligations/:id/export-xlsx', requireTenant, requirePermission('impostos', 'can_export'), async (req: AuthenticatedRequest, res) => {
  const id = String(req.params.id);
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;

  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const [compRes, oRes, iRes] = await Promise.all([
      client.query<TaxExportCompany>(`SELECT name, legal_name, nuit, tax_regime, address, city, province FROM companies WHERE id = $1`, [t.companyId]),
      client.query(
        `SELECT id, tax_type, frequency, period_key, status, tax_base_amount, computed_amount, credit_amount,
                payable_amount, due_date::text AS due_date, verification_status, external_reference,
                submitted_date::text AS submitted_date, paid_date::text AS paid_date, notes, explanation_json
         FROM tax_obligations WHERE id = $1`,
        [id]
      ),
      client.query(
        `SELECT obligation_id, source_type, source_ref, source_date::text AS source_date, description, base_amount, tax_amount
         FROM tax_obligation_items WHERE obligation_id = $1 ORDER BY source_date ASC NULLS LAST, source_ref ASC`,
        [id]
      ),
    ]);
    if (!oRes.rowCount || !compRes.rowCount) return null;
    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: 'tax_obligation.export_xlsx',
      entityType: 'tax_obligation',
      entityId: id,
      after: { tax_type: oRes.rows[0].tax_type, period_key: oRes.rows[0].period_key, items_count: iRes.rows.length },
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });
    return { company: compRes.rows[0], obligation: oRes.rows[0], items: iRes.rows };
  });

  if (!data) return res.status(404).json({ error: 'Obrigação fiscal não encontrada.' });
  const o = data.obligation;
  const obl: TaxExportObligation = {
    id: String(o.id),
    tax_type: o.tax_type,
    frequency: o.frequency,
    period_key: String(o.period_key),
    status: o.status,
    tax_base_amount: Number(o.tax_base_amount ?? 0),
    computed_amount: Number(o.computed_amount ?? 0),
    credit_amount: Number(o.credit_amount ?? 0),
    payable_amount: Number(o.payable_amount ?? 0),
    due_date: o.due_date ? String(o.due_date) : null,
    verification_status: o.verification_status,
    external_reference: o.external_reference ? String(o.external_reference) : null,
    submitted_date: o.submitted_date ? String(o.submitted_date) : null,
    paid_date: o.paid_date ? String(o.paid_date) : null,
    notes: o.notes ? String(o.notes) : null,
    items_count: data.items.length,
    explanation_json: o.explanation_json ?? null,
  };
  const items: TaxExportItem[] = data.items.map((it) => ({
    obligation_id: String(it.obligation_id),
    tax_type: obl.tax_type,
    period_key: obl.period_key,
    source_type: String(it.source_type),
    source_ref: String(it.source_ref),
    source_date: it.source_date ? String(it.source_date) : null,
    description: String(it.description ?? ''),
    base_amount: Number(it.base_amount ?? 0),
    tax_amount: Number(it.tax_amount ?? 0),
  }));

  const buffer = await buildSingleObligationWorkbook(data.company, obl, items, new Date().toISOString());
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="dossier-${obl.tax_type}-${obl.period_key}.xlsx"`);
  return res.send(buffer);
});

// Exportação avançada (PDF .pdf) de uma obrigação fiscal individual
router.get('/taxes/obligations/:id/export-pdf', requireTenant, requirePermission('impostos', 'can_export'), async (req: AuthenticatedRequest, res) => {
  const id = String(req.params.id);
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;

  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const [compRes, oRes, iRes] = await Promise.all([
      client.query<TaxExportCompany>(`SELECT name, legal_name, nuit, tax_regime, address, city, province FROM companies WHERE id = $1`, [t.companyId]),
      client.query(
        `SELECT id, tax_type, frequency, period_key, status, tax_base_amount, computed_amount, credit_amount,
                payable_amount, due_date::text AS due_date, verification_status, external_reference,
                submitted_date::text AS submitted_date, paid_date::text AS paid_date, notes, explanation_json
         FROM tax_obligations WHERE id = $1`,
        [id]
      ),
      client.query(
        `SELECT obligation_id, source_type, source_ref, source_date::text AS source_date, description, base_amount, tax_amount
         FROM tax_obligation_items WHERE obligation_id = $1 ORDER BY source_date ASC NULLS LAST, source_ref ASC`,
        [id]
      ),
    ]);
    if (!oRes.rowCount || !compRes.rowCount) return null;
    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: 'tax_obligation.export_pdf',
      entityType: 'tax_obligation',
      entityId: id,
      after: { tax_type: oRes.rows[0].tax_type, period_key: oRes.rows[0].period_key, items_count: iRes.rows.length },
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });
    return { company: compRes.rows[0], obligation: oRes.rows[0], items: iRes.rows };
  });

  if (!data) return res.status(404).json({ error: 'Obrigação fiscal não encontrada.' });
  const o = data.obligation;
  const obl: TaxExportObligation = {
    id: String(o.id),
    tax_type: o.tax_type,
    frequency: o.frequency,
    period_key: String(o.period_key),
    status: o.status,
    tax_base_amount: Number(o.tax_base_amount ?? 0),
    computed_amount: Number(o.computed_amount ?? 0),
    credit_amount: Number(o.credit_amount ?? 0),
    payable_amount: Number(o.payable_amount ?? 0),
    due_date: o.due_date ? String(o.due_date) : null,
    verification_status: o.verification_status,
    external_reference: o.external_reference ? String(o.external_reference) : null,
    submitted_date: o.submitted_date ? String(o.submitted_date) : null,
    paid_date: o.paid_date ? String(o.paid_date) : null,
    notes: o.notes ? String(o.notes) : null,
    items_count: data.items.length,
    explanation_json: o.explanation_json ?? null,
  };
  const items: TaxExportItem[] = data.items.map((it) => ({
    obligation_id: String(it.obligation_id),
    tax_type: obl.tax_type,
    period_key: obl.period_key,
    source_type: String(it.source_type),
    source_ref: String(it.source_ref),
    source_date: it.source_date ? String(it.source_date) : null,
    description: String(it.description ?? ''),
    base_amount: Number(it.base_amount ?? 0),
    tax_amount: Number(it.tax_amount ?? 0),
  }));

  const pdfBuffer = buildSingleObligationPdf(data.company, obl, items, new Date().toISOString());
  res.setHeader('Content-Type', 'application/pdf');
  res.setHeader('Content-Disposition', `attachment; filename="dossier-${obl.tax_type}-${obl.period_key}.pdf"`);
  return res.send(pdfBuffer);
});

// =========================================================================
// M14. RELATORIOS CONSOLIDADOS (EXCEL / CSV / PDF)
// =========================================================================

const CATEGORY_MODULE_MAP: Record<ReportCategory, ModuleKey> = {
  rh: 'pessoas',
  salarios: 'salarios',
  vendas: 'vendas',
  despesas: 'compras',
  caixa: 'dinheiro',
  contabilidade: 'contabilidade',
  impostos: 'impostos',
};

async function buildReportDataset(
  client: import('pg').PoolClient,
  category: ReportCategory,
  startDate: string,
  endDate: string
): Promise<{
  title: string;
  columns: string[];
  rows: Array<Array<string | number>>;
  totals?: Record<string, number>;
  note?: string;
}> {
  if (category === 'rh') {
    const r = await client.query(
      `SELECT e.employee_code, e.full_name, COALESCE(d.name, '—') AS department,
              COALESCE(j.name, '—') AS job_title, e.status, e.is_foreign,
              e.hire_date::text AS hire_date
       FROM employees e
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN job_titles j ON j.id = e.job_title_id
       ORDER BY e.full_name ASC`
    );
    return {
      title: 'Relatório de colaboradores e estrutura',
      columns: ['Código', 'Nome', 'Departamento', 'Cargo', 'Estado', 'Estrangeiro', 'Admissão'],
      rows: r.rows.map((x) => [x.employee_code, x.full_name, x.department, x.job_title, x.status, x.is_foreign ? 'Sim' : 'Não', x.hire_date ?? '—']),
      totals: { totalColaboradores: r.rows.length },
    };
  }

  if (category === 'salarios') {
    const startMonth = startDate.slice(0, 7);
    const endMonth = endDate.slice(0, 7);
    const r = await client.query(
      `SELECT period_month, run_type, status, employee_count, total_gross, total_irps,
              total_inss_employee, total_inss_employer, total_net
       FROM payroll_runs
       WHERE period_month BETWEEN $1 AND $2
       ORDER BY period_month DESC, created_at DESC`,
      [startMonth, endMonth]
    );
    const totalGross = r.rows.reduce((s, x) => s + Number(x.total_gross), 0);
    const totalNet = r.rows.reduce((s, x) => s + Number(x.total_net), 0);
    return {
      title: `Relatório de folhas salariais (${startMonth} a ${endMonth})`,
      columns: ['Mês', 'Tipo', 'Estado', 'Colaboradores', 'Bruto (MT)', 'IRPS (MT)', 'INSS Trab. (MT)', 'INSS Emp. (MT)', 'Líquido (MT)'],
      rows: r.rows.map((x) => [
        x.period_month, x.run_type, x.status, Number(x.employee_count),
        Number(x.total_gross), Number(x.total_irps), Number(x.total_inss_employee),
        Number(x.total_inss_employer), Number(x.total_net),
      ]),
      totals: { totalGross: Math.round(totalGross * 100) / 100, totalNet: Math.round(totalNet * 100) / 100 },
    };
  }

  if (category === 'vendas') {
    const r = await client.query(
      `SELECT COALESCE(s.doc_number, 'RASCUNHO') AS doc_number, s.doc_type, s.issue_date::text AS issue_date,
              c.name AS customer_name, s.status, s.payment_status,
              s.subtotal, s.tax_total, s.grand_total, s.amount_paid
       FROM sales_documents s
       JOIN customers c ON c.id = s.customer_id
       WHERE s.issue_date BETWEEN $1 AND $2
       ORDER BY s.issue_date DESC, s.doc_number DESC`,
      [startDate, endDate]
    );
    const total = r.rows.reduce((s, x) => s + Number(x.grand_total), 0);
    const paid = r.rows.reduce((s, x) => s + Number(x.amount_paid), 0);
    return {
      title: `Relatório de vendas (${startDate} a ${endDate})`,
      columns: ['Número', 'Tipo', 'Data', 'Cliente', 'Estado', 'Cobrança', 'Subtotal (MT)', 'IVA (MT)', 'Total (MT)', 'Recebido (MT)'],
      rows: r.rows.map((x) => [
        x.doc_number, x.doc_type, x.issue_date, x.customer_name, x.status, x.payment_status,
        Number(x.subtotal), Number(x.tax_total), Number(x.grand_total), Number(x.amount_paid),
      ]),
      totals: { totalFacturado: Math.round(total * 100) / 100, totalRecebido: Math.round(paid * 100) / 100 },
    };
  }

  if (category === 'despesas') {
    const r = await client.query(
      `SELECT COALESCE(p.doc_number, p.supplier_doc_number, 'S/N') AS doc_number, p.doc_type,
              p.issue_date::text AS issue_date, s.name AS supplier_name, p.category, p.status,
              p.subtotal, p.deductible_vat, p.wht_amount, p.net_payable, p.amount_paid
       FROM purchase_documents p
       JOIN suppliers s ON s.id = p.supplier_id
       WHERE p.issue_date BETWEEN $1 AND $2
       ORDER BY p.issue_date DESC`,
      [startDate, endDate]
    );
    const total = r.rows.reduce((s, x) => s + Number(x.net_payable), 0);
    return {
      title: `Relatório de compras e despesas (${startDate} a ${endDate})`,
      columns: ['Número', 'Tipo', 'Data', 'Fornecedor', 'Categoria', 'Estado', 'Subtotal (MT)', 'IVA Ded. (MT)', 'Retenção (MT)', 'A pagar (MT)', 'Pago (MT)'],
      rows: r.rows.map((x) => [
        x.doc_number, x.doc_type, x.issue_date, x.supplier_name, x.category, x.status,
        Number(x.subtotal), Number(x.deductible_vat), Number(x.wht_amount), Number(x.net_payable), Number(x.amount_paid),
      ]),
      totals: { totalAPagar: Math.round(total * 100) / 100 },
    };
  }

  if (category === 'caixa') {
    const r = await client.query(
      `SELECT m.movement_date::text AS movement_date, a.code AS account_code, a.name AS account_name,
              m.movement_type, m.description, m.reference, m.amount_mzn, m.reconciled
       FROM treasury_movements m
       JOIN treasury_accounts a ON a.id = m.account_id
       WHERE m.movement_date BETWEEN $1 AND $2
       ORDER BY m.movement_date DESC, m.created_at DESC`,
      [startDate, endDate]
    );
    const inflows = r.rows.filter((x) => x.movement_type === 'entrada').reduce((s, x) => s + Number(x.amount_mzn), 0);
    const outflows = r.rows.filter((x) => x.movement_type === 'saida').reduce((s, x) => s + Number(x.amount_mzn), 0);
    return {
      title: `Relatório de tesouraria e caixa (${startDate} a ${endDate})`,
      columns: ['Data', 'Conta', 'Nome da conta', 'Tipo', 'Descrição', 'Referência', 'Valor (MT)', 'Reconciliado'],
      rows: r.rows.map((x) => [
        x.movement_date, x.account_code, x.account_name, x.movement_type, x.description,
        x.reference ?? '—', Number(x.amount_mzn), x.reconciled ? 'Sim' : 'Não',
      ]),
      totals: { entradas: Math.round(inflows * 100) / 100, saidas: Math.round(outflows * 100) / 100 },
    };
  }

  if (category === 'contabilidade') {
    const r = await client.query(
      `SELECT a.code, a.name, a.account_class,
              COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN l.debit ELSE 0 END), 0)::numeric(16,2) AS debit,
              COALESCE(SUM(CASE WHEN e.id IS NOT NULL THEN l.credit ELSE 0 END), 0)::numeric(16,2) AS credit
       FROM chart_of_accounts a
       LEFT JOIN journal_entry_lines l ON l.account_id = a.id
       LEFT JOIN journal_entries e ON e.id = l.entry_id AND e.status = 'posted' AND e.entry_date BETWEEN $1 AND $2
       GROUP BY a.id, a.code, a.name, a.account_class
       ORDER BY a.code ASC`,
      [startDate, endDate]
    );
    const totalDebit = r.rows.reduce((s, x) => s + Number(x.debit), 0);
    const totalCredit = r.rows.reduce((s, x) => s + Number(x.credit), 0);
    return {
      title: `Balancete de verificação (${startDate} a ${endDate})`,
      columns: ['Código', 'Conta', 'Classe', 'Débito (MT)', 'Crédito (MT)', 'Saldo (MT)'],
      rows: r.rows.map((x) => [
        x.code, x.name, x.account_class, Number(x.debit), Number(x.credit),
        Math.round((Number(x.debit) - Number(x.credit)) * 100) / 100,
      ]),
      totals: { totalDebit: Math.round(totalDebit * 100) / 100, totalCredit: Math.round(totalCredit * 100) / 100 },
      note: r.rows.length === 0 ? 'Plano de contas PGC ainda não importado.' : undefined,
    };
  }

  // impostos
  const r = await client.query(
    `SELECT tax_type, period_key, status, tax_base_amount, computed_amount, credit_amount,
            payable_amount, due_date::text AS due_date, external_reference, verification_status
     FROM tax_obligations
     ORDER BY period_key DESC, tax_type ASC`
  );
  const payable = r.rows.reduce((s, x) => s + Number(x.payable_amount), 0);
  return {
    title: 'Relatório de obrigações fiscais',
    columns: ['Imposto', 'Período', 'Estado', 'Base (MT)', 'Apurado (MT)', 'Crédito (MT)', 'A pagar (MT)', 'Prazo', 'Ref. manual', 'Validação'],
    rows: r.rows.map((x) => [
      x.tax_type, x.period_key, x.status, Number(x.tax_base_amount), Number(x.computed_amount),
      Number(x.credit_amount), Number(x.payable_amount), x.due_date ?? 'Por confirmar',
      x.external_reference ?? '—', x.verification_status === 'confirmado' ? 'Confirmado' : 'Por confirmar',
    ]),
    totals: { totalAPagar: Math.round(payable * 100) / 100 },
  };
}

function resolveAllowedCategories(tenant: NonNullable<AuthenticatedRequest['tenant']>): ReportCategory[] {
  if (tenant.role === 'admin') return [...REPORT_CATEGORIES];
  return REPORT_CATEGORIES.filter((cat) => tenant.permissions[CATEGORY_MODULE_MAP[cat]]?.can_view);
}

router.get('/reports/overview', requireTenant, requirePermission('relatorios', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const allowedCategories = resolveAllowedCategories(t);

  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const [templatesRes, docsRes] = await Promise.all([
      client.query(`SELECT * FROM document_templates ORDER BY is_active DESC, name ASC`),
      client.query(
        `SELECT id, template_id, doc_code, title, category, recipient_name, body_text,
                verification_code, sha256_hash, status, signed_by_name, signed_at, signature_hash, created_at
         FROM issued_report_documents
         ORDER BY created_at DESC
         LIMIT 100`
      ),
    ]);
    return {
      allowedCategories: allowedCategories.map((key) => ({ key, label: REPORT_CATEGORY_LABELS[key] })),
      templates: templatesRes.rows,
      documents: docsRes.rows,
      allowedVariables: ALLOWED_TEMPLATE_VARIABLES,
      digitalSignatureStatus: 'Assinatura interna com QR (Certificação qualificada Lei 3/2017 / SCDM: Actualização futura)',
    };
  });

  res.json(data);
});

router.get('/reports/data', requireTenant, requirePermission('relatorios', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const category = String(req.query.category ?? '') as ReportCategory;
  if (!REPORT_CATEGORIES.includes(category)) {
    return res.status(400).json({ error: 'Categoria de relatório inválida.' });
  }
  const allowed = resolveAllowedCategories(t);
  if (!allowed.includes(category)) {
    return res.status(403).json({ error: 'Sem permissão para consultar estes dados.' });
  }

  const now = new Date();
  const startDate = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.startDate ?? ''))
    ? String(req.query.startDate)
    : `${now.getFullYear()}-01-01`;
  const endDate = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.endDate ?? ''))
    ? String(req.query.endDate)
    : now.toISOString().slice(0, 10);

  const dataset = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, (client) =>
    buildReportDataset(client, category, startDate, endDate)
  );
  res.json({ category, startDate, endDate, ...dataset });
});

router.get('/reports/export', requireTenant, requirePermission('relatorios', 'can_export'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const category = String(req.query.category ?? '') as ReportCategory;
  const format = String(req.query.format ?? 'csv');
  if (!REPORT_CATEGORIES.includes(category)) {
    return res.status(400).json({ error: 'Categoria de relatório inválida.' });
  }
  const allowed = resolveAllowedCategories(t);
  if (!allowed.includes(category)) {
    return res.status(403).json({ error: 'Sem permissão para exportar estes dados.' });
  }

  const now = new Date();
  const startDate = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.startDate ?? ''))
    ? String(req.query.startDate)
    : `${now.getFullYear()}-01-01`;
  const endDate = /^\d{4}-\d{2}-\d{2}$/.test(String(req.query.endDate ?? ''))
    ? String(req.query.endDate)
    : now.toISOString().slice(0, 10);

  const dataset = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const ds = await buildReportDataset(client, category, startDate, endDate);
    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: `report.export_${format}`,
      entityType: 'report',
      after: { category, format, startDate, endDate, rows: ds.rows.length },
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });
    return ds;
  });

  if (format === 'xlsx') {
    const wb = new ExcelJS.Workbook();
    wb.creator = 'OST Business360';
    const sheet = wb.addWorksheet(REPORT_CATEGORY_LABELS[category].slice(0, 30));
    sheet.addRow([dataset.title]);
    sheet.addRow([`Período: ${startDate} a ${endDate}`]);
    sheet.addRow([]);
    const headerRow = sheet.addRow(dataset.columns);
    headerRow.font = { bold: true };
    for (const r of dataset.rows) {
      sheet.addRow(r);
    }
    const buf = await wb.xlsx.writeBuffer();
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="relatorio-${category}-${startDate}-${endDate}.xlsx"`);
    return res.send(Buffer.from(buf));
  }

  const csvLines = [
    dataset.columns.map(sanitizeCsvCell).join(';'),
    ...dataset.rows.map((r) => r.map(sanitizeCsvCell).join(';')),
  ];
  res.setHeader('Content-Type', 'text/csv; charset=utf-8');
  res.setHeader('Content-Disposition', `attachment; filename="relatorio-${category}-${startDate}-${endDate}.csv"`);
  return res.send('\uFEFF' + csvLines.join('\r\n'));
});

// =========================================================================
// M14. MODELOS, EMISSAO, ASSINATURA, CODIGO QR E ARQUIVO PRIVADO
// =========================================================================

router.post('/reports/templates', requireTenant, requirePermission('relatorios', 'can_export'), async (req: AuthenticatedRequest, res) => {
  const parsed = createDocumentTemplateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;

  try {
    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const r = await client.query(
        `INSERT INTO document_templates (company_id, code, name, category, body_template, footer_text, is_active, created_by_membership_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
         RETURNING *`,
        [
          t.companyId,
          parsed.data.code.toUpperCase(),
          parsed.data.name,
          parsed.data.category,
          parsed.data.bodyTemplate,
          parsed.data.footerText ?? null,
          parsed.data.isActive,
          t.membershipId,
        ]
      );
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'document_template.create',
        entityType: 'document_template',
        entityId: r.rows[0].id,
        after: { code: r.rows[0].code, name: r.rows[0].name },
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return r.rows[0];
    });
    res.status(201).json(created);
  } catch (err: unknown) {
    const code = (err as { code?: string }).code;
    const msg = err instanceof Error ? err.message : 'Erro ao criar modelo.';
    const isDup = code === '23505' || msg.includes('unique');
    res.status(isDup ? 409 : 400).json({ error: isDup ? 'Já existe um modelo com esse código.' : msg });
  }
});

router.patch('/reports/templates/:id', requireTenant, requirePermission('relatorios', 'can_export'), async (req: AuthenticatedRequest, res) => {
  const id = String(req.params.id);
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = updateDocumentTemplateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;

  try {
    const updated = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const cur = await client.query(`SELECT * FROM document_templates WHERE id = $1`, [id]);
      if (!cur.rowCount) return null;
      const old = cur.rows[0];
      const r = await client.query(
        `UPDATE document_templates
         SET name = $2, category = $3, body_template = $4, footer_text = $5, is_active = $6
         WHERE id = $1 RETURNING *`,
        [
          id,
          parsed.data.name ?? old.name,
          parsed.data.category ?? old.category,
          parsed.data.bodyTemplate ?? old.body_template,
          parsed.data.footerText !== undefined ? parsed.data.footerText : old.footer_text,
          parsed.data.isActive !== undefined ? parsed.data.isActive : old.is_active,
        ]
      );
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'document_template.update',
        entityType: 'document_template',
        entityId: id,
        after: { name: r.rows[0].name, is_active: r.rows[0].is_active },
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return r.rows[0];
    });
    if (!updated) return res.status(404).json({ error: 'Modelo não encontrado.' });
    res.json(updated);
  } catch (err: unknown) {
    const code = (err as { code?: string }).code;
    const msg = err instanceof Error ? err.message : 'Erro ao actualizar modelo.';
    const isDup = code === '23505' || msg.includes('unique');
    res.status(isDup ? 409 : 400).json({ error: isDup ? 'Já existe um modelo com esse código.' : msg });
  }
});

router.post('/reports/documents', requireTenant, requirePermission('relatorios', 'can_export'), async (req: AuthenticatedRequest, res) => {
  const parsed = issueReportDocumentSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;

  const doc = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const companyRes = await client.query(`SELECT name, nuit, address FROM companies WHERE id = $1`, [t.companyId]);
    const company = companyRes.rows[0];
    const memRes = await client.query(`SELECT full_name FROM company_memberships WHERE id = $1`, [t.membershipId]);
    const signerName = memRes.rows[0]?.full_name ?? 'Utilizador autenticado';

    const todayIso = new Date().toISOString().slice(0, 10);
    const rendered = renderDocumentTemplate(parsed.data.bodyText, {
      empresa_nome: company.name,
      empresa_nuit: company.nuit,
      empresa_endereco: company.address ?? '',
      data_emissao: todayIso,
      destinatario_nome: parsed.data.recipientName ?? '',
      utilizador_nome: signerName,
      ...(parsed.data.variables ?? {}),
    });

    const verificationCode = `OST-${crypto.randomBytes(5).toString('hex').toUpperCase()}`;
    const docCode = `DOC-${todayIso.slice(0, 4)}-${crypto.randomBytes(3).toString('hex').toUpperCase()}`;
    const sha256Hash = sha256Hex(Buffer.from(`${docCode}|${parsed.data.title}|${rendered}`, 'utf8'));
    const status = parsed.data.signNow ? 'signed' : 'draft';
    const signatureHash = parsed.data.signNow
      ? sha256Hex(Buffer.from(`${sha256Hash}|${signerName}|${new Date().toISOString()}`, 'utf8'))
      : null;

    const r = await client.query(
      `INSERT INTO issued_report_documents (
         company_id, template_id, doc_code, title, category, recipient_name,
         body_text, verification_code, sha256_hash, status,
         signed_by_membership_id, signed_by_name, signed_at, signature_hash, created_by_membership_id
       ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15)
       RETURNING *`,
      [
        t.companyId,
        parsed.data.templateId ?? null,
        docCode,
        parsed.data.title,
        parsed.data.category,
        parsed.data.recipientName ?? null,
        rendered,
        verificationCode,
        sha256Hash,
        status,
        parsed.data.signNow ? t.membershipId : null,
        parsed.data.signNow ? signerName : null,
        parsed.data.signNow ? new Date().toISOString() : null,
        signatureHash,
        t.membershipId,
      ]
    );

    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: parsed.data.signNow ? 'report_document.issue_and_sign' : 'report_document.create_draft',
      entityType: 'issued_report_document',
      entityId: r.rows[0].id,
      after: { doc_code: docCode, verification_code: verificationCode, sha256_hash: sha256Hash, status },
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });

    return r.rows[0];
  });

  res.status(201).json(doc);
});

router.post('/reports/documents/:id/sign', requireTenant, requirePermission('relatorios', 'can_export'), async (req: AuthenticatedRequest, res) => {
  const id = String(req.params.id);
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;

  try {
    const updated = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const cur = await client.query(`SELECT * FROM issued_report_documents WHERE id = $1`, [id]);
      if (!cur.rowCount) throw Object.assign(new Error('Documento não encontrado.'), { status: 404 });
      if (cur.rows[0].status !== 'draft') {
        throw Object.assign(new Error('Este documento já foi assinado ou arquivado.'), { status: 409 });
      }
      const memRes = await client.query(`SELECT full_name FROM company_memberships WHERE id = $1`, [t.membershipId]);
      const signerName = memRes.rows[0]?.full_name ?? 'Utilizador autenticado';
      const signedAt = new Date().toISOString();
      const signatureHash = sha256Hex(Buffer.from(`${cur.rows[0].sha256_hash}|${signerName}|${signedAt}`, 'utf8'));

      const r = await client.query(
        `UPDATE issued_report_documents
         SET status = 'signed', signed_by_membership_id = $2, signed_by_name = $3,
             signed_at = $4, signature_hash = $5
         WHERE id = $1 RETURNING *`,
        [id, t.membershipId, signerName, signedAt, signatureHash]
      );

      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'report_document.sign',
        entityType: 'issued_report_document',
        entityId: id,
        after: { status: 'signed', signed_by_name: signerName, signature_hash: signatureHash },
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });

      return r.rows[0];
    });
    res.json(updated);
  } catch (err) {
    const e = err as Error & { status?: number };
    res.status(e.status ?? 400).json({ error: e.message });
  }
});

router.get('/reports/documents/:id/qr', requireTenant, requirePermission('relatorios', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const id = String(req.params.id);
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;

  const doc = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(
      `SELECT doc_code, verification_code, sha256_hash, status FROM issued_report_documents WHERE id = $1`,
      [id]
    );
    return r.rows[0] ?? null;
  });
  if (!doc) return res.status(404).json({ error: 'Documento não encontrado.' });

  const qrPayload = JSON.stringify({
    app: 'OST Business360',
    doc: doc.doc_code,
    code: doc.verification_code,
    sha256: doc.sha256_hash.slice(0, 16),
    status: doc.status,
  });
  const svg = await QRCode.toString(qrPayload, { type: 'svg', width: 220, margin: 1 });
  res.setHeader('Content-Type', 'image/svg+xml; charset=utf-8');
  res.send(svg);
});

router.get('/reports/verify/:code', requireTenant, requirePermission('relatorios', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const code = String(req.params.code).trim().toUpperCase();
  const t = req.tenant!;
  const doc = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const r = await client.query(
      `SELECT id, doc_code, title, category, recipient_name, verification_code, sha256_hash,
              status, signed_by_name, signed_at, created_at
       FROM issued_report_documents
       WHERE verification_code = $1`,
      [code]
    );
    return r.rows[0] ?? null;
  });
  if (!doc) {
    return res.status(404).json({ valid: false, error: 'Código de verificação não encontrado nesta empresa.' });
  }
  res.json({ valid: true, document: doc });
});

// Exportação mensal de facturas electrónicas para portal e-Declaração da AT
// Referência: Aviso n.º 40/AT/DGI/2025 (27/03/2025, art. 27.º CIVA — Regime Geral)
router.get('/sales/export-at-monthly', requireTenant, requirePermission('vendas', 'can_export'), async (req: AuthenticatedRequest, res) => {
  const month = typeof req.query.month === 'string' && /^\d{4}-\d{2}$/.test(req.query.month)
    ? req.query.month
    : new Date().toISOString().slice(0, 7);
  const rawFormat = String(req.query.format ?? 'xml').trim().toLowerCase();
  const format = rawFormat === 'xlsx' ? 'xlsx' : rawFormat === 'csv' ? 'csv' : 'xml';
  const t = req.tenant!;

  const [yStr, mStr] = month.split('-');
  const year = Number(yStr);
  const mon = Number(mStr);
  const startDate = `${month}-01`;
  const lastDay = new Date(Date.UTC(year, mon, 0)).getUTCDate();
  const endDate = `${month}-${String(lastDay).padStart(2, '0')}`;
  // Prazo típico: fim do mês seguinte
  const deadlineDate = new Date(Date.UTC(year, mon + 1, 0)).toISOString().slice(0, 10);

  try {
    const payload = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const [compRes, docsRes] = await Promise.all([
        client.query<{ name: string; nuit: string; tax_regime: string }>(
          `SELECT name, nuit, tax_regime FROM companies WHERE id = $1`,
          [t.companyId]
        ),
        client.query<{
          doc_number: string;
          doc_type: string;
          issue_date: string;
          status: string;
          currency: string;
          subtotal: string;
          tax_total: string;
          grand_total: string;
          customer_name: string;
          customer_nuit: string | null;
        }>(
          `SELECT COALESCE(s.doc_number, s.doc_type) AS doc_number,
                  s.doc_type,
                  s.issue_date::text AS issue_date,
                  s.status,
                  s.currency,
                  s.subtotal,
                  s.tax_total,
                  s.grand_total,
                  c.name AS customer_name,
                  c.nuit AS customer_nuit
           FROM sales_documents s
           JOIN customers c ON c.id = s.customer_id
           WHERE s.status IN ('issued', 'void_by_credit')
             AND s.doc_type IN ('factura', 'factura_recibo', 'talao_venda', 'nota_credito', 'nota_debito')
             AND s.issue_date BETWEEN $1 AND $2
           ORDER BY s.issue_date ASC, s.doc_number ASC`,
          [startDate, endDate]
        ),
      ]);

      const company = compRes.rows[0];
      if (!company) throw new Error('Empresa não encontrada.');

      const invoices = docsRes.rows.map((r) => ({
        docNumber: r.doc_number,
        docType: r.doc_type,
        issueDate: r.issue_date,
        customerName: r.customer_name,
        customerNuit: r.customer_nuit,
        subtotal: Number(r.subtotal),
        taxTotal: Number(r.tax_total),
        grandTotal: Number(r.grand_total),
        currency: r.currency || 'MZN',
        status: r.status,
      }));

      const missingNuitCount = invoices.filter(
        (i) => !i.customerNuit || !/^\d{9}$/.test(i.customerNuit)
      ).length;

      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'sales.export_at_monthly',
        entityType: 'sales_documents',
        entityId: null,
        after: { month, format, documentsCount: invoices.length, missingNuitCount, taxRegime: company.tax_regime },
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });

      return { company, invoices, missingNuitCount };
    });

    const warnings: string[] = [];
    if (payload.company.tax_regime === 'ispc') {
      warnings.push('Empresa em regime ISPC: comunicação mensal ao abrigo do Aviso 40/AT/DGI/2025 aplica-se ao Regime Geral (ISPC isento).');
    }
    if (payload.missingNuitCount > 0) {
      warnings.push(`${payload.missingNuitCount} documento(s) com NUIT de cliente em falta ou inválido.`);
    }

    const filenameBase = `eDeclaracao_AT_${payload.company.nuit}_${month}`;
    let fileBuffer: Buffer;
    let contentType: string;
    let extension: string;

    if (format === 'xlsx') {
      const wb = new ExcelJS.Workbook();
      wb.creator = 'OST Business360';
      const ws = wb.addWorksheet('Comunicacao_Mensal_AT');
      ws.columns = [
        { header: 'NUIT Emitente', key: 'emitter_nuit', width: 16 },
        { header: 'Nº Documento', key: 'doc_number', width: 22 },
        { header: 'Tipo', key: 'doc_type', width: 18 },
        { header: 'Data Emissão', key: 'issue_date', width: 14 },
        { header: 'Estado', key: 'status', width: 14 },
        { header: 'Cliente', key: 'customer_name', width: 32 },
        { header: 'NUIT Cliente', key: 'customer_nuit', width: 16 },
        { header: 'Moeda', key: 'currency', width: 10 },
        { header: 'Base Tributável', key: 'subtotal', width: 16 },
        { header: 'IVA', key: 'tax_total', width: 14 },
        { header: 'Total', key: 'grand_total', width: 16 },
      ];
      ws.getRow(1).font = { bold: true };
      for (const inv of payload.invoices) {
        ws.addRow({
          emitter_nuit: payload.company.nuit,
          doc_number: inv.docNumber,
          doc_type: inv.docType,
          issue_date: inv.issueDate,
          status: inv.status,
          customer_name: inv.customerName,
          customer_nuit: inv.customerNuit ?? '',
          currency: inv.currency,
          subtotal: inv.subtotal,
          tax_total: inv.taxTotal,
          grand_total: inv.grandTotal,
        });
      }
      fileBuffer = Buffer.from(await wb.xlsx.writeBuffer());
      contentType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
      extension = 'xlsx';
    } else if (format === 'csv') {
      const headers = [
        'NUIT_Emitente',
        'Numero_Documento',
        'Tipo',
        'Data_Emissao',
        'Estado',
        'Cliente',
        'NUIT_Cliente',
        'Moeda',
        'Base_Tributavel',
        'IVA',
        'Total',
      ];
      const lines = [
        headers.join(';'),
        ...payload.invoices.map((inv) =>
          [
            sanitizeCsvCell(payload.company.nuit),
            sanitizeCsvCell(inv.docNumber),
            sanitizeCsvCell(inv.docType),
            sanitizeCsvCell(inv.issueDate),
            sanitizeCsvCell(inv.status),
            sanitizeCsvCell(inv.customerName),
            sanitizeCsvCell(inv.customerNuit ?? ''),
            sanitizeCsvCell(inv.currency),
            inv.subtotal.toFixed(2),
            inv.taxTotal.toFixed(2),
            inv.grandTotal.toFixed(2),
          ].join(';')
        ),
      ];
      fileBuffer = Buffer.from(`\uFEFF${lines.join('\n')}\n`, 'utf8');
      contentType = 'text/csv; charset=utf-8';
      extension = 'csv';
    } else {
      const xml = buildAtMonthlyXml({
        companyName: payload.company.name,
        companyNuit: payload.company.nuit,
        taxRegime: payload.company.tax_regime,
        month,
        generatedAtIso: new Date().toISOString(),
        invoices: payload.invoices,
      });
      fileBuffer = Buffer.from(xml, 'utf8');
      contentType = 'application/xml; charset=utf-8';
      extension = 'xml';
    }

    if (fileBuffer.length > 2 * 1024 * 1024) {
      warnings.push('Ficheiro excede 2 MB (limite típico do portal e-Declaração AT). Considere dividir ou exportar em CSV.');
    }

    res.setHeader('Content-Type', contentType);
    res.setHeader('Content-Disposition', `attachment; filename="${filenameBase}.${extension}"`);
    res.setHeader('X-AT-Deadline', deadlineDate);
    res.setHeader('X-AT-Document-Count', String(payload.invoices.length));
    res.setHeader('X-AT-Missing-NUIT-Count', String(payload.missingNuitCount));
    if (warnings.length > 0) {
      res.setHeader('X-AT-Warnings', encodeURIComponent(warnings.join(' | ')));
    }
    return res.send(fileBuffer);
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao exportar e-Declaração AT.' });
  }
});

export default router;
