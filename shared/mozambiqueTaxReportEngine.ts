import type { IspcActivityType, TaxRegime } from './constants.ts';
import type { CalculationExplanation } from './types.ts';
import { calculateIspc, formatMzn } from './mozambiqueTaxEngine.ts';
import type { TaxObligationType } from './taxReportSchemas.ts';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Neutraliza formula injection em exportacoes CSV abertas em Excel/LibreOffice.
 */
export function sanitizeCsvCell(value: unknown): string {
  const raw = value === null || value === undefined ? '' : String(value);
  const safe = /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
  return `"${safe.replace(/"/g, '""')}"`;
}

/**
 * Devolve apenas os impostos aplicaveis ao regime fiscal da empresa (M13).
 */
export function getApplicableTaxTypes(regime: TaxRegime): TaxObligationType[] {
  if (regime === 'ispc') {
    return ['ISPC', 'IRPS', 'INSS', 'RETENCOES'];
  }
  return ['IVA', 'IRPS', 'INSS', 'RETENCOES', 'IRPC'];
}

export interface VatSalesSource {
  id: string;
  docNumber: string;
  docType: string;
  issueDate: string;
  establishmentId: string | null;
  establishmentName: string;
  subtotal: number;
  taxTotal: number;
  grandTotal: number;
}

export interface VatPurchaseSource {
  id: string;
  docNumber: string;
  docType: string;
  issueDate: string;
  supplierName: string;
  subtotal: number;
  deductibleVat: number;
  nonDeductibleVat: number;
}

export interface VatPeriodSummary {
  periodKey: string;
  outputVat: number;
  deductibleInputVat: number;
  nonDeductibleInputVat: number;
  netVat: number; // > 0 a pagar; < 0 credito de imposto
  isCredit: boolean;
  payableAmount: number;
  creditAmount: number;
  totalSalesNet: number;
  totalPurchasesNet: number;
  dueDateIso: string;
  dueRuleLabel: string;
  byEstablishment: Array<{
    establishmentId: string | null;
    establishmentName: string;
    salesNet: number;
    outputVat: number;
    documentCount: number;
  }>;
  traceItems: Array<{
    sourceType: 'sales_document' | 'purchase_document';
    sourceId: string;
    sourceRef: string;
    sourceDate: string;
    description: string;
    baseAmount: number;
    taxAmount: number;
  }>;
  explanation: CalculationExplanation;
}

function getLastDayOfNextMonth(year: number, month: number): string {
  // month 1..12 -> JS Date(year, month + 1, 0) e o ultimo dia do mes seguinte
  const d = new Date(Date.UTC(year, month + 1, 0));
  return d.toISOString().slice(0, 10);
}

function getDayOfNextMonth(year: number, month: number, day: number): string {
  const d = new Date(Date.UTC(year, month, day));
  return d.toISOString().slice(0, 10);
}

export function computeVatPeriodSummary(
  periodKey: string,
  salesDocs: VatSalesSource[],
  purchaseDocs: VatPurchaseSource[]
): VatPeriodSummary {
  const [yearStr, monthStr] = periodKey.split('-');
  const year = Number(yearStr);
  const month = Number(monthStr);

  const byEstMap = new Map<
    string,
    { establishmentId: string | null; establishmentName: string; salesNet: number; outputVat: number; documentCount: number }
  >();

  let totalSalesNet = 0;
  let outputVat = 0;
  const traceItems: VatPeriodSummary['traceItems'] = [];

  for (const s of salesDocs) {
    const sign = s.docType === 'nota_credito' ? -1 : 1;
    const net = round2(sign * s.subtotal);
    const vat = round2(sign * s.taxTotal);
    totalSalesNet = round2(totalSalesNet + net);
    outputVat = round2(outputVat + vat);

    const estKey = s.establishmentId ?? 'sem_estabelecimento';
    const existing = byEstMap.get(estKey) ?? {
      establishmentId: s.establishmentId,
      establishmentName: s.establishmentName || 'Estabelecimento principal',
      salesNet: 0,
      outputVat: 0,
      documentCount: 0,
    };
    existing.salesNet = round2(existing.salesNet + net);
    existing.outputVat = round2(existing.outputVat + vat);
    existing.documentCount += 1;
    byEstMap.set(estKey, existing);

    traceItems.push({
      sourceType: 'sales_document',
      sourceId: s.id,
      sourceRef: s.docNumber,
      sourceDate: s.issueDate,
      description: `${s.docType} · ${s.establishmentName || 'Principal'}`,
      baseAmount: net,
      taxAmount: vat,
    });
  }

  let totalPurchasesNet = 0;
  let deductibleInputVat = 0;
  let nonDeductibleInputVat = 0;

  for (const p of purchaseDocs) {
    totalPurchasesNet = round2(totalPurchasesNet + p.subtotal);
    deductibleInputVat = round2(deductibleInputVat + p.deductibleVat);
    nonDeductibleInputVat = round2(nonDeductibleInputVat + p.nonDeductibleVat);

    traceItems.push({
      sourceType: 'purchase_document',
      sourceId: p.id,
      sourceRef: p.docNumber,
      sourceDate: p.issueDate,
      description: `${p.docType} · ${p.supplierName}`,
      baseAmount: round2(p.subtotal),
      taxAmount: round2(-p.deductibleVat),
    });
  }

  const netVat = round2(outputVat - deductibleInputVat);
  const noOperations = salesDocs.length === 0 && purchaseDocs.length === 0;
  const isCredit = netVat < 0 || noOperations;
  const payableAmount = netVat > 0 ? netVat : 0;
  const creditAmount = netVat < 0 ? round2(Math.abs(netVat)) : 0;

  const dueDateIso = isCredit
    ? getDayOfNextMonth(year, month, 15)
    : getLastDayOfNextMonth(year, month);
  const dueRuleLabel = isCredit
    ? 'Até ao dia 15 do mês seguinte (crédito de imposto ou sem operações)'
    : 'Até ao último dia do mês seguinte (com pagamento)';

  return {
    periodKey,
    outputVat,
    deductibleInputVat,
    nonDeductibleInputVat,
    netVat,
    isCredit,
    payableAmount,
    creditAmount,
    totalSalesNet,
    totalPurchasesNet,
    dueDateIso,
    dueRuleLabel,
    byEstablishment: Array.from(byEstMap.values()),
    traceItems,
    explanation: {
      title: `Apuramento mensal de IVA (${periodKey})`,
      formula: 'IVA apurado = IVA liquidado nas vendas (menos notas de crédito) − IVA dedutível nas compras',
      legalBasis: 'Lei 10/2025 e Código do IVA (BR I Série n.º 248, 29/12/2025)',
      verificationStatus: 'confirmado',
      inputs: [
        { label: 'Base líquida de vendas emitidas', value: formatMzn(totalSalesNet) },
        { label: 'IVA liquidado (vendas)', value: formatMzn(outputVat) },
        { label: 'Base líquida de compras aprovadas', value: formatMzn(totalPurchasesNet) },
        { label: 'IVA dedutível (compras elegíveis)', value: formatMzn(deductibleInputVat) },
        { label: 'IVA não dedutível (informativo)', value: formatMzn(nonDeductibleInputVat) },
      ],
      steps: [
        { label: 'IVA liquidado', detail: `${salesDocs.length} documento(s) de venda emitido(s)`, value: formatMzn(outputVat) },
        { label: '(-) IVA dedutível', detail: `${purchaseDocs.length} documento(s) de compra aprovado(s)`, value: formatMzn(deductibleInputVat) },
        { label: 'Prazo legal', detail: dueRuleLabel, value: dueDateIso },
      ],
      result: {
        label: payableAmount > 0 ? 'IVA a pagar' : creditAmount > 0 ? 'Crédito de IVA a reportar' : 'Sem imposto a pagar',
        value: formatMzn(payableAmount > 0 ? payableAmount : creditAmount),
      },
      notes: [
        'Submissão electrónica à Autoridade Tributária: Não integrado (exporte o mapa e anexe o comprovativo).',
        'Serviços digitais de não residentes: declaração até ao dia 10 do mês seguinte.',
      ],
    },
  };
}

export interface IspcQuarterSummary {
  periodKey: string;
  quarterlyTurnover: number;
  annualCumulativeTurnover: number;
  activityType: IspcActivityType;
  ratePercent: number;
  taxCalculated: number;
  excessAmount: number;
  excessTax: number;
  rawTotal: number;
  payableAmount: number;
  paymentRequired: boolean;
  declarationRequired: boolean;
  exceedsAnnualLimit: boolean;
  explanation: CalculationExplanation;
}

export function computeIspcQuarterSummary(
  periodKey: string,
  quarterlyTurnover: number,
  annualCumulativeTurnover: number,
  activityType: IspcActivityType
): IspcQuarterSummary {
  const effectiveAnnual = Math.max(quarterlyTurnover, annualCumulativeTurnover);
  const res = calculateIspc(quarterlyTurnover, activityType, effectiveAnnual);
  const rawTotal = round2(res.taxCalculated + res.excessTax);
  return {
    periodKey,
    quarterlyTurnover: res.quarterlyTurnover,
    annualCumulativeTurnover: round2(annualCumulativeTurnover),
    activityType,
    ratePercent: res.ratePercent,
    taxCalculated: res.taxCalculated,
    excessAmount: res.excessAmount,
    excessTax: res.excessTax,
    rawTotal,
    payableAmount: res.totalTaxDue,
    paymentRequired: res.paymentRequired,
    declarationRequired: true,
    exceedsAnnualLimit: effectiveAnnual > 4_000_000,
    explanation: res.explanation,
  };
}

export interface WithholdingSummary {
  periodKey: string;
  totalBase: number;
  totalWithheld: number;
  annualIspcAutoInvoiceTotal: number;
  ispcCapExceeded: boolean;
  byRate: Array<{ ratePercent: number; count: number; baseAmount: number; withheldAmount: number }>;
  explanation: CalculationExplanation;
}

export function computeWithholdingSummary(
  periodKey: string,
  regime: TaxRegime,
  items: Array<{ docType: string; subtotal: number; whtRatePercent: number; whtAmount: number }>,
  annualIspcAutoInvoiceTotal = 0
): WithholdingSummary {
  const rateMap = new Map<number, { ratePercent: number; count: number; baseAmount: number; withheldAmount: number }>();
  let totalBase = 0;
  let totalWithheld = 0;

  for (const item of items) {
    if (item.whtAmount <= 0) continue;
    totalBase = round2(totalBase + item.subtotal);
    totalWithheld = round2(totalWithheld + item.whtAmount);
    const rate = round2(item.whtRatePercent);
    const cur = rateMap.get(rate) ?? { ratePercent: rate, count: 0, baseAmount: 0, withheldAmount: 0 };
    cur.count += 1;
    cur.baseAmount = round2(cur.baseAmount + item.subtotal);
    cur.withheldAmount = round2(cur.withheldAmount + item.whtAmount);
    rateMap.set(rate, cur);
  }

  const ispcCapExceeded = regime === 'ispc' && annualIspcAutoInvoiceTotal > 2_500_000;

  return {
    periodKey,
    totalBase,
    totalWithheld,
    annualIspcAutoInvoiceTotal: round2(annualIspcAutoInvoiceTotal),
    ispcCapExceeded,
    byRate: Array.from(rateMap.values()).sort((a, b) => a.ratePercent - b.ratePercent),
    explanation: {
      title: `Retenções na fonte (${periodKey})`,
      formula: 'Retenção = soma das retenções apuradas nas compras/despesas aprovadas do período',
      legalBasis: regime === 'ispc' ? 'Lei 9/2025 (retenção de 5% até 2.500.000 MT/ano)' : 'Lei 12/2025 e Código do IRPC (10% / 20%)',
      verificationStatus: 'por_confirmar',
      inputs: [
        { label: 'Regime da empresa', value: regime.toUpperCase() },
        { label: 'Documentos com retenção', value: String(items.filter((i) => i.whtAmount > 0).length) },
        { label: 'Base tributável agregada', value: formatMzn(totalBase) },
      ],
      steps: Array.from(rateMap.values()).map((r) => ({
        label: `Taxa ${r.ratePercent}%`,
        detail: `${r.count} documento(s) · base ${formatMzn(r.baseAmount)}`,
        value: formatMzn(r.withheldAmount),
      })),
      result: { label: 'Total retido a entregar ao Estado', value: formatMzn(totalWithheld) },
      notes: [
        'Por confirmar: prazos e formulários oficiais específicos de entrega de retenções na fonte.',
        ...(ispcCapExceeded ? ['ATENÇÃO: o acumulado anual de auto-facturas ISPC ultrapassou 2.500.000 MT.'] : []),
      ],
    },
  };
}

/**
 * Converte um texto de modelo com variaveis {{chave}} sem executar codigo nem HTML inseguro.
 */
export function renderDocumentTemplate(
  template: string,
  variables: Record<string, string>
): string {
  return template.replace(/\{\{\s*([a-zA-Z0-9_]+)\s*\}\}/g, (_match, key: string) => {
    const val = variables[key];
    return val !== undefined && val !== '' ? val : `[${key}]`;
  });
}

/**
 * Determina o intervalo [startDate, endDate] inclusivo de um periodKey (AAAA-MM, AAAA-Q1..Q4, AAAA).
 */
export function getPeriodDateRange(periodKey: string): { startDate: string; endDate: string; frequency: 'monthly' | 'quarterly' | 'annual' } {
  const mMatch = periodKey.match(/^(\d{4})-(\d{2})$/);
  if (mMatch) {
    const y = Number(mMatch[1]);
    const m = Number(mMatch[2]);
    if (m < 1 || m > 12) throw new Error('Mês inválido no período.');
    const last = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    return {
      startDate: `${mMatch[1]}-${mMatch[2]}-01`,
      endDate: last,
      frequency: 'monthly',
    };
  }
  const qMatch = periodKey.match(/^(\d{4})-Q([1-4])$/);
  if (qMatch) {
    const y = Number(qMatch[1]);
    const q = Number(qMatch[2]);
    const startMonth = (q - 1) * 3 + 1;
    const endMonth = q * 3;
    const last = new Date(Date.UTC(y, endMonth, 0)).toISOString().slice(0, 10);
    return {
      startDate: `${qMatch[1]}-${String(startMonth).padStart(2, '0')}-01`,
      endDate: last,
      frequency: 'quarterly',
    };
  }
  const yMatch = periodKey.match(/^(\d{4})$/);
  if (yMatch) {
    return {
      startDate: `${yMatch[1]}-01-01`,
      endDate: `${yMatch[1]}-12-31`,
      frequency: 'annual',
    };
  }
  throw new Error('Formato de período inválido.');
}
