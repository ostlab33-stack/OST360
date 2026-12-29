import assert from 'node:assert/strict';
import test from 'node:test';
import ExcelJS from 'exceljs';
import {
  buildAttendanceImportWorkbook,
  parseAttendanceImport,
} from '../server/attendanceImport.ts';

test('modelo de assiduidade inclui instruções, registo e lista da empresa com validações', async () => {
  const buffer = await buildAttendanceImportWorkbook('Empresa de Teste', [
    { employee_code: 'COL-001', full_name: 'Ana Teste', department_name: 'Operações' },
  ]);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buffer as unknown as ArrayBuffer);

  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), [
    'Como preencher',
    'Registo',
    'Colaboradores',
    'Listas',
  ]);
  const register = workbook.getWorksheet('Registo');
  const roster = workbook.getWorksheet('Colaboradores');
  assert.ok(register);
  assert.ok(roster);
  assert.equal(register.getCell('A6').value, 'Código do colaborador');
  assert.equal(register.getCell('C7').dataValidation.type, 'list');
  assert.equal(register.getCell('A7').dataValidation.type, 'list');
  assert.equal(roster.getCell('A2').value, 'COL-001');
  assert.equal(roster.getCell('B2').value, 'Ana Teste');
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
