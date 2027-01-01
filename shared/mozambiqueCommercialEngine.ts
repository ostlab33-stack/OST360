import { formatMzn } from './mozambiqueTaxEngine.ts';
import {
  SALES_DOC_PREFIX,
  type PurchaseDocType,
  type SalesDocType,
  type TaxCode,
} from './commercialSchemas.ts';
import type { CalculationExplanation } from './types.ts';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export function getTaxRateForCode(taxCode: TaxCode, companyRegime: 'geral' | 'ispc'): number {
  if (companyRegime === 'ispc') return 0;
  if (taxCode === 'normal_16') return 16;
  if (taxCode === 'reduzida_5') return 5;
  return 0;
}

export interface CommercialLineInput {
  description: string;
  quantity: number;
  unitPrice: number;
  discountAmount?: number;
  taxCode: TaxCode;
  exemptionReason?: string | null;
  priceIncludesVat?: boolean;
}

export interface CommercialLineResult {
  lineNet: number;
  taxRatePercent: number;
  lineVat: number;
  lineTotal: number;
  effectiveTaxCode: TaxCode;
  exemptionReason: string | null;
}

/**
 * Calcula uma linha comercial respeitando o regime fiscal da empresa (Geral vs ISPC).
 * - No regime ISPC (Lei 9/2025): nunca liquida IVA.
 * - Preco com IVA incluido: base = valor / (1 + taxa/100) (ex.: / 116 * 100).
 */
export function calculateCommercialLine(
  input: CommercialLineInput,
  companyRegime: 'geral' | 'ispc'
): CommercialLineResult {
  const effectiveTaxCode: TaxCode = companyRegime === 'ispc' ? 'ispc_nao_sujeito' : input.taxCode;
  const taxRatePercent = getTaxRateForCode(effectiveTaxCode, companyRegime);
  const rawGross = Math.max(0, round2(input.quantity * input.unitPrice - (input.discountAmount ?? 0)));

  let lineNet = rawGross;
  let lineVat = 0;

  if (taxRatePercent > 0 && input.priceIncludesVat) {
    lineNet = round2((rawGross * 100) / (100 + taxRatePercent));
    lineVat = round2(rawGross - lineNet);
  } else if (taxRatePercent > 0) {
    lineVat = round2(lineNet * (taxRatePercent / 100));
  }

  const lineTotal = round2(lineNet + lineVat);
  const exemptionReason =
    effectiveTaxCode === 'ispc_nao_sujeito'
      ? input.exemptionReason?.trim() || 'Regime ISPC — sem liquidação de IVA (Lei 9/2025).'
      : effectiveTaxCode === 'isento'
      ? input.exemptionReason?.trim() || 'Isenção de IVA (motivo legal por confirmar).'
      : null;

  return {
    lineNet,
    taxRatePercent,
    lineVat,
    lineTotal,
    effectiveTaxCode,
    exemptionReason,
  };
}

export interface DocumentCalculationResult {
  subtotal: number;
  taxTotal: number;
  grandTotal: number;
  lines: CommercialLineResult[];
  explanation: CalculationExplanation;
}

export function calculateDocumentTotals(
  docLabel: string,
  linesInput: CommercialLineInput[],
  companyRegime: 'geral' | 'ispc'
): DocumentCalculationResult {
  const lines = linesInput.map((l) => calculateCommercialLine(l, companyRegime));
  const subtotal = round2(lines.reduce((s, l) => s + l.lineNet, 0));
  const taxTotal = round2(lines.reduce((s, l) => s + l.lineVat, 0));
  const grandTotal = round2(subtotal + taxTotal);

  return {
    subtotal,
    taxTotal,
    grandTotal,
    lines,
    explanation: {
      title: `Cálculo fiscal — ${docLabel}`,
      formula:
        companyRegime === 'ispc'
          ? 'Regime ISPC: Total = Soma das linhas (sem IVA — Lei 9/2025)'
          : 'Total = Base tributável + IVA (16% normal, 5% reduzida ou 0% isento)',
      legalBasis:
        companyRegime === 'ispc'
          ? 'Lei 9/2025 (ISPC)'
          : 'Lei 10/2025 e Código do IVA',
      verificationStatus: 'confirmado',
      inputs: [
        { label: 'Regime da empresa', value: companyRegime === 'ispc' ? 'ISPC' : 'Geral (IVA + IRPC)' },
        { label: 'N.º de linhas', value: String(linesInput.length) },
      ],
      steps: [
        { label: 'Subtotal sem imposto', detail: 'Soma das bases líquidas por linha', value: formatMzn(subtotal) },
        { label: 'Imposto liquidado (IVA)', detail: companyRegime === 'ispc' ? 'Não aplicável no ISPC' : '16% / 5% / isento', value: formatMzn(taxTotal) },
      ],
      result: { label: 'Total do documento', value: formatMzn(grandTotal) },
      notes:
        companyRegime === 'ispc'
          ? ['As facturas no regime ISPC são obrigatórias, sem IVA, com envio à AT.']
          : ['Factura emitida até 5 dias após operação. Submissão directa à AT: Não integrado.'],
    },
  };
}

export interface PurchaseTaxInput {
  docType: PurchaseDocType;
  subtotal: number;
  rawVatTotal: number;
  supplierIsVatRegistered: boolean;
  supplierIsUnregisteredIndividual: boolean;
  hasImportDeclaration: boolean;
  requestedWhtRatePercent: number;
  ytdUnregisteredPurchasesMzn: number;
}

export interface PurchaseTaxResult {
  deductibleVat: number;
  nonDeductibleVat: number;
  whtRatePercent: number;
  whtAmount: number;
  grossTotal: number;
  netPayable: number;
  warnings: string[];
  explanation: CalculationExplanation;
}

/**
 * Calcula IVA dedutivel e retencoes na fonte em compras/despesas (Mocambique):
 * - IVA so e dedutivel com factura de sujeito passivo inscrito no IVA ou despacho de importacao (Lei 10/2025).
 * - Auto-factura ISPC (fornecedor nao registado): retencao de 5%, alerta se exceder 2.500.000 MT/ano (Lei 9/2025).
 * - IRPC/IRPS: retencao configuravel (10% ou 20%, Lei 12/2025).
 */
export function calculatePurchaseTaxes(input: PurchaseTaxInput): PurchaseTaxResult {
  const canDeductVat = input.supplierIsVatRegistered || input.hasImportDeclaration;
  const deductibleVat = canDeductVat ? round2(input.rawVatTotal) : 0;
  const nonDeductibleVat = canDeductVat ? 0 : round2(input.rawVatTotal);

  const warnings: string[] = [];
  if (!canDeductVat && input.rawVatTotal > 0) {
    warnings.push(
      'IVA não dedutível: fornecedor não inscrito no IVA e sem despacho de importação associado.'
    );
  }

  let whtRatePercent = Math.max(0, input.requestedWhtRatePercent);
  if (input.docType === 'auto_factura_ispc' || (input.supplierIsUnregisteredIndividual && whtRatePercent === 0)) {
    whtRatePercent = 5;
  }

  if (input.docType === 'auto_factura_ispc') {
    const projectedAnnual = input.ytdUnregisteredPurchasesMzn + input.subtotal;
    if (projectedAnnual > 2_500_000) {
      warnings.push(
        `Limite anual de compras a não registados (2.500.000 MT/ano) ultrapassado: ${formatMzn(projectedAnnual)}.`
      );
    }
  }

  const whtAmount = round2(input.subtotal * (whtRatePercent / 100));
  const grossTotal = round2(input.subtotal + input.rawVatTotal);
  const netPayable = round2(grossTotal - whtAmount);

  return {
    deductibleVat,
    nonDeductibleVat,
    whtRatePercent,
    whtAmount,
    grossTotal,
    netPayable,
    warnings,
    explanation: {
      title: 'Cálculo de compra / despesa e retenção',
      formula: 'Líquido a pagar = (Base + IVA) − Retenção na fonte',
      legalBasis:
        input.docType === 'auto_factura_ispc'
          ? 'Lei 9/2025 (ISPC — compras a não registados 5%)'
          : 'Lei 10/2025 (IVA) · Lei 12/2025 (IRPC / Retenções)',
      verificationStatus: input.docType === 'auto_factura_ispc' ? 'por_confirmar' : 'confirmado',
      inputs: [
        { label: 'Base líquida', value: formatMzn(input.subtotal) },
        { label: 'IVA do documento', value: formatMzn(input.rawVatTotal) },
        { label: 'Taxa de retenção', value: `${whtRatePercent.toFixed(2)}%` },
      ],
      steps: [
        { label: 'IVA dedutível', detail: canDeductVat ? 'Fornecedor inscrito no IVA / importação' : 'Não dedutível', value: formatMzn(deductibleVat) },
        { label: 'Retenção na fonte', detail: `${whtRatePercent}% sobre a base`, value: `−${formatMzn(whtAmount)}` },
      ],
      result: { label: 'Líquido a pagar ao fornecedor', value: formatMzn(netPayable) },
      notes: [
        'Retenção devida no primeiro momento: reconhecimento do custo, pagamento, vencimento, disponibilização, liquidação ou apuramento.',
        ...warnings,
      ],
    },
  };
}

/**
 * Custo medio ponderado para entradas de stock (M10).
 */
export function calculateWeightedAverageCost(
  currentQty: number,
  currentAvgCost: number,
  incomingQty: number,
  incomingUnitCost: number
): { newQty: number; newAvgCost: number } {
  const safeCurrentQty = Math.max(0, currentQty);
  const safeIncomingQty = Math.max(0, incomingQty);
  const newQty = round2(safeCurrentQty + safeIncomingQty);
  if (newQty <= 0) return { newQty: 0, newAvgCost: round2(incomingUnitCost) };
  const totalValue = safeCurrentQty * currentAvgCost + safeIncomingQty * incomingUnitCost;
  return {
    newQty,
    newAvgCost: Math.round((totalValue / newQty) * 10000) / 10000,
  };
}

export type AgingBucket = 'corrente' | '1-30' | '31-60' | '61-90' | '>90';

export function calculateAgingBucket(dueDateIso: string, referenceDateIso: string): AgingBucket {
  const due = new Date(`${dueDateIso.slice(0, 10)}T00:00:00Z`).getTime();
  const ref = new Date(`${referenceDateIso.slice(0, 10)}T00:00:00Z`).getTime();
  const days = Math.floor((ref - due) / 86_400_000);
  if (days <= 0) return 'corrente';
  if (days <= 30) return '1-30';
  if (days <= 60) return '31-60';
  if (days <= 90) return '61-90';
  return '>90';
}

export function formatSequenceNumber(docType: SalesDocType, year: number, seq: number): string {
  const prefix = SALES_DOC_PREFIX[docType] ?? 'DOC';
  return `${prefix} ${year}/${String(seq).padStart(5, '0')}`;
}
