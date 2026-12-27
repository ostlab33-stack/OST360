import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import {
  computeIspcQuarterSummary,
  computeVatPeriodSummary,
  computeWithholdingSummary,
  getApplicableTaxTypes,
  renderDocumentTemplate,
  sanitizeCsvCell,
} from '../shared/mozambiqueTaxReportEngine.ts';

test('Fase 6 — Casos de aceitação ISPC (Lei 9/2025): 3%, 12%, mínimo 500 MT e excesso 4M', () => {
  // Comercio 3%, trimestre 200.000 -> 6.000 MT
  const trade = computeIspcQuarterSummary('2026-Q1', 200_000, 200_000, 'comercio_industria_agraria');
  assert.equal(trade.ratePercent, 3);
  assert.equal(trade.payableAmount, 6_000);
  assert.equal(trade.paymentRequired, true);
  assert.equal(trade.declarationRequired, true);

  // Servicos 12%, trimestre 100.000 -> 12.000 MT
  const services = computeIspcQuarterSummary('2026-Q1', 100_000, 100_000, 'servicos_especificos');
  assert.equal(services.ratePercent, 12);
  assert.equal(services.payableAmount, 12_000);
  assert.equal(services.paymentRequired, true);

  // ISPC calculado em 300 MT -> nada a pagar, declaracao exigida
  const low = computeIspcQuarterSummary('2026-Q1', 10_000, 10_000, 'comercio_industria_agraria');
  assert.equal(low.rawTotal, 300);
  assert.equal(low.payableAmount, 0);
  assert.equal(low.paymentRequired, false);
  assert.equal(low.declarationRequired, true);
});

test('Fase 6 — Apuramento mensal IVA com notas de crédito, compras e crédito de imposto', () => {
  const summary = computeVatPeriodSummary(
    '2026-04',
    [
      {
        id: 's1',
        docNumber: 'FT-2026/0001',
        docType: 'factura',
        issueDate: '2026-04-05',
        establishmentId: 'e1',
        establishmentName: 'Sede Maputo',
        subtotal: 10_000,
        taxTotal: 1_600,
        grandTotal: 11_600,
      },
      {
        id: 's2',
        docNumber: 'NC-2026/0001',
        docType: 'nota_credito',
        issueDate: '2026-04-10',
        establishmentId: 'e1',
        establishmentName: 'Sede Maputo',
        subtotal: 2_000,
        taxTotal: 320,
        grandTotal: 2_320,
      },
    ],
    [
      {
        id: 'p1',
        docNumber: 'FC-001',
        docType: 'factura_compra',
        issueDate: '2026-04-12',
        supplierName: 'Fornecedor X',
        subtotal: 10_000,
        deductibleVat: 1_600,
        nonDeductibleVat: 0,
      },
    ]
  );

  // IVA liquidado: 1600 - 320 = 1280; dedutivel: 1600 => credito 320 MT; prazo dia 15
  assert.equal(summary.outputVat, 1_280);
  assert.equal(summary.deductibleInputVat, 1_600);
  assert.equal(summary.isCredit, true);
  assert.equal(summary.payableAmount, 0);
  assert.equal(summary.creditAmount, 320);
  assert.equal(summary.dueDateIso, '2026-05-15');
  assert.equal(summary.byEstablishment.length, 1);
  assert.equal(summary.traceItems.length, 3);
});

test('Fase 6 — Filtragem de impostos por regime e alerta de tecto ISPC 2.5M nas retenções', () => {
  const geral = getApplicableTaxTypes('geral');
  assert.ok(geral.includes('IVA'));
  assert.ok(geral.includes('IRPC'));
  assert.ok(!geral.includes('ISPC'));

  const ispc = getApplicableTaxTypes('ispc');
  assert.ok(ispc.includes('ISPC'));
  assert.ok(!ispc.includes('IVA'));
  assert.ok(!ispc.includes('IRPC'));

  const wht = computeWithholdingSummary(
    '2026-Q2',
    'ispc',
    [{ docType: 'auto_factura_ispc', subtotal: 100_000, whtRatePercent: 5, whtAmount: 5_000 }],
    2_600_000
  );
  assert.equal(wht.totalWithheld, 5_000);
  assert.equal(wht.ispcCapExceeded, true);
});

test('Fase 6 — Sanitização CSV contra formula injection e renderização segura de modelos', () => {
  assert.equal(sanitizeCsvCell('=CMD("calc")'), `"'=CMD(""calc"")"`);
  assert.equal(sanitizeCsvCell('Maputo'), '"Maputo"');

  const rendered = renderDocumentTemplate('Empresa {{empresa_nome}} — {{desconhecida}}', {
    empresa_nome: 'Exemplo Lda',
  });
  assert.equal(rendered, 'Empresa Exemplo Lda — [desconhecida]');
});

test('Fase 6 — Migração 007 impõe FORCE RLS em todas as tabelas e gatilhos de imutabilidade', () => {
  const sql = fs.readFileSync('migrations/007_phase6_tax_reports_schema.sql', 'utf8');
  for (const tbl of [
    'tax_obligations',
    'tax_obligation_items',
    'document_templates',
    'issued_report_documents',
  ]) {
    assert.ok(sql.includes(`ALTER TABLE ${tbl} ENABLE ROW LEVEL SECURITY;`), `Falta ENABLE RLS em ${tbl}`);
    assert.ok(sql.includes(`ALTER TABLE ${tbl} FORCE ROW LEVEL SECURITY;`), `Falta FORCE RLS em ${tbl}`);
  }
  assert.ok(sql.includes('trg_protect_paid_tax_obligations'));
  assert.ok(sql.includes('trg_protect_signed_report_documents'));
  assert.ok(!sql.includes('INSERT INTO chart_of_accounts'));
});
