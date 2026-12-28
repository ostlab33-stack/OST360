import assert from 'node:assert/strict';
import fs from 'node:fs';
import test from 'node:test';
import ExcelJS from 'exceljs';
import { employeeCreateSchema, normalizeImportedGender } from '../shared/hrSchemas.ts';

test('Modelo de colaboradores — rotas, abas, títulos e 2000 linhas', () => {
  const route = fs.readFileSync('server/routes/hr.ts', 'utf8');
  const frontend = fs.readFileSync('src/components/PeopleView.tsx', 'utf8');

  assert.match(route, /router\.get\('\/hr\/employees\/import-template'/);
  assert.match(route, /router\.post\(\s*'\/hr\/employees\/import-preview'/);
  assert.match(route, /router\.post\('\/hr\/employees\/import-commit'/);
  assert.match(route, /addWorksheet\('Como usar'/);
  assert.match(route, /addWorksheet\('Colaboradores'/);
  assert.match(route, /addWorksheet\('Listas'/);
  assert.match(route, /const dataStartRow = headerRowNumber \+ 1/);
  assert.match(route, /const dataEndRow = dataStartRow \+ 1999/);
  assert.match(route, /item\.name === 'Colaboradores'/);
  assert.match(route, /replace\(\/\\\*\/g, ''\)/);
  assert.match(route, /rowNumber <= headerRowNumber/);
  assert.match(frontend, /Descarregar modelo Excel/);
  assert.match(frontend, /\/api\/hr\/employees\/import-template/);
  assert.match(frontend, /\/api\/hr\/employees\/import-preview/);
  assert.match(frontend, /\/api\/hr\/employees\/import-commit/);
  assert.match(frontend, /Confirmar importação/);
});

test('Importação de cinco colaboradores — dados válidos não geram erros', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Colaboradores');
  const headers = [
    'Código do colaborador*',
    'Nome completo*',
    'Tipo de documento*',
    'Número do documento*',
    'Data de nascimento',
    'Género',
    'Nacionalidade',
    'Estrangeiro',
    'NUIT',
    'Nº INSS',
    'E-mail',
    'Telefone',
    'Morada',
    'Data de admissão*',
    'Departamento',
    'Cargo',
    'Salário base*',
    'Método de pagamento',
    'Banco',
    'Conta bancária',
    'NIB',
    'Nº carteira móvel',
  ];
  headers.forEach((header, index) => {
    sheet.getCell(8, index + 1).value = header;
  });

  const rows = Array.from({ length: 5 }, (_, index) => ({
    employee_code: `COL-${String(index + 1).padStart(3, '0')}`,
    full_name: `Colaborador ${index + 1}`,
    id_doc_type: 'bi',
    id_doc_number: `BI-${index + 1}`,
    hire_date: '2026-01-15',
    base_salary: 45000,
    nationality: 'Moçambicana',
    is_foreign: false,
    technical_level: 'basico',
    dependents_count: 0,
    payment_method: 'transferencia',
  }));

  rows.forEach((row, index) => {
    const values = [
      row.employee_code,
      row.full_name,
      row.id_doc_type,
      row.id_doc_number,
      null,
      null,
      row.nationality,
      'não',
      null,
      null,
      null,
      null,
      null,
      row.hire_date,
      null,
      null,
      row.base_salary,
      row.payment_method,
      null,
      null,
      null,
      null,
    ];
    values.forEach((value, columnIndex) => {
      sheet.getCell(9 + index, columnIndex + 1).value = value;
    });
  });

  const buffer = await workbook.xlsx.writeBuffer();
  const loaded = new ExcelJS.Workbook();
  await loaded.xlsx.load(buffer as unknown as ArrayBuffer);
  const collaborators = loaded.worksheets.find((item) => item.name === 'Colaboradores');
  assert.ok(collaborators);

  let headerRow = 0;
  collaborators.eachRow((row, rowNumber) => {
    if (headerRow) return;
    const headerText = Array.from({ length: headers.length }, (_, index) =>
      String(row.getCell(index + 1).value ?? '')
        .replace(/\*/g, '')
        .trim()
        .toLowerCase()
    );
    if (headerText.includes('código do colaborador') && headerText.includes('nome completo')) {
      headerRow = rowNumber;
    }
  });
  assert.equal(headerRow, 8);

  const parsedRows: Array<Record<string, unknown>> = [];
  collaborators.eachRow((row, rowNumber) => {
    if (rowNumber <= headerRow) return;
    const values = Array.from({ length: headers.length }, (_, index) =>
      row.getCell(index + 1).value
    );
    parsedRows.push({
      employee_code: String(values[0] ?? '').trim(),
      full_name: String(values[1] ?? '').trim(),
      id_doc_type: String(values[2] ?? '').trim(),
      id_doc_number: String(values[3] ?? '').trim(),
      hire_date: String(values[13] ?? '').trim(),
      base_salary: Number(values[16]),
      nationality: String(values[6] ?? '').trim() || 'Moçambicana',
      is_foreign: false,
      technical_level: 'basico',
      dependents_count: 0,
      payment_method: String(values[17] ?? '').trim() || 'transferencia',
    });
  });

  assert.equal(parsedRows.length, 5);
  for (const row of parsedRows) {
    const parsed = employeeCreateSchema.safeParse(row);
    assert.equal(parsed.success, true, parsed.success ? undefined : parsed.error.issues[0]?.message);
  }
});

test('Importação normaliza género escrito por extenso', () => {
  assert.equal(normalizeImportedGender('Masculino'), 'M');
  assert.equal(normalizeImportedGender('Feminino'), 'F');
  assert.equal(normalizeImportedGender('Outro'), 'outro');
  assert.equal(normalizeImportedGender(''), undefined);

  const parsed = employeeCreateSchema.safeParse({
    employee_code: 'COL-GENDER',
    full_name: 'Colaborador Teste',
    id_doc_type: 'bi',
    id_doc_number: 'BI-TESTE',
    hire_date: '2026-01-15',
    base_salary: 45000,
    gender: normalizeImportedGender('Masculino'),
    technical_level: 'basico',
    dependents_count: 0,
  });
  assert.equal(parsed.success, true);
});
