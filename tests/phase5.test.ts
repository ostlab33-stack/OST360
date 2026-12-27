import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  calculateAssetDisposalGainLoss,
  calculateCashClosureVariance,
  calculateMonthlyDepreciation,
  computeFinancialStatements,
  validateDoubleEntry,
} from '../shared/mozambiqueFinanceEngine.ts';

test('Fase 5 — exportações salariais incluem conta/NIB completos e carteiras móveis', () => {
  const route = fs.readFileSync(path.resolve(process.cwd(), 'server/routes/payroll.ts'), 'utf8');
  const ui = fs.readFileSync(path.resolve(process.cwd(), 'src/components/PayrollView.tsx'), 'utf8');
  assert.match(route, /Conta completa/);
  assert.match(route, /NIB completo/);
  assert.match(route, /decryptSensitive\(l\.bank_account_enc\)/);
  assert.match(route, /decryptSensitive\(l\.bank_nib_enc\)/);
  assert.match(route, /mobile_money_csv/);
  assert.match(route, /payroll_export/);
  assert.match(ui, /Carteiras móveis CSV/);
});

test('Fase 5 — Validação de partidas dobradas (débito = crédito)', () => {
  const ok = validateDoubleEntry([
    { debit: 11600, credit: 0 },
    { debit: 0, credit: 10000 },
    { debit: 0, credit: 1600 },
  ]);
  assert.equal(ok.balanced, true);
  assert.equal(ok.totalDebit, 11600);
  assert.equal(ok.totalCredit, 11600);

  const bad = validateDoubleEntry([
    { debit: 11600, credit: 0 },
    { debit: 0, credit: 10000 },
  ]);
  assert.equal(bad.balanced, false);
  assert.equal(bad.difference, 1600);
});

test('Fase 5 — Demonstrações financeiras equilibradas e apuramento de resultado', () => {
  const st = computeFinancialStatements([
    { code: 'A', name: 'Clientes/Caixa', accountClass: 'ativo', totalDebit: 11600, totalCredit: 0 },
    { code: 'P', name: 'IVA Liquidado', accountClass: 'passivo', totalDebit: 0, totalCredit: 1600 },
    { code: 'R', name: 'Vendas', accountClass: 'rendimento', totalDebit: 0, totalCredit: 10000 },
    { code: 'G', name: 'Gastos operacionais', accountClass: 'gasto', totalDebit: 2000, totalCredit: 0 },
    { code: 'C', name: 'Saída de caixa', accountClass: 'ativo', totalDebit: 0, totalCredit: 2000 },
  ]);
  assert.equal(st.assets, 9600);
  assert.equal(st.liabilities, 1600);
  assert.equal(st.revenues, 10000);
  assert.equal(st.expenses, 2000);
  assert.equal(st.netIncome, 8000);
  assert.equal(st.balanceSheetCheck, 0);
});

test('Fase 5 — Amortização mensal, mais-valia/menos-valia e diferença de fecho de caixa', () => {
  assert.equal(calculateMonthlyDepreciation(120000, 0, 48), 2500);
  const disposal = calculateAssetDisposalGainLoss(120000, 70000, 65000);
  assert.equal(disposal.bookValue, 50000);
  assert.equal(disposal.gainOrLoss, 15000); // mais-valia de 15.000 MT

  assert.equal(calculateCashClosureVariance(10000, 9850), -150);
  assert.equal(calculateCashClosureVariance(10000, 10000), 0);
});

test('Fase 5 — Migração 006 impõe FORCE RLS, bloqueio de período fechado e não inventa contas PGC', () => {
  const sql = fs.readFileSync(
    path.resolve(process.cwd(), 'migrations/006_phase5_finance_schema.sql'),
    'utf8'
  );
  const tables = [
    'treasury_accounts', 'treasury_movements', 'cash_closures', 'bank_statement_lines',
    'exchange_rates', 'chart_of_accounts', 'accounting_mappings', 'accounting_period_closures',
    'journal_entries', 'journal_entry_lines', 'fixed_assets',
  ];
  for (const tbl of tables) {
    assert.ok(sql.includes(`ALTER TABLE ${tbl} ENABLE ROW LEVEL SECURITY;`), `ENABLE RLS em falta: ${tbl}`);
    assert.ok(sql.includes(`ALTER TABLE ${tbl} FORCE ROW LEVEL SECURITY;`), `FORCE RLS em falta: ${tbl}`);
  }
  assert.ok(sql.includes('trg_protect_closed_journal_entries'));
  assert.ok(!sql.includes('INSERT INTO chart_of_accounts'), 'Não pode inventar contas PGC no seed!');
});
