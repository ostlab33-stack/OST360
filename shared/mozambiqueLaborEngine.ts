import type { CalculationExplanation } from './types.ts';
import type { ForeignQuotaSummary, TechnicalLevel } from './hrSchemas.ts';

/**
 * Regras laborais de referencia de Mocambique (Lei do Trabalho 13/2023 e Decreto 88/2024).
 * Todos os parametros permanecem marcados como 'por_confirmar' ate validacao no texto oficial.
 */

export const LABOR_LIMITS = {
  maxDailyHours: 8,
  maxWeeklyHours: 48,
  overtimeMaxWeek: 8,
  overtimeMaxQuarter: 96,
  overtimeMaxYear: 200,
  overtimeNormalMultiplier: 1.5,
  overtimeAfter20hMultiplier: 2.0,
  nightShiftSurcharge: 0.25,
  leaveFirstYearDays: 12,
  leaveFollowingYearsDays: 30,
  leaveMaxAccumulation: 60,
  maternityDays: 90,
  paternityDays: 7,
  fixedTermMaxYears: 2,
  fixedTermMaxRenewals: 2,
} as const;

export function getMaxProbationMonths(level: TechnicalLevel, inWriting: boolean): number {
  if (!inWriting) return 0; // Presume-se excluido se nao escrito
  if (level === 'superior_chefia') return 6;
  if (level === 'medio') return 3;
  return 2;
}

export function calculateForeignQuota(
  totalEmployees: number,
  foreignEmployees: number
): ForeignQuotaSummary {
  let maxAllowedPercent = 10;
  if (totalEmployees > 100) maxAllowedPercent = 5;
  else if (totalEmployees > 10) maxAllowedPercent = 8;

  const maxAllowedCount = Math.floor((totalEmployees * maxAllowedPercent) / 100);
  const currentPercent =
    totalEmployees > 0
      ? Math.round((foreignEmployees / totalEmployees) * 10000) / 100
      : 0;

  return {
    totalEmployees,
    foreignEmployees,
    maxAllowedPercent,
    maxAllowedCount,
    currentPercent,
    withinQuota: foreignEmployees <= maxAllowedCount,
    verificationStatus: 'por_confirmar',
  };
}

export interface OvertimeComplianceResult {
  allowed: boolean;
  warnings: string[];
  weeklyTotal: number;
  quarterlyTotal: number;
  yearlyTotal: number;
  surchargePercent: number;
  explanation: CalculationExplanation;
}

export function checkOvertimeLimits(params: {
  requestedHours: number;
  alreadyWeekHours: number;
  alreadyQuarterHours: number;
  alreadyYearHours: number;
  category: 'normal_50' | 'apos_20h_100' | 'excepcional_100';
}): OvertimeComplianceResult {
  const weeklyTotal = Math.round((params.alreadyWeekHours + params.requestedHours) * 100) / 100;
  const quarterlyTotal = Math.round((params.alreadyQuarterHours + params.requestedHours) * 100) / 100;
  const yearlyTotal = Math.round((params.alreadyYearHours + params.requestedHours) * 100) / 100;

  const warnings: string[] = [];
  if (weeklyTotal > LABOR_LIMITS.overtimeMaxWeek) {
    warnings.push(`Excede o limite semanal de ${LABOR_LIMITS.overtimeMaxWeek}h (total previsto: ${weeklyTotal}h).`);
  }
  if (quarterlyTotal > LABOR_LIMITS.overtimeMaxQuarter) {
    warnings.push(`Excede o limite trimestral de ${LABOR_LIMITS.overtimeMaxQuarter}h (total previsto: ${quarterlyTotal}h).`);
  }
  if (yearlyTotal > LABOR_LIMITS.overtimeMaxYear) {
    warnings.push(`Excede o limite anual de ${LABOR_LIMITS.overtimeMaxYear}h (total previsto: ${yearlyTotal}h).`);
  }

  const surchargePercent = params.category === 'normal_50' ? 50 : 100;

  return {
    allowed: warnings.length === 0,
    warnings,
    weeklyTotal,
    quarterlyTotal,
    yearlyTotal,
    surchargePercent,
    explanation: {
      title: 'Controlo de limites e acréscimo de horas extra',
      formula: 'Limites: máx. 8h/semana · 96h/trimestre · 200h/ano. Acréscimo: +50% normal, +100% após 20h/excepcional.',
      legalBasis: 'Lei do Trabalho 13/2023',
      verificationStatus: 'por_confirmar',
      inputs: [
        { label: 'Horas solicitadas', value: `${params.requestedHours}h` },
        { label: 'Já registadas na semana / trimestre / ano', value: `${params.alreadyWeekHours}h / ${params.alreadyQuarterHours}h / ${params.alreadyYearHours}h` },
        { label: 'Categoria', value: params.category === 'normal_50' ? 'Normal (+50%)' : 'Após 20h / Excepcional (+100%)' },
      ],
      steps: [
        { label: 'Total semanal previsto', detail: `Limite ${LABOR_LIMITS.overtimeMaxWeek}h`, value: `${weeklyTotal}h` },
        { label: 'Total trimestral previsto', detail: `Limite ${LABOR_LIMITS.overtimeMaxQuarter}h`, value: `${quarterlyTotal}h` },
        { label: 'Total anual previsto', detail: `Limite ${LABOR_LIMITS.overtimeMaxYear}h`, value: `${yearlyTotal}h` },
      ],
      result: {
        label: warnings.length === 0 ? 'Dentro dos limites legais' : 'Atenção: ultrapassa limite legal',
        value: `+${surchargePercent}%`,
      },
      notes: [
        'Por confirmar no texto oficial da Lei do Trabalho 13/2023.',
        ...warnings,
      ],
    },
  };
}

export interface LeaveBalanceCalculation {
  yearsCompleted: number;
  entitledDays: number;
  carriedOverDays: number;
  usedDays: number;
  availableDays: number;
  cappedWarning: boolean;
  explanation: CalculationExplanation;
}

export function countLeaveBusinessDays(
  startDateIso: string,
  endDateIso: string,
  holidayDates: readonly string[] = []
): number {
  const toTimestamp = (value: string): number => {
    const isoDate = value.slice(0, 10);
    if (!/^\d{4}-\d{2}-\d{2}$/.test(isoDate)) return Number.NaN;
    const [year, month, day] = isoDate.split('-').map(Number);
    const timestamp = Date.UTC(year, month - 1, day);
    return new Date(timestamp).toISOString().slice(0, 10) === isoDate ? timestamp : Number.NaN;
  };
  const start = toTimestamp(startDateIso);
  const end = toTimestamp(endDateIso);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end < start) return 0;

  const holidays = new Set(holidayDates.map((date) => date.slice(0, 10)));
  let businessDays = 0;
  for (let timestamp = start; timestamp <= end; timestamp += 86_400_000) {
    const date = new Date(timestamp);
    const weekday = date.getUTCDay();
    if (weekday !== 0 && weekday !== 6 && !holidays.has(date.toISOString().slice(0, 10))) {
      businessDays += 1;
    }
  }
  return businessDays;
}

export function sumApprovedVacationBusinessDays(
  requests: readonly { leave_type: string; status: string; start_date: string; end_date: string }[],
  year: number,
  holidayDates: readonly string[] = []
): number {
  const yearStart = `${year}-01-01`;
  const yearEnd = `${year}-12-31`;
  return requests.reduce((sum, request) => {
    if (request.leave_type !== 'ferias' || request.status !== 'approved') return sum;
    const requestStart = request.start_date.slice(0, 10);
    const requestEnd = request.end_date.slice(0, 10);
    const overlapStart = requestStart > yearStart ? requestStart : yearStart;
    const overlapEnd = requestEnd < yearEnd ? requestEnd : yearEnd;
    if (overlapEnd < overlapStart) return sum;
    return sum + countLeaveBusinessDays(overlapStart, overlapEnd, holidayDates);
  }, 0);
}

export function calculateLeaveBalance(params: {
  hireDateIso: string;
  referenceDateIso: string;
  carriedOverDays: number;
  usedDays: number;
}): LeaveBalanceCalculation {
  const hire = new Date(params.hireDateIso + 'T00:00:00Z');
  const ref = new Date(params.referenceDateIso + 'T00:00:00Z');
  const diffDays = Math.max(0, Math.floor((ref.getTime() - hire.getTime()) / (1000 * 60 * 60 * 24)));
  const yearsCompleted = Math.floor(diffDays / 365.25);

  const entitledDays =
    yearsCompleted < 1 ? LABOR_LIMITS.leaveFirstYearDays : LABOR_LIMITS.leaveFollowingYearsDays;

  const rawTotal = entitledDays + Math.max(0, params.carriedOverDays);
  const cappedWarning = rawTotal > LABOR_LIMITS.leaveMaxAccumulation;
  const effectiveAccrued = Math.min(LABOR_LIMITS.leaveMaxAccumulation, rawTotal);
  const availableDays = Math.max(0, Math.round((effectiveAccrued - Math.max(0, params.usedDays)) * 100) / 100);

  return {
    yearsCompleted,
    entitledDays,
    carriedOverDays: params.carriedOverDays,
    usedDays: params.usedDays,
    availableDays,
    cappedWarning,
    explanation: {
      title: 'Cálculo do saldo de férias',
      formula: 'Saldo = min(60, direito anual + dias transitados) − dias gozados',
      legalBasis: 'Lei do Trabalho 13/2023',
      verificationStatus: 'por_confirmar',
      inputs: [
        { label: 'Data de admissão', value: params.hireDateIso },
        { label: 'Anos completos', value: String(yearsCompleted) },
        { label: 'Dias transitados', value: `${params.carriedOverDays} dias` },
        { label: 'Dias já gozados', value: `${params.usedDays} dias` },
      ],
      steps: [
        {
          label: 'Direito do período',
          detail: yearsCompleted < 1 ? '1.º ano de serviço (12 dias).' : 'Anos seguintes (30 dias).',
          value: `${entitledDays} dias`,
        },
        {
          label: 'Acumulação máxima (60 dias)',
          detail: cappedWarning ? 'Total excedia 60 dias e foi limitado ao tecto legal.' : 'Dentro do limite de acumulação.',
          value: `${effectiveAccrued} dias`,
        },
        {
          label: 'Dedução de dias gozados',
          detail: `${effectiveAccrued} − ${params.usedDays}`,
          value: `${availableDays} dias`,
        },
      ],
      result: { label: 'Saldo disponível', value: `${availableDays} dias` },
      notes: ['Por confirmar no texto oficial da Lei do Trabalho 13/2023.'],
    },
  };
}

export function diffDaysFromToday(isoDate: string | null | undefined, todayIso = new Date().toISOString().slice(0, 10)): number | null {
  if (!isoDate) return null;
  const target = new Date(isoDate.slice(0, 10) + 'T00:00:00Z');
  const today = new Date(todayIso + 'T00:00:00Z');
  if (Number.isNaN(target.getTime())) return null;
  return Math.round((target.getTime() - today.getTime()) / (1000 * 60 * 60 * 24));
}
