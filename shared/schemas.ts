import { z } from 'zod';
import {
  ACCOUNTING_STANDARDS,
  ISPC_ACTIVITY_TYPES,
  LEGAL_RULE_CODES,
  MODULE_KEYS,
  MOZAMBIQUE_PROVINCES,
  TAX_REGIMES,
  USER_ROLES,
} from './constants.ts';

const dateIsoSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}$/, 'Data deve estar no formato AAAA-MM-DD');

export const nuitSchema = z
  .string()
  .trim()
  .regex(/^\d{9}$/, 'O NUIT deve conter exactamente 9 dígitos numéricos.');

export const companyCreateSchema = z.object({
  name: z.string().trim().min(2, 'Informe o nome comercial da empresa.').max(160),
  legal_name: z.string().trim().max(200).optional().nullable(),
  nuit: nuitSchema,
  nuel: z.string().trim().max(40).optional().nullable(),
  sector_code: z.string().trim().min(2, 'Seleccione o sector de actividade.').max(60),
  subsector_code: z.string().trim().max(60).optional().nullable(),
  address: z.string().trim().max(250).optional().nullable(),
  province: z.enum(MOZAMBIQUE_PROVINCES).optional().nullable(),
  city: z.string().trim().max(100).optional().nullable(),
  phone: z.string().trim().max(40).optional().nullable(),
  email: z.string().trim().email('E-mail inválido.').max(160).optional().nullable().or(z.literal('')),
  incorporation_date: dateIsoSchema.optional().nullable().or(z.literal('')),
  tax_regime: z.enum(TAX_REGIMES),
  ispc_activity_type: z.enum(ISPC_ACTIVITY_TYPES).optional().nullable(),
  ispc_start_date: dateIsoSchema.optional().nullable().or(z.literal('')),
  accounting_standard: z.enum(ACCOUNTING_STANDARDS),
  admin_full_name: z.string().trim().min(2, 'Informe o seu nome completo.').max(160).optional(),
});

export const companyUpdateSchema = companyCreateSchema.omit({ admin_full_name: true }).partial();

export const establishmentSchema = z.object({
  code: z.string().trim().min(1, 'Código obrigatório.').max(20),
  name: z.string().trim().min(2, 'Nome obrigatório.').max(120),
  address: z.string().trim().max(250).optional().nullable(),
  province: z.enum(MOZAMBIQUE_PROVINCES).optional().nullable(),
  is_headquarters: z.boolean().optional(),
  is_active: z.boolean().optional(),
});

export const bankAccountSchema = z.object({
  bank_name: z.string().trim().min(2, 'Nome do banco ou carteira obrigatório.').max(100),
  account_type: z.enum(['banco', 'carteira_movel']),
  currency: z.string().trim().length(3, 'Use código de moeda de 3 letras (ex.: MZN).').default('MZN'),
  account_number: z.string().trim().min(4, 'Número de conta ou telefone obrigatório.').max(60),
  nib: z.string().trim().max(40).optional().nullable(),
  iban: z.string().trim().max(50).optional().nullable(),
  is_default: z.boolean().optional(),
  is_active: z.boolean().optional(),
});

export const departmentSchema = z.object({
  code: z.string().trim().min(1, 'Código obrigatório.').max(20),
  name: z.string().trim().min(2, 'Nome obrigatório.').max(120),
  parent_id: z.string().uuid().optional().nullable(),
  is_active: z.boolean().optional(),
});

export const jobTitleSchema = z.object({
  code: z.string().trim().min(1, 'Código obrigatório.').max(20),
  name: z.string().trim().min(2, 'Nome obrigatório.').max(120),
  department_id: z.string().uuid().optional().nullable(),
  category_level: z.string().trim().max(60).optional().nullable(),
  is_active: z.boolean().optional(),
});

export const costCenterSchema = z.object({
  code: z.string().trim().min(1, 'Código obrigatório.').max(20),
  name: z.string().trim().min(2, 'Nome obrigatório.').max(120),
  is_active: z.boolean().optional(),
});

export const inviteUserSchema = z.object({
  email: z.string().trim().email('E-mail inválido.').max(160),
  role: z.enum(USER_ROLES),
  department_id: z.string().uuid().optional().nullable(),
});

export const acceptInviteSchema = z.object({
  token: z.string().trim().min(24, 'Token de convite inválido.'),
  full_name: z.string().trim().min(2, 'Informe o seu nome completo.').max(160),
});

export const updateMemberSchema = z.object({
  role: z.enum(USER_ROLES).optional(),
  department_id: z.string().uuid().optional().nullable(),
  status: z.enum(['active', 'suspended', 'removed']).optional(),
  full_name: z.string().trim().min(2).max(160).optional(),
});

export const rolePermissionUpdateSchema = z.object({
  permissions: z.array(
    z.object({
      role: z.enum(USER_ROLES),
      module_key: z.enum(MODULE_KEYS),
      can_view: z.boolean(),
      can_create: z.boolean(),
      can_edit: z.boolean(),
      can_approve: z.boolean(),
      can_export: z.boolean(),
    })
  ),
});

export const legalRuleDraftSchema = z.object({
  rule_code: z.enum(LEGAL_RULE_CODES),
  name: z.string().trim().min(3, 'Informe o nome da tabela legal.').max(160),
  legal_source: z.string().trim().min(3, 'Informe a fonte legal.').max(200),
  verification_status: z.enum(['confirmado', 'por_confirmar']).default('por_confirmar'),
  effective_from: dateIsoSchema,
  effective_to: dateIsoSchema.optional().nullable().or(z.literal('')),
  notes: z.string().trim().max(1000).optional().nullable(),
  irps_brackets: z
    .array(
      z.object({
        lower_limit: z.string().regex(/^\d+(\.\d{1,2})?$/),
        fixed_dep_0: z.string().regex(/^\d+(\.\d{1,2})?$/).nullable(),
        fixed_dep_1: z.string().regex(/^\d+(\.\d{1,2})?$/).nullable(),
        fixed_dep_2: z.string().regex(/^\d+(\.\d{1,2})?$/).nullable(),
        fixed_dep_3: z.string().regex(/^\d+(\.\d{1,2})?$/).nullable(),
        fixed_dep_4_plus: z.string().regex(/^\d+(\.\d{1,2})?$/).nullable(),
        coefficient: z.string().regex(/^\d+(\.\d{1,4})?$/).nullable(),
        sort_order: z.number().int().min(0),
      })
    )
    .optional(),
  tax_rates: z
    .array(
      z.object({
        rate_code: z.string().trim().min(1).max(60),
        label: z.string().trim().min(1).max(160),
        rate_percent: z.string().regex(/^\d+(\.\d{1,4})?$/),
        threshold_min: z.string().regex(/^\d+(\.\d{1,2})?$/).nullable().optional(),
        threshold_max: z.string().regex(/^\d+(\.\d{1,2})?$/).nullable().optional(),
        applies_to_regime: z.string().trim().max(40).nullable().optional(),
        is_exempt: z.boolean().optional(),
        legal_ref: z.string().trim().max(160).nullable().optional(),
        verification_status: z.enum(['confirmado', 'por_confirmar']).optional(),
      })
    )
    .optional(),
  min_wages: z
    .array(
      z.object({
        sector_code: z.string().trim().min(1).max(50),
        sector_name: z.string().trim().min(1).max(100),
        subsector_code: z.string().trim().min(1).max(50),
        subsector_name: z.string().trim().min(1).max(120),
        monthly_amount: z.string().regex(/^\d+(\.\d{1,2})?$/),
        is_custom: z.boolean().optional(),
      })
    )
    .optional(),
});

export const authSignInSchema = z.object({
  email: z.string().trim().email('Informe um e-mail válido.'),
  password: z.string().min(6, 'A palavra-passe deve ter pelo menos 6 caracteres.'),
});

export const authSignUpSchema = z.object({
  name: z.string().trim().min(2, 'Informe o seu nome.').max(120),
  email: z.string().trim().email('Informe um e-mail válido.'),
  password: z.string().min(8, 'A palavra-passe deve ter pelo menos 8 caracteres.'),
  privacyAccepted: z.literal(true, {
    message: 'É obrigatório aceitar a Política de Privacidade.',
  }),
  privacyVersion: z.literal('1.0', {
    message: 'A versão da Política de Privacidade é inválida.',
  }),
});

export const authForgotPasswordSchema = z.object({
  email: z.string().trim().email('Informe um e-mail válido.').max(160),
});

export const authResetPasswordSchema = z.object({
  token: z.string().trim().min(12, 'Código ou token de recuperação inválido.').max(512),
  newPassword: z.string().min(8, 'A nova palavra-passe deve ter pelo menos 8 caracteres.').max(128),
});

export const mfaVerifySchema = z.object({
  code: z.string().trim().regex(/^\d{6}$/, 'Informe o código de 6 dígitos.'),
});

export const importRowsSchema = z.object({
  target: z.enum(['departments', 'job_titles', 'cost_centers']),
  rows: z.array(
    z.object({
      code: z.string().trim().min(1).max(20),
      name: z.string().trim().min(2).max(120),
      category_level: z.string().trim().max(60).optional().nullable(),
    })
  ).min(1, 'Nenhuma linha válida para importar.').max(500),
});
