import { z } from 'zod';
import { TAX_CODES } from './commercialSchemas.ts';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function round3(n: number): number {
  return Math.round(n * 1000) / 1000;
}

// --- Schemas Zod (Primavera Core) ---

export const documentSeriesSchema = z.object({
  establishment_id: z.string().uuid().optional().nullable(),
  doc_type: z.enum([
    'cotacao',
    'factura',
    'recibo',
    'factura_recibo',
    'talao_venda',
    'nota_credito',
    'nota_debito',
    'guia_remessa',
  ]),
  series_code: z
    .string()
    .trim()
    .min(1)
    .max(16)
    .regex(/^[A-Za-z0-9_-]+$/, 'A série deve conter apenas letras, números, hífen ou underscore.'),
  fiscal_year: z.number().int().min(2020).max(2100),
  next_number: z.number().int().min(1).max(9_999_999).default(1),
  is_default: z.boolean().default(false),
  is_active: z.boolean().default(true),
});

export const creditNoteFromInvoiceSchema = z.object({
  issue_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string().trim().min(3, 'Indique o motivo legal da nota de crédito.').max(240),
  mode: z.enum(['total', 'parcial']).default('total'),
  partial_amount: z.number().min(0.01).max(1_000_000_000).optional(),
  restore_stock: z.boolean().default(true),
  auto_issue: z.boolean().default(true),
});

export const purchaseOrderLineSchema = z.object({
  item_id: z.string().uuid().optional().nullable(),
  description: z.string().trim().min(1).max(240),
  qty_ordered: z.number().min(0.001).max(1_000_000),
  unit_price: z.number().min(0).max(1_000_000_000),
  tax_code: z.enum(TAX_CODES).default('normal_16'),
});

export const purchaseOrderSchema = z.object({
  supplier_id: z.string().uuid(),
  warehouse_id: z.string().uuid().optional().nullable(),
  order_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  expected_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
  lines: z.array(purchaseOrderLineSchema).min(1, 'Adicione pelo menos uma linha à encomenda.'),
});

export const receivePurchaseOrderSchema = z.object({
  received_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  warehouse_id: z.string().uuid().optional().nullable(),
  reference: z.string().trim().max(120).optional().nullable(),
  items: z
    .array(
      z.object({
        line_id: z.string().uuid(),
        qty_to_receive: z.number().min(0).max(1_000_000),
        lot_number: z.string().trim().max(64).optional().nullable(),
        expiry_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
      })
    )
    .min(1),
});

export const stockLotSchema = z.object({
  warehouse_id: z.string().uuid(),
  item_id: z.string().uuid(),
  lot_number: z.string().trim().min(1).max(64),
  expiry_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  qty_on_hand: z.number().min(0).max(1_000_000),
  unit_cost: z.number().min(0).max(1_000_000_000).default(0),
  notes: z.string().trim().max(240).optional().nullable(),
});

export const stockInventorySchema = z.object({
  warehouse_id: z.string().uuid(),
  inventory_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  notes: z.string().trim().max(400).optional().nullable(),
});

export const stockInventoryCountSchema = z.object({
  lines: z
    .array(
      z.object({
        line_id: z.string().uuid(),
        counted_qty: z.number().min(0).max(10_000_000).nullable(),
      })
    )
    .min(1),
});

export const purchaseReturnSchema = z.object({
  issue_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string().trim().min(3).max(240),
  restore_stock_out: z.boolean().default(true),
});

export const CHEQUE_STATUSES = ['em_carteira', 'depositado', 'compensado', 'devolvido', 'cancelado'] as const;
export type ChequeStatus = (typeof CHEQUE_STATUSES)[number];

export const CHEQUE_STATUS_LABELS: Record<ChequeStatus, string> = {
  em_carteira: 'Em carteira',
  depositado: 'Depositado',
  compensado: 'Compensado',
  devolvido: 'Devolvido',
  cancelado: 'Cancelado',
};

export const treasuryChequeSchema = z.object({
  account_id: z.string().uuid(),
  direction: z.enum(['recebido', 'emitido']),
  cheque_number: z.string().trim().min(1).max(64),
  bank_name: z.string().trim().min(2).max(120),
  counterparty_name: z.string().trim().min(2).max(160),
  issue_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amount: z.number().min(0.01).max(1_000_000_000),
  currency: z.string().trim().length(3).default('MZN'),
  fx_rate: z.number().min(0.0001).max(1_000_000).default(1),
  notes: z.string().trim().max(300).optional().nullable(),
});

export const chequeStatusUpdateSchema = z.object({
  status: z.enum(CHEQUE_STATUSES),
  settlement_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional(),
  notes: z.string().trim().max(300).optional().nullable(),
});

export const treasuryTransferSchema = z.object({
  source_account_id: z.string().uuid(),
  target_account_id: z.string().uuid(),
  transfer_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  amount: z.number().min(0.01).max(1_000_000_000),
  currency: z.string().trim().length(3).default('MZN'),
  fx_rate: z.number().min(0.0001).max(1_000_000).default(1),
  description: z.string().trim().min(2).max(240),
  reference: z.string().trim().max(120).optional().nullable(),
});

// --- Motores puros e testáveis ---

/**
 * Calcula a quebra ou sobra de uma linha de inventário físico e o respectivo valor ao custo médio.
 */
export function calculateInventoryVariance(expectedQty: number, countedQty: number | null, unitCost: number) {
  if (countedQty === null || !Number.isFinite(countedQty)) {
    return { varianceQty: 0, varianceValue: 0, kind: 'pendente' as const };
  }
  const varianceQty = round3(countedQty - expectedQty);
  const varianceValue = round2(varianceQty * Math.max(0, unitCost));
  const kind = varianceQty < 0 ? ('quebra' as const) : varianceQty > 0 ? ('sobra' as const) : ('certo' as const);
  return { varianceQty, varianceValue, kind };
}

/**
 * Calcula o custo total das mercadorias vendidas (CMV) com base nas quantidades saídas e custo médio.
 */
export function calculateCogsTotal(items: Array<{ quantity: number; avgUnitCost: number }>): number {
  let total = 0;
  for (const item of items) {
    if (item.quantity > 0 && item.avgUnitCost > 0) {
      total += item.quantity * item.avgUnitCost;
    }
  }
  return round2(total);
}

/**
 * Formata um número de documento sequencial segundo uma série configurável (ex.: FT A/2026/00001).
 */
export function formatSeriesDocNumber(
  prefix: string,
  seriesCode: string,
  fiscalYear: number,
  sequenceNumber: number
): string {
  const padded = String(Math.max(1, Math.trunc(sequenceNumber))).padStart(5, '0');
  const cleanSeries = seriesCode.trim().toUpperCase();
  return `${prefix} ${cleanSeries}/${fiscalYear}/${padded}`;
}

export interface CashFlowBucket {
  periodKey: string;
  label: string;
  inflows: number;
  outflows: number;
  net: number;
  projectedEndBalance: number;
}

/**
 * Constrói uma projecção de fluxo de caixa em 4 escalões (Vencido/0-7d, 8-30d, 31-60d, >60d)
 * usando saldos reais de tesouraria, contas a receber, contas a pagar, salários e impostos pendentes.
 */
export function buildCashFlowForecast(params: {
  openingBalance: number;
  referenceDateIso: string;
  inflows: Array<{ dueDate: string; amount: number }>;
  outflows: Array<{ dueDate: string; amount: number }>;
}): { openingBalance: number; totalInflows: number; totalOutflows: number; closingBalance: number; buckets: CashFlowBucket[] } {
  const refMs = Date.parse(`${params.referenceDateIso.slice(0, 10)}T00:00:00Z`);
  const defs = [
    { key: '0-7', label: 'Vencido / Próximos 7 dias', inflows: 0, outflows: 0 },
    { key: '8-30', label: '8 a 30 dias', inflows: 0, outflows: 0 },
    { key: '31-60', label: '31 a 60 dias', inflows: 0, outflows: 0 },
    { key: '>60', label: 'Mais de 60 dias', inflows: 0, outflows: 0 },
  ];

  const bucketFor = (dateIso: string) => {
    const ms = Date.parse(`${dateIso.slice(0, 10)}T00:00:00Z`);
    if (Number.isNaN(ms)) return defs[0];
    const diffDays = Math.floor((ms - refMs) / 86_400_000);
    if (diffDays <= 7) return defs[0];
    if (diffDays <= 30) return defs[1];
    if (diffDays <= 60) return defs[2];
    return defs[3];
  };

  let totalInflows = 0;
  for (const inf of params.inflows) {
    const amt = Math.max(0, round2(inf.amount));
    if (amt <= 0) continue;
    bucketFor(inf.dueDate).inflows = round2(bucketFor(inf.dueDate).inflows + amt);
    totalInflows = round2(totalInflows + amt);
  }

  let totalOutflows = 0;
  for (const out of params.outflows) {
    const amt = Math.max(0, round2(out.amount));
    if (amt <= 0) continue;
    bucketFor(out.dueDate).outflows = round2(bucketFor(out.dueDate).outflows + amt);
    totalOutflows = round2(totalOutflows + amt);
  }

  let running = round2(params.openingBalance);
  const buckets: CashFlowBucket[] = defs.map((d) => {
    const net = round2(d.inflows - d.outflows);
    running = round2(running + net);
    return {
      periodKey: d.key,
      label: d.label,
      inflows: d.inflows,
      outflows: d.outflows,
      net,
      projectedEndBalance: running,
    };
  });

  return {
    openingBalance: round2(params.openingBalance),
    totalInflows,
    totalOutflows,
    closingBalance: running,
    buckets,
  };
}

/**
 * Calcula saldo acumulado para uma conta contabilística (extracto / razão analítico).
 */
export function computeLedgerRunningBalance(
  accountClass: 'ativo' | 'passivo' | 'capital_proprio' | 'rendimento' | 'gasto',
  openingDebit: number,
  openingCredit: number,
  lines: Array<{ debit: number; credit: number }>
): { openingBalance: number; totalDebit: number; totalCredit: number; closingBalance: number; runningBalances: number[] } {
  const debitNormal = accountClass === 'ativo' || accountClass === 'gasto';
  const sign = (d: number, c: number) => (debitNormal ? d - c : c - d);

  const openingBalance = round2(sign(openingDebit, openingCredit));
  let running = openingBalance;
  let totalDebit = 0;
  let totalCredit = 0;
  const runningBalances = lines.map((l) => {
    const d = round2(l.debit);
    const c = round2(l.credit);
    totalDebit = round2(totalDebit + d);
    totalCredit = round2(totalCredit + c);
    running = round2(running + sign(d, c));
    return running;
  });

  return { openingBalance, totalDebit, totalCredit, closingBalance: running, runningBalances };
}
