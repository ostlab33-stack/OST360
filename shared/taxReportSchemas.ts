import { z } from 'zod';

export const TAX_OBLIGATION_TYPES = [
  'IVA',
  'ISPC',
  'IRPS',
  'INSS',
  'RETENCOES',
  'IRPC',
] as const;
export type TaxObligationType = (typeof TAX_OBLIGATION_TYPES)[number];

export const TAX_OBLIGATION_STATUSES = [
  'por_preparar',
  'preparado',
  'submetido',
  'pago',
] as const;
export type TaxObligationStatus = (typeof TAX_OBLIGATION_STATUSES)[number];

export const TAX_STATUS_LABELS: Record<TaxObligationStatus, string> = {
  por_preparar: 'Por preparar',
  preparado: 'Preparado',
  submetido: 'Submetido',
  pago: 'Pago',
};

export const TAX_TYPE_LABELS: Record<TaxObligationType, string> = {
  IVA: 'IVA (Lei 10/2025)',
  ISPC: 'ISPC (Lei 9/2025)',
  IRPS: 'IRPS Salários (Lei 11/2025)',
  INSS: 'INSS (3% + 4%)',
  RETENCOES: 'Retenções na fonte',
  IRPC: 'IRPC Anual (Lei 12/2025)',
};

export const TAX_FREQUENCIES = ['monthly', 'quarterly', 'annual'] as const;
export type TaxFrequency = (typeof TAX_FREQUENCIES)[number];

export const REPORT_CATEGORIES = [
  'rh',
  'salarios',
  'vendas',
  'despesas',
  'caixa',
  'contabilidade',
  'impostos',
] as const;
export type ReportCategory = (typeof REPORT_CATEGORIES)[number];

export const REPORT_CATEGORY_LABELS: Record<ReportCategory, string> = {
  rh: 'RH e assiduidade',
  salarios: 'Salários',
  vendas: 'Vendas',
  despesas: 'Compras e despesas',
  caixa: 'Tesouraria / Caixa',
  contabilidade: 'Contabilidade',
  impostos: 'Impostos',
};

export const DOCUMENT_TEMPLATE_CATEGORIES = [
  'declaracao_rh',
  'carta_comercial',
  'relatorio_interno',
  'nota_entrega',
  'outro',
] as const;
export type DocumentTemplateCategory = (typeof DOCUMENT_TEMPLATE_CATEGORIES)[number];

export const DOCUMENT_TEMPLATE_CATEGORY_LABELS: Record<DocumentTemplateCategory, string> = {
  declaracao_rh: 'Declaração de RH',
  carta_comercial: 'Carta comercial',
  relatorio_interno: 'Relatório interno',
  nota_entrega: 'Nota / protocolo de entrega',
  outro: 'Outro modelo',
};

export const prepareTaxObligationSchema = z.object({
  taxType: z.enum(TAX_OBLIGATION_TYPES),
  periodKey: z
    .string()
    .regex(/^(?:\d{4}-\d{2}|\d{4}-Q[1-4]|\d{4})$/, 'Período inválido (use AAAA-MM, AAAA-Q1..Q4 ou AAAA).'),
  notes: z.string().trim().max(1000).optional().nullable(),
});

export const updateTaxStatusSchema = z.object({
  status: z.enum(TAX_OBLIGATION_STATUSES),
  externalReference: z.string().trim().max(120).optional().nullable(),
  submittedDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  paidDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  notes: z.string().trim().max(1000).optional().nullable(),
});

export const createDocumentTemplateSchema = z.object({
  code: z
    .string()
    .trim()
    .min(2)
    .max(40)
    .regex(/^[A-Za-z0-9_-]+$/, 'O código só pode conter letras, números, hífen e underscore.'),
  name: z.string().trim().min(3).max(160),
  category: z.enum(DOCUMENT_TEMPLATE_CATEGORIES),
  bodyTemplate: z.string().trim().min(10).max(12000),
  footerText: z.string().trim().max(500).optional().nullable(),
  isActive: z.boolean().default(true),
});

export const updateDocumentTemplateSchema = createDocumentTemplateSchema.partial();

export const issueReportDocumentSchema = z.object({
  templateId: z.string().uuid().optional().nullable(),
  title: z.string().trim().min(3).max(180),
  category: z.enum(DOCUMENT_TEMPLATE_CATEGORIES).default('relatorio_interno'),
  recipientName: z.string().trim().max(160).optional().nullable(),
  bodyText: z.string().trim().min(5).max(15000),
  variables: z.record(z.string(), z.string().max(400)).optional(),
  signNow: z.boolean().default(false),
});

export const ALLOWED_TEMPLATE_VARIABLES = [
  'empresa_nome',
  'empresa_nuit',
  'empresa_endereco',
  'data_emissao',
  'destinatario_nome',
  'periodo',
  'referencia',
  'utilizador_nome',
  'cargo_utilizador',
  'valor_total',
  'observacoes',
] as const;
