import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import test from 'node:test';
import {
  calculateAgingBucket,
  calculateCommercialLine,
  calculateDocumentTotals,
  calculatePurchaseTaxes,
  calculateWeightedAverageCost,
  formatSequenceNumber,
} from '../shared/mozambiqueCommercialEngine.ts';

test('Fase 4 — Factura 10.000 + IVA 16% = 11.600 MT e preço com IVA incluído', () => {
  const doc = calculateDocumentTotals(
    'Factura',
    [{ description: 'Serviço de consultoria', quantity: 1, unitPrice: 10000, taxCode: 'normal_16' }],
    'geral'
  );
  assert.equal(doc.subtotal, 10000);
  assert.equal(doc.taxTotal, 1600);
  assert.equal(doc.grandTotal, 11600);

  // Preco com IVA incluido: 11.600 / 116 * 100 = 10.000
  const incl = calculateCommercialLine(
    { description: 'Produto c/IVA', quantity: 1, unitPrice: 11600, taxCode: 'normal_16', priceIncludesVat: true },
    'geral'
  );
  assert.equal(incl.lineNet, 10000);
  assert.equal(incl.lineVat, 1600);
  assert.equal(incl.lineTotal, 11600);

  // Taxa reduzida 5%
  const red = calculateCommercialLine(
    { description: 'Formação profissional', quantity: 1, unitPrice: 10000, taxCode: 'reduzida_5' },
    'geral'
  );
  assert.equal(red.lineVat, 500);
  assert.equal(red.lineTotal, 10500);
});

test('Fase 4 — Regime ISPC força IVA 0% e regista motivo legal', () => {
  const ispc = calculateDocumentTotals(
    'Factura',
    [{ description: 'Venda comércio', quantity: 2, unitPrice: 5000, taxCode: 'normal_16' }],
    'ispc'
  );
  assert.equal(ispc.subtotal, 10000);
  assert.equal(ispc.taxTotal, 0);
  assert.equal(ispc.grandTotal, 10000);
  assert.equal(ispc.lines[0].effectiveTaxCode, 'ispc_nao_sujeito');
  assert.ok(ispc.lines[0].exemptionReason?.includes('ISPC'));
});

test('Fase 4 — Compras: IVA dedutível, retenções 10%/20% e auto-factura ISPC 5% com alerta 2.5M', () => {
  const nonVat = calculatePurchaseTaxes({
    docType: 'factura_compra',
    subtotal: 10000,
    rawVatTotal: 1600,
    supplierIsVatRegistered: false,
    supplierIsUnregisteredIndividual: false,
    hasImportDeclaration: false,
    requestedWhtRatePercent: 10,
    ytdUnregisteredPurchasesMzn: 0,
  });
  assert.equal(nonVat.deductibleVat, 0);
  assert.equal(nonVat.nonDeductibleVat, 1600);
  assert.equal(nonVat.whtAmount, 1000);
  assert.equal(nonVat.netPayable, 10600);
  assert.ok(nonVat.warnings.some((w) => w.includes('não dedutível')));

  // Importacao permite deduzir IVA mesmo sem registo local do fornecedor
  const imp = calculatePurchaseTaxes({
    docType: 'factura_compra',
    subtotal: 50000,
    rawVatTotal: 8000,
    supplierIsVatRegistered: false,
    supplierIsUnregisteredIndividual: false,
    hasImportDeclaration: true,
    requestedWhtRatePercent: 0,
    ytdUnregisteredPurchasesMzn: 0,
  });
  assert.equal(imp.deductibleVat, 8000);

  // Auto-factura ISPC aplica 5% e alerta acima de 2.500.000 MT/ano
  const ispcAuto = calculatePurchaseTaxes({
    docType: 'auto_factura_ispc',
    subtotal: 100000,
    rawVatTotal: 0,
    supplierIsVatRegistered: false,
    supplierIsUnregisteredIndividual: true,
    hasImportDeclaration: false,
    requestedWhtRatePercent: 0,
    ytdUnregisteredPurchasesMzn: 2450000,
  });
  assert.equal(ispcAuto.whtRatePercent, 5);
  assert.equal(ispcAuto.whtAmount, 5000);
  assert.equal(ispcAuto.netPayable, 95000);
  assert.ok(ispcAuto.warnings.some((w) => w.includes('2.500.000')));
});

test('Fase 4 — Custo médio ponderado, antiguidade de saldos e numeração sequencial', () => {
  const wac = calculateWeightedAverageCost(10, 100, 10, 200);
  assert.equal(wac.newQty, 20);
  assert.equal(wac.newAvgCost, 150);

  assert.equal(calculateAgingBucket('2026-05-10', '2026-05-01'), 'corrente');
  assert.equal(calculateAgingBucket('2026-04-20', '2026-05-01'), '1-30');
  assert.equal(calculateAgingBucket('2026-03-15', '2026-05-01'), '31-60');
  assert.equal(calculateAgingBucket('2026-02-15', '2026-05-01'), '61-90');
  assert.equal(calculateAgingBucket('2026-01-01', '2026-05-01'), '>90');

  assert.equal(formatSequenceNumber('factura', 2026, 7), 'FT 2026/00007');
  assert.equal(formatSequenceNumber('nota_credito', 2026, 12), 'NC 2026/00012');
});

test('Fase 4 — Migração 005 impõe FORCE RLS em todas as tabelas e imutabilidade de facturas emitidas', () => {
  const sql = fs.readFileSync(
    path.resolve(process.cwd(), 'migrations/005_phase4_commercial_schema.sql'),
    'utf8'
  );
  const tables = [
    'customers', 'suppliers', 'catalog_items', 'warehouses',
    'stock_balances', 'stock_movements', 'document_sequences',
    'sales_documents', 'sales_document_lines', 'sales_payments', 'recurring_invoices',
    'purchase_budgets', 'purchase_documents', 'purchase_document_lines', 'purchase_payments',
  ];
  for (const tbl of tables) {
    assert.ok(sql.includes(`ALTER TABLE ${tbl} ENABLE ROW LEVEL SECURITY;`), `ENABLE RLS em falta: ${tbl}`);
    assert.ok(sql.includes(`ALTER TABLE ${tbl} FORCE ROW LEVEL SECURITY;`), `FORCE RLS em falta: ${tbl}`);
  }
  assert.ok(sql.includes('trg_protect_issued_sales_documents'));
  assert.ok(sql.includes('trg_protect_issued_sales_lines'));
});
