import { z } from 'zod';
import { TAX_CODES, type TaxCode } from './commercialSchemas.ts';
import { calculateCommercialLine } from './mozambiqueCommercialEngine.ts';

export const POS_PAYMENT_METHODS = [
  'numerario',
  'mpesa',
  'emola',
  'mkesh',
  'cartao',
  'transferencia',
] as const;
export type PosPaymentMethod = (typeof POS_PAYMENT_METHODS)[number];

export const POS_PAYMENT_METHOD_LABELS: Record<PosPaymentMethod, string> = {
  numerario: 'Numerário',
  mpesa: 'M-Pesa',
  emola: 'e-Mola',
  mkesh: 'mKesh',
  cartao: 'Cartão / POS',
  transferencia: 'Transferência',
};

export const POS_DOC_TYPES = ['factura_recibo', 'talao_venda'] as const;
export type PosDocType = (typeof POS_DOC_TYPES)[number];

export const posRegisterSchema = z.object({
  code: z.string().trim().min(1, 'Código obrigatório.').max(24),
  name: z.string().trim().min(2, 'Nome da caixa obrigatório.').max(100),
  establishment_id: z.string().uuid().optional().nullable(),
  warehouse_id: z.string().uuid().optional().nullable(),
  treasury_account_id: z.string().uuid().optional().nullable(),
  default_doc_type: z.enum(POS_DOC_TYPES).default('factura_recibo'),
  is_active: z.boolean().default(true),
});

export const updatePosRegisterSchema = z.object({
  code: z.string().trim().min(1, 'Código obrigatório.').max(24).optional(),
  name: z.string().trim().min(2, 'Nome da caixa obrigatório.').max(100).optional(),
  establishment_id: z.string().uuid().optional().nullable(),
  warehouse_id: z.string().uuid().optional().nullable(),
  treasury_account_id: z.string().uuid().optional().nullable(),
  default_doc_type: z.enum(POS_DOC_TYPES).optional(),
  is_active: z.boolean().optional(),
});

export const openPosShiftSchema = z.object({
  register_id: z.string().uuid('Seleccione uma caixa POS válida.'),
  opening_float: z.number().min(0, 'Fundo de maneio não pode ser negativo.').max(100_000_000),
  notes: z.string().trim().max(300).optional().nullable(),
});

export const posCashMovementSchema = z.object({
  movement_type: z.enum(['reforco', 'sangria']),
  amount: z.number().min(0.01, 'Valor deve ser superior a zero.').max(100_000_000),
  reason: z.string().trim().min(2, 'Indique o motivo do movimento.').max(240),
});

export const closePosShiftSchema = z.object({
  counted_cash: z.number().min(0, 'Valor contado inválido.').max(100_000_000),
  notes: z.string().trim().max(400).optional().nullable(),
});

export const posCheckoutLineSchema = z.object({
  item_id: z.string().uuid().optional().nullable(),
  description: z.string().trim().min(1, 'Descrição obrigatória.').max(240),
  quantity: z.number().min(0.001, 'Quantidade deve ser positiva.').max(1_000_000),
  unit_price: z.number().min(0, 'Preço inválido.').max(1_000_000_000),
  discount_percent: z.number().min(0, 'Desconto mínimo 0%.').max(100, 'Desconto máximo 100%.').default(0),
  tax_code: z.enum(TAX_CODES).default('normal_16'),
  exemption_reason: z.string().trim().max(200).optional().nullable(),
  price_includes_vat: z.boolean().default(true),
});

export const posPaymentLineSchema = z.object({
  method: z.enum(POS_PAYMENT_METHODS),
  amount: z.number().min(0.01, 'Valor de pagamento deve ser positivo.').max(1_000_000_000),
  reference: z.string().trim().max(120).optional().nullable(),
});

export const posCheckoutSchema = z.object({
  shift_id: z.string().uuid('Turno de caixa inválido.'),
  doc_type: z.enum(POS_DOC_TYPES).default('factura_recibo'),
  customer_id: z.string().uuid().optional().nullable(),
  notes: z.string().trim().max(400).optional().nullable(),
  lines: z.array(posCheckoutLineSchema).min(1, 'Adicione pelo menos um artigo ao carrinho.'),
  payments: z.array(posPaymentLineSchema).min(1, 'Indique pelo menos um meio de pagamento.'),
});

export const convertSalesDocSchema = z.object({
  target_doc_type: z.enum(['guia_remessa', 'factura']),
  issue_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/, 'Use o formato AAAA-MM-DD.').optional(),
  due_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/).optional().nullable(),
  notes: z.string().trim().max(500).optional().nullable(),
});

export const ALLOWED_SALES_CONVERSIONS: Record<string, Array<'guia_remessa' | 'factura'>> = {
  cotacao: ['guia_remessa', 'factura'],
  guia_remessa: ['factura'],
};

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export interface PosCheckoutLineInput {
  description: string;
  quantity: number;
  unitPrice: number;
  discountPercent?: number;
  taxCode: TaxCode;
  exemptionReason?: string | null;
  priceIncludesVat?: boolean;
}

export interface PosCheckoutPaymentInput {
  method: PosPaymentMethod;
  amount: number;
  reference?: string | null;
}

export interface PosCheckoutComputedLine {
  description: string;
  quantity: number;
  unitPrice: number;
  discountPercent: number;
  discountAmount: number;
  effectiveTaxCode: TaxCode;
  taxRatePercent: number;
  exemptionReason: string | null;
  lineNet: number;
  lineVat: number;
  lineTotal: number;
}

export interface PosCheckoutSummary {
  lines: PosCheckoutComputedLine[];
  subtotal: number;
  discountTotal: number;
  taxTotal: number;
  grandTotal: number;
  totalTendered: number;
  cashTendered: number;
  nonCashTendered: number;
  changeDue: number;
  remainingBalance: number;
  isValidPayment: boolean;
  validationError: string | null;
  appliedPayments: Array<{ method: PosPaymentMethod; amount: number; reference: string | null }>;
}

/**
 * Calcula totais do carrinho POS, descontos por linha, IVA/ISPC, pagamento misto e troco.
 * Regra de segurança financeira: troco apenas sai de pagamentos em numerário;
 * meios electrónicos (M-Pesa, e-Mola, mKesh, Cartão, Transferência) não podem exceder o total devido.
 */
export function calculatePosCheckoutSummary(
  rawLines: PosCheckoutLineInput[],
  rawPayments: PosCheckoutPaymentInput[],
  companyRegime: 'geral' | 'ispc'
): PosCheckoutSummary {
  let discountTotal = 0;

  const lines: PosCheckoutComputedLine[] = rawLines.map((l) => {
    const pct = Math.min(100, Math.max(0, l.discountPercent ?? 0));
    const grossBeforeDiscount = round2(Math.max(0, l.quantity) * Math.max(0, l.unitPrice));
    const discountAmount = round2(grossBeforeDiscount * (pct / 100));
    discountTotal = round2(discountTotal + discountAmount);

    const calc = calculateCommercialLine(
      {
        description: l.description,
        quantity: l.quantity,
        unitPrice: l.unitPrice,
        discountAmount,
        taxCode: l.taxCode,
        exemptionReason: l.exemptionReason,
        priceIncludesVat: l.priceIncludesVat ?? true,
      },
      companyRegime
    );

    return {
      description: l.description,
      quantity: l.quantity,
      unitPrice: l.unitPrice,
      discountPercent: pct,
      discountAmount,
      effectiveTaxCode: calc.effectiveTaxCode,
      taxRatePercent: calc.taxRatePercent,
      exemptionReason: calc.exemptionReason,
      lineNet: calc.lineNet,
      lineVat: calc.lineVat,
      lineTotal: calc.lineTotal,
    };
  });

  const subtotal = round2(lines.reduce((acc, l) => acc + l.lineNet, 0));
  const taxTotal = round2(lines.reduce((acc, l) => acc + l.lineVat, 0));
  const grandTotal = round2(subtotal + taxTotal);

  const cashTendered = round2(
    rawPayments.filter((p) => p.method === 'numerario').reduce((acc, p) => acc + Math.max(0, p.amount), 0)
  );
  const nonCashTendered = round2(
    rawPayments.filter((p) => p.method !== 'numerario').reduce((acc, p) => acc + Math.max(0, p.amount), 0)
  );
  const totalTendered = round2(cashTendered + nonCashTendered);

  let validationError: string | null = null;
  if (rawLines.length === 0) {
    validationError = 'Adicione pelo menos um artigo ao carrinho.';
  } else if (rawPayments.length === 0) {
    validationError = 'Seleccione pelo menos um meio de pagamento.';
  } else if (nonCashTendered > grandTotal + 0.01) {
    validationError = 'Os pagamentos electrónicos (M-Pesa, e-Mola, mKesh, Cartão ou Transferência) não podem exceder o total a pagar.';
  } else if (totalTendered + 0.01 < grandTotal) {
    validationError = `Valor entregue insuficiente. Faltam ${round2(grandTotal - totalTendered).toFixed(2)} MZN.`;
  }

  const changeDue = validationError ? 0 : round2(Math.max(0, totalTendered - grandTotal));
  const remainingBalance = round2(Math.max(0, grandTotal - totalTendered));

  // Pagamentos efectivamente aplicados à factura (descontando o troco da parcela em numerário)
  let changeToDeduct = changeDue;
  const appliedPayments: Array<{ method: PosPaymentMethod; amount: number; reference: string | null }> = [];
  for (const p of rawPayments) {
    const rawAmt = round2(Math.max(0, p.amount));
    if (p.method === 'numerario' && changeToDeduct > 0) {
      const deducted = Math.min(rawAmt, changeToDeduct);
      changeToDeduct = round2(changeToDeduct - deducted);
      const netCash = round2(rawAmt - deducted);
      if (netCash > 0.009) {
        appliedPayments.push({ method: p.method, amount: netCash, reference: p.reference ?? null });
      }
    } else if (rawAmt > 0.009) {
      appliedPayments.push({ method: p.method, amount: rawAmt, reference: p.reference ?? null });
    }
  }

  return {
    lines,
    subtotal,
    discountTotal,
    taxTotal,
    grandTotal,
    totalTendered,
    cashTendered,
    nonCashTendered,
    changeDue,
    remainingBalance,
    isValidPayment: validationError === null,
    validationError,
    appliedPayments,
  };
}

/**
 * Calcula o numerário esperado em caixa no fecho do turno POS e a diferença (quebra/sobra).
 */
export function calculateShiftExpectedCash(params: {
  openingFloat: number;
  cashSalesTotal: number;
  cashAdditions: number;
  cashDrops: number;
  countedCash?: number | null;
}): {
  expectedCash: number;
  cashVariance: number | null;
} {
  const expectedCash = round2(
    Math.max(0, params.openingFloat) +
      Math.max(0, params.cashSalesTotal) +
      Math.max(0, params.cashAdditions) -
      Math.max(0, params.cashDrops)
  );
  const cashVariance =
    params.countedCash === undefined || params.countedCash === null
      ? null
      : round2(params.countedCash - expectedCash);

  return { expectedCash, cashVariance };
}
