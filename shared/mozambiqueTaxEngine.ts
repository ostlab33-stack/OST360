import type {
  CalculationExplanation,
  LegalIrpsBracket,
  LegalMinWage,
} from './types.ts';
import type { IspcActivityType } from './constants.ts';

/**
 * Tabelas estatutarias oficiais de Mocambique fornecidas no prompt:
 * Leis de 29/12/2025 (BR I Serie n.o 248, em vigor desde 01/01/2026)
 * e salarios minimos desde 01/04/2026 (Por confirmar no texto oficial).
 * Nota: estas sao regras legais de referencia, nunca dados de negocio falsos.
 */

export const STATUTORY_IRPS_2026_BRACKETS: LegalIrpsBracket[] = [
  { lower_limit: '0.00', fixed_dep_0: null, fixed_dep_1: null, fixed_dep_2: null, fixed_dep_3: null, fixed_dep_4_plus: null, coefficient: null, sort_order: 1 },
  { lower_limit: '20250.00', fixed_dep_0: '0.00', fixed_dep_1: null, fixed_dep_2: null, fixed_dep_3: null, fixed_dep_4_plus: null, coefficient: '0.1000', sort_order: 2 },
  { lower_limit: '20750.00', fixed_dep_0: '50.00', fixed_dep_1: '0.00', fixed_dep_2: null, fixed_dep_3: null, fixed_dep_4_plus: null, coefficient: '0.1000', sort_order: 3 },
  { lower_limit: '21000.00', fixed_dep_0: '75.00', fixed_dep_1: '25.00', fixed_dep_2: '0.00', fixed_dep_3: null, fixed_dep_4_plus: null, coefficient: '0.1000', sort_order: 4 },
  { lower_limit: '21250.00', fixed_dep_0: '100.00', fixed_dep_1: '50.00', fixed_dep_2: '25.00', fixed_dep_3: '0.00', fixed_dep_4_plus: null, coefficient: '0.1000', sort_order: 5 },
  { lower_limit: '21750.00', fixed_dep_0: '150.00', fixed_dep_1: '100.00', fixed_dep_2: '75.00', fixed_dep_3: '50.00', fixed_dep_4_plus: '0.00', coefficient: '0.1000', sort_order: 6 },
  { lower_limit: '22250.00', fixed_dep_0: '200.00', fixed_dep_1: '150.00', fixed_dep_2: '125.00', fixed_dep_3: '100.00', fixed_dep_4_plus: '50.00', coefficient: '0.1500', sort_order: 7 },
  { lower_limit: '32750.00', fixed_dep_0: '1775.00', fixed_dep_1: '1725.00', fixed_dep_2: '1700.00', fixed_dep_3: '1675.00', fixed_dep_4_plus: '1625.00', coefficient: '0.2000', sort_order: 8 },
  { lower_limit: '60750.00', fixed_dep_0: '7375.00', fixed_dep_1: '7325.00', fixed_dep_2: '7300.00', fixed_dep_3: '7275.00', fixed_dep_4_plus: '7225.00', coefficient: '0.2500', sort_order: 9 },
  { lower_limit: '144750.00', fixed_dep_0: '28375.00', fixed_dep_1: '28325.00', fixed_dep_2: '28300.00', fixed_dep_3: '28275.00', fixed_dep_4_plus: '28225.00', coefficient: '0.3200', sort_order: 10 },
];

export const STATUTORY_MIN_WAGES_2026: LegalMinWage[] = [
  { sector_code: 'agricultura', sector_name: 'Agricultura', subsector_code: 'geral', subsector_name: 'Agricultura geral', monthly_amount: '7072.00', is_custom: false },
  { sector_code: 'pesca', sector_name: 'Pesca', subsector_code: 'geral', subsector_name: 'Pesca geral', monthly_amount: '7063.22', is_custom: false },
  { sector_code: 'pesca', sector_name: 'Pesca', subsector_code: 'kapenta', subsector_name: 'Kapenta', monthly_amount: '4991.09', is_custom: false },
  { sector_code: 'minas', sector_name: 'Indústria Extractiva / Minas', subsector_code: 'escalao_1', subsector_name: 'Minas — escalão 1', monthly_amount: '16239.06', is_custom: false },
  { sector_code: 'minas', sector_name: 'Indústria Extractiva / Minas', subsector_code: 'escalao_2', subsector_name: 'Minas — escalão 2', monthly_amount: '8488.48', is_custom: false },
  { sector_code: 'minas', sector_name: 'Indústria Extractiva / Minas', subsector_code: 'escalao_3', subsector_name: 'Minas — escalão 3', monthly_amount: '6824.17', is_custom: false },
  { sector_code: 'industria', sector_name: 'Indústria Transformadora', subsector_code: 'geral', subsector_name: 'Indústria geral', monthly_amount: '10622.50', is_custom: false },
  { sector_code: 'industria', sector_name: 'Indústria Transformadora', subsector_code: 'panificacao', subsector_name: 'Panificação', monthly_amount: '7500.00', is_custom: false },
  { sector_code: 'industria', sector_name: 'Indústria Transformadora', subsector_code: 'caju', subsector_name: 'Caju', monthly_amount: '7000.00', is_custom: false },
  { sector_code: 'energia_agua', sector_name: 'Energia e Água', subsector_code: 'escalao_1', subsector_name: 'Energia e água — escalão 1', monthly_amount: '12775.00', is_custom: false },
  { sector_code: 'energia_agua', sector_name: 'Energia e Água', subsector_code: 'escalao_2', subsector_name: 'Energia e água — escalão 2', monthly_amount: '10366.00', is_custom: false },
  { sector_code: 'construcao', sector_name: 'Construção', subsector_code: 'geral', subsector_name: 'Construção civil', monthly_amount: '8652.00', is_custom: false },
  { sector_code: 'servicos', sector_name: 'Serviços', subsector_code: 'geral', subsector_name: 'Serviços gerais', monthly_amount: '10845.00', is_custom: false },
  { sector_code: 'servicos', sector_name: 'Serviços', subsector_code: 'seguranca', subsector_name: 'Segurança privada', monthly_amount: '8690.00', is_custom: false },
  { sector_code: 'servicos', sector_name: 'Serviços', subsector_code: 'combustiveis', subsector_name: 'Combustíveis', monthly_amount: '10079.00', is_custom: false },
  { sector_code: 'bancos', sector_name: 'Banca e Finanças', subsector_code: 'bancos', subsector_name: 'Bancos comerciais', monthly_amount: '20361.43', is_custom: false },
  { sector_code: 'bancos', sector_name: 'Banca e Finanças', subsector_code: 'microfinancas', subsector_name: 'Microfinanças', monthly_amount: '17924.17', is_custom: false },
];

/**
 * Converte numero para centimos (inteiro) para evitar erros de virgula flutuante.
 */
export function toCents(amount: number | string): bigint {
  const num = typeof amount === 'string' ? Number(amount) : amount;
  if (!Number.isFinite(num)) {
    throw new Error('Valor monetário inválido.');
  }
  return BigInt(Math.round(num * 100));
}

export function centsToNumber(cents: bigint): number {
  return Number(cents) / 100;
}

export function formatMzn(value: number | string): string {
  const num = typeof value === 'string' ? Number(value) : value;
  if (!Number.isFinite(num)) return '0,00 MT';
  return (
    num.toLocaleString('pt-MZ', {
      minimumFractionDigits: 2,
      maximumFractionDigits: 2,
    }) + ' MT'
  );
}

export function formatDateMz(iso: string | null | undefined): string {
  if (!iso) return '—';
  const match = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (match) {
    return `${match[3]}/${match[2]}/${match[1]}`;
  }
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleDateString('pt-MZ', {
    timeZone: 'Africa/Maputo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  });
}

function getFixedForDependents(bracket: LegalIrpsBracket, dependents: number): string | null {
  if (dependents <= 0) return bracket.fixed_dep_0;
  if (dependents === 1) return bracket.fixed_dep_1;
  if (dependents === 2) return bracket.fixed_dep_2;
  if (dependents === 3) return bracket.fixed_dep_3;
  return bracket.fixed_dep_4_plus;
}

export interface IrpsCalculationResult {
  grossSalary: number;
  dependents: number;
  irps: number;
  inssEmployee: number;
  inssEmployer: number;
  netSalary: number;
  bracketApplied: LegalIrpsBracket | null;
  explanation: CalculationExplanation;
}

/**
 * Calcula IRPS + INSS usando exactamente a formula da Lei 11/2025, art. 65-A:
 * IRPS = valor fixo do escalao e dependentes + coeficiente * (salario bruto - limite inferior)
 */
export function calculateIrpsAndInss(
  grossSalary: number,
  dependents: number,
  brackets: LegalIrpsBracket[] = STATUTORY_IRPS_2026_BRACKETS,
  inssEmployeeRate = 0.03,
  inssEmployerRate = 0.04,
  legalSource = 'Lei 11/2025, art. 65-A (BR I Série n.º 248, 29/12/2025)',
  verificationStatus: 'confirmado' | 'por_confirmar' = 'confirmado'
): IrpsCalculationResult {
  if (!Number.isFinite(grossSalary) || grossSalary < 0) {
    throw new Error('O salário bruto deve ser um número igual ou superior a zero.');
  }
  const safeDep = Math.max(0, Math.min(20, Math.floor(dependents)));

  const sorted = [...brackets].sort(
    (a, b) => Number(a.lower_limit) - Number(b.lower_limit)
  );

  // Seleciona o maior escalao cujo limite inferior <= salario bruto
  let matched: LegalIrpsBracket | null = null;
  for (const b of sorted) {
    if (grossSalary >= Number(b.lower_limit)) {
      matched = b;
    }
  }

  let irps = 0;
  let fixedStr: string | null = null;
  let coefStr: string | null = null;
  let excess = 0;
  let variablePart = 0;

  if (matched) {
    fixedStr = getFixedForDependents(matched, safeDep);
    coefStr = matched.coefficient;
    if (fixedStr !== null && coefStr !== null) {
      const lower = Number(matched.lower_limit);
      const fixed = Number(fixedStr);
      const coef = Number(coefStr);
      excess = Math.max(0, grossSalary - lower);
      variablePart = Math.round(coef * excess * 100) / 100;
      irps = Math.round((fixed + variablePart) * 100) / 100;
    }
  }

  const inssEmployee = Math.round(grossSalary * inssEmployeeRate * 100) / 100;
  const inssEmployer = Math.round(grossSalary * inssEmployerRate * 100) / 100;
  const netSalary = Math.round((grossSalary - irps - inssEmployee) * 100) / 100;

  const isExempt = fixedStr === null || coefStr === null;

  return {
    grossSalary: Math.round(grossSalary * 100) / 100,
    dependents: safeDep,
    irps,
    inssEmployee,
    inssEmployer,
    netSalary,
    bracketApplied: matched,
    explanation: {
      title: 'Cálculo de IRPS e INSS sobre salários',
      formula: 'IRPS = valor fixo do escalão/dependentes + coeficiente × (salário bruto − limite inferior)',
      legalBasis: legalSource,
      verificationStatus,
      inputs: [
        { label: 'Salário bruto tributável', value: formatMzn(grossSalary) },
        { label: 'Dependentes', value: String(safeDep >= 4 ? `${safeDep} (coluna 4+)` : safeDep) },
        { label: 'INSS trabalhador / empresa', value: `${(inssEmployeeRate * 100).toFixed(2)}% / ${(inssEmployerRate * 100).toFixed(2)}%` },
      ],
      steps: isExempt
        ? [
            { label: 'Escalão aplicado', detail: `Limite inferior ${formatMzn(matched?.lower_limit ?? 0)} — coluna indicada como "–" (isento de retenção).`, value: '0,00 MT' },
            { label: 'INSS trabalhador', detail: `${formatMzn(grossSalary)} × ${(inssEmployeeRate * 100).toFixed(0)}%`, value: formatMzn(inssEmployee) },
            { label: 'INSS entidade empregadora', detail: `${formatMzn(grossSalary)} × ${(inssEmployerRate * 100).toFixed(0)}%`, value: formatMzn(inssEmployer) },
          ]
        : [
            { label: 'Escalão aplicado', detail: `Limite inferior ${formatMzn(matched?.lower_limit ?? 0)} · coeficiente ${Number(coefStr).toFixed(2)}`, value: `Fixo ${formatMzn(fixedStr ?? 0)}` },
            { label: 'Excesso sobre o limite inferior', detail: `${formatMzn(grossSalary)} − ${formatMzn(matched?.lower_limit ?? 0)}`, value: formatMzn(excess) },
            { label: 'Parcela variável', detail: `${Number(coefStr).toFixed(2)} × ${formatMzn(excess)}`, value: formatMzn(variablePart) },
            { label: 'Total IRPS a reter', detail: `${formatMzn(fixedStr ?? 0)} + ${formatMzn(variablePart)}`, value: formatMzn(irps) },
            { label: 'INSS trabalhador', detail: `${formatMzn(grossSalary)} × ${(inssEmployeeRate * 100).toFixed(0)}%`, value: formatMzn(inssEmployee) },
            { label: 'INSS entidade empregadora', detail: `${formatMzn(grossSalary)} × ${(inssEmployerRate * 100).toFixed(0)}%`, value: formatMzn(inssEmployer) },
          ],
      result: { label: 'Salário líquido estimado', value: formatMzn(netSalary) },
      notes: [
        'Entrega do IRPS até ao dia 20 do mês seguinte.',
        'Entrega da folha do INSS até ao dia 10 do mês seguinte.',
        'Excepções de não residentes (20%) permanecem marcadas como "Por confirmar".',
      ],
    },
  };
}

export interface VatCalculationResult {
  baseAmount: number;
  vatRatePercent: number;
  vatAmount: number;
  totalAmount: number;
  explanation: CalculationExplanation;
}

export function calculateVat(
  amount: number,
  ratePercent = 16,
  priceIncludesVat = false
): VatCalculationResult {
  if (!Number.isFinite(amount) || amount < 0) {
    throw new Error('O valor deve ser igual ou superior a zero.');
  }
  const factor = ratePercent / 100;
  let baseAmount: number;
  let vatAmount: number;
  let totalAmount: number;

  if (priceIncludesVat) {
    // Regra da Lei 10/2025: base = valor / (100 + taxa) * 100
    baseAmount = Math.round((amount / (100 + ratePercent)) * 100 * 100) / 100;
    totalAmount = Math.round(amount * 100) / 100;
    vatAmount = Math.round((totalAmount - baseAmount) * 100) / 100;
  } else {
    baseAmount = Math.round(amount * 100) / 100;
    vatAmount = Math.round(baseAmount * factor * 100) / 100;
    totalAmount = Math.round((baseAmount + vatAmount) * 100) / 100;
  }

  return {
    baseAmount,
    vatRatePercent: ratePercent,
    vatAmount,
    totalAmount,
    explanation: {
      title: 'Cálculo de IVA',
      formula: priceIncludesVat
        ? `base = valor ÷ ${100 + ratePercent} × 100`
        : `IVA = base × ${ratePercent}% ; total = base + IVA`,
      legalBasis: 'Lei 10/2025 e Código do IVA (BR I Série n.º 248, 29/12/2025)',
      verificationStatus: 'confirmado',
      inputs: [
        { label: priceIncludesVat ? 'Preço com IVA incluído' : 'Base tributável', value: formatMzn(amount) },
        { label: 'Taxa de IVA', value: `${ratePercent}%` },
      ],
      steps: [
        { label: 'Valor base sem IVA', detail: priceIncludesVat ? `${formatMzn(amount)} ÷ ${100 + ratePercent} × 100` : 'Valor informado', value: formatMzn(baseAmount) },
        { label: 'IVA liquidado', detail: `${formatMzn(baseAmount)} × ${ratePercent}%`, value: formatMzn(vatAmount) },
      ],
      result: { label: 'Total da factura', value: formatMzn(totalAmount) },
      notes: [
        'Declaração mensal: dia 15 (crédito ou sem operações); último dia do mês seguinte (com pagamento).',
        'Serviços digitais de não residentes: dia 10 (cumpridos pelo adquirente).',
      ],
    },
  };
}

export interface IspcCalculationResult {
  quarterlyTurnover: number;
  annualProjectedOrCumulative: number;
  activityType: IspcActivityType;
  ratePercent: number;
  taxCalculated: number;
  excessAmount: number;
  excessTax: number;
  totalTaxDue: number;
  paymentRequired: boolean;
  declarationRequired: boolean;
  explanation: CalculationExplanation;
}

export function calculateIspc(
  quarterlyTurnover: number,
  activityType: IspcActivityType,
  annualVolumeForBracket = quarterlyTurnover * 4
): IspcCalculationResult {
  if (!Number.isFinite(quarterlyTurnover) || quarterlyTurnover < 0) {
    throw new Error('O volume de negócios trimestral deve ser igual ou superior a zero.');
  }

  let ratePercent = 3;
  if (activityType === 'comercio_industria_agraria') {
    if (annualVolumeForBracket <= 1_000_000) ratePercent = 3;
    else if (annualVolumeForBracket <= 2_500_000) ratePercent = 4;
    else ratePercent = 5;
  } else if (activityType === 'servicos_especificos') {
    ratePercent = 12;
  } else {
    ratePercent = 15;
  }

  // Excesso acima de 4.000.000 MT/ano: 20% sobre o excedente
  const limit = 4_000_000;
  const excessAmount = Math.max(0, annualVolumeForBracket - limit);
  const taxableBase = Math.max(0, quarterlyTurnover - excessAmount);
  const taxCalculated = Math.round(taxableBase * (ratePercent / 100) * 100) / 100;
  const excessTax = Math.round(Math.min(quarterlyTurnover, excessAmount) * 0.2 * 100) / 100;
  const rawTotal = Math.round((taxCalculated + excessTax) * 100) / 100;

  // Imposto inferior a 500 MT nao se paga, mas declara-se
  const paymentRequired = rawTotal >= 500;
  const totalTaxDue = paymentRequired ? rawTotal : 0;

  return {
    quarterlyTurnover: Math.round(quarterlyTurnover * 100) / 100,
    annualProjectedOrCumulative: Math.round(annualVolumeForBracket * 100) / 100,
    activityType,
    ratePercent,
    taxCalculated,
    excessAmount: Math.min(quarterlyTurnover, excessAmount),
    excessTax,
    totalTaxDue,
    paymentRequired,
    declarationRequired: true,
    explanation: {
      title: 'Apuramento trimestral do ISPC',
      formula: 'ISPC = volume trimestral × taxa da actividade (+ 20% sobre excedente acima de 4.000.000 MT/ano)',
      legalBasis: 'Lei 9/2025 (BR I Série n.º 248, 29/12/2025)',
      verificationStatus: 'por_confirmar',
      inputs: [
        { label: 'Volume de negócios trimestral', value: formatMzn(quarterlyTurnover) },
        { label: 'Volume anual de referência', value: formatMzn(annualVolumeForBracket) },
        { label: 'Actividade', value: activityType },
      ],
      steps: [
        { label: 'Taxa aplicável', detail: `Escalão determinado pela actividade e volume anual.`, value: `${ratePercent}%` },
        { label: 'Imposto calculado', detail: `${formatMzn(taxableBase)} × ${ratePercent}%`, value: formatMzn(taxCalculated) },
        ...(excessTax > 0
          ? [{ label: 'Excedente acima de 4.000.000 MT', detail: `${formatMzn(Math.min(quarterlyTurnover, excessAmount))} × 20%`, value: formatMzn(excessTax) }]
          : []),
        {
          label: 'Mínimo de pagamento (500,00 MT)',
          detail: paymentRequired
            ? 'Igual ou superior a 500,00 MT — pagamento e declaração devidos.'
            : 'Inferior a 500,00 MT — nada a pagar, mas a declaração trimestral é obrigatória.',
          value: formatMzn(totalTaxDue),
        },
      ],
      result: {
        label: paymentRequired ? 'ISPC a pagar' : 'ISPC a pagar (declaração exigida)',
        value: formatMzn(totalTaxDue),
      },
      notes: [
        'Por confirmar: forma exacta de escolha do escalão em cada trimestre no regulamento.',
        'Várias actividades: aplica-se a taxa mais alta.',
        'Profissões liberais: máximo de 5 anos no regime (contados desde 01/01/2026 para quem já estava).',
      ],
    },
  };
}
