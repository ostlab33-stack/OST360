import { z } from 'zod';

export const PAYROLL_ITEM_TYPES = [
  'base',
  'subsidio',
  'bonus',
  'comissao',
  'hora_extra',
  'adiantamento',
  'emprestimo',
  'desconto',
] as const;
export type PayrollItemType = (typeof PAYROLL_ITEM_TYPES)[number];

export const PAYROLL_ITEM_TYPE_LABELS: Record<PayrollItemType, string> = {
  base: 'Salário base',
  subsidio: 'Subsídio',
  bonus: 'Bónus',
  comissao: 'Comissão',
  hora_extra: 'Horas extra',
  adiantamento: 'Adiantamento',
  emprestimo: 'Empréstimo',
  desconto: 'Outro desconto',
};

export const PAYROLL_RUN_STATUSES = [
  'draft',
  'calculated',
  'in_review',
  'approved',
  'closed',
  'paid',
] as const;
export type PayrollRunStatus = (typeof PAYROLL_RUN_STATUSES)[number];

export const PAYROLL_RUN_STATUS_LABELS: Record<PayrollRunStatus, string> = {
  draft: 'Rascunho',
  calculated: 'Calculada',
  in_review: 'Em revisão',
  approved: 'Aprovada',
  closed: 'Fechada (imutável)',
  paid: 'Paga',
};

export const payrollItemSchema = z.object({
  code: z.string().trim().min(1, 'Código obrigatório.').max(24),
  name: z.string().trim().min(2, 'Nome obrigatório.').max(120),
  item_type: z.enum(PAYROLL_ITEM_TYPES),
  kind: z.enum(['earning', 'deduction']),
  subject_to_irps: z.boolean().default(true),
  subject_to_inss: z.boolean().default(true),
  is_regular: z.boolean().default(true),
  is_active: z.boolean().default(true),
});

export const createPayrollRunSchema = z.object({
  period_month: z.string().regex(/^\d{4}-\d{2}$/, 'Use o formato AAAA-MM.'),
  run_type: z.enum(['regular', 'rectification']).default('regular'),
  rectifies_run_id: z.string().uuid().optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
});

export const payrollAdjustmentSchema = z.object({
  employee_id: z.string().uuid(),
  payroll_item_id: z.string().uuid(),
  amount: z.number().min(0.01, 'Valor deve ser positivo.').max(100_000_000),
  notes: z.string().trim().max(240).optional().nullable(),
});

export const attendancePayrollEntrySchema = z.object({
  employee_id: z.string().uuid(),
  work_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use o formato AAAA-MM-DD.'),
  entry_type: z.enum(['base_salary', 'rubric']),
  payroll_item_id: z.string().uuid().optional().nullable(),
  amount: z.number().min(0.01, 'O valor deve ser positivo.').max(100_000_000),
  notes: z.string().trim().min(3, 'Indique o motivo do lançamento.').max(240),
}).superRefine((entry, context) => {
  const date = new Date(`${entry.work_date}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== entry.work_date) {
    context.addIssue({
      code: 'custom',
      path: ['work_date'],
      message: 'A data do lançamento não é válida.',
    });
  }
  if (entry.entry_type === 'base_salary' && entry.payroll_item_id) {
    context.addIssue({
      code: 'custom',
      path: ['payroll_item_id'],
      message: 'Uma alteração de salário base não pode usar uma rubrica.',
    });
  }
  if (entry.entry_type === 'rubric' && !entry.payroll_item_id) {
    context.addIssue({
      code: 'custom',
      path: ['payroll_item_id'],
      message: 'Seleccione uma rubrica salarial.',
    });
  }
});

export interface PayrollItemRecord {
  id: string;
  company_id: string;
  code: string;
  name: string;
  item_type: PayrollItemType;
  kind: 'earning' | 'deduction';
  subject_to_irps: boolean;
  subject_to_inss: boolean;
  is_regular: boolean;
  is_active: boolean;
}

export interface PayrollRunRecord {
  id: string;
  company_id: string;
  period_month: string;
  run_type: 'regular' | 'rectification';
  rectifies_run_id: string | null;
  status: PayrollRunStatus;
  total_gross: string;
  total_irps: string;
  total_inss_employee: string;
  total_inss_employer: string;
  total_deductions: string;
  total_net: string;
  employee_count: number;
  alerts_count: number;
  attendance_closure_id: string | null;
  legal_rule_set_id: string | null;
  notes: string | null;
  created_by_membership_id: string | null;
  approved_by_membership_id: string | null;
  approved_at: string | null;
  closed_at: string | null;
  paid_at: string | null;
  created_at: string;
}

export interface PayrollLineRecord {
  id: string;
  run_id: string;
  employee_id: string;
  employee_code: string;
  employee_name: string;
  department_name?: string | null;
  nuit: string | null;
  inss_number: string | null;
  bank_name: string | null;
  bank_account_last4: string | null;
  dependents_count: number;
  base_salary: string;
  worked_days: string;
  unjustified_absences: string;
  overtime_50_hours: string;
  overtime_100_hours: string;
  night_hours: string;
  gross_total: string;
  irps_taxable_base: string;
  inss_taxable_base: string;
  irps_amount: string;
  inss_employee: string;
  inss_employer: string;
  other_deductions: string;
  net_total: string;
  alerts_json: string[];
  explanation_json: Record<string, unknown>;
}
