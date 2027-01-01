import { z } from 'zod';

export const TREASURY_ACCOUNT_TYPES = ['caixa', 'banco', 'mpesa', 'emola', 'mkesh'] as const;
export type TreasuryAccountType = (typeof TREASURY_ACCOUNT_TYPES)[number];

export const TREASURY_ACCOUNT_LABELS: Record<TreasuryAccountType, string> = {
  caixa: 'Caixa',
  banco: 'Banco',
  mpesa: 'M-Pesa',
  emola: 'e-Mola',
  mkesh: 'mKesh',
};

export const ACCOUNT_CLASSES = ['ativo', 'passivo', 'capital_proprio', 'rendimento', 'gasto'] as const;
export type AccountClass = (typeof ACCOUNT_CLASSES)[number];

export const ACCOUNT_CLASS_LABELS: Record<AccountClass, string> = {
  ativo: 'Activo',
  passivo: 'Passivo',
  capital_proprio: 'Capital próprio',
  rendimento: 'Rendimento',
  gasto: 'Gasto',
};

export const treasuryAccountSchema = z.object({
  code: z.string().trim().min(1).max(24),
  name: z.string().trim().min(2).max(120),
  account_type: z.enum(TREASURY_ACCOUNT_TYPES),
  currency: z.string().trim().length(3).default('MZN'),
  opening_balance: z.number().min(-1_000_000_000).max(1_000_000_000).default(0),
});

export const treasuryMovementSchema = z.object({
  account_id: z.string().uuid(),
  target_account_id: z.string().uuid().optional().nullable(),
  movement_type: z.enum(['entrada', 'saida', 'transferencia']),
  movement_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amount: z.number().min(0.01, 'Valor deve ser positivo.').max(1_000_000_000),
  currency: z.string().trim().length(3).default('MZN'),
  fx_rate: z.number().min(0.0001).max(1_000_000).default(1),
  description: z.string().trim().min(2).max(240),
  reference: z.string().trim().max(120).optional().nullable(),
});

export const cashClosureSchema = z.object({
  account_id: z.string().uuid(),
  closure_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  counted_balance: z.number().min(0).max(1_000_000_000),
  notes: z.string().trim().max(300).optional().nullable(),
});

export const exchangeRateSchema = z.object({
  currency: z.string().trim().length(3),
  rate_to_mzn: z.number().min(0.0001).max(1_000_000),
  effective_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  source_note: z.string().trim().max(120).default('Taxa manual'),
});

export const chartAccountSchema = z.object({
  code: z.string().trim().min(1).max(32),
  name: z.string().trim().min(2).max(160),
  account_class: z.enum(ACCOUNT_CLASSES),
  parent_code: z.string().trim().max(32).optional().nullable(),
  is_postable: z.boolean().default(true),
  standard: z.enum(['pgc_nirf', 'pgc_pe']).default('pgc_pe'),
});

export const journalLineInputSchema = z.object({
  account_id: z.string().uuid(),
  cost_center_id: z.string().uuid().optional().nullable(),
  description: z.string().trim().max(240).optional().nullable(),
  debit: z.number().min(0).max(1_000_000_000).default(0),
  credit: z.number().min(0).max(1_000_000_000).default(0),
});

export const createJournalEntrySchema = z.object({
  journal_code: z.string().trim().min(1).max(24).default('DIARIO_GERAL'),
  entry_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  description: z.string().trim().min(2).max(240),
  reference: z.string().trim().max(120).optional().nullable(),
  lines: z.array(journalLineInputSchema).min(2, 'Um lançamento exige pelo menos 2 linhas (débito e crédito).'),
});

export const closeAccountingPeriodSchema = z.object({
  period_month: z.string().regex(/^\d{4}-\d{2}$/, 'Use o formato AAAA-MM.'),
  is_annual_close: z.boolean().default(false),
  notes: z.string().trim().max(300).optional().nullable(),
});

export const fixedAssetSchema = z.object({
  code: z.string().trim().min(1).max(24),
  name: z.string().trim().min(2).max(160),
  category: z.string().trim().min(2).max(80),
  acquisition_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  acquisition_cost: z.number().min(0.01).max(1_000_000_000),
  residual_value: z.number().min(0).max(1_000_000_000).default(0),
  useful_life_months: z.number().int().min(1).max(600),
});

export const disposeAssetSchema = z.object({
  disposal_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  disposal_type: z.enum(['venda', 'abate']),
  sale_proceeds: z.number().min(0).max(1_000_000_000).default(0),
  notes: z.string().trim().max(300).optional().nullable(),
});

export const updateTreasuryAccountSchema = z.object({
  code: z.string().trim().min(1).max(24).optional(),
  name: z.string().trim().min(2).max(120).optional(),
  account_type: z.enum(TREASURY_ACCOUNT_TYPES).optional(),
  is_active: z.boolean().optional(),
});

export const updateChartAccountSchema = z.object({
  name: z.string().trim().min(2).max(160).optional(),
  account_class: z.enum(ACCOUNT_CLASSES).optional(),
  parent_code: z.string().trim().max(32).optional().nullable(),
  is_postable: z.boolean().optional(),
  is_active: z.boolean().optional(),
});

export const updateFixedAssetSchema = z.object({
  name: z.string().trim().min(2).max(160).optional(),
  category: z.string().trim().min(2).max(80).optional(),
  residual_value: z.number().min(0).max(1_000_000_000).optional(),
  useful_life_months: z.number().int().min(1).max(600).optional(),
  notes: z.string().trim().max(300).optional().nullable(),
});

