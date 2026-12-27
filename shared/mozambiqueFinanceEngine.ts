import type { AccountClass } from './financeSchemas.ts';

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

export interface DoubleEntryLine {
  debit: number;
  credit: number;
}

export interface BalanceCheckResult {
  totalDebit: number;
  totalCredit: number;
  difference: number;
  balanced: boolean;
}

/**
 * Valida a regra fundamental das partidas dobradas: soma(Debito) = soma(Credito) e > 0.
 */
export function validateDoubleEntry(lines: DoubleEntryLine[]): BalanceCheckResult {
  const totalDebit = round2(lines.reduce((s, l) => s + Math.max(0, l.debit), 0));
  const totalCredit = round2(lines.reduce((s, l) => s + Math.max(0, l.credit), 0));
  const difference = round2(totalDebit - totalCredit);
  const balanced = totalDebit > 0 && Math.abs(difference) < 0.005;
  return { totalDebit, totalCredit, difference, balanced };
}

export interface TrialBalanceAccount {
  code: string;
  name: string;
  accountClass: AccountClass;
  totalDebit: number;
  totalCredit: number;
}

export interface FinancialStatementsSummary {
  assets: number;
  liabilities: number;
  equity: number;
  revenues: number;
  expenses: number;
  netIncome: number;
  balanceSheetCheck: number; // Ativo - (Passivo + Capital Proprio + Resultado Liquido)
}

/**
 * Calcula demonstracoes financeiras sinteticas a partir do balancete real lancado.
 * Nao inventa contas nem saldos.
 */
export function computeFinancialStatements(accounts: TrialBalanceAccount[]): FinancialStatementsSummary {
  let assets = 0;
  let liabilities = 0;
  let equity = 0;
  let revenues = 0;
  let expenses = 0;

  for (const acc of accounts) {
    const netDebit = acc.totalDebit - acc.totalCredit;
    const netCredit = acc.totalCredit - acc.totalDebit;
    if (acc.accountClass === 'ativo') assets += netDebit;
    else if (acc.accountClass === 'passivo') liabilities += netCredit;
    else if (acc.accountClass === 'capital_proprio') equity += netCredit;
    else if (acc.accountClass === 'rendimento') revenues += netCredit;
    else if (acc.accountClass === 'gasto') expenses += netDebit;
  }

  assets = round2(assets);
  liabilities = round2(liabilities);
  equity = round2(equity);
  revenues = round2(revenues);
  expenses = round2(expenses);
  const netIncome = round2(revenues - expenses);
  const balanceSheetCheck = round2(assets - (liabilities + equity + netIncome));

  return { assets, liabilities, equity, revenues, expenses, netIncome, balanceSheetCheck };
}

/**
 * Amortizacao linear mensal de activo fixo.
 */
export function calculateMonthlyDepreciation(
  acquisitionCost: number,
  residualValue: number,
  usefulLifeMonths: number
): number {
  if (usefulLifeMonths <= 0) return 0;
  const depreciableBase = Math.max(0, acquisitionCost - residualValue);
  return round2(depreciableBase / usefulLifeMonths);
}

/**
 * Apuramento de mais-valia / menos-valia contabilistica na venda ou abate de activo fixo.
 */
export function calculateAssetDisposalGainLoss(
  acquisitionCost: number,
  accumulatedDepreciation: number,
  saleProceeds: number
): { bookValue: number; gainOrLoss: number } {
  const bookValue = Math.max(0, round2(acquisitionCost - accumulatedDepreciation));
  const gainOrLoss = round2(saleProceeds - bookValue);
  return { bookValue, gainOrLoss };
}

/**
 * Apuramento da diferenca de fecho de caixa (contado vs esperado).
 */
export function calculateCashClosureVariance(
  expectedBalance: number,
  countedBalance: number
): number {
  return round2(countedBalance - expectedBalance);
}
