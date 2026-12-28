import type { TechnicalLevel } from './hrSchemas.ts';

export type ProbationUnit = 'dias' | 'meses';
export type ContractAlertType =
  | 'fim_contrato'
  | 'aviso_nao_renovacao'
  | 'fim_probatorio'
  | 'documento_em_falta';

export interface ContractAlertPlan {
  type: ContractAlertType;
  dueDate: string;
  eventDate: string;
  daysBefore?: number;
}

export interface ContractAlertInput {
  contract_type: string;
  start_date: string;
  end_date: string | null;
  probation_end_date: string | null;
  probation_duration_value: number | null;
  probation_duration_unit: ProbationUnit | null;
  status: string;
  has_document: boolean;
  alerts_enabled?: boolean;
}

function utcDate(value: string): Date {
  const [year, month, day] = value.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day));
}

function isoDate(value: Date): string {
  return value.toISOString().slice(0, 10);
}

export function addIsoDays(value: string, days: number): string {
  const date = utcDate(value);
  date.setUTCDate(date.getUTCDate() + days);
  return isoDate(date);
}

export function addIsoMonths(value: string, months: number): string {
  const date = utcDate(value);
  const day = date.getUTCDate();
  date.setUTCDate(1);
  date.setUTCMonth(date.getUTCMonth() + months);
  const lastDay = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
  date.setUTCDate(Math.min(day, lastDay));
  return isoDate(date);
}

export function daysBetween(start: string, end: string): number {
  return Math.round((utcDate(end).getTime() - utcDate(start).getTime()) / 86_400_000);
}

export function maputoToday(now = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Maputo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(now);
  const year = parts.find((part) => part.type === 'year')?.value;
  const month = parts.find((part) => part.type === 'month')?.value;
  const day = parts.find((part) => part.type === 'day')?.value;
  if (!year || !month || !day) throw new Error('Não foi possível determinar a data de Maputo.');
  return `${year}-${month}-${day}`;
}

export function formatMaputoDate(value: string | null): string {
  if (!value) return '—';
  return new Intl.DateTimeFormat('pt-MZ', {
    timeZone: 'Africa/Maputo',
    day: '2-digit',
    month: '2-digit',
    year: 'numeric',
  }).format(utcDate(value));
}

export function getProbationMaximum(input: {
  contractType: 'sem_termo' | 'prazo_certo' | 'prazo_incerto';
  technicalLevel: TechnicalLevel;
  startDate: string;
  endDate?: string | null;
}): { value: number; unit: ProbationUnit } {
  if (input.contractType === 'sem_termo') {
    return {
      value: input.technicalLevel === 'medio' ? 3 : input.technicalLevel === 'superior_chefia' ? 6 : 2,
      unit: 'meses',
    };
  }
  if (input.contractType === 'prazo_incerto') return { value: 15, unit: 'dias' };

  if (!input.endDate) return { value: 15, unit: 'dias' };
  if (input.endDate > addIsoMonths(input.startDate, 12)) return { value: 3, unit: 'meses' };
  if (input.endDate > addIsoMonths(input.startDate, 6)) return { value: 1, unit: 'meses' };
  return { value: 15, unit: 'dias' };
}

export function calculateProbationEndDate(
  startDate: string,
  duration: number,
  unit: ProbationUnit
): string {
  const exclusiveEnd = unit === 'meses'
    ? addIsoMonths(startDate, duration)
    : addIsoDays(startDate, duration);
  return addIsoDays(exclusiveEnd, -1);
}

export function isFixedTermExceptionEligible(input: {
  employeeCount: number;
  incorporationDate: string | null;
  contractStartDate: string;
}): boolean {
  if (input.employeeCount > 100 || !input.incorporationDate) return false;
  return input.contractStartDate >= input.incorporationDate
    && input.contractStartDate < addIsoMonths(input.incorporationDate, 96);
}

export function buildContractAlertPlans(contract: ContractAlertInput): ContractAlertPlan[] {
  if (contract.status !== 'active' || contract.alerts_enabled === false) return [];
  const plans: ContractAlertPlan[] = [];

  if (contract.contract_type === 'prazo_certo' && contract.end_date) {
    for (const daysBefore of [60, 30, 15]) {
      const dueDate = addIsoDays(contract.end_date, -daysBefore);
      if (dueDate >= contract.start_date) {
        plans.push({ type: 'fim_contrato', dueDate, eventDate: contract.end_date, daysBefore });
      }
    }

    const noticeDays = contract.end_date > addIsoMonths(contract.start_date, 12)
      ? 30
      : contract.end_date >= addIsoMonths(contract.start_date, 3)
        ? 15
        : null;
    if (noticeDays) {
      const noticeDate = addIsoDays(contract.end_date, -noticeDays);
      for (const daysBefore of [15, 7, 0]) {
        const dueDate = addIsoDays(noticeDate, -daysBefore);
        if (dueDate >= contract.start_date) {
          plans.push({ type: 'aviso_nao_renovacao', dueDate, eventDate: noticeDate, daysBefore });
        }
      }
    }
  }

  if (contract.probation_end_date) {
    const days = contract.probation_duration_value === 15
      && contract.probation_duration_unit === 'dias'
      ? [7, 4]
      : [15, 7];
    for (const daysBefore of days) {
      const dueDate = addIsoDays(contract.probation_end_date, -daysBefore);
      if (dueDate >= contract.start_date) {
        plans.push({ type: 'fim_probatorio', dueDate, eventDate: contract.probation_end_date, daysBefore });
      }
    }
  }

  if (!contract.has_document) {
    const dueDate = addIsoDays(contract.start_date, 7);
    plans.push({ type: 'documento_em_falta', dueDate, eventDate: dueDate });
  }

  return plans;
}

export function contractAlertSeverity(dueDate: string, today: string): 'urgente' | 'atencao' | 'informativo' {
  const daysUntil = daysBetween(today, dueDate);
  if (daysUntil <= 7) return 'urgente';
  if (daysUntil <= 15) return 'atencao';
  return 'informativo';
}
