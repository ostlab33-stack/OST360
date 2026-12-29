import {
  STATUTORY_IRPS_2026_BRACKETS,
  calculateIrpsAndInss,
  formatMzn,
} from './mozambiqueTaxEngine.ts';
import type { CalculationExplanation, LegalIrpsBracket } from './types.ts';

export interface PayrollExtraComponent {
  label: string;
  kind: 'earning' | 'deduction';
  amount: number;
  subjectToIrps: boolean;
  subjectToInss: boolean;
  isRegular: boolean;
}

export interface EmployeePayrollInput {
  employeeId: string;
  employeeName: string;
  hireDateIso: string;
  periodMonth: string; // AAAA-MM
  baseSalary: number;
  dependentsCount: number;
  unjustifiedAbsencesDays: number;
  overtime50Hours: number;
  overtime100Hours: number;
  nightHours: number;
  proratedBaseOverride?: number;
  absenceDeductionOverride?: number;
  overtime50AmountOverride?: number;
  overtime100AmountOverride?: number;
  nightShiftAmountOverride?: number;
  extras: PayrollExtraComponent[];
  // Referencia para alertas
  minWageAmount: number | null;
  previousNetSalary: number | null;
  hasNuit: boolean;
  hasInss: boolean;
  hasBankAccount: boolean;
  // Tabelas legais da vigencia
  irpsBrackets?: LegalIrpsBracket[];
  inssEmployeeRate?: number;
  inssEmployerRate?: number;
  legalSource?: string;
  verificationStatus?: 'confirmado' | 'por_confirmar';
}

export interface EmployeePayrollResult {
  workedDays: number;
  proratedBase: number;
  absenceDeduction: number;
  overtime50Amount: number;
  overtime100Amount: number;
  nightShiftAmount: number;
  grossTotal: number;
  irpsTaxableBase: number;
  inssTaxableBase: number;
  irpsAmount: number;
  inssEmployee: number;
  inssEmployer: number;
  otherDeductions: number;
  netTotal: number;
  alerts: string[];
  explanation: CalculationExplanation;
}

function getDaysInMonth(year: number, month1Based: number): number {
  return new Date(Date.UTC(year, month1Based, 0)).getUTCDate();
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/**
 * Motor puro de calculo salarial mensal (Mocambique — Lei 11/2025 + INSS + Lei 13/2023).
 * Suporta proporcionais de admissao, faltas injustificadas, horas extra (+50%/+100%),
 * nocturno (+25%), rubricas configuraveis (sujeicao IRPS/INSS) e alertas automaticos.
 */
export function calculateEmployeeMonthlyPayroll(
  input: EmployeePayrollInput
): EmployeePayrollResult {
  const [yStr, mStr] = input.periodMonth.split('-');
  const year = Number(yStr);
  const month = Number(mStr);
  const monthDays = getDaysInMonth(year, month);
  const standardDays = 30;

  // Proporcional de admissao caso contratado durante o mes de referencia
  let workedDays = standardDays;
  const hirePrefix = input.hireDateIso.slice(0, 7);
  if (hirePrefix === input.periodMonth) {
    const hireDay = Number(input.hireDateIso.slice(8, 10));
    const actualWorked = Math.max(0, monthDays - hireDay + 1);
    workedDays = Math.min(standardDays, actualWorked);
  } else if (hirePrefix > input.periodMonth) {
    workedDays = 0;
  }

  const proratedBase = input.proratedBaseOverride ?? (
    workedDays === standardDays
      ? round2(input.baseSalary)
      : round2((input.baseSalary / standardDays) * workedDays)
  );

  // Valor hora referencia (48h/semana ~ 208h/mes; por confirmar em regulamento)
  const monthlyReferenceHours = 208;
  const hourlyRate = input.baseSalary / monthlyReferenceHours;

  const dailyRate = input.baseSalary / standardDays;
  const absenceDeduction = input.absenceDeductionOverride ??
    round2(Math.max(0, input.unjustifiedAbsencesDays) * dailyRate);
  const overtime50Amount = input.overtime50AmountOverride ??
    round2(Math.max(0, input.overtime50Hours) * hourlyRate * 1.5);
  const overtime100Amount = input.overtime100AmountOverride ??
    round2(Math.max(0, input.overtime100Hours) * hourlyRate * 2.0);
  const nightShiftAmount = input.nightShiftAmountOverride ??
    round2(Math.max(0, input.nightHours) * hourlyRate * 0.25);

  let extraEarnings = 0;
  let extraIrpsTaxable = 0;
  let extraInssTaxable = 0;
  let extraDeductions = 0;

  for (const item of input.extras) {
    const amt = round2(Math.max(0, item.amount));
    if (item.kind === 'earning') {
      extraEarnings += amt;
      if (item.subjectToIrps) extraIrpsTaxable += amt;
      if (item.subjectToInss) extraInssTaxable += amt;
    } else {
      extraDeductions += amt;
    }
  }

  const adjustedBase = Math.max(0, round2(proratedBase - absenceDeduction));
  const grossTotal = round2(
    adjustedBase + overtime50Amount + overtime100Amount + nightShiftAmount + extraEarnings
  );

  const irpsTaxableBase = round2(
    adjustedBase + overtime50Amount + overtime100Amount + nightShiftAmount + extraIrpsTaxable
  );
  const inssTaxableBase = round2(
    adjustedBase + overtime50Amount + overtime100Amount + nightShiftAmount + extraInssTaxable
  );

  const inssEmployeeRate = input.inssEmployeeRate ?? 0.03;
  const inssEmployerRate = input.inssEmployerRate ?? 0.04;

  const irpsCalc = calculateIrpsAndInss(
    irpsTaxableBase,
    input.dependentsCount,
    input.irpsBrackets ?? STATUTORY_IRPS_2026_BRACKETS,
    inssEmployeeRate,
    inssEmployerRate,
    input.legalSource ?? 'Lei 11/2025, art. 65-A (BR I Série n.º 248, 29/12/2025)',
    input.verificationStatus ?? 'confirmado'
  );

  const inssEmployee = round2(inssTaxableBase * inssEmployeeRate);
  const inssEmployer = round2(inssTaxableBase * inssEmployerRate);
  const irpsAmount = irpsCalc.irps;
  const otherDeductions = round2(extraDeductions);
  const netTotal = round2(grossTotal - irpsAmount - inssEmployee - otherDeductions);

  // Alertas automaticos da Parte 4 (M5)
  const alerts: string[] = [];
  if (input.minWageAmount !== null && input.baseSalary > 0 && input.baseSalary < input.minWageAmount) {
    alerts.push(`Salário base (${formatMzn(input.baseSalary)}) abaixo do mínimo do sector (${formatMzn(input.minWageAmount)}).`);
  }
  if (netTotal < 0) {
    alerts.push(`Líquido negativo (${formatMzn(netTotal)}). Reveja descontos/adiantamentos.`);
  }
  if (!input.hasNuit) alerts.push('Dados em falta: NUIT não registado.');
  if (!input.hasInss) alerts.push('Dados em falta: n.º INSS não registado.');
  if (!input.hasBankAccount) alerts.push('Dados em falta: conta bancária não registada.');
  if (input.previousNetSalary !== null && input.previousNetSalary > 0) {
    const variation = Math.abs(netTotal - input.previousNetSalary) / input.previousNetSalary;
    if (variation > 0.2) {
      alerts.push(
        `Variação anormal de ${(variation * 100).toFixed(1)}% face ao mês anterior (${formatMzn(input.previousNetSalary)}).`
      );
    }
  }

  return {
    workedDays,
    proratedBase,
    absenceDeduction,
    overtime50Amount,
    overtime100Amount,
    nightShiftAmount,
    grossTotal,
    irpsTaxableBase,
    inssTaxableBase,
    irpsAmount,
    inssEmployee,
    inssEmployer,
    otherDeductions,
    netTotal,
    alerts,
    explanation: {
      title: `Recibo salarial ${input.periodMonth} — ${input.employeeName}`,
      formula: 'Líquido = Bruto − IRPS (Lei 11/2025) − INSS trabalhador (3%) − Outros descontos',
      legalBasis: input.legalSource ?? 'Lei 11/2025, art. 65-A · INSS · Lei 13/2023',
      verificationStatus: input.verificationStatus ?? 'confirmado',
      inputs: [
        { label: 'Salário base mensal', value: formatMzn(input.baseSalary) },
        { label: 'Dias proporcionais / faltas', value: `${workedDays} dias / ${input.unjustifiedAbsencesDays} falta(s)` },
        { label: 'Dependentes', value: String(input.dependentsCount) },
        { label: 'Horas extra (+50% / +100%)', value: `${input.overtime50Hours}h / ${input.overtime100Hours}h` },
      ],
      steps: [
        { label: 'Base proporcional', detail: `${workedDays} / 30 dias`, value: formatMzn(proratedBase) },
        ...(absenceDeduction > 0
          ? [{ label: 'Desconto faltas injustificadas', detail: `${input.unjustifiedAbsencesDays} dia(s)`, value: `−${formatMzn(absenceDeduction)}` }]
          : []),
        ...(overtime50Amount + overtime100Amount + nightShiftAmount > 0
          ? [{ label: 'Horas extra e nocturno', detail: 'Acréscimos Lei 13/2023 (por confirmar)', value: formatMzn(overtime50Amount + overtime100Amount + nightShiftAmount) }]
          : []),
        ...(extraEarnings > 0
          ? [{ label: 'Outros abonos (subsídios/bónus)', detail: `IRPS incidível: ${formatMzn(extraIrpsTaxable)}`, value: formatMzn(extraEarnings) }]
          : []),
        { label: 'Total bruto', detail: `Base IRPS: ${formatMzn(irpsTaxableBase)} · Base INSS: ${formatMzn(inssTaxableBase)}`, value: formatMzn(grossTotal) },
        { label: 'IRPS retido na fonte', detail: irpsCalc.explanation.steps[0]?.detail ?? 'Tabela vigente', value: `−${formatMzn(irpsAmount)}` },
        { label: 'INSS trabalhador (3%)', detail: `Empresa suporta adicionalmente ${formatMzn(inssEmployer)} (4%)`, value: `−${formatMzn(inssEmployee)}` },
        ...(otherDeductions > 0
          ? [{ label: 'Outros descontos / adiantamentos', detail: 'Rubricas de desconto', value: `−${formatMzn(otherDeductions)}` }]
          : []),
      ],
      result: { label: 'Total líquido a receber', value: formatMzn(netTotal) },
      notes: [
        'Entrega IRPS: até ao dia 20 do mês seguinte. Entrega INSS: até ao dia 10 do mês seguinte.',
        ...alerts,
      ],
    },
  };
}
