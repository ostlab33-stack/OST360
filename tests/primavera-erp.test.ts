import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import {
  buildCashFlowForecast,
  calculateCogsTotal,
  calculateInventoryVariance,
  chequeStatusUpdateSchema,
  computeLedgerRunningBalance,
  creditNoteFromInvoiceSchema,
  documentSeriesSchema,
  formatSeriesDocNumber,
  purchaseOrderSchema,
  treasuryChequeSchema,
  treasuryTransferSchema,
} from '../shared/erpCoreEngine.ts';
import { ACCOUNTING_MAPPING_KEYS } from '../shared/accountingMappings.ts';
import { formatSequenceNumber } from '../shared/mozambiqueCommercialEngine.ts';
import type { SalesDocType } from '../shared/commercialSchemas.ts';

test('formatSeriesDocNumber formata séries configuráveis correctamente', () => {
  assert.equal(formatSeriesDocNumber('FT', 'a', 2026, 1), 'FT A/2026/00001');
  assert.equal(formatSeriesDocNumber('NC', 'MAT', 2027, 42), 'NC MAT/2027/00042');
  assert.equal(formatSequenceNumber('encomenda_compra' as SalesDocType, 2026, 7), 'DOC 2026/00007');
});

test('calculateInventoryVariance apura quebras, sobras, certos e pendentes', () => {
  assert.deepEqual(calculateInventoryVariance(10, null, 250), {
    varianceQty: 0,
    varianceValue: 0,
    kind: 'pendente',
  });
  assert.deepEqual(calculateInventoryVariance(10, 8, 125.5), {
    varianceQty: -2,
    varianceValue: -251,
    kind: 'quebra',
  });
  assert.deepEqual(calculateInventoryVariance(5, 7.5, 100), {
    varianceQty: 2.5,
    varianceValue: 250,
    kind: 'sobra',
  });
  assert.deepEqual(calculateInventoryVariance(3, 3, 99), {
    varianceQty: 0,
    varianceValue: 0,
    kind: 'certo',
  });
});

test('calculateCogsTotal soma apenas itens positivos com custo médio positivo', () => {
  const total = calculateCogsTotal([
    { quantity: 4, avgUnitCost: 120.5 },
    { quantity: 2, avgUnitCost: 0 },
    { quantity: -1, avgUnitCost: 500 },
    { quantity: 3.5, avgUnitCost: 40 },
  ]);
  assert.equal(total, 622);
});

test('buildCashFlowForecast distribui entradas e saídas nos 4 horizontes e acumula saldo', () => {
  const fc = buildCashFlowForecast({
    openingBalance: 10000,
    referenceDateIso: '2026-05-01',
    inflows: [
      { dueDate: '2026-04-25', amount: 2000 }, // vencido -> 0-7
      { dueDate: '2026-05-05', amount: 1000 }, // 4d -> 0-7
      { dueDate: '2026-05-20', amount: 5000 }, // 19d -> 8-30
      { dueDate: '2026-06-15', amount: 3000 }, // 45d -> 31-60
      { dueDate: '2026-08-01', amount: 4000 }, // 92d -> >60
    ],
    outflows: [
      { dueDate: '2026-05-03', amount: 1500 }, // 0-7
      { dueDate: '2026-05-28', amount: 6000 }, // 8-30
    ],
  });

  assert.equal(fc.openingBalance, 10000);
  assert.equal(fc.totalInflows, 15000);
  assert.equal(fc.totalOutflows, 7500);
  assert.equal(fc.closingBalance, 17500);
  assert.equal(fc.buckets.length, 4);
  assert.equal(fc.buckets[0].inflows, 3000);
  assert.equal(fc.buckets[0].outflows, 1500);
  assert.equal(fc.buckets[0].projectedEndBalance, 11500);
  assert.equal(fc.buckets[1].projectedEndBalance, 10500);
  assert.equal(fc.buckets[2].projectedEndBalance, 13500);
  assert.equal(fc.buckets[3].projectedEndBalance, 17500);
});

test('computeLedgerRunningBalance respeita natureza devedora (ativo/gasto) e credora (passivo/rendimento)', () => {
  const ativo = computeLedgerRunningBalance('ativo', 1000, 200, [
    { debit: 500, credit: 0 },
    { debit: 0, credit: 300 },
  ]);
  assert.equal(ativo.openingBalance, 800);
  assert.deepEqual(ativo.runningBalances, [1300, 1000]);
  assert.equal(ativo.closingBalance, 1000);

  const passivo = computeLedgerRunningBalance('passivo', 100, 600, [
    { debit: 0, credit: 400 },
    { debit: 200, credit: 0 },
  ]);
  assert.equal(passivo.openingBalance, 500);
  assert.deepEqual(passivo.runningBalances, [900, 700]);
  assert.equal(passivo.closingBalance, 700);
});

test('Schemas Zod validam séries, NC ligada, encomendas, cheques e transferências', () => {
  assert.equal(
    documentSeriesSchema.safeParse({
      doc_type: 'factura',
      series_code: 'A',
      fiscal_year: 2026,
      is_default: true,
    }).success,
    true
  );
  assert.equal(
    creditNoteFromInvoiceSchema.safeParse({
      mode: 'parcial',
      partial_amount: 150,
      issue_date: '2026-05-01',
      reason: 'Devolução parcial',
    }).success,
    true
  );
  assert.equal(
    creditNoteFromInvoiceSchema.safeParse({
      mode: 'total',
      issue_date: '2026-05-01',
      reason: 'a',
    }).success,
    false
  );
  assert.equal(
    purchaseOrderSchema.safeParse({
      supplier_id: '11111111-1111-4111-8111-111111111111',
      order_date: '2026-05-01',
      lines: [{ description: 'Papel A4', qty_ordered: 10, unit_price: 250, tax_code: 'normal_16' }],
    }).success,
    true
  );
  assert.equal(
    treasuryChequeSchema.safeParse({
      account_id: '11111111-1111-4111-8111-111111111111',
      direction: 'recebido',
      cheque_number: 'CHQ-001',
      bank_name: 'BIM',
      counterparty_name: 'Cliente Exemplo',
      issue_date: '2026-05-01',
      due_date: '2026-06-01',
      amount: 5000,
    }).success,
    true
  );
  assert.equal(chequeStatusUpdateSchema.safeParse({ status: 'compensado' }).success, true);
  assert.equal(
    treasuryTransferSchema.safeParse({
      source_account_id: '11111111-1111-4111-8111-111111111111',
      target_account_id: '22222222-2222-4222-8222-222222222222',
      transfer_date: '2026-05-01',
      amount: 1000,
      description: 'Depósito em banco',
    }).success,
    true
  );
});

test('ACCOUNTING_MAPPING_KEYS inclui chaves de CMV, IVA apuramento e encerramento anual', () => {
  for (const key of [
    'cmv_gasto',
    'mercadorias_stock',
    'iva_apuramento',
    'apuramento_resultados',
    'resultados_transitados',
  ]) {
    assert.ok((ACCOUNTING_MAPPING_KEYS as string[]).includes(key), `Chave em falta: ${key}`);
  }
});

test('Migração 015 activa FORCE ROW LEVEL SECURITY em todas as 7 novas tabelas ERP', () => {
  const sqlPath = path.resolve(process.cwd(), 'migrations/015_primavera_erp_core.sql');
  const sql = fs.readFileSync(sqlPath, 'utf8');
  const tables = [
    'document_series',
    'purchase_orders',
    'purchase_order_lines',
    'stock_lots',
    'stock_inventories',
    'stock_inventory_lines',
    'treasury_cheques',
  ];
  for (const tbl of tables) {
    assert.ok(sql.includes(`CREATE TABLE IF NOT EXISTS ${tbl}`), `Falta CREATE TABLE ${tbl}`);
    assert.ok(sql.includes(`ALTER TABLE ${tbl} ENABLE ROW LEVEL SECURITY`), `Falta ENABLE RLS em ${tbl}`);
    assert.ok(sql.includes(`ALTER TABLE ${tbl} FORCE ROW LEVEL SECURITY`), `Falta FORCE RLS em ${tbl}`);
  }
});
