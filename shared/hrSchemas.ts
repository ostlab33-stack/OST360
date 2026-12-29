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
  'incompleto',
  'trabalho_externo',
  'descanso_semanal',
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
  incompleto: 'Incompleto',
  trabalho_externo: 'Trabalho externo',
  descanso_semanal: 'Descanso semanal',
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

export const PAYMENT_METHODS = [
  'transferencia',
  'mpesa',
  'emola',
  'mkesh',
  'numerario',
  'cheque',
] as const;
export type PaymentMethod = (typeof PAYMENT_METHODS)[number];

export const PAYMENT_METHOD_LABELS: Record<PaymentMethod, string> = {
  transferencia: 'Transferência bancária',
  mpesa: 'M-Pesa',
  emola: 'e-Mola',
  mkesh: 'M-Kesh',
  numerario: 'Numerário',
  cheque: 'Cheque',
};

const dateIso = z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use o formato AAAA-MM-DD.');
const phoneSchema = z.string().trim().regex(
  /^(?:\+?[1-9]\d{7,14}|(?:2|8)\d{7})$/,
  'Telefone moçambicano ou internacional inválido.'
);

export const emergencyContactSchema = z.object({
  id: z.string().uuid().optional(),
  full_name: z.string().trim().min(2).max(160),
  relationship: z.string().trim().min(2).max(80),
  phone: phoneSchema,
});

export const employeeDependentSchema = z.object({
  id: z.string().uuid().optional(),
  full_name: z.string().trim().min(2).max(160),
  relationship: z.string().trim().min(2).max(80),
  birth_date: dateIso.optional().nullable().or(z.literal('')),
});

export function normalizeImportedGender(value: unknown): string | undefined {
  const normalized = String(value ?? '')
    .trim()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase();
  if (!normalized) return undefined;
  if (['m', 'masculino'].includes(normalized)) return 'M';
  if (['f', 'feminino'].includes(normalized)) return 'F';
  if (['outro', 'outra'].includes(normalized)) return 'outro';
  return normalized;
}

export const employeeCreateSchema = z.object({
  employee_code: z.string().trim().min(1, 'Código obrigatório.').max(24),
  full_name: z.string().trim().min(2, 'Nome completo obrigatório.').max(160),
  email: z.string().trim().email('E-mail inválido.').max(160).optional().nullable().or(z.literal('')),
  phone: phoneSchema.optional().nullable().or(z.literal('')),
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
  marital_status: z.string().trim().max(40).optional().nullable(),
  birthplace: z.string().trim().max(120).optional().nullable(),
  province: z.string().trim().max(80).optional().nullable(),
  district: z.string().trim().max(120).optional().nullable(),
  personal_email: z.string().trim().email().max(160).optional().nullable().or(z.literal('')),
  alt_phone: phoneSchema.optional().nullable().or(z.literal('')),
  professional_category: z.string().trim().max(120).optional().nullable(),
  education_level: z.string().trim().max(120).optional().nullable(),
  payment_method: z.enum(PAYMENT_METHODS).default('transferencia'),
  mobile_money_number: z.string().trim().max(40).optional().nullable(),
  photo_file_id: z.string().uuid().optional().nullable().or(z.literal('')),
  emergency_contacts: z.array(emergencyContactSchema).default([]),
  dependents: z.array(employeeDependentSchema).default([]),
}).superRefine((value, ctx) => {
  if (['mpesa', 'emola', 'mkesh'].includes(value.payment_method) && !value.mobile_money_number?.trim()) {
    ctx.addIssue({
      code: 'custom',
      path: ['mobile_money_number'],
      message: 'Número móvel obrigatório para este método.',
    });
  }
  if (value.is_foreign && value.work_permit_expiry && value.work_permit_expiry <= value.hire_date) {
    ctx.addIssue({
      code: 'custom',
      path: ['work_permit_expiry'],
      message: 'A validade deve ser posterior à admissão.',
    });
  }
});

export const employeeUpdateSchema = z.object({
  employee_code: z.string().trim().min(1).max(24).optional(),
  full_name: z.string().trim().min(2).max(160).optional(),
  email: z.string().trim().email().max(160).optional().nullable().or(z.literal('')),
  phone: phoneSchema.optional().nullable().or(z.literal('')),
  birth_date: dateIso.optional().nullable().or(z.literal('')),
  gender: z.enum(['M', 'F', 'outro']).optional().nullable(),
  nationality: z.string().trim().min(2).max(80).optional(),
  is_foreign: z.boolean().optional(),
  id_doc_type: z.enum(['bi', 'passaporte', 'dire']).optional(),
  id_doc_number: z.string().trim().min(4).max(60).optional().or(z.literal('')),
  id_doc_expiry: dateIso.optional().nullable().or(z.literal('')),
  nuit: z.string().trim().regex(/^\d{9}$/).optional().nullable().or(z.literal('')),
  inss_number: z.string().trim().max(40).optional().nullable(),
  dependents_count: z.number().int().min(0).max(20).optional(),
  address: z.string().trim().max(250).optional().nullable(),
  department_id: z.string().uuid().optional().nullable().or(z.literal('')),
  job_title_id: z.string().uuid().optional().nullable().or(z.literal('')),
  cost_center_id: z.string().uuid().optional().nullable().or(z.literal('')),
  establishment_id: z.string().uuid().optional().nullable().or(z.literal('')),
  manager_employee_id: z.string().uuid().optional().nullable().or(z.literal('')),
  membership_id: z.string().uuid().optional().nullable().or(z.literal('')),
  hire_date: dateIso.optional(),
  technical_level: z.enum(TECHNICAL_LEVELS).optional(),
  base_salary: z.number().min(0).max(100_000_000).optional(),
  bank_name: z.string().trim().max(100).optional().nullable(),
  bank_account_number: z.string().trim().max(60).optional().nullable().or(z.literal('')),
  bank_nib: z.string().trim().max(40).optional().nullable().or(z.literal('')),
  work_permit_number: z.string().trim().max(80).optional().nullable(),
  work_permit_expiry: dateIso.optional().nullable().or(z.literal('')),
  marital_status: z.string().trim().max(40).optional().nullable(),
  birthplace: z.string().trim().max(120).optional().nullable(),
  province: z.string().trim().max(80).optional().nullable(),
  district: z.string().trim().max(120).optional().nullable(),
  personal_email: z.string().trim().email().max(160).optional().nullable().or(z.literal('')),
  alt_phone: phoneSchema.optional().nullable().or(z.literal('')),
  professional_category: z.string().trim().max(120).optional().nullable(),
  education_level: z.string().trim().max(120).optional().nullable(),
  payment_method: z.enum(PAYMENT_METHODS).optional(),
  mobile_money_number: z.string().trim().max(40).optional().nullable(),
  photo_file_id: z.string().uuid().optional().nullable().or(z.literal('')),
  emergency_contacts: z.array(emergencyContactSchema).optional(),
  dependents: z.array(employeeDependentSchema).optional(),
  status: z.enum(['active', 'inactive', 'terminated']).optional(),
  change_reason: z.string().trim().max(240).optional(),
}).superRefine((value, ctx) => {
  if (['mpesa', 'emola', 'mkesh'].includes(value.payment_method ?? '') && !value.mobile_money_number?.trim()) {
    ctx.addIssue({
      code: 'custom',
      path: ['mobile_money_number'],
      message: 'Número móvel obrigatório para este método.',
    });
  }
});

export const contractCreateSchema = z.object({
  employee_id: z.string().uuid(),
  contract_type: z.enum(['sem_termo', 'prazo_certo', 'prazo_incerto']),
  start_date: dateIso,
  end_date: dateIso.optional().nullable().or(z.literal('')),
  justification: z.string().trim().max(500).optional().nullable().or(z.literal('')),
  work_location: z.string().trim().max(180).optional().nullable().or(z.literal('')),
  salary_periodicity: z.enum(['mensal', 'quinzenal', 'semanal']).default('mensal'),
  probation_in_writing: z.boolean().default(false),
  probation_duration_value: z.number().int().min(1).max(180).optional().nullable(),
  probation_duration_unit: z.enum(['dias', 'meses']).optional().nullable(),
  weekly_hours: z.number().min(1).max(48).default(48),
  base_salary: z.number().min(0).max(100_000_000),
  renewal_number: z.number().int().min(0).max(20).default(0),
  notes: z.string().trim().max(1000).optional().nullable(),
}).superRefine((value, ctx) => {
  if (value.contract_type === 'prazo_certo' && !value.end_date) {
    ctx.addIssue({ code: 'custom', path: ['end_date'], message: 'Informe a data de fim do contrato a prazo certo.' });
  }
  if (value.contract_type !== 'prazo_certo' && value.end_date) {
    ctx.addIssue({ code: 'custom', path: ['end_date'], message: 'A data de fim só se aplica ao contrato a prazo certo.' });
  }
  if (value.end_date && value.end_date <= value.start_date) {
    ctx.addIssue({ code: 'custom', path: ['end_date'], message: 'A data de fim deve ser posterior à data de início.' });
  }
  if (value.contract_type !== 'sem_termo' && !value.justification?.trim()) {
    ctx.addIssue({ code: 'custom', path: ['justification'], message: 'A justificação é obrigatória nos contratos a prazo.' });
  }
  if (value.probation_in_writing && (!value.probation_duration_value || !value.probation_duration_unit)) {
    ctx.addIssue({ code: 'custom', path: ['probation_duration_value'], message: 'Informe a duração do período probatório.' });
  }
  if (!value.probation_in_writing && (value.probation_duration_value || value.probation_duration_unit)) {
    ctx.addIssue({ code: 'custom', path: ['probation_duration_value'], message: 'A duração só é permitida quando o período probatório está activo.' });
  }
});

export const contractAmendmentSchema = z.object({
  amendment_type: z.enum(['renovacao', 'adenda', 'alteracao_cargo']),
  effective_date: dateIso,
  new_end_date: dateIso.optional().nullable().or(z.literal('')),
  new_base_salary: z.number().min(0).max(100_000_000).optional().nullable(),
  summary: z.string().trim().min(3, 'Descreva a alteração.').max(500),
}).superRefine((value, context) => {
  if ('new_base_salary' in value && value.new_base_salary !== undefined && value.new_base_salary !== null) {
    context.addIssue({
      code: 'custom',
      path: ['new_base_salary'],
      message: 'Registe as alterações salariais através da Assiduidade.',
    });
  }
});

export const employeeDocumentSchema = z.object({
  doc_type: z.enum(DOC_TYPES),
  doc_number: z.string().trim().max(80).optional().nullable(),
  issue_date: dateIso.optional().nullable().or(z.literal('')),
  expiry_date: dateIso.optional().nullable().or(z.literal('')),
  file_id: z.string().uuid().optional().nullable().or(z.literal('')),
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
  active_contract_id?: string | null;
  active_contract_type?: ContractType | null;
  active_contract_start_date?: string | null;
  active_contract_end_date?: string | null;
  active_contract_file_id?: string | null;
  active_contract_document_name?: string | null;
  technical_level: TechnicalLevel;
  base_salary: string;
  bank_name: string | null;
  bank_account_last4: string | null;
  bank_nib_last4: string | null;
  work_permit_number: string | null;
  work_permit_expiry: string | null;
  marital_status: string | null;
  birthplace: string | null;
  province: string | null;
  district: string | null;
  personal_email: string | null;
  alt_phone: string | null;
  professional_category: string | null;
  education_level: string | null;
  payment_method: PaymentMethod;
  mobile_money_number: string | null;
  photo_file_id: string | null;
  emergency_contacts?: EmployeeEmergencyContact[];
  dependents?: EmployeeDependent[];
  status: 'active' | 'inactive' | 'terminated';
  created_at: string;
}

export interface EmployeeEmergencyContact {
  id: string;
  full_name: string;
  relationship: string;
  phone: string;
}

export interface EmployeeDependent {
  id: string;
  full_name: string;
  relationship: string;
  birth_date: string | null;
}

export interface ContractRecord {
  id: string;
  employee_id: string;
  employee_name?: string;
  employee_code?: string;
  category?: string | null;
  contract_type: ContractType;
  start_date: string;
  end_date: string | null;
  probation_end_date: string | null;
  probation_in_writing: boolean;
  probation_duration_value?: number | null;
  probation_duration_unit?: 'dias' | 'meses' | null;
  weekly_hours: string;
  base_salary: string;
  renewal_number: number;
  status: 'active' | 'expired' | 'terminated' | 'renewed';
  notes: string | null;
  justification?: string | null;
  work_location?: string | null;
  salary_periodicity?: 'mensal' | 'quinzenal' | 'semanal';
  contract_file_id?: string | null;
  document_name?: string | null;
  auto_renewal_enabled?: boolean;
  alerts_enabled?: boolean;
  department_name?: string | null;
  job_title_name?: string | null;
  employee_email?: string | null;
  display_status?: 'active' | 'expired' | 'terminated' | 'renewed';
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
