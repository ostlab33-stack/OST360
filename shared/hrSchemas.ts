import { z } from 'zod';

export const CONTRACT_TYPES = [
  'sem_termo',
  'prazo_certo',
  'prazo_incerto',
  'tempo_parcial',
  'prestacao_servicos',
] as const;
export type ContractType = (typeof CONTRACT_TYPES)[number];

export const CONTRACT_TYPE_LABELS: Record<ContractType, string> = {
  sem_termo: 'Contrato sem termo',
  prazo_certo: 'Contrato a prazo certo',
  prazo_incerto: 'Contrato a prazo incerto',
  tempo_parcial: 'Tempo parcial',
  prestacao_servicos: 'Prestação de serviços',
};

export const DOC_TYPES = [
  'bi',
  'passaporte',
  'dire',
  'autorizacao_trabalho',
  'carta_conducao',
  'certificado',
  'outro',
] as const;
export type EmployeeDocType = (typeof DOC_TYPES)[number];

export const DOC_TYPE_LABELS: Record<EmployeeDocType, string> = {
  bi: 'Bilhete de Identidade (BI)',
  passaporte: 'Passaporte',
  dire: 'DIRE',
  autorizacao_trabalho: 'Autorização de trabalho',
  carta_conducao: 'Carta de condução',
  certificado: 'Certificado / habilitações',
  outro: 'Outro documento',
};

export const ATTENDANCE_STATUSES = [
  'presente',
  'falta_justificada',
  'falta_injustificada',
  'atraso',
  'ferias',
  'licenca',
  'feriado',
  'folga',
] as const;
export type AttendanceStatus = (typeof ATTENDANCE_STATUSES)[number];

export const ATTENDANCE_STATUS_LABELS: Record<AttendanceStatus, string> = {
  presente: 'Presente',
  falta_justificada: 'Falta justificada',
  falta_injustificada: 'Falta injustificada',
  atraso: 'Atraso',
  ferias: 'Férias',
  licenca: 'Licença',
  feriado: 'Feriado',
  folga: 'Folga',
};

export const LEAVE_TYPES = [
  'ferias',
  'maternidade',
  'paternidade',
  'doenca',
  'falta_justificada',
  'licenca_sem_vencimento',
] as const;
export type LeaveType = (typeof LEAVE_TYPES)[number];

export const LEAVE_TYPE_LABELS: Record<LeaveType, string> = {
  ferias: 'Férias',
  maternidade: 'Licença de maternidade (90 dias)',
  paternidade: 'Licença de paternidade (7 dias)',
  doenca: 'Baixa por doença',
  falta_justificada: 'Falta justificada',
  licenca_sem_vencimento: 'Licença sem vencimento',
};

export const TECHNICAL_LEVELS = [
  'basico',
  'medio',
  'superior_chefia',
] as const;
export type TechnicalLevel = (typeof TECHNICAL_LEVELS)[number];

export const TECHNICAL_LEVEL_LABELS: Record<TechnicalLevel, string> = {
  basico: 'Básico / geral (probatório máx. 2 meses)',
  medio: 'Técnico médio (probatório máx. 3 meses)',
  superior_chefia: 'Técnico superior / chefia (probatório máx. 6 meses)',
};

const dateIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use o formato AAAA-MM-DD.');

export const employeeCreateSchema = z.object({
  employee_code: z.string().trim().min(1, 'Código obrigatório.').max(24),
  full_name: z.string().trim().min(2, 'Nome completo obrigatório.').max(160),
  email: z.string().trim().email('E-mail inválido.').max(160).optional().nullable().or(z.literal('')),
  phone: z.string().trim().max(40).optional().nullable(),
  birth_date: dateIso.optional().nullable().or(z.literal('')),
  gender: z.enum(['M', 'F', 'outro']).optional().nullable(),
  nationality: z.string().trim().min(2).max(80).default('Moçambicana'),
  is_foreign: z.boolean().default(false),
  id_doc_type: z.enum(['bi', 'passaporte', 'dire']).default('bi'),
  id_doc_number: z.string().trim().min(4, 'Número do documento obrigatório.').max(60),
  id_doc_expiry: dateIso.optional().nullable().or(z.literal('')),
  nuit: z.string().trim().regex(/^\d{9}$/, 'O NUIT deve ter 9 dígitos.').optional().nullable().or(z.literal('')),
  inss_number: z.string().trim().max(40).optional().nullable(),
  dependents_count: z.number().int().min(0).max(20).default(0),
  address: z.string().trim().max(250).optional().nullable(),
  department_id: z.string().uuid().optional().nullable().or(z.literal('')),
  job_title_id: z.string().uuid().optional().nullable().or(z.literal('')),
  cost_center_id: z.string().uuid().optional().nullable().or(z.literal('')),
  establishment_id: z.string().uuid().optional().nullable().or(z.literal('')),
  manager_employee_id: z.string().uuid().optional().nullable().or(z.literal('')),
  membership_id: z.string().uuid().optional().nullable().or(z.literal('')),
  hire_date: dateIso,
  technical_level: z.enum(TECHNICAL_LEVELS).default('basico'),
  base_salary: z.number().min(0, 'Salário inválido.').max(100_000_000),
  bank_name: z.string().trim().max(100).optional().nullable(),
  bank_account_number: z.string().trim().max(60).optional().nullable(),
  bank_nib: z.string().trim().max(40).optional().nullable(),
  work_permit_number: z.string().trim().max(80).optional().nullable(),
  work_permit_expiry: dateIso.optional().nullable().or(z.literal('')),
});

export const employeeUpdateSchema = employeeCreateSchema.partial().extend({
  status: z.enum(['active', 'inactive', 'terminated']).optional(),
  change_reason: z.string().trim().max(240).optional(),
});

export const contractCreateSchema = z.object({
  employee_id: z.string().uuid(),
  contract_type: z.enum(CONTRACT_TYPES),
  start_date: dateIso,
  end_date: dateIso.optional().nullable().or(z.literal('')),
  probation_end_date: dateIso.optional().nullable().or(z.literal('')),
  probation_in_writing: z.boolean().default(true),
  weekly_hours: z.number().min(1).max(60).default(48),
  base_salary: z.number().min(0).max(100_000_000),
  renewal_number: z.number().int().min(0).max(20).default(0),
  notes: z.string().trim().max(1000).optional().nullable(),
});

export const contractAmendmentSchema = z.object({
  amendment_type: z.enum(['renovacao', 'adenda', 'ajuste_salarial', 'alteracao_cargo']),
  effective_date: dateIso,
  new_end_date: dateIso.optional().nullable().or(z.literal('')),
  new_base_salary: z.number().min(0).max(100_000_000).optional().nullable(),
  summary: z.string().trim().min(3, 'Descreva a alteração.').max(500),
});

export const employeeDocumentSchema = z.object({
  doc_type: z.enum(DOC_TYPES),
  doc_number: z.string().trim().max(80).optional().nullable(),
  issue_date: dateIso.optional().nullable().or(z.literal('')),
  expiry_date: dateIso.optional().nullable().or(z.literal('')),
  notes: z.string().trim().max(300).optional().nullable(),
});

export const shiftSchema = z.object({
  code: z.string().trim().min(1).max(20),
  name: z.string().trim().min(2).max(100),
  start_time: z.string().regex(/^\d{2}:\d{2}$/),
  end_time: z.string().regex(/^\d{2}:\d{2}$/),
  break_minutes: z.number().int().min(0).max(240).default(60),
  is_night_shift: z.boolean().default(false),
  daily_hours: z.number().min(1).max(16).default(8),
});

export const attendanceRecordSchema = z.object({
  employee_id: z.string().uuid(),
  work_date: dateIso,
  shift_id: z.string().uuid().optional().nullable().or(z.literal('')),
  check_in: z.string().regex(/^\d{2}:\d{2}$/).optional().nullable().or(z.literal('')),
  check_out: z.string().regex(/^\d{2}:\d{2}$/).optional().nullable().or(z.literal('')),
  status: z.enum(ATTENDANCE_STATUSES),
  late_minutes: z.number().int().min(0).max(600).default(0),
  worked_hours: z.number().min(0).max(24).default(8),
  night_hours: z.number().min(0).max(24).default(0),
  notes: z.string().trim().max(300).optional().nullable(),
  correction_reason: z.string().trim().max(300).optional().nullable(),
});

export const overtimeRequestSchema = z.object({
  employee_id: z.string().uuid(),
  work_date: dateIso,
  hours: z.number().min(0.5).max(12),
  category: z.enum(['normal_50', 'apos_20h_100', 'excepcional_100']),
  reason: z.string().trim().min(3, 'Justifique as horas extra.').max(300),
});

export const closeAttendanceMonthSchema = z.object({
  period_month: z.string().regex(/^\d{4}-\d{2}$/, 'Use o formato AAAA-MM.'),
  notes: z.string().trim().max(400).optional().nullable(),
});

export const leaveRequestSchema = z.object({
  employee_id: z.string().uuid(),
  leave_type: z.enum(LEAVE_TYPES),
  start_date: dateIso,
  end_date: dateIso,
  days_requested: z.number().min(0.5).max(120),
  reason: z.string().trim().max(400).optional().nullable(),
});

export const holidaySchema = z.object({
  holiday_date: dateIso,
  name: z.string().trim().min(2).max(120),
  is_national: z.boolean().default(true),
});

// Tipos de resposta
export interface EmployeeRecord {
  id: string;
  company_id: string;
  employee_code: string;
  full_name: string;
  email: string | null;
  phone: string | null;
  birth_date: string | null;
  gender: string | null;
  nationality: string;
  is_foreign: boolean;
  id_doc_type: 'bi' | 'passaporte' | 'dire';
  id_doc_last4: string;
  id_doc_expiry: string | null;
  nuit: string | null;
  inss_number: string | null;
  dependents_count: number;
  address: string | null;
  department_id: string | null;
  department_name?: string | null;
  job_title_id: string | null;
  job_title_name?: string | null;
  cost_center_id: string | null;
  establishment_id: string | null;
  manager_employee_id: string | null;
  membership_id: string | null;
  hire_date: string;
  technical_level: TechnicalLevel;
  base_salary: string;
  bank_name: string | null;
  bank_account_last4: string | null;
  work_permit_number: string | null;
  work_permit_expiry: string | null;
  status: 'active' | 'inactive' | 'terminated';
  created_at: string;
}

export interface ContractRecord {
  id: string;
  employee_id: string;
  employee_name?: string;
  contract_type: ContractType;
  start_date: string;
  end_date: string | null;
  probation_end_date: string | null;
  probation_in_writing: boolean;
  weekly_hours: string;
  base_salary: string;
  renewal_number: number;
  status: 'active' | 'expired' | 'terminated' | 'renewed';
  notes: string | null;
  created_at: string;
}

export interface ForeignQuotaSummary {
  totalEmployees: number;
  foreignEmployees: number;
  maxAllowedPercent: number;
  maxAllowedCount: number;
  currentPercent: number;
  withinQuota: boolean;
  verificationStatus: 'por_confirmar';
}
