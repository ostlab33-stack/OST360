import ExcelJS from 'exceljs';
import { formatDateMz, formatMzn } from '../shared/mozambiqueTaxEngine.ts';
import { TAX_STATUS_LABELS, TAX_TYPE_LABELS, type TaxObligationStatus, type TaxObligationType } from '../shared/taxReportSchemas.ts';
import type { CalculationExplanation } from '../shared/types.ts';

export interface TaxExportCompany {
  name: string;
  legal_name: string | null;
  nuit: string;
  tax_regime: 'geral' | 'ispc';
  address: string | null;
  city: string | null;
  province: string | null;
}

export interface TaxExportObligation {
  id: string;
  tax_type: TaxObligationType;
  frequency: 'monthly' | 'quarterly' | 'annual';
  period_key: string;
  status: TaxObligationStatus;
  tax_base_amount: number;
  computed_amount: number;
  credit_amount: number;
  payable_amount: number;
  due_date: string | null;
  verification_status: 'confirmado' | 'por_confirmar';
  external_reference: string | null;
  submitted_date: string | null;
  paid_date: string | null;
  notes: string | null;
  items_count: number;
  explanation_json?: CalculationExplanation | null;
}

export interface TaxExportItem {
  obligation_id: string;
  tax_type: string;
  period_key: string;
  source_type: string;
  source_ref: string;
  source_date: string | null;
  description: string;
  base_amount: number;
  tax_amount: number;
}

export interface TaxExportAtDocument {
  doc_number: string;
  doc_type: string;
  issue_date: string;
  status: string;
  currency: string;
  customer_name: string;
  customer_nuit: string | null;
  subtotal: number;
  tax_total: number;
  grand_total: number;
}

export interface TaxSummaryExportPayload {
  company: TaxExportCompany;
  filterLabel: string;
  generatedAtIso: string;
  obligations: TaxExportObligation[];
  items: TaxExportItem[];
  atDocuments: TaxExportAtDocument[];
}

function safeExcelText(value: unknown): string {
  const raw = String(value ?? '');
  return /^[=+\-@\t\r]/.test(raw) ? `'${raw}` : raw;
}

function formatMaputoTimestamp(iso: string): string {
  const dt = new Date(iso);
  if (Number.isNaN(dt.getTime())) return iso;
  try {
    return dt.toLocaleString('pt-MZ', {
      timeZone: 'Africa/Maputo',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    });
  } catch {
    return iso.slice(0, 16).replace('T', ' ');
  }
}

function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

function statusLabel(status: string): string {
  return TAX_STATUS_LABELS[status as TaxObligationStatus] ?? status;
}

function taxLabel(taxType: string): string {
  return TAX_TYPE_LABELS[taxType as TaxObligationType] ?? taxType;
}

function styleHeaderBanner(ws: ExcelJS.Worksheet, cols: number, title: string, subtitle: string) {
  ws.mergeCells(1, 1, 1, cols);
  const titleCell = ws.getCell(1, 1);
  titleCell.value = title;
  titleCell.font = { bold: true, size: 15, color: { argb: 'FFFFFFFF' } };
  titleCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
  titleCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(1).height = 30;

  ws.mergeCells(2, 1, 2, cols);
  const subCell = ws.getCell(2, 1);
  subCell.value = subtitle;
  subCell.font = { size: 10, color: { argb: 'FFE2E8F0' } };
  subCell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F766E' } };
  subCell.alignment = { vertical: 'middle', horizontal: 'left', indent: 1 };
  ws.getRow(2).height = 20;
}

function statusFillArgb(status: string): string {
  if (status === 'pago') return 'FFD1FAE5';
  if (status === 'submetido') return 'FFDBEAFE';
  if (status === 'preparado') return 'FFFEF3C7';
  return 'FFF1F5F9';
}

function computeSummaryTotals(obligations: TaxExportObligation[]) {
  let totalBase = 0;
  let totalComputed = 0;
  let totalCredit = 0;
  let totalPayable = 0;
  let totalPaid = 0;
  let totalPending = 0;
  let unconfirmedCount = 0;

  const byTax = new Map<
    string,
    { count: number; base: number; computed: number; credit: number; payable: number; paid: number }
  >();

  for (const o of obligations) {
    totalBase += o.tax_base_amount;
    totalComputed += o.computed_amount;
    totalCredit += o.credit_amount;
    totalPayable += o.payable_amount;
    if (o.status === 'pago') totalPaid += o.payable_amount;
    else totalPending += o.payable_amount;
    if (o.verification_status === 'por_confirmar') unconfirmedCount += 1;

    const bucket = byTax.get(o.tax_type) ?? {
      count: 0,
      base: 0,
      computed: 0,
      credit: 0,
      payable: 0,
      paid: 0,
    };
    bucket.count += 1;
    bucket.base += o.tax_base_amount;
    bucket.computed += o.computed_amount;
    bucket.credit += o.credit_amount;
    bucket.payable += o.payable_amount;
    if (o.status === 'pago') bucket.paid += o.payable_amount;
    byTax.set(o.tax_type, bucket);
  }

  return {
    totalBase: round2(totalBase),
    totalComputed: round2(totalComputed),
    totalCredit: round2(totalCredit),
    totalPayable: round2(totalPayable),
    totalPaid: round2(totalPaid),
    totalPending: round2(totalPending),
    unconfirmedCount,
    byTax: Array.from(byTax.entries()).map(([taxType, v]) => ({
      taxType,
      count: v.count,
      base: round2(v.base),
      computed: round2(v.computed),
      credit: round2(v.credit),
      payable: round2(v.payable),
      paid: round2(v.paid),
    })),
  };
}

/**
 * Gera livro Excel (.xlsx) completo com 4 folhas para resumo fiscal e obrigações AT:
 * 1) Resumo Executivo  2) Obrigacoes Fiscais  3) Documentos Rastreio  4) e-Declaracao AT
 */
export async function buildTaxSummaryWorkbook(payload: TaxSummaryExportPayload): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'OST Business360';
  wb.created = new Date(payload.generatedAtIso);

  const totals = computeSummaryTotals(payload.obligations);
  const regimeLabel = payload.company.tax_regime === 'ispc' ? 'ISPC (Lei 9/2025)' : 'Regime Geral (Lei 10/2025)';
  const generatedLabel = formatMaputoTimestamp(payload.generatedAtIso);
  const mznFmt = '#,##0.00 "MT"';

  // --- Folha 1: Resumo Executivo ---
  const s1 = wb.addWorksheet('Resumo Executivo', { views: [{ showGridLines: false }] });
  s1.columns = [
    { width: 28 },
    { width: 16 },
    { width: 18 },
    { width: 18 },
    { width: 18 },
    { width: 18 },
    { width: 18 },
  ];
  styleHeaderBanner(
    s1,
    7,
    'OST Business360 — Resumo Fiscal e Obrigações AT',
    `${safeExcelText(payload.company.legal_name ?? payload.company.name)} · NUIT ${payload.company.nuit} · ${regimeLabel}`
  );

  s1.addRow([]);
  const metaRows: Array<[string, string]> = [
    ['Filtro aplicado', payload.filterLabel],
    ['Gerado em (Africa/Maputo)', generatedLabel],
    ['Total de obrigações listadas', String(payload.obligations.length)],
    ['Obrigações por confirmar', String(totals.unconfirmedCount)],
    ['Documentos AT no período', String(payload.atDocuments.length)],
  ];
  for (const [k, v] of metaRows) {
    const row = s1.addRow([k, safeExcelText(v)]);
    row.getCell(1).font = { bold: true, color: { argb: 'FF334155' }, size: 10 };
    row.getCell(2).font = { color: { argb: 'FF0F172A' }, size: 10 };
    s1.mergeCells(row.number, 2, row.number, 7);
  }

  s1.addRow([]);
  const kpiTitle = s1.addRow(['Indicadores Financeiros Consolidados']);
  kpiTitle.getCell(1).font = { bold: true, size: 11, color: { argb: 'FF0F172A' } };
  s1.mergeCells(kpiTitle.number, 1, kpiTitle.number, 7);

  const kpiHeader = s1.addRow(['Indicador', 'Valor (MT)']);
  kpiHeader.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
  });
  const kpis: Array<[string, number]> = [
    ['Base tributável total', totals.totalBase],
    ['Imposto apurado bruto', totals.totalComputed],
    ['Crédito de imposto acumulado', totals.totalCredit],
    ['Total líquido a pagar', totals.totalPayable],
    ['Total já pago', totals.totalPaid],
    ['Total pendente de pagamento', totals.totalPending],
  ];
  for (const [label, val] of kpis) {
    const r = s1.addRow([label, val]);
    r.getCell(1).font = { size: 10, color: { argb: 'FF1E293B' } };
    r.getCell(2).numFmt = mznFmt;
    r.getCell(2).font = { bold: label.includes('a pagar') || label.includes('pendente'), size: 10 };
    r.getCell(1).border = { bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } } };
    r.getCell(2).border = { bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } } };
  }

  s1.addRow([]);
  const byTaxTitle = s1.addRow(['Distribuição por Imposto / Obrigação']);
  byTaxTitle.getCell(1).font = { bold: true, size: 11, color: { argb: 'FF0F172A' } };
  s1.mergeCells(byTaxTitle.number, 1, byTaxTitle.number, 7);

  const btHeader = s1.addRow(['Imposto', 'Qtd.', 'Base (MT)', 'Apurado (MT)', 'Crédito (MT)', 'A Pagar (MT)', 'Pago (MT)']);
  btHeader.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
  });
  btHeader.getCell(2).alignment = { horizontal: 'right' };
  for (let c = 3; c <= 7; c += 1) btHeader.getCell(c).alignment = { horizontal: 'right' };

  const btStart = btHeader.number + 1;
  for (const row of totals.byTax) {
    const r = s1.addRow([row.taxType, row.count, row.base, row.computed, row.credit, row.payable, row.paid]);
    for (let c = 3; c <= 7; c += 1) r.getCell(c).numFmt = mznFmt;
    r.eachCell((cell) => {
      cell.border = { bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } } };
    });
  }
  const btEnd = s1.rowCount;
  if (totals.byTax.length > 0) {
    const totalRow = s1.addRow([
      'TOTAL',
      { formula: `SUM(B${btStart}:B${btEnd})` },
      { formula: `SUM(C${btStart}:C${btEnd})` },
      { formula: `SUM(D${btStart}:D${btEnd})` },
      { formula: `SUM(E${btStart}:E${btEnd})` },
      { formula: `SUM(F${btStart}:F${btEnd})` },
      { formula: `SUM(G${btStart}:G${btEnd})` },
    ]);
    totalRow.font = { bold: true };
    totalRow.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    for (let c = 3; c <= 7; c += 1) totalRow.getCell(c).numFmt = mznFmt;
  }

  s1.addRow([]);
  const noteRow = s1.addRow([
    'Nota de conformidade: A submissão directa via API aos portais da AT e INSS (SISSMO) é uma actualização futura. Utilize o ficheiro e-Declaração (Aviso n.º 40/AT/DGI/2025) para carregamento manual em edeclaracao.at.gov.mz.',
  ]);
  s1.mergeCells(noteRow.number, 1, noteRow.number, 7);
  noteRow.getCell(1).font = { italic: true, size: 9, color: { argb: 'FF475569' } };
  noteRow.getCell(1).alignment = { wrapText: true };
  noteRow.height = 30;

  // --- Folha 2: Obrigações Fiscais ---
  const s2 = wb.addWorksheet('Obrigacoes Fiscais', {
    views: [{ state: 'frozen', ySplit: 4 }],
  });
  s2.columns = [
    { width: 13 },
    { width: 12 },
    { width: 12 },
    { width: 16 },
    { width: 17 },
    { width: 17 },
    { width: 17 },
    { width: 17 },
    { width: 14 },
    { width: 14 },
    { width: 18 },
    { width: 14 },
    { width: 14 },
    { width: 10 },
    { width: 28 },
  ];
  styleHeaderBanner(
    s2,
    15,
    'Mapa Consolidado de Obrigações Fiscais e Parafiscais',
    `${safeExcelText(payload.company.name)} · NUIT ${payload.company.nuit} · ${payload.filterLabel}`
  );
  s2.addRow([]);
  const h2 = s2.addRow([
    'Imposto',
    'Frequência',
    'Período',
    'Estado',
    'Base (MT)',
    'Apurado (MT)',
    'Crédito (MT)',
    'A Pagar (MT)',
    'Prazo',
    'Validação',
    'Ref. Guia/DUC',
    'Submetido em',
    'Pago em',
    'Docs.',
    'Notas',
  ]);
  h2.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
    cell.alignment = { vertical: 'middle', horizontal: 'left' };
  });
  h2.height = 22;

  const oblStart = h2.number + 1;
  for (const o of payload.obligations) {
    const r = s2.addRow([
      o.tax_type,
      o.frequency,
      safeExcelText(o.period_key),
      statusLabel(o.status),
      o.tax_base_amount,
      o.computed_amount,
      o.credit_amount,
      o.payable_amount,
      o.due_date ? formatDateMz(o.due_date) : 'Por confirmar',
      o.verification_status === 'confirmado' ? 'Confirmado' : 'Por confirmar',
      safeExcelText(o.external_reference ?? ''),
      o.submitted_date ? formatDateMz(o.submitted_date) : '',
      o.paid_date ? formatDateMz(o.paid_date) : '',
      o.items_count,
      safeExcelText(o.notes ?? ''),
    ]);
    for (let c = 5; c <= 8; c += 1) r.getCell(c).numFmt = mznFmt;
    r.getCell(4).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: statusFillArgb(o.status) } };
    r.getCell(4).font = { bold: true, size: 9 };
    r.eachCell((cell) => {
      cell.border = { bottom: { style: 'thin', color: { argb: 'FFE2E8F0' } } };
    });
  }
  const oblEnd = s2.rowCount;
  if (payload.obligations.length > 0) {
    const tr = s2.addRow([
      'TOTAL',
      '',
      '',
      '',
      { formula: `SUM(E${oblStart}:E${oblEnd})` },
      { formula: `SUM(F${oblStart}:F${oblEnd})` },
      { formula: `SUM(G${oblStart}:G${oblEnd})` },
      { formula: `SUM(H${oblStart}:H${oblEnd})` },
      '',
      '',
      '',
      '',
      '',
      { formula: `SUM(N${oblStart}:N${oblEnd})` },
      '',
    ]);
    tr.font = { bold: true };
    tr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    for (let c = 5; c <= 8; c += 1) tr.getCell(c).numFmt = mznFmt;
  }
  s2.autoFilter = {
    from: { row: h2.number, column: 1 },
    to: { row: Math.max(h2.number, oblEnd), column: 15 },
  };

  // --- Folha 3: Documentos de Rastreio ---
  const s3 = wb.addWorksheet('Documentos Rastreio', {
    views: [{ state: 'frozen', ySplit: 4 }],
  });
  s3.columns = [
    { width: 12 },
    { width: 12 },
    { width: 18 },
    { width: 20 },
    { width: 13 },
    { width: 42 },
    { width: 17 },
    { width: 17 },
  ];
  styleHeaderBanner(
    s3,
    8,
    'Documentos de Origem Rastreados',
    `Rastreabilidade integral por obrigação fiscal · ${payload.items.length} linha(s)`
  );
  s3.addRow([]);
  const h3 = s3.addRow(['Imposto', 'Período', 'Origem', 'Referência', 'Data', 'Descrição', 'Base (MT)', 'Imposto (MT)']);
  h3.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
  });
  const iStart = h3.number + 1;
  for (const it of payload.items) {
    const r = s3.addRow([
      it.tax_type,
      safeExcelText(it.period_key),
      safeExcelText(it.source_type),
      safeExcelText(it.source_ref),
      it.source_date ? formatDateMz(it.source_date) : '',
      safeExcelText(it.description),
      it.base_amount,
      it.tax_amount,
    ]);
    r.getCell(7).numFmt = mznFmt;
    r.getCell(8).numFmt = mznFmt;
  }
  const iEnd = s3.rowCount;
  if (payload.items.length > 0) {
    const tr = s3.addRow([
      'TOTAL',
      '',
      '',
      '',
      '',
      '',
      { formula: `SUM(G${iStart}:G${iEnd})` },
      { formula: `SUM(H${iStart}:H${iEnd})` },
    ]);
    tr.font = { bold: true };
    tr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    tr.getCell(7).numFmt = mznFmt;
    tr.getCell(8).numFmt = mznFmt;
  }
  s3.autoFilter = {
    from: { row: h3.number, column: 1 },
    to: { row: Math.max(h3.number, iEnd), column: 8 },
  };

  // --- Folha 4: Resumo e-Declaração AT ---
  const s4 = wb.addWorksheet('e-Declaracao AT', {
    views: [{ state: 'frozen', ySplit: 4 }],
  });
  s4.columns = [
    { width: 20 },
    { width: 16 },
    { width: 13 },
    { width: 14 },
    { width: 32 },
    { width: 15 },
    { width: 16 },
    { width: 10 },
    { width: 17 },
    { width: 15 },
    { width: 17 },
  ];
  styleHeaderBanner(
    s4,
    11,
    'Resumo de Facturação Emitida — e-Declaração AT (Aviso n.º 40/AT/DGI/2025)',
    payload.company.tax_regime === 'ispc'
      ? 'Nota: Regime ISPC isento de comunicação mensal obrigatória (listagem apenas para conferência)'
      : `Documentos emitidos no período · Validação de NUIT de cliente · ${payload.atDocuments.length} doc(s)`
  );
  s4.addRow([]);
  const h4 = s4.addRow([
    'Nº Documento',
    'Tipo',
    'Data',
    'Estado',
    'Cliente',
    'NUIT Cliente',
    'Validação NUIT',
    'Moeda',
    'Base (MT)',
    'IVA (MT)',
    'Total (MT)',
  ]);
  h4.eachCell((cell) => {
    cell.font = { bold: true, color: { argb: 'FFFFFFFF' }, size: 10 };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
  });
  const dStart = h4.number + 1;
  for (const doc of payload.atDocuments) {
    const sign = doc.doc_type === 'nota_credito' ? -1 : 1;
    const validNuit = Boolean(doc.customer_nuit && /^\d{9}$/.test(doc.customer_nuit));
    const r = s4.addRow([
      safeExcelText(doc.doc_number),
      safeExcelText(doc.doc_type),
      formatDateMz(doc.issue_date),
      safeExcelText(doc.status),
      safeExcelText(doc.customer_name),
      safeExcelText(doc.customer_nuit ?? ''),
      validNuit ? 'Válido' : 'Em falta / inválido',
      safeExcelText(doc.currency),
      round2(sign * doc.subtotal),
      round2(sign * doc.tax_total),
      round2(sign * doc.grand_total),
    ]);
    for (let c = 9; c <= 11; c += 1) r.getCell(c).numFmt = mznFmt;
    if (!validNuit) {
      r.getCell(7).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFFEF3C7' } };
      r.getCell(7).font = { color: { argb: 'FF92400E' }, bold: true, size: 9 };
    }
  }
  const dEnd = s4.rowCount;
  if (payload.atDocuments.length > 0) {
    const tr = s4.addRow([
      'TOTAL LÍQUIDO',
      '',
      '',
      '',
      '',
      '',
      '',
      'MZN',
      { formula: `SUM(I${dStart}:I${dEnd})` },
      { formula: `SUM(J${dStart}:J${dEnd})` },
      { formula: `SUM(K${dStart}:K${dEnd})` },
    ]);
    tr.font = { bold: true };
    tr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    for (let c = 9; c <= 11; c += 1) tr.getCell(c).numFmt = mznFmt;
  }
  s4.autoFilter = {
    from: { row: h4.number, column: 1 },
    to: { row: Math.max(h4.number, dEnd), column: 11 },
  };

  return Buffer.from(await wb.xlsx.writeBuffer());
}

/**
 * Gera livro Excel (.xlsx) detalhado para uma única obrigação fiscal.
 */
export async function buildSingleObligationWorkbook(
  company: TaxExportCompany,
  obligation: TaxExportObligation,
  items: TaxExportItem[],
  generatedAtIso: string
): Promise<Buffer> {
  const wb = new ExcelJS.Workbook();
  wb.creator = 'OST Business360';
  wb.created = new Date(generatedAtIso);
  const mznFmt = '#,##0.00 "MT"';

  const s1 = wb.addWorksheet('Resumo', { views: [{ showGridLines: false }] });
  s1.columns = [{ width: 30 }, { width: 42 }, { width: 22 }];
  styleHeaderBanner(
    s1,
    3,
    `Mapa Fiscal ${obligation.tax_type} — Período ${obligation.period_key}`,
    `${safeExcelText(company.legal_name ?? company.name)} · NUIT ${company.nuit}`
  );
  s1.addRow([]);
  const info: Array<[string, string | number]> = [
    ['Imposto', taxLabel(obligation.tax_type)],
    ['Período', obligation.period_key],
    ['Frequência', obligation.frequency],
    ['Estado', statusLabel(obligation.status)],
    ['Validação legal', obligation.verification_status === 'confirmado' ? 'Confirmado' : 'Por confirmar'],
    ['Prazo legal', obligation.due_date ? formatDateMz(obligation.due_date) : 'Por confirmar'],
    ['Referência guia / DUC', safeExcelText(obligation.external_reference ?? '—')],
    ['Data submissão', obligation.submitted_date ? formatDateMz(obligation.submitted_date) : '—'],
    ['Data pagamento', obligation.paid_date ? formatDateMz(obligation.paid_date) : '—'],
    ['Gerado em (Africa/Maputo)', formatMaputoTimestamp(generatedAtIso)],
    ['Base tributável (MT)', obligation.tax_base_amount],
    ['Imposto apurado (MT)', obligation.computed_amount],
    ['Crédito fiscal (MT)', obligation.credit_amount],
    ['Total a pagar (MT)', obligation.payable_amount],
  ];
  for (const [k, v] of info) {
    const r = s1.addRow([k, v]);
    r.getCell(1).font = { bold: true, color: { argb: 'FF334155' } };
    if (typeof v === 'number') r.getCell(2).numFmt = mznFmt;
    s1.mergeCells(r.number, 2, r.number, 3);
  }

  if (obligation.explanation_json?.steps?.length) {
    s1.addRow([]);
    const sh = s1.addRow(['Passo de cálculo', 'Detalhe', 'Valor']);
    sh.eachCell((c) => {
      c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
      c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF1E293B' } };
    });
    for (const step of obligation.explanation_json.steps) {
      s1.addRow([safeExcelText(step.label), safeExcelText(step.detail), safeExcelText(step.value)]);
    }
  }

  const s2 = wb.addWorksheet('Documentos Origem', { views: [{ state: 'frozen', ySplit: 4 }] });
  s2.columns = [
    { width: 20 },
    { width: 20 },
    { width: 14 },
    { width: 44 },
    { width: 18 },
    { width: 18 },
  ];
  styleHeaderBanner(
    s2,
    6,
    `Documentos de Origem — ${obligation.tax_type} (${obligation.period_key})`,
    `${items.length} documento(s) rastreado(s)`
  );
  s2.addRow([]);
  const h = s2.addRow(['Origem', 'Referência', 'Data', 'Descrição', 'Base (MT)', 'Imposto (MT)']);
  h.eachCell((c) => {
    c.font = { bold: true, color: { argb: 'FFFFFFFF' } };
    c.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F172A' } };
  });
  const start = h.number + 1;
  for (const it of items) {
    const r = s2.addRow([
      safeExcelText(it.source_type),
      safeExcelText(it.source_ref),
      it.source_date ? formatDateMz(it.source_date) : '',
      safeExcelText(it.description),
      it.base_amount,
      it.tax_amount,
    ]);
    r.getCell(5).numFmt = mznFmt;
    r.getCell(6).numFmt = mznFmt;
  }
  const end = s2.rowCount;
  if (items.length > 0) {
    const tr = s2.addRow([
      'TOTAL',
      '',
      '',
      '',
      { formula: `SUM(E${start}:E${end})` },
      { formula: `SUM(F${start}:F${end})` },
    ]);
    tr.font = { bold: true };
    tr.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF1F5F9' } };
    tr.getCell(5).numFmt = mznFmt;
    tr.getCell(6).numFmt = mznFmt;
  }
  s2.autoFilter = {
    from: { row: h.number, column: 1 },
    to: { row: Math.max(h.number, end), column: 6 },
  };

  return Buffer.from(await wb.xlsx.writeBuffer());
}

// =========================================================================
// MOTOR PDF 1.4 NATIVO (zero dependências externas, suporte WinAnsi PT-MZ)
// =========================================================================

function toPdfWinAnsi(input: unknown): string {
  const s = String(input ?? '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\u2014|\u2013/g, '-')
    .replace(/\u2212/g, '-')
    .replace(/\u2022/g, '·')
    .replace(/[\u2018\u2019]/g, "'")
    .replace(/[\u201C\u201D]/g, '"')
    .replace(/\u2026/g, '...')
    .replace(/[\u00A0]/g, ' ');

  let out = '';
  for (let i = 0; i < s.length; i += 1) {
    const code = s.charCodeAt(i);
    if (code === 0x28 || code === 0x29 || code === 0x5c) {
      out += `\\${s[i]}`;
    } else if (code >= 0x20 && code <= 0x7e) {
      out += s[i];
    } else if (code >= 0xa0 && code <= 0xff) {
      // ISO-8859-1 / WinAnsi direct byte (cobre á, à, â, ã, ç, é, ê, í, ó, ô, õ, ú, º, ª, ·)
      out += String.fromCharCode(code);
    } else {
      out += '?';
    }
  }
  return out;
}

function truncateText(value: unknown, maxChars: number): string {
  const s = String(value ?? '').replace(/[\r\n\t]+/g, ' ').trim();
  if (s.length <= maxChars) return s;
  return `${s.slice(0, Math.max(1, maxChars - 1))}…`.replace('…', '...');
}

class MiniPdfCanvas {
  readonly width: number;
  readonly height: number;
  readonly pages: string[][] = [];
  private current: string[] = [];

  constructor(width: number, height: number) {
    this.width = width;
    this.height = height;
    this.newPage();
  }

  newPage() {
    this.current = [];
    this.pages.push(this.current);
  }

  private rgbFill(hex: string): string {
    const clean = hex.replace('#', '');
    const r = (parseInt(clean.slice(0, 2), 16) / 255).toFixed(3);
    const g = (parseInt(clean.slice(2, 4), 16) / 255).toFixed(3);
    const b = (parseInt(clean.slice(4, 6), 16) / 255).toFixed(3);
    return `${r} ${g} ${b} rg`;
  }

  private rgbStroke(hex: string): string {
    const clean = hex.replace('#', '');
    const r = (parseInt(clean.slice(0, 2), 16) / 255).toFixed(3);
    const g = (parseInt(clean.slice(2, 4), 16) / 255).toFixed(3);
    const b = (parseInt(clean.slice(4, 6), 16) / 255).toFixed(3);
    return `${r} ${g} ${b} RG`;
  }

  rect(x: number, yTop: number, w: number, h: number, fillHex?: string, strokeHex?: string) {
    const y = this.height - yTop - h;
    if (fillHex && strokeHex) {
      this.current.push(`${this.rgbFill(fillHex)} ${this.rgbStroke(strokeHex)} 0.6 w ${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re B`);
    } else if (fillHex) {
      this.current.push(`${this.rgbFill(fillHex)} ${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re f`);
    } else if (strokeHex) {
      this.current.push(`${this.rgbStroke(strokeHex)} 0.6 w ${x.toFixed(1)} ${y.toFixed(1)} ${w.toFixed(1)} ${h.toFixed(1)} re S`);
    }
  }

  line(x1: number, yTop1: number, x2: number, yTop2: number, strokeHex = '#CBD5E1', width = 0.6) {
    const y1 = this.height - yTop1;
    const y2 = this.height - yTop2;
    this.current.push(`${this.rgbStroke(strokeHex)} ${width.toFixed(2)} w ${x1.toFixed(1)} ${y1.toFixed(1)} m ${x2.toFixed(1)} ${y2.toFixed(1)} l S`);
  }

  text(
    str: unknown,
    x: number,
    yTop: number,
    options: { size?: number; bold?: boolean; color?: string; align?: 'left' | 'right' | 'center'; boxWidth?: number } = {}
  ) {
    const size = options.size ?? 9;
    const font = options.bold ? 'F2' : 'F1';
    const color = options.color ?? '#0F172A';
    const rawStr = String(str ?? '');
    const encoded = toPdfWinAnsi(rawStr);
    // Estimativa conservadora de largura média de caractere Helvetica
    const estWidth = rawStr.length * size * (options.bold ? 0.56 : 0.51);
    let drawX = x;
    if (options.align === 'right' && options.boxWidth !== undefined) {
      drawX = x + options.boxWidth - estWidth;
    } else if (options.align === 'center' && options.boxWidth !== undefined) {
      drawX = x + (options.boxWidth - estWidth) / 2;
    }
    const y = this.height - yTop - size;
    this.current.push(
      `BT /${font} ${size} Tf ${this.rgbFill(color)} 1 0 0 1 ${drawX.toFixed(1)} ${y.toFixed(1)} Tm (${encoded}) Tj ET`
    );
  }

  finalize(footerLeft: string): Buffer {
    const totalPages = this.pages.length;
    this.pages.forEach((ops, idx) => {
      const yLine = this.height - 28;
      const saved = this.current;
      this.current = ops;
      this.line(30, yLine, this.width - 30, yLine, '#CBD5E1', 0.5);
      this.text(footerLeft, 30, yLine + 6, { size: 7.5, color: '#64748B' });
      this.text(`Página ${idx + 1} de ${totalPages}`, this.width - 130, yLine + 6, {
        size: 7.5,
        color: '#64748B',
        align: 'right',
        boxWidth: 100,
      });
      this.current = saved;
    });

    const objects: string[] = [];
    const addObj = (body: string) => {
      objects.push(body);
      return objects.length;
    };

    const catalogId = addObj(''); // 1
    const pagesId = addObj(''); // 2
    const fontRegularId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>'); // 3
    const fontBoldId = addObj('<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica-Bold /Encoding /WinAnsiEncoding >>'); // 4

    const pageIds: number[] = [];
    for (const ops of this.pages) {
      const stream = ops.join('\n');
      const streamLen = Buffer.byteLength(stream, 'latin1');
      const contentId = addObj(`<< /Length ${streamLen} >>\nstream\n${stream}\nendstream`);
      const pageId = addObj(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${this.width} ${this.height}] /Resources << /Font << /F1 ${fontRegularId} 0 R /F2 ${fontBoldId} 0 R >> >> /Contents ${contentId} 0 R >>`
      );
      pageIds.push(pageId);
    }

    objects[catalogId - 1] = `<< /Type /Catalog /Pages ${pagesId} 0 R >>`;
    objects[pagesId - 1] = `<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${pageIds.length} >>`;

    const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n%\xE2\xE3\xCF\xD3\n', 'latin1')];
    const offsets: number[] = [0];
    let pos = chunks[0].length;

    objects.forEach((body, idx) => {
      offsets.push(pos);
      const piece = Buffer.from(`${idx + 1} 0 obj\n${body}\nendobj\n`, 'latin1');
      chunks.push(piece);
      pos += piece.length;
    });

    const xrefStart = pos;
    let xref = `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n`;
    for (let i = 1; i <= objects.length; i += 1) {
      xref += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
    }
    xref += `trailer\n<< /Size ${objects.length + 1} /Root ${catalogId} 0 R >>\nstartxref\n${xrefStart}\n%%EOF\n`;
    chunks.push(Buffer.from(xref, 'latin1'));
    return Buffer.concat(chunks);
  }
}

/**
 * Gera PDF A4 Horizontal (842×595) para o Resumo Consolidado de Impostos e Obrigações AT.
 */
export function buildTaxSummaryPdf(payload: TaxSummaryExportPayload): Buffer {
  const pdf = new MiniPdfCanvas(842, 595);
  const margin = 30;
  const usableW = pdf.width - margin * 2;
  const totals = computeSummaryTotals(payload.obligations);
  const regimeLabel = payload.company.tax_regime === 'ispc' ? 'ISPC (Lei 9/2025)' : 'Regime Geral (Lei 10/2025)';
  const generatedLabel = formatMaputoTimestamp(payload.generatedAtIso);

  const drawHeader = (isContinuation = false) => {
    pdf.rect(0, 0, pdf.width, 58, '#0F172A');
    pdf.rect(0, 58, pdf.width, 5, '#0F766E');
    pdf.text(
      isContinuation
        ? 'OST Business360 — Resumo Fiscal e Obrigações AT (continuação)'
        : 'OST Business360 — Resumo Fiscal e Obrigações AT',
      margin,
      14,
      { size: 15, bold: true, color: '#FFFFFF' }
    );
    pdf.text(
      truncateText(
        `${payload.company.legal_name ?? payload.company.name} · NUIT ${payload.company.nuit} · ${regimeLabel} · ${payload.filterLabel}`,
        118
      ),
      margin,
      36,
      { size: 8.5, color: '#CBD5E1' }
    );
    pdf.text(`Gerado: ${generatedLabel}`, pdf.width - margin - 180, 18, {
      size: 8,
      color: '#94A3B8',
      align: 'right',
      boxWidth: 180,
    });
  };

  drawHeader(false);

  // KPI cards
  let y = 78;
  const kpiCards = [
    { label: 'Base tributável', value: formatMzn(totals.totalBase), color: '#0F172A' },
    { label: 'Total a pagar', value: formatMzn(totals.totalPayable), color: '#0F766E' },
    { label: 'Total pago', value: formatMzn(totals.totalPaid), color: '#047857' },
    { label: 'Pendente', value: formatMzn(totals.totalPending), color: '#B45309' },
    { label: 'Crédito fiscal', value: formatMzn(totals.totalCredit), color: '#1D4ED8' },
  ];
  const gap = 8;
  const cardW = (usableW - gap * (kpiCards.length - 1)) / kpiCards.length;
  kpiCards.forEach((card, i) => {
    const cx = margin + i * (cardW + gap);
    pdf.rect(cx, y, cardW, 44, '#F8FAFC', '#CBD5E1');
    pdf.text(card.label.toUpperCase(), cx + 8, y + 8, { size: 6.8, bold: true, color: '#64748B' });
    pdf.text(card.value, cx + 8, y + 22, { size: 10.5, bold: true, color: card.color });
  });

  y += 60;

  // Tabela 1: Obrigações Fiscais
  const oblCols = [
    { label: 'Imposto', x: margin, w: 62, align: 'left' as const },
    { label: 'Período', x: margin + 62, w: 62, align: 'left' as const },
    { label: 'Estado', x: margin + 124, w: 72, align: 'left' as const },
    { label: 'Base (MT)', x: margin + 196, w: 92, align: 'right' as const },
    { label: 'Apurado (MT)', x: margin + 288, w: 92, align: 'right' as const },
    { label: 'Crédito (MT)', x: margin + 380, w: 82, align: 'right' as const },
    { label: 'A Pagar (MT)', x: margin + 462, w: 92, align: 'right' as const },
    { label: 'Prazo', x: margin + 554, w: 66, align: 'left' as const },
    { label: 'Validação', x: margin + 620, w: 68, align: 'left' as const },
    { label: 'Ref. Guia/DUC', x: margin + 688, w: 94, align: 'left' as const },
  ];

  const drawOblTableHeader = () => {
    pdf.rect(margin, y, usableW, 20, '#1E293B');
    for (const col of oblCols) {
      pdf.text(col.label, col.x + 4, y + 6, {
        size: 7.5,
        bold: true,
        color: '#FFFFFF',
        align: col.align,
        boxWidth: col.w - 8,
      });
    }
    y += 20;
  };

  pdf.text(`Obrigações Fiscais e Parafiscais (${payload.obligations.length})`, margin, y, {
    size: 10.5,
    bold: true,
    color: '#0F172A',
  });
  y += 16;
  drawOblTableHeader();

  if (payload.obligations.length === 0) {
    pdf.rect(margin, y, usableW, 24, '#FFFFFF', '#E2E8F0');
    pdf.text('Sem obrigações fiscais preparadas para o filtro seleccionado.', margin + 8, y + 8, {
      size: 8.5,
      color: '#64748B',
    });
    y += 28;
  } else {
    payload.obligations.forEach((o, idx) => {
      if (y > pdf.height - 62) {
        pdf.newPage();
        drawHeader(true);
        y = 78;
        drawOblTableHeader();
      }
      if (idx % 2 === 1) pdf.rect(margin, y, usableW, 18, '#F8FAFC');
      pdf.line(margin, y + 18, margin + usableW, y + 18, '#E2E8F0', 0.4);
      const vals = [
        o.tax_type,
        o.period_key,
        statusLabel(o.status),
        formatMzn(o.tax_base_amount),
        formatMzn(o.computed_amount),
        formatMzn(o.credit_amount),
        formatMzn(o.payable_amount),
        o.due_date ? formatDateMz(o.due_date) : 'Por conf.',
        o.verification_status === 'confirmado' ? 'Confirmado' : 'Por conf.',
        truncateText(o.external_reference ?? '—', 16),
      ];
      oblCols.forEach((col, ci) => {
        pdf.text(vals[ci], col.x + 4, y + 5, {
          size: 7.4,
          bold: ci === 0 || ci === 6,
          color: ci === 8 && o.verification_status !== 'confirmado' ? '#B45309' : '#0F172A',
          align: col.align,
          boxWidth: col.w - 8,
        });
      });
      y += 18;
    });

    // Linha totalizadora
    pdf.rect(margin, y, usableW, 20, '#E2E8F0');
    pdf.text('TOTAL CONSOLIDADO', oblCols[0].x + 4, y + 6, { size: 7.6, bold: true, color: '#0F172A' });
    pdf.text(formatMzn(totals.totalBase), oblCols[3].x + 4, y + 6, { size: 7.6, bold: true, align: 'right', boxWidth: oblCols[3].w - 8 });
    pdf.text(formatMzn(totals.totalComputed), oblCols[4].x + 4, y + 6, { size: 7.6, bold: true, align: 'right', boxWidth: oblCols[4].w - 8 });
    pdf.text(formatMzn(totals.totalCredit), oblCols[5].x + 4, y + 6, { size: 7.6, bold: true, align: 'right', boxWidth: oblCols[5].w - 8 });
    pdf.text(formatMzn(totals.totalPayable), oblCols[6].x + 4, y + 6, { size: 7.6, bold: true, color: '#0F766E', align: 'right', boxWidth: oblCols[6].w - 8 });
    y += 30;
  }

  // Tabela 2: Resumo AT e-Declaração (se existir)
  if (y > pdf.height - 120) {
    pdf.newPage();
    drawHeader(true);
    y = 78;
  }

  let atNet = 0;
  let atVat = 0;
  let atGross = 0;
  let missingNuit = 0;
  for (const doc of payload.atDocuments) {
    const sign = doc.doc_type === 'nota_credito' ? -1 : 1;
    atNet += sign * doc.subtotal;
    atVat += sign * doc.tax_total;
    atGross += sign * doc.grand_total;
    if (!doc.customer_nuit || !/^\d{9}$/.test(doc.customer_nuit)) missingNuit += 1;
  }

  pdf.text(
    `Resumo e-Declaração AT (Aviso n.º 40/AT/DGI/2025) — ${payload.atDocuments.length} documento(s) emitido(s)`,
    margin,
    y,
    { size: 10, bold: true, color: '#0F172A' }
  );
  y += 16;

  pdf.rect(margin, y, usableW, 38, '#F8FAFC', '#CBD5E1');
  pdf.text(`Base tributável líquida: ${formatMzn(round2(atNet))}`, margin + 10, y + 8, { size: 8.5, bold: true });
  pdf.text(`IVA liquidado líquido: ${formatMzn(round2(atVat))}`, margin + 230, y + 8, { size: 8.5, bold: true });
  pdf.text(`Total bruto facturado: ${formatMzn(round2(atGross))}`, margin + 450, y + 8, { size: 8.5, bold: true, color: '#0F766E' });
  pdf.text(
    payload.company.tax_regime === 'ispc'
      ? 'Regime ISPC: isento de comunicação mensal obrigatória à AT.'
      : missingNuit > 0
        ? `Aviso: ${missingNuit} documento(s) com NUIT de cliente em falta ou inválido.`
        : 'Validação de NUITs: todos os clientes facturados têm NUIT de 9 dígitos.',
    margin + 10,
    y + 23,
    { size: 7.8, color: missingNuit > 0 ? '#B45309' : '#475569' }
  );
  y += 50;

  if (y > pdf.height - 62) {
    pdf.newPage();
    drawHeader(true);
    y = 78;
  }
  pdf.text(
    'Nota: Submissão directa via API à AT e ao INSS (SISSMO) é uma actualização futura. Carregue o ficheiro oficial em edeclaracao.at.gov.mz / www3.inss.gov.mz.',
    margin,
    y,
    { size: 7.8, color: '#64748B' }
  );

  return pdf.finalize('OST Business360 · Resumo Fiscal e Obrigações AT (Africa/Maputo)');
}

/**
 * Gera PDF A4 Vertical (595×842) detalhado para uma única obrigação fiscal.
 */
export function buildSingleObligationPdf(
  company: TaxExportCompany,
  obligation: TaxExportObligation,
  items: TaxExportItem[],
  generatedAtIso: string
): Buffer {
  const pdf = new MiniPdfCanvas(595, 842);
  const margin = 30;
  const usableW = pdf.width - margin * 2;
  const generatedLabel = formatMaputoTimestamp(generatedAtIso);

  const drawHeader = (cont = false) => {
    pdf.rect(0, 0, pdf.width, 60, '#0F172A');
    pdf.rect(0, 60, pdf.width, 5, '#0F766E');
    pdf.text(
      cont
        ? `Dossier Fiscal ${obligation.tax_type} (${obligation.period_key}) — cont.`
        : `Dossier Fiscal ${obligation.tax_type} — Período ${obligation.period_key}`,
      margin,
      14,
      { size: 14, bold: true, color: '#FFFFFF' }
    );
    pdf.text(
      truncateText(`${company.legal_name ?? company.name} · NUIT ${company.nuit}`, 80),
      margin,
      36,
      { size: 8.5, color: '#CBD5E1' }
    );
    pdf.text(`Gerado: ${generatedLabel}`, pdf.width - margin - 160, 18, {
      size: 7.5,
      color: '#94A3B8',
      align: 'right',
      boxWidth: 160,
    });
  };

  drawHeader(false);
  let y = 80;

  // Bloco de metadados
  pdf.rect(margin, y, usableW, 66, '#F8FAFC', '#CBD5E1');
  pdf.text(`Imposto: ${taxLabel(obligation.tax_type)}`, margin + 10, y + 8, { size: 8.5, bold: true });
  pdf.text(`Estado: ${statusLabel(obligation.status)}`, margin + 320, y + 8, { size: 8.5, bold: true });
  pdf.text(`Prazo legal: ${obligation.due_date ? formatDateMz(obligation.due_date) : 'Por confirmar'}`, margin + 10, y + 23, { size: 8.2, color: '#334155' });
  pdf.text(`Validação: ${obligation.verification_status === 'confirmado' ? 'Confirmado' : 'Por confirmar'}`, margin + 320, y + 23, { size: 8.2, color: obligation.verification_status === 'confirmado' ? '#047857' : '#B45309' });
  pdf.text(`Ref. guia / DUC: ${obligation.external_reference ?? '—'}`, margin + 10, y + 38, { size: 8.2, color: '#334155' });
  pdf.text(`Submissão: ${obligation.submitted_date ? formatDateMz(obligation.submitted_date) : '—'} · Pago: ${obligation.paid_date ? formatDateMz(obligation.paid_date) : '—'}`, margin + 320, y + 38, { size: 8.2, color: '#334155' });
  pdf.text(`Base: ${formatMzn(obligation.tax_base_amount)} · Crédito: ${formatMzn(obligation.credit_amount)} · A pagar: ${formatMzn(obligation.payable_amount)}`, margin + 10, y + 52, { size: 8.5, bold: true, color: '#0F766E' });
  y += 82;

  // Memória de cálculo
  if (obligation.explanation_json?.steps?.length) {
    pdf.text('Memória de cálculo', margin, y, { size: 10, bold: true });
    y += 14;
    pdf.rect(margin, y, usableW, 18, '#1E293B');
    pdf.text('Passo', margin + 6, y + 5, { size: 7.5, bold: true, color: '#FFFFFF' });
    pdf.text('Detalhe', margin + 185, y + 5, { size: 7.5, bold: true, color: '#FFFFFF' });
    pdf.text('Valor', margin + usableW - 106, y + 5, { size: 7.5, bold: true, color: '#FFFFFF', align: 'right', boxWidth: 100 });
    y += 18;
    for (const step of obligation.explanation_json.steps) {
      if (y > pdf.height - 60) {
        pdf.newPage();
        drawHeader(true);
        y = 80;
      }
      pdf.line(margin, y + 17, margin + usableW, y + 17, '#E2E8F0', 0.4);
      pdf.text(truncateText(step.label, 36), margin + 6, y + 4, { size: 7.6, bold: true });
      pdf.text(truncateText(step.detail, 46), margin + 185, y + 4, { size: 7.5, color: '#475569' });
      pdf.text(truncateText(step.value, 22), margin + usableW - 106, y + 4, { size: 7.6, bold: true, align: 'right', boxWidth: 100 });
      y += 17;
    }
    y += 14;
  }

  // Documentos de origem
  pdf.text(`Documentos de origem rastreados (${items.length})`, margin, y, { size: 10, bold: true });
  y += 14;
  const cols = [
    { label: 'Referência', x: margin, w: 96, align: 'left' as const },
    { label: 'Data', x: margin + 96, w: 62, align: 'left' as const },
    { label: 'Descrição', x: margin + 158, w: 207, align: 'left' as const },
    { label: 'Base (MT)', x: margin + 365, w: 85, align: 'right' as const },
    { label: 'Imposto (MT)', x: margin + 450, w: 85, align: 'right' as const },
  ];
  const drawItemsHeader = () => {
    pdf.rect(margin, y, usableW, 18, '#1E293B');
    cols.forEach((c) => {
      pdf.text(c.label, c.x + 4, y + 5, { size: 7.5, bold: true, color: '#FFFFFF', align: c.align, boxWidth: c.w - 8 });
    });
    y += 18;
  };
  drawItemsHeader();

  if (items.length === 0) {
    pdf.text('Nenhum documento de origem associado.', margin + 6, y + 6, { size: 8, color: '#64748B' });
  } else {
    let sumBase = 0;
    let sumTax = 0;
    items.forEach((it, idx) => {
      sumBase += it.base_amount;
      sumTax += it.tax_amount;
      if (y > pdf.height - 58) {
        pdf.newPage();
        drawHeader(true);
        y = 80;
        drawItemsHeader();
      }
      if (idx % 2 === 1) pdf.rect(margin, y, usableW, 16, '#F8FAFC');
      pdf.line(margin, y + 16, margin + usableW, y + 16, '#E2E8F0', 0.4);
      const vals = [
        truncateText(it.source_ref, 20),
        it.source_date ? formatDateMz(it.source_date) : '—',
        truncateText(it.description, 44),
        formatMzn(it.base_amount),
        formatMzn(it.tax_amount),
      ];
      cols.forEach((c, ci) => {
        pdf.text(vals[ci], c.x + 4, y + 4, { size: 7.2, align: c.align, boxWidth: c.w - 8 });
      });
      y += 16;
    });
    pdf.rect(margin, y, usableW, 18, '#E2E8F0');
    pdf.text('TOTAL', cols[0].x + 4, y + 5, { size: 7.5, bold: true });
    pdf.text(formatMzn(round2(sumBase)), cols[3].x + 4, y + 5, { size: 7.5, bold: true, align: 'right', boxWidth: cols[3].w - 8 });
    pdf.text(formatMzn(round2(sumTax)), cols[4].x + 4, y + 5, { size: 7.5, bold: true, align: 'right', boxWidth: cols[4].w - 8 });
  }

  return pdf.finalize(`OST Business360 · Dossier Fiscal ${obligation.tax_type} (${obligation.period_key})`);
}
