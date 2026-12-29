import assert from 'node:assert/strict';
import test from 'node:test';
import ExcelJS from 'exceljs';
import {
  parseAttendanceImport,
} from '../server/attendanceImport.ts';
import { buildAttendanceImportWorkbook } from '../server/attendanceWorkbook.ts';

test('modelo de assiduidade gera folhas mensais de Dezembro 2026 a Dezembro 2027', async () => {
  const buffer = await buildAttendanceImportWorkbook('Empresa de Teste', [
    { employee_code: 'COL-001', full_name: 'Ana Teste', department_name: 'Operações' },
  ]);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);

  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), [
    'Dezembro 2026',
    'Janeiro 2027',
    'Fevereiro 2027',
    'Março 2027',
    'Abril 2027',
    'Maio 2027',
    'Junho 2027',
    'Julho 2027',
    'Agosto 2027',
    'Setembro 2027',
    'Outubro 2027',
    'Novembro 2027',
    'Dezembro 2027',
    'Empresa',
    'Legenda',
    'Instruções',
  ]);
  const december = workbook.getWorksheet('Dezembro 2026');
  assert.ok(december);
  assert.equal(december.getCell('C10').value, 'COLABORADOR');
  assert.equal(december.getCell('A11').value, 'COL-001');
  assert.equal(december.getCell('C11').value, 'Ana Teste');
  assert.equal(december.getCell('F11').dataValidation.type, 'list');
  assert.equal(december.getCell('AF3').value, 2026);
  assert.equal(december.getCell('AC3').value, 'Dezembro');
  assert.equal(december.getCell('AJ10').value, 31);
});

test('importação do mapa anual lê só o mês seleccionado e converte as siglas', async () => {
  const source = new ExcelJS.Workbook();
  await source.xlsx.load((await buildAttendanceImportWorkbook('Empresa de Teste', [
    { employee_code: 'COL-001', full_name: 'Ana Teste', department_name: 'Operações' },
  ])) as unknown as ArrayBuffer);
  source.getWorksheet('Dezembro 2026')!.getCell('F11').value = 'P';
  source.getWorksheet('Dezembro 2026')!.getCell('G11').value = 'I';
  source.getWorksheet('Dezembro 2026')!.getCell('H11').value = 'TE';
  source.getWorksheet('Dezembro 2026')!.getCell('I11').value = 'DS';
  source.getWorksheet('Janeiro 2027')!.getCell('F11').value = 'FI';
  const buffer = Buffer.from(await source.xlsx.writeBuffer());

  const december = await parseAttendanceImport('mapa-anual.xlsx', buffer, '2026-12');
  assert.deepEqual(december.errors, []);
  assert.deepEqual(december.validRows.map((row) => [row.work_date, row.status]), [
    ['2026-12-01', 'presente'],
    ['2026-12-02', 'incompleto'],
    ['2026-12-03', 'trabalho_externo'],
    ['2026-12-04', 'descanso_semanal'],
  ]);

  const january = await parseAttendanceImport('mapa-anual.xlsx', buffer, '2027-01');
  assert.deepEqual(january.errors, []);
  assert.equal(january.validRows.length, 1);
  assert.equal(january.validRows[0].work_date, '2027-01-01');
  assert.equal(january.validRows[0].status, 'falta_injustificada');
});

test('pré-visualização aceita o modelo, normaliza valores e respeita células CSV entre aspas', async () => {
  const csv = [
    'REGISTO DIÁRIO DE PRESENÇAS',
    'Empresa de Teste',
    '',
    '',
    '',
    'Código do colaborador;Data;Estado;Hora de entrada;Hora de saída;Horas trabalhadas;Observações',
    'COL-001;2026-03-05;Presente;08:00;17:00;8,5;"Reunião, saída tardia"',
  ].join('\r\n');
  const preview = await parseAttendanceImport('presencas.csv', Buffer.from(csv, 'utf8'));

  assert.deepEqual(preview.errors, []);
  assert.deepEqual(preview.validRows, [{
    rowNumber: 7,
    employee_code: 'COL-001',
    work_date: '2026-03-05',
    status: 'presente',
    check_in: '08:00',
    check_out: '17:00',
    worked_hours: 8.5,
    notes: 'Reunião, saída tardia',
  }]);
});

test('pré-visualização valida estados, datas e duplicados no ficheiro', async () => {
  const csv = [
    'Código do colaborador;Data;Estado',
    'COL-001;2026-02-29;Presente',
    'COL-002;2026-03-01;Estado inventado',
    'COL-003;2026-03-02;Falta injustificada',
    'COL-003;2026-03-02;Falta injustificada',
  ].join('\n');
  const preview = await parseAttendanceImport('presencas.csv', Buffer.from(csv, 'utf8'));

  assert.equal(preview.validRows.length, 1);
  assert.equal(preview.validRows[0].status, 'falta_injustificada');
  assert.deepEqual(preview.errors.map((error) => error.rowNumber), [2, 3, 5]);
});

test('pré-visualização lê datas Excel e mantém compatibilidade com ficheiros sem cabeçalhos reconhecidos', async () => {
  const source = new ExcelJS.Workbook();
  const sheet = source.addWorksheet('Ficheiro');
  sheet.addRow(['Cabeçalho do terminal', 'Data', 'Estado', 'Entrada', 'Saída']);
  sheet.addRow(['COL-001', new Date('2026-03-05T00:00:00.000Z'), 'presente', new Date('1899-12-30T08:00:00Z'), new Date('1899-12-30T17:00:00Z')]);
  const buffer = Buffer.from(await source.xlsx.writeBuffer());
  const preview = await parseAttendanceImport('terminal.xlsx', buffer);

  assert.deepEqual(preview.errors, []);
  assert.equal(preview.validRows[0].work_date, '2026-03-05');
  assert.equal(preview.validRows[0].check_in, '08:00');
  assert.equal(preview.validRows[0].check_out, '17:00');
});
