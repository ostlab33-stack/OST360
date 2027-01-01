import { z } from 'zod';

export const SALES_DOC_TYPES = [
  'cotacao',
  'factura',
  'recibo',
  'factura_recibo',
  'talao_venda',
  'nota_credito',
  'nota_debito',
  'guia_remessa',
] as const;
export type SalesDocType = (typeof SALES_DOC_TYPES)[number];

export const SALES_DOC_LABELS: Record<SalesDocType, string> = {
  cotacao: 'Cotação',
  factura: 'Factura',
  recibo: 'Recibo',
  factura_recibo: 'Factura-recibo',
  talao_venda: 'Talão de venda',
  nota_credito: 'Nota de crédito',
  nota_debito: 'Nota de débito',
  guia_remessa: 'Guia de remessa',
};

export const SALES_DOC_PREFIX: Record<SalesDocType, string> = {
  cotacao: 'COT',
  factura: 'FT',
  recibo: 'RC',
  factura_recibo: 'FR',
  talao_venda: 'TV',
  nota_credito: 'NC',
  nota_debito: 'ND',
  guia_remessa: 'GR',
};

export const PURCHASE_DOC_TYPES = [
  'encomenda',
  'factura_compra',
  'despesa',
  'auto_factura_ispc',
  'devolucao_compra',
] as const;
export type PurchaseDocType = (typeof PURCHASE_DOC_TYPES)[number];

export const PURCHASE_DOC_LABELS: Record<PurchaseDocType, string> = {
  encomenda: 'Encomenda',
  factura_compra: 'Factura de compra',
  despesa: 'Despesa',
  auto_factura_ispc: 'Auto-factura ISPC (fornecedor não registado)',
  devolucao_compra: 'Devolução / NC fornecedor',
};

export const TAX_CODES = ['normal_16', 'reduzida_5', 'isento', 'ispc_nao_sujeito'] as const;
export type TaxCode = (typeof TAX_CODES)[number];

export const TAX_CODE_LABELS: Record<TaxCode, string> = {
  normal_16: 'IVA Normal (16%)',
  reduzida_5: 'IVA Reduzido (5%)',
  isento: 'Isento de IVA (0%)',
  ispc_nao_sujeito: 'Sem IVA (Regime ISPC)',
};

export const STOCK_MOVEMENT_TYPES = ['entrada', 'saida', 'transferencia', 'contagem', 'venda', 'compra', 'devolucao', 'ajuste_inventario'] as const;
export type StockMovementType = (typeof STOCK_MOVEMENT_TYPES)[number];

export const STOCK_MOVEMENT_LABELS: Record<StockMovementType, string> = {
  entrada: 'Entrada',
  saida: 'Saída',
  transferencia: 'Transferência',
  contagem: 'Ajuste de contagem',
  venda: 'Saída por venda',
  compra: 'Entrada por compra',
  devolucao: 'Devolução',
  ajuste_inventario: 'Acerto de inventário físico',
};

export const customerSchema = z.object({
  code: z.string().trim().min(1).max(24),
  name: z.string().trim().min(2, 'Nome obrigatório.').max(160),
  nuit: z.string().trim().regex(/^\d{9}$/, 'NUIT deve ter 9 dígitos.').optional().or(z.literal('')).nullable(),
  email: z.string().trim().email('E-mail inválido.').optional().or(z.literal('')).nullable(),
  phone: z.string().trim().max(40).optional().nullable(),
  address: z.string().trim().max(240).optional().nullable(),
  province: z.string().trim().max(60).optional().nullable(),
  payment_terms_days: z.number().int().min(0).max(365).default(30),
  is_active: z.boolean().default(true),
});

export const supplierSchema = z.object({
  code: z.string().trim().min(1).max(24),
  name: z.string().trim().min(2, 'Nome obrigatório.').max(160),
  nuit: z.string().trim().regex(/^\d{9}$/, 'NUIT deve ter 9 dígitos.').optional().or(z.literal('')).nullable(),
  email: z.string().trim().email('E-mail inválido.').optional().or(z.literal('')).nullable(),
  phone: z.string().trim().max(40).optional().nullable(),
  address: z.string().trim().max(240).optional().nullable(),
  is_vat_registered: z.boolean().default(true),
  is_unregistered_individual: z.boolean().default(false),
  default_wht_rate: z.number().min(0).max(35).default(0),
  is_active: z.boolean().default(true),
});

export const catalogItemSchema = z.object({
  code: z.string().trim().min(1).max(32),
  barcode: z.string().trim().max(64).optional().or(z.literal('')).nullable(),
  category: z.string().trim().max(80).optional().or(z.literal('')).nullable(),
  name: z.string().trim().min(2, 'Descrição obrigatória.').max(160),
  item_kind: z.enum(['produto', 'servico']).default('produto'),
  unit: z.string().trim().min(1).max(16).default('un'),
  unit_price: z.number().min(0).max(1_000_000_000),
  cost_price: z.number().min(0).max(1_000_000_000).default(0),
  tax_code: z.enum(TAX_CODES).default('normal_16'),
  exemption_reason: z.string().trim().max(200).optional().nullable(),
  track_stock: z.boolean().default(true),
  min_stock: z.number().min(0).max(1_000_000).default(0),
  is_active: z.boolean().default(true),
});

export const warehouseSchema = z.object({
  code: z.string().trim().min(1).max(24),
  name: z.string().trim().min(2).max(120),
  establishment_id: z.string().uuid().optional().nullable(),
  is_default: z.boolean().default(false),
});

export const salesLineInputSchema = z.object({
  item_id: z.string().uuid().optional().nullable(),
  description: z.string().trim().min(1, 'Descrição obrigatória.').max(240),
  quantity: z.number().min(0.001, 'Quantidade deve ser positiva.').max(1_000_000),
  unit_price: z.number().min(0).max(1_000_000_000),
  discount_amount: z.number().min(0).max(1_000_000_000).default(0),
  tax_code: z.enum(TAX_CODES).default('normal_16'),
  exemption_reason: z.string().trim().max(200).optional().nullable(),
  price_includes_vat: z.boolean().default(false),
});

export const createSalesDocSchema = z.object({
  doc_type: z.enum(SALES_DOC_TYPES),
  customer_id: z.string().uuid(),
  establishment_id: z.string().uuid().optional().nullable(),
  warehouse_id: z.string().uuid().optional().nullable(),
  series_id: z.string().uuid().optional().nullable(),
  related_doc_id: z.string().uuid().optional().nullable(),
  issue_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use o formato AAAA-MM-DD.'),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  currency: z.string().trim().length(3).default('MZN'),
  fx_rate: z.number().min(0.0001).max(1_000_000).default(1),
  notes: z.string().trim().max(500).optional().nullable(),
  lines: z.array(salesLineInputSchema).min(1, 'Adicione pelo menos uma linha.'),
});

export const salesPaymentSchema = z.object({
  payment_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amount: z.number().min(0.01, 'Valor deve ser positivo.').max(1_000_000_000),
  method: z.enum(['numerario', 'transferencia', 'mpesa', 'emola', 'mkesh', 'cheque', 'cartao']).default('transferencia'),
  reference: z.string().trim().max(120).optional().nullable(),
  notes: z.string().trim().max(240).optional().nullable(),
});

export const recurringInvoiceSchema = z.object({
  customer_id: z.string().uuid(),
  frequency: z.enum(['monthly', 'quarterly', 'annual']).default('monthly'),
  next_run_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  description: z.string().trim().min(2).max(200),
  lines: z.array(salesLineInputSchema).min(1),
  is_active: z.boolean().default(true),
});

export const purchaseBudgetSchema = z.object({
  category: z.string().trim().min(2).max(80),
  period_year: z.number().int().min(2020).max(2100),
  monthly_limit: z.number().min(0).max(1_000_000_000),
  notes: z.string().trim().max(240).optional().nullable(),
});

export const createPurchaseDocSchema = z.object({
  doc_type: z.enum(PURCHASE_DOC_TYPES),
  supplier_id: z.string().uuid(),
  warehouse_id: z.string().uuid().optional().nullable(),
  supplier_doc_number: z.string().trim().max(80).optional().nullable(),
  category: z.string().trim().min(1).max(80).default('Operacional'),
  issue_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  has_import_declaration: z.boolean().default(false),
  wht_rate_percent: z.number().min(0).max(35).default(0),
  wht_trigger_reason: z
    .enum(['reconhecimento_custo', 'pagamento', 'vencimento', 'disponibilizacao', 'liquidacao', 'apuramento'])
    .optional()
    .nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
  lines: z.array(salesLineInputSchema).min(1, 'Adicione pelo menos uma linha.'),
});

export const stockMovementSchema = z.object({
  movement_type: z.enum(['entrada', 'saida', 'transferencia', 'contagem']),
  warehouse_id: z.string().uuid(),
  target_warehouse_id: z.string().uuid().optional().nullable(),
  item_id: z.string().uuid(),
  quantity: z.number().min(0.001, 'Quantidade deve ser positiva.').max(1_000_000),
  unit_cost: z.number().min(0).max(1_000_000_000).optional().nullable(),
  reference: z.string().trim().max(120).optional().nullable(),
  notes: z.string().trim().max(240).optional().nullable(),
});
