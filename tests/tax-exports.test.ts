import assert from 'node:assert/strict';
import test from 'node:test';
import ExcelJS from 'exceljs';
import {
  buildSingleObligationPdf,
  buildSingleObligationWorkbook,
  buildTaxSummaryPdf,
  buildTaxSummaryWorkbook,
  type TaxSummaryExportPayload,
} from '../server/taxExportBuilders.ts';

const samplePayload: TaxSummaryExportPayload = {
  company: {
    name: 'OST Demo Lda',
    legal_name: 'OST Demo Comércio & Serviços, Lda',
    nuit: '400123456',
    tax_regime: 'geral',
    address: 'Av. 24 de Julho, Maputo',
    city: 'Maputo',
    province: 'Maputo Cidade',
  },
  filterLabel: 'Ano: 2027',
  generatedAtIso: '2027-01-01T10:00:00.000Z',
  obligations: [
    {
      id: '11111111-1111-1111-1111-111111111111',
      tax_type: 'IVA',
      frequency: 'monthly',
      period_key: '2027-01',
      status: 'preparado',
      tax_base_amount: 100000,
      computed_amount: 16000,
      credit_amount: 0,
      payable_amount: 12000,
      due_date: '2027-02-28',
      verification_status: 'confirmado',
      external_reference: 'DUC-2027-001',
      submitted_date: null,
      paid_date: null,
      notes: '=HYPERLINK("http://evil.test","clique")',
      items_count: 2,
      explanation_json: {
        title: 'IVA 2027-01',
        formula: 'IVA liquidado - IVA dedutível',
        legalBasis: 'Lei 10/2025',
        verificationStatus: 'confirmado',
        inputs: [],
        steps: [
          { label: 'IVA liquidado', detail: 'Vendas emitidas', value: '16.000,00 MT' },
          { label: 'IVA dedutível', detail: 'Compras aprovadas', value: '4.000,00 MT' },
        ],
        result: { label: 'A pagar', value: '12.000,00 MT' },
        notes: [],
      },
    },
    {
      id: '22222222-2222-2222-2222-222222222222',
      tax_type: 'IRPS',
      frequency: 'monthly',
      period_key: '2027-01',
      status: 'pago',
      tax_base_amount: 50000,
      computed_amount: 4500,
      credit_amount: 0,
      payable_amount: 4500,
      due_date: '2027-02-20',
      verification_status: 'confirmado',
      external_reference: 'IRPS-2027-01',
      submitted_date: '2027-02-15',
      paid_date: '2027-02-18',
      notes: null,
      items_count: 1,
    },
  ],
  items: [
    {
      obligation_id: '11111111-1111-1111-1111-111111111111',
      tax_type: 'IVA',
      period_key: '2027-01',
      source_type: 'sales_document',
      source_ref: 'FT 2027/000001',
      source_date: '2027-01-05',
      description: 'Venda serviços consultoria',
      base_amount: 100000,
      tax_amount: 16000,
    },
  ],
  atDocuments: [
    {
      doc_number: 'FT 2027/000001',
      doc_type: 'factura',
      issue_date: '2027-01-05',
      status: 'issued',
      currency: 'MZN',
      customer_name: 'Cliente Exemplo Lda',
      customer_nuit: '400999888',
      subtotal: 100000,
      tax_total: 16000,
      grand_total: 116000,
    },
  ],
};

test('buildTaxSummaryWorkbook generates 4 styled sheets with formula totals and injection protection', async () => {
  const buf = await buildTaxSummaryWorkbook(samplePayload);
  assert.ok(buf.length > 5000);

  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  assert.deepEqual(
    wb.worksheets.map((w) => w.name),
    ['Resumo Executivo', 'Obrigacoes Fiscais', 'Documentos Rastreio', 'e-Declaracao AT']
  );

  const oblSheet = wb.getWorksheet('Obrigacoes Fiscais')!;
  const evilNote = String(oblSheet.getRow(5).getCell(15).value ?? '');
  assert.ok(evilNote.startsWith("'="), 'Should prefix dangerous Excel formulas');

  const totalRow = oblSheet.getRow(7);
  assert.equal(totalRow.getCell(1).value, 'TOTAL');
  assert.deepEqual(totalRow.getCell(8).value, { formula: 'SUM(H5:H6)' });
});

test('buildSingleObligationWorkbook includes summary, calculation steps, and source items', async () => {
  const buf = await buildSingleObligationWorkbook(
    samplePayload.company,
    samplePayload.obligations[0],
    samplePayload.items,
    samplePayload.generatedAtIso
  );
  const wb = new ExcelJS.Workbook();
  await wb.xlsx.load(buf as unknown as ArrayBuffer);
  assert.deepEqual(
    wb.worksheets.map((w) => w.name),
    ['Resumo', 'Documentos Origem']
  );
});

test('buildTaxSummaryPdf produces valid multi-page PDF 1.4 with WinAnsi Portuguese text', () => {
  const manyObligations = Array.from({ length: 42 }, (_, idx) => ({
    ...samplePayload.obligations[0],
    id: `00000000-0000-0000-0000-${String(idx).padStart(12, '0')}`,
    period_key: `2027-${String((idx % 12) + 1).padStart(2, '0')}`,
  }));

  const pdfBuf = buildTaxSummaryPdf({ ...samplePayload, obligations: manyObligations });
  const text = pdfBuf.toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4\n'), 'Must start with PDF 1.4 header');
  assert.ok(text.includes('xref\n'), 'Must include xref table');
  assert.ok(text.trimEnd().endsWith('%%EOF'), 'Must end with %%EOF');
  assert.ok(text.includes('/Count 2') || text.includes('/Count 3'), 'Should paginate automatically');
  assert.ok(text.includes('Obriga'), 'Should contain Portuguese obligations heading');
});

test('buildSingleObligationPdf produces valid PDF 1.4 dossier with calculation steps', () => {
  const pdfBuf = buildSingleObligationPdf(
    samplePayload.company,
    samplePayload.obligations[0],
    samplePayload.items,
    samplePayload.generatedAtIso
  );
  const text = pdfBuf.toString('latin1');
  assert.ok(text.startsWith('%PDF-1.4\n'));
  assert.ok(text.trimEnd().endsWith('%%EOF'));
  assert.ok(text.includes('FT 2027/000001'));
  assert.ok(text.includes('IVA liquidado'));
});
