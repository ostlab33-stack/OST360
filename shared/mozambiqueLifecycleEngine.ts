import type { CalculationExplanation } from './types.ts';
import { formatMzn } from './mozambiqueTaxEngine.ts';
import type { DisciplinarySanction, TerminationReason } from './hrLifecycleSchemas.ts';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export interface DisciplinaryCheckResult {
  prescriptionExpired: boolean;
  daysSinceInfraction: number;
  warnings: string[];
  blockedReasons: string[];
}

/**
 * Regras disciplinares — Lei do Trabalho 13/2023 (confirmar no texto oficial):
 * - Prescricao: 6 meses (~180 dias)
 * - Suspensao: max. 10 dias por infraccao e 30 dias/ano
 * - Multa: max. 20 dias de salario
 */
export function evaluateDisciplinaryRules(input: {
  infractionDate: string;
  referenceDate: string;
  sanctionType: DisciplinarySanction;
  suspensionDays?: number;
  existingSuspensionDaysThisYear?: number;
  fineDays?: number;
}): DisciplinaryCheckResult {
  const inf = new Date(`${input.infractionDate}T00:00:00Z`).getTime();
  const ref = new Date(`${input.referenceDate}T00:00:00Z`).getTime();
  const daysSinceInfraction = Math.max(0, Math.floor((ref - inf) / 86_400_000));
  const prescriptionExpired = daysSinceInfraction > 183;

  const warnings: string[] = [];
  const blockedReasons: string[] = [];

  if (prescriptionExpired) {
    warnings.push(`Atenção: decorreram ${daysSinceInfraction} dias desde a infracção (> 6 meses — prazo de prescrição da Lei 13/2023; Por confirmar).`);
  }

  const susp = input.suspensionDays ?? 0;
  const prevSusp = input.existingSuspensionDaysThisYear ?? 0;
  if (input.sanctionType === 'suspensao') {
    if (susp > 10) {
      blockedReasons.push('Suspensão excede o limite legal de 10 dias por infracção (Lei 13/2023).');
    }
    if (prevSusp + susp > 30) {
      blockedReasons.push(`Suspensão acumulada no ano (${prevSusp + susp} dias) excede o limite de 30 dias/ano (Lei 13/2023).`);
    }
  }

  const fine = input.fineDays ?? 0;
  if (input.sanctionType === 'multa' && fine > 20) {
    blockedReasons.push('Multa excede o limite legal de 20 dias de salário (Lei 13/2023).');
  }

  if (input.sanctionType === 'despedimento') {
    warnings.push('O despedimento exige decisão humana fundamentada, nota de culpa, direito de resposta e parecer sindical (Lei 13/2023).');
  }

  return {
    prescriptionExpired,
    daysSinceInfraction,
    warnings,
    blockedReasons,
  };
}

export interface TerminationCalculationResult {
  yearsOfService: number;
  dailySalary: number;
  requiredNoticeDays: number;
  missingNoticeDays: number;
  unusedLeaveAmount: number;
  severanceDaysPerYear: number;
  severanceAmount: number;
  totalFinalSettlement: number;
  warnings: string[];
  explanation: CalculationExplanation;
}

/**
 * Calcula estimativa de acerto final de cessacao (Lei do Trabalho 13/2023 — Por confirmar no texto oficial).
 * O sistema calcula e avisa; a decisao final e sempre de uma pessoa.
 */
export function calculateTerminationSettlement(input: {
  hireDate: string;
  terminationDate: string;
  contractType: string;
  baseSalary: number;
  sectorMinWage: number;
  reason: TerminationReason;
  noticeGivenDays: number;
  unusedLeaveDays: number;
}): TerminationCalculationResult {
  const start = new Date(`${input.hireDate}T00:00:00Z`).getTime();
  const end = new Date(`${input.terminationDate}T00:00:00Z`).getTime();
  const totalDays = Math.max(0, Math.floor((end - start) / 86_400_000));
  const yearsOfService = round2(totalDays / 365.25);
  const dailySalary = round2(input.baseSalary / 30);

  // Aviso previo do trabalhador (Lei 13/2023)
  let requiredNoticeDays = 0;
  if (input.contractType === 'prazo_certo' || input.contractType === 'prazo_incerto') {
    requiredNoticeDays = input.reason === 'denuncia_trabalhador' ? 30 : 0;
  } else if (input.reason === 'denuncia_trabalhador') {
    if (totalDays >= 180 && totalDays <= 1095) requiredNoticeDays = 15;
    else if (totalDays > 1095) requiredNoticeDays = 30;
  }

  const missingNoticeDays = Math.max(0, requiredNoticeDays - input.noticeGivenDays);
  const unusedLeaveAmount = round2(input.unusedLeaveDays * dailySalary);

  // Indemnizacao por motivos economicos (por ano de servico):
  // - ate 7 salarios minimos: 30 dias/ano
  // - de 7 a 18 salarios minimos: 15 dias/ano
  // - acima de 18 salarios minimos: 5 dias/ano
  let severanceDaysPerYear = 0;
  let severanceAmount = 0;
  const minWage = Math.max(1, input.sectorMinWage);
  const salaryMultiple = input.baseSalary / minWage;

  if (input.reason === 'motivos_economicos' || input.reason === 'justa_causa_trabalhador') {
    if (salaryMultiple <= 7) severanceDaysPerYear = 30;
    else if (salaryMultiple <= 18) severanceDaysPerYear = 15;
    else severanceDaysPerYear = 5;

    const effectiveYears = Math.max(1, Math.ceil(yearsOfService));
    severanceAmount = round2(effectiveYears * severanceDaysPerYear * dailySalary);
  }

  const totalFinalSettlement = round2(unusedLeaveAmount + severanceAmount);
  const warnings: string[] = [
    'O sistema calcula e avisa; a decisão e confirmação final pertencem sempre a um responsável humano.',
  ];
  if (missingNoticeDays > 0) {
    warnings.push(`Faltam ${missingNoticeDays} dia(s) de aviso prévio em relação à referência legal (${requiredNoticeDays} dias).`);
  }
  warnings.push('Valores e fórmulas de referência da Lei 13/2023 devem ser confirmados no texto oficial.');

  return {
    yearsOfService,
    dailySalary,
    requiredNoticeDays,
    missingNoticeDays,
    unusedLeaveAmount,
    severanceDaysPerYear,
    severanceAmount,
    totalFinalSettlement,
    warnings,
    explanation: {
      title: 'Estimativa de acerto final de cessação',
      formula: 'Acerto = (Férias não gozadas × Salário diário) + Indemnização aplicável',
      legalBasis: 'Lei do Trabalho 13/2023 (Por confirmar no texto oficial)',
      verificationStatus: 'por_confirmar',
      inputs: [
        { label: 'Salário base mensal / diário (÷30)', value: `${formatMzn(input.baseSalary)} / ${formatMzn(dailySalary)}` },
        { label: 'Antiguidade estimada', value: `${yearsOfService} ano(s)` },
        { label: 'Salário mínimo de referência', value: `${formatMzn(minWage)} (${salaryMultiple.toFixed(1)}×)` },
        { label: 'Férias não gozadas', value: `${input.unusedLeaveDays} dia(s)` },
        { label: 'Aviso prévio cumprido / referência', value: `${input.noticeGivenDays} / ${requiredNoticeDays} dia(s)` },
      ],
      steps: [
        { label: 'Férias não gozadas', detail: `${input.unusedLeaveDays} × ${formatMzn(dailySalary)}`, value: formatMzn(unusedLeaveAmount) },
        {
          label: 'Indemnização',
          detail:
            severanceDaysPerYear > 0
              ? `${Math.max(1, Math.ceil(yearsOfService))} ano(s) × ${severanceDaysPerYear} dias/ano × ${formatMzn(dailySalary)}`
              : 'Não aplicável ao motivo seleccionado',
          value: formatMzn(severanceAmount),
        },
      ],
      result: { label: 'Total estimado do acerto final', value: formatMzn(totalFinalSettlement) },
      notes: warnings,
    },
  };
}
