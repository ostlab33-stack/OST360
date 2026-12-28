import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  ALLOWED_SALES_CONVERSIONS,
  calculatePosCheckoutSummary,
  calculateShiftExpectedCash,
} from '../shared/posSchemas.ts';

test('POS checkout (Regime Geral) calcula IVA 16% incluído e desconto por linha', () => {
  const summary = calculatePosCheckoutSummary(
    [
      {
        description: 'Água mineral 1.5L',
        quantity: 2,
        unitPrice: 116, // 232 MZN c/ IVA 16%
        discountPercent: 0,
        taxCode: 'normal_16',
        priceIncludesVat: true,
      },
      {
        description: 'Sandes',
        quantity: 1,
        unitPrice: 200,
        discountPercent: 10, // 180 MZN c/ IVA 16%
        taxCode: 'normal_16',
        priceIncludesVat: true,
      },
    ],
    [{ method: 'numerario', amount: 500 }],
    'geral'
  );

  assert.equal(summary.discountTotal, 20);
  assert.equal(summary.grandTotal, 412);
  assert.equal(summary.subtotal, 355.17);
  assert.equal(summary.taxTotal, 56.83);
  assert.equal(summary.isValidPayment, true);
  assert.equal(summary.changeDue, 88);
  assert.deepEqual(summary.appliedPayments, [{ method: 'numerario', amount: 412, reference: null }]);
});

test('POS checkout (Regime ISPC) nunca liquida IVA', () => {
  const summary = calculatePosCheckoutSummary(
    [
      {
        description: 'Serviço de impressão',
        quantity: 5,
        unitPrice: 100,
        discountPercent: 0,
        taxCode: 'normal_16',
        priceIncludesVat: true,
      },
    ],
    [{ method: 'mpesa', amount: 500, reference: 'MP123' }],
    'ispc'
  );

  assert.equal(summary.taxTotal, 0);
  assert.equal(summary.subtotal, 500);
  assert.equal(summary.grandTotal, 500);
  assert.equal(summary.changeDue, 0);
  assert.equal(summary.isValidPayment, true);
  assert.equal(summary.lines[0]?.effectiveTaxCode, 'ispc_nao_sujeito');
});

test('POS checkout suporta pagamento misto e deduz troco apenas do numerário', () => {
  const summary = calculatePosCheckoutSummary(
    [
      {
        description: 'Kit escritório',
        quantity: 1,
        unitPrice: 1000,
        discountPercent: 0,
        taxCode: 'isento',
        priceIncludesVat: true,
      },
    ],
    [
      { method: 'mpesa', amount: 400, reference: 'MP-01' },
      { method: 'emola', amount: 250, reference: 'EM-02' },
      { method: 'numerario', amount: 500 },
    ],
    'geral'
  );

  assert.equal(summary.isValidPayment, true);
  assert.equal(summary.totalTendered, 1150);
  assert.equal(summary.changeDue, 150);
  assert.deepEqual(summary.appliedPayments, [
    { method: 'mpesa', amount: 400, reference: 'MP-01' },
    { method: 'emola', amount: 250, reference: 'EM-02' },
    { method: 'numerario', amount: 350, reference: null },
  ]);
});

test('POS checkout rejeita pagamento insuficiente ou electrónico superior ao total', () => {
  const insufficient = calculatePosCheckoutSummary(
    [{ description: 'Artigo', quantity: 1, unitPrice: 500, taxCode: 'isento', priceIncludesVat: true }],
    [{ method: 'numerario', amount: 300 }],
    'geral'
  );
  assert.equal(insufficient.isValidPayment, false);
  assert.match(insufficient.validationError ?? '', /insuficiente/i);

  const overElectronic = calculatePosCheckoutSummary(
    [{ description: 'Artigo', quantity: 1, unitPrice: 500, taxCode: 'isento', priceIncludesVat: true }],
    [{ method: 'mpesa', amount: 600 }],
    'geral'
  );
  assert.equal(overElectronic.isValidPayment, false);
  assert.match(overElectronic.validationError ?? '', /electrónicos/i);
});

test('Fecho de turno POS apura numerário esperado, quebra e sobra', () => {
  const shortage = calculateShiftExpectedCash({
    openingFloat: 2000,
    cashSalesTotal: 8500,
    cashAdditions: 1000,
    cashDrops: 3000,
    countedCash: 8450,
  });
  assert.equal(shortage.expectedCash, 8500);
  assert.equal(shortage.cashVariance, -50);

  const overage = calculateShiftExpectedCash({
    openingFloat: 1500,
    cashSalesTotal: 2500,
    cashAdditions: 0,
    cashDrops: 0,
    countedCash: 4020,
  });
  assert.equal(overage.expectedCash, 4000);
  assert.equal(overage.cashVariance, 20);
});

test('Conversão de documentos comerciais segue fluxo Primavera', () => {
  assert.deepEqual(ALLOWED_SALES_CONVERSIONS.cotacao, ['guia_remessa', 'factura']);
  assert.deepEqual(ALLOWED_SALES_CONVERSIONS.guia_remessa, ['factura']);
  assert.equal(ALLOWED_SALES_CONVERSIONS.factura, undefined);
});

test('Migração 013 activa ENABLE e FORCE ROW LEVEL SECURITY nas tabelas POS', () => {
  const sqlPath = path.resolve(process.cwd(), 'migrations/013_pos_and_commercial_erp.sql');
  const sql = fs.readFileSync(sqlPath, 'utf8');
  for (const table of ['pos_registers', 'pos_shifts', 'pos_cash_movements']) {
    assert.ok(sql.includes(`ALTER TABLE ${table} ENABLE ROW LEVEL SECURITY;`), `Falta ENABLE RLS em ${table}`);
    assert.ok(sql.includes(`ALTER TABLE ${table} FORCE ROW LEVEL SECURITY;`), `Falta FORCE RLS em ${table}`);
    assert.ok(sql.includes(`CREATE POLICY ${table}_tenant_isolation ON ${table}`), `Falta policy RLS em ${table}`);
  }
  assert.ok(sql.includes('app_current_company_id()'));
});
