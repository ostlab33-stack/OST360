import ExcelJS from 'exceljs';
import { ATTENDANCE_STATUSES, ATTENDANCE_STATUS_LABELS, type AttendanceStatus } from '../shared/hrSchemas.ts';

export interface AttendanceRosterEntry {
  employee_code: string;
  full_name: string;
  department_name: string | null;
}

export interface AttendanceImportRow {
  rowNumber: number;
  employee_code: string;
  work_date: string;
  status: AttendanceStatus;
  check_in?: string;
  check_out?: string;
  worked_hours?: number;
  notes?: string;
}

export interface AttendanceImportError {
  rowNumber: number;
  message: string;
}

export interface AttendanceImportPreview {
  validRows: AttendanceImportRow[];
  errors: AttendanceImportError[];
}

const STATUS_BY_LABEL = new Map(
  ATTENDANCE_STATUSES.flatMap((status) => [
    [normalizeHeader(status), status],
    [normalizeHeader(ATTENDANCE_STATUS_LABELS[status]), status],
  ])
);

function normalizeHeader(value: unknown): string {
  return String(value ?? '')
    .replace(/\*/g, '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function excelCellText(value: ExcelJS.CellValue): string {
  if (value === null || value === undefined) return '';
  if (value instanceof Date) return value.toISOString();
  if (typeof value === 'object') {
    if ('text' in value && typeof value.text === 'string') return value.text;
    if ('richText' in value) return value.richText.map((item) => item.text).join('');
    if ('result' in value) return excelCellText(value.result);
  }
  return String(value).trim();
}

function normalizeDate(value: ExcelJS.CellValue | string): string | null {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value.toISOString().slice(0, 10);
  }
  if (typeof value === 'number' && Number.isFinite(value)) {
    const date = new Date(Date.UTC(1899, 11, 30) + Math.floor(value) * 86400000);
    return date.toISOString().slice(0, 10);
  }
  const text = excelCellText(value as ExcelJS.CellValue);
  const iso = text.match(/^(\d{4})-(\d{2})-(\d{2})/);
  const localized = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  const candidate = iso
    ? `${iso[1]}-${iso[2]}-${iso[3]}`
    : localized
      ? `${localized[3]}-${localized[2].padStart(2, '0')}-${localized[1].padStart(2, '0')}`
      : '';
  if (!candidate) return null;
  const parsed = new Date(`${candidate}T00:00:00.000Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === candidate
    ? candidate
    : null;
}

function normalizeTime(value: ExcelJS.CellValue): string | null {
  if (value === null || value === undefined || value === '') return null;
  if (value instanceof Date) {
    return `${String(value.getUTCHours()).padStart(2, '0')}:${String(value.getUTCMinutes()).padStart(2, '0')}`;
  }
  if (typeof value === 'number' && Number.isFinite(value) && value >= 0 && value < 1) {
    const totalMinutes = Math.round(value * 24 * 60) % (24 * 60);
    return `${String(Math.floor(totalMinutes / 60)).padStart(2, '0')}:${String(totalMinutes % 60).padStart(2, '0')}`;
  }
  const match = excelCellText(value).match(/^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/);
  return match ? `${match[1]}:${match[2]}` : null;
}

function parseCsv(buffer: Buffer): string[][] {
  const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
  let commaCount = 0;
  let semicolonCount = 0;
  let inQuotes = false;
  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '"') {
      if (inQuotes && text[index + 1] === '"') index += 1;
      else inQuotes = !inQuotes;
    } else if (!inQuotes && character === ',') commaCount += 1;
    else if (!inQuotes && character === ';') semicolonCount += 1;
  }
  const delimiter = semicolonCount > commaCount ? ';' : ',';
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;

  for (let index = 0; index < text.length; index += 1) {
    const character = text[index];
    if (character === '"') {
      if (quoted && text[index + 1] === '"') {
        field += '"';
        index += 1;
      } else {
        quoted = !quoted;
      }
    } else if (!quoted && character === delimiter) {
      row.push(field.trim());
      field = '';
    } else if (!quoted && (character === '\n' || character === '\r')) {
      if (character === '\r' && text[index + 1] === '\n') index += 1;
      row.push(field.trim());
      rows.push(row);
      row = [];
      field = '';
    } else {
      field += character;
    }
  }

  if (quoted) throw new Error('O ficheiro CSV contém uma célula entre aspas sem fecho.');
  row.push(field.trim());
  if (row.some((cell) => cell !== '')) rows.push(row);
  return rows;
}

function headerColumns(values: unknown[]): Map<string, number> {
  const aliases: Record<string, string[]> = {
    employee_code: ['codigo do colaborador', 'codigo colaborador', 'employee code', 'employee_code', 'codigo'],
    work_date: ['data', 'data de trabalho', 'data da presenca', 'work date', 'work_date', 'date'],
    status: ['estado', 'situacao', 'status'],
    check_in: ['hora de entrada', 'entrada', 'check in', 'check_in'],
    check_out: ['hora de saida', 'saida', 'check out', 'check_out'],
    worked_hours: ['horas trabalhadas', 'horas', 'worked hours', 'worked_hours'],
    notes: ['observacoes', 'observacao', 'notes'],
  };
  const normalized = values.map(normalizeHeader);
  const result = new Map<string, number>();
  for (const [key, names] of Object.entries(aliases)) {
    const index = normalized.findIndex((value) => names.includes(value));
    if (index >= 0) result.set(key, index);
  }
  return result;
}

function normalizeRow(
  rowNumber: number,
  values: Array<ExcelJS.CellValue | string>,
  columns: Map<string, number>,
  legacyColumns = false
): { row?: AttendanceImportRow; error?: string } | null {
  const get = (key: string, fallbackIndex: number) => values[columns.get(key) ?? fallbackIndex];
  if (values.every((value) => excelCellText(value as ExcelJS.CellValue) === '')) return null;

  const employeeCode = excelCellText(get('employee_code', 0) as ExcelJS.CellValue);
  const workDate = normalizeDate(get('work_date', 1) as ExcelJS.CellValue);
  const rawStatus = excelCellText(get('status', 2) as ExcelJS.CellValue);
  const status = rawStatus
    ? STATUS_BY_LABEL.get(normalizeHeader(rawStatus))
    : legacyColumns
      ? 'presente'
      : undefined;

  if (!employeeCode) return { error: 'Código do colaborador obrigatório.' };
  if (!workDate) return { error: 'Data inválida. Use uma data Excel ou o formato AAAA-MM-DD.' };
  if (!status) return { error: `Estado inválido. Use: ${ATTENDANCE_STATUSES.map((item) => ATTENDANCE_STATUS_LABELS[item]).join(', ')}.` };

  const rawCheckIn = get('check_in', 3) as ExcelJS.CellValue;
  const rawCheckOut = get('check_out', 4) as ExcelJS.CellValue;
  const checkIn = normalizeTime(rawCheckIn);
  const checkOut = normalizeTime(rawCheckOut);
  if (rawCheckIn !== null && rawCheckIn !== undefined && rawCheckIn !== '' && !checkIn) {
    return { error: 'Hora de entrada inválida. Use HH:MM.' };
  }
  if (rawCheckOut !== null && rawCheckOut !== undefined && rawCheckOut !== '' && !checkOut) {
    return { error: 'Hora de saída inválida. Use HH:MM.' };
  }

  const rawHours = columns.has('worked_hours') ? get('worked_hours', 5) : undefined;
  const hoursText = excelCellText((rawHours ?? null) as ExcelJS.CellValue);
  const workedHours = hoursText === ''
    ? undefined
    : Number(hoursText.replace(',', '.'));
  if (workedHours !== undefined && (!Number.isFinite(workedHours) || workedHours < 0 || workedHours > 24)) {
    return { error: 'Horas trabalhadas deve ser um número entre 0 e 24.' };
  }

  const notes = columns.has('notes')
    ? excelCellText(get('notes', 6) as ExcelJS.CellValue)
    : '';
  if (notes.length > 300) return { error: 'Observações não podem exceder 300 caracteres.' };

  return {
    row: {
      rowNumber,
      employee_code: employeeCode,
      work_date: workDate,
      status,
      ...(checkIn ? { check_in: checkIn } : {}),
      ...(checkOut ? { check_out: checkOut } : {}),
      ...(workedHours !== undefined ? { worked_hours: workedHours } : {}),
      ...(notes ? { notes } : {}),
    },
  };
}

export async function parseAttendanceImport(
  fileName: string,
  buffer: Buffer
): Promise<AttendanceImportPreview> {
  let rows: Array<{ rowNumber: number; values: Array<ExcelJS.CellValue | string> }>;
  if (fileName.toLowerCase().endsWith('.csv')) {
    rows = parseCsv(buffer).map((values, index) => ({ rowNumber: index + 1, values }));
  } else if (fileName.toLowerCase().endsWith('.xlsx')) {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
    const worksheet = workbook.getWorksheet('Registo') ?? workbook.worksheets[0];
    if (!worksheet) throw new Error('O ficheiro Excel não contém uma folha.');
    rows = [];
    worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
      rows.push({
        rowNumber,
        values: Array.from({ length: row.cellCount }, (_, index) => row.getCell(index + 1).value),
      });
    });
  } else {
    throw new Error('Formato inválido. Envie um ficheiro Excel (.xlsx) ou CSV (.csv).');
  }

  const headerIndex = rows.findIndex(({ values }) => {
    const columns = headerColumns(values);
    return columns.has('employee_code') && columns.has('work_date');
  });
  const legacyColumns = headerIndex < 0;
  const firstDataIndex = headerIndex >= 0 ? headerIndex + 1 : 1;
  const columns = headerIndex >= 0
    ? headerColumns(rows[headerIndex].values)
    : new Map<string, number>();
  const validRows: AttendanceImportRow[] = [];
  const errors: AttendanceImportError[] = [];
  const seen = new Set<string>();

  for (const item of rows.slice(firstDataIndex)) {
    const result = normalizeRow(item.rowNumber, item.values, columns, legacyColumns);
    if (!result) continue;
    if (result.error) {
      errors.push({ rowNumber: item.rowNumber, message: result.error });
      continue;
    }
    const key = `${result.row!.employee_code.toUpperCase()}:${result.row!.work_date}`;
    if (seen.has(key)) {
      errors.push({ rowNumber: item.rowNumber, message: 'Colaborador e data repetidos no mesmo ficheiro.' });
      continue;
    }
    seen.add(key);
    validRows.push(result.row!);
  }

  if (validRows.length === 0 && errors.length === 0) {
    errors.push({ rowNumber: 1, message: 'Nenhuma marcação preenchida foi encontrada no ficheiro.' });
  }
  return { validRows, errors };
}

export async function buildAttendanceImportWorkbook(
  companyName: string,
  employees: AttendanceRosterEntry[]
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'OST Business360';
  workbook.created = new Date();
  workbook.modified = new Date();

  const brand = '0F5C4D';
  const pale = 'E8F3F0';
  const borderColor = 'D5DDD9';
  const ink = '1F2937';
  const muted = '64748B';
  const border: Partial<ExcelJS.Borders> = {
    top: { style: 'thin', color: { argb: borderColor } },
    left: { style: 'thin', color: { argb: borderColor } },
    bottom: { style: 'thin', color: { argb: borderColor } },
    right: { style: 'thin', color: { argb: borderColor } },
  };

  const instructions = workbook.addWorksheet('Como preencher', { views: [{ showGridLines: false }] });
  instructions.columns = [{ width: 31 }, { width: 92 }];
  instructions.mergeCells('A1:B1');
  instructions.getCell('A1').value = 'REGISTO MANUAL DE ASSIDUIDADE';
  instructions.getCell('A1').font = { name: 'Arial', size: 18, bold: true, color: { argb: 'FFFFFF' } };
  instructions.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: brand } };
  instructions.getCell('A1').alignment = { vertical: 'middle' };
  instructions.getRow(1).height = 38;
  instructions.mergeCells('A2:B2');
  instructions.getCell('A2').value = companyName;
  instructions.getCell('A2').font = { name: 'Arial', size: 13, bold: true, color: { argb: ink } };
  instructions.getRow(2).height = 26;
  instructions.mergeCells('A4:B4');
  instructions.getCell('A4').value = 'Registe manualmente as presenças quando a empresa não utiliza relógio de ponto.';
  instructions.getCell('A4').font = { name: 'Arial', size: 11, color: { argb: muted } };
  instructions.getCell('A4').alignment = { wrapText: true };

  const steps = [
    ['1. Uma linha por dia', 'Na aba Registo, use uma linha para cada colaborador e data. Para a mesma pessoa em vários dias, crie várias linhas.'],
    ['2. Identifique a pessoa', 'Escolha o código na lista. A aba Colaboradores contém os códigos e nomes dos colaboradores registados nesta empresa.'],
    ['3. Preencha a marcação', 'Informe a data, o estado, a hora de entrada e saída. Horas trabalhadas é opcional; se deixar vazio, o sistema usa 8 horas para Presente/Atraso e 0 para os outros estados.'],
    ['4. Guarde sem alterar', 'Não renomeie as abas nem altere os títulos das colunas. Guarde como Excel (.xlsx) ou exporte apenas a aba Registo como CSV.'],
    ['5. Importe e reveja', 'No sistema, escolha o ficheiro, reveja a prévia e os erros, depois confirme. Registos já existentes não são substituídos; corrija-os pela opção de registo manual.'],
    ['Estados permitidos', ATTENDANCE_STATUSES.map((status) => ATTENDANCE_STATUS_LABELS[status]).join(' · ')],
  ];
  steps.forEach(([label, detail], index) => {
    const rowNumber = index + 6;
    instructions.getCell(rowNumber, 1).value = label;
    instructions.getCell(rowNumber, 2).value = detail;
    for (let column = 1; column <= 2; column += 1) {
      const cell = instructions.getCell(rowNumber, column);
      cell.font = { name: 'Arial', size: 10, bold: column === 1, color: { argb: ink } };
      cell.alignment = { vertical: 'top', wrapText: true };
      cell.border = border;
    }
    instructions.getRow(rowNumber).height = index === 2 || index === 4 ? 42 : 34;
    instructions.getCell(rowNumber, 1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: pale } };
  });
  instructions.mergeCells('A14:B14');
  instructions.getCell('A14').value = 'O ficheiro inclui códigos e nomes de colaboradores. Guarde-o em local seguro e partilhe apenas com pessoas autorizadas.';
  instructions.getCell('A14').font = { name: 'Arial', size: 10, bold: true, color: { argb: ink } };
  instructions.getCell('A14').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF4D6' } };
  instructions.getCell('A14').alignment = { wrapText: true, vertical: 'middle' };
  instructions.getRow(14).height = 42;

  const register = workbook.addWorksheet('Registo', { views: [{ showGridLines: false }] });
  register.columns = [
    { header: 'Código do colaborador', key: 'employee_code', width: 25 },
    { header: 'Data', key: 'work_date', width: 16 },
    { header: 'Estado', key: 'status', width: 24 },
    { header: 'Hora de entrada', key: 'check_in', width: 18 },
    { header: 'Hora de saída', key: 'check_out', width: 18 },
    { header: 'Horas trabalhadas', key: 'worked_hours', width: 20 },
    { header: 'Observações', key: 'notes', width: 42 },
  ];
  register.mergeCells('A1:G1');
  register.getCell('A1').value = 'REGISTO DIÁRIO DE PRESENÇAS';
  register.getCell('A1').font = { name: 'Arial', size: 17, bold: true, color: { argb: 'FFFFFF' } };
  register.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: brand } };
  register.getCell('A1').alignment = { vertical: 'middle' };
  register.getRow(1).height = 36;
  register.mergeCells('A2:G2');
  register.getCell('A2').value = `${companyName} · Uma linha por colaborador e dia · Preencha as células verdes claras`;
  register.getCell('A2').font = { name: 'Arial', size: 10, color: { argb: muted } };
  register.getRow(2).height = 24;
  register.mergeCells('A4:G4');
  register.getCell('A4').value = 'Não altere os títulos. Se não existir marcação, seleccione o estado adequado e deixe as horas em branco.';
  register.getCell('A4').font = { name: 'Arial', size: 10, italic: true, color: { argb: muted } };
  register.getCell('A4').alignment = { wrapText: true };
  register.getRow(4).height = 28;
  const headerRow = 6;
  register.getRow(headerRow).height = 38;
  const registerHeaders = [
    'Código do colaborador',
    'Data',
    'Estado',
    'Hora de entrada',
    'Hora de saída',
    'Horas trabalhadas',
    'Observações',
  ];
  registerHeaders.forEach((header, index) => {
    const cell = register.getCell(headerRow, index + 1);
    cell.value = header;
    cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: brand } };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = border;
  });

  const firstDataRow = headerRow + 1;
  const lastDataRow = firstDataRow + 499;
  for (let rowNumber = firstDataRow; rowNumber <= lastDataRow; rowNumber += 1) {
    const row = register.getRow(rowNumber);
    row.height = 23;
    for (let column = 1; column <= 7; column += 1) {
      const cell = row.getCell(column);
      cell.font = { name: 'Arial', size: 10, color: { argb: ink } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowNumber % 2 ? 'F4FAF8' : 'FFFFFF' } };
      cell.alignment = { vertical: 'middle' };
      cell.border = border;
    }
    register.getCell(rowNumber, 1).numFmt = '@';
    register.getCell(rowNumber, 2).numFmt = 'dd/mm/yyyy';
    register.getCell(rowNumber, 4).numFmt = 'hh:mm';
    register.getCell(rowNumber, 5).numFmt = 'hh:mm';
    register.getCell(rowNumber, 6).numFmt = '0.00';
    register.getCell(rowNumber, 7).alignment = { vertical: 'middle', wrapText: true };

    register.getCell(rowNumber, 2).dataValidation = {
      type: 'date',
      operator: 'between',
      allowBlank: true,
      formulae: [new Date(2000, 0, 1), new Date(2100, 0, 1)],
      showErrorMessage: true,
      errorTitle: 'Data inválida',
      error: 'Informe uma data válida.',
    };
    register.getCell(rowNumber, 3).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: ['=EstadosAssiduidade'],
      showErrorMessage: true,
      errorTitle: 'Estado inválido',
      error: 'Escolha um estado da lista.',
    };
    register.getCell(rowNumber, 6).dataValidation = {
      type: 'decimal',
      operator: 'between',
      allowBlank: true,
      formulae: [0, 24],
      showErrorMessage: true,
      errorTitle: 'Horas inválidas',
      error: 'Informe um valor entre 0 e 24.',
    };
    if (employees.length > 0) {
      register.getCell(rowNumber, 1).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: ['=CodigosColaborador'],
        showErrorMessage: true,
        errorTitle: 'Código inválido',
        error: 'Escolha um colaborador da aba Colaboradores.',
      };
    }
  }
  register.views = [{ state: 'frozen', ySplit: headerRow, showGridLines: false }];
  register.autoFilter = { from: { row: headerRow, column: 1 }, to: { row: headerRow, column: 7 } };
  register.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 0, paperSize: 9 };
  register.pageSetup.printTitlesRow = `${headerRow}:${headerRow}`;

  const roster = workbook.addWorksheet('Colaboradores', { views: [{ showGridLines: false }] });
  roster.columns = [{ width: 26 }, { width: 42 }, { width: 30 }];
  const rosterHeaders = ['Código do colaborador', 'Nome completo', 'Departamento'];
  rosterHeaders.forEach((value, index) => {
    const cell = roster.getCell(1, index + 1);
    cell.value = value;
    cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: 'FFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: brand } };
    cell.border = border;
  });
  employees.forEach((employee, index) => {
    const row = roster.getRow(index + 2);
    row.getCell(1).value = employee.employee_code;
    row.getCell(2).value = employee.full_name;
    row.getCell(3).value = employee.department_name ?? '';
    row.eachCell((cell) => {
      cell.font = { name: 'Arial', size: 10, color: { argb: ink } };
      cell.border = border;
    });
  });
  roster.views = [{ state: 'frozen', ySplit: 1, showGridLines: false }];
  roster.autoFilter = {
    from: { row: 1, column: 1 },
    to: { row: Math.max(1, employees.length + 1), column: 3 },
  };

  const lists = workbook.addWorksheet('Listas', { state: 'veryHidden' });
  lists.getCell('A1').value = 'Estado';
  ATTENDANCE_STATUSES.forEach((status, index) => {
    lists.getCell(index + 2, 1).value = ATTENDANCE_STATUS_LABELS[status];
  });
  workbook.definedNames.add(`Listas!$A$2:$A$${ATTENDANCE_STATUSES.length + 1}`, 'EstadosAssiduidade');
  if (employees.length > 0) {
    workbook.definedNames.add(`Colaboradores!$A$2:$A$${employees.length + 1}`, 'CodigosColaborador');
  }

  return Buffer.from(await workbook.xlsx.writeBuffer());
}
