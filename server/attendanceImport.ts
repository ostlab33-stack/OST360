import ExcelJS from 'exceljs';
import { ATTENDANCE_STATUSES, ATTENDANCE_STATUS_LABELS, type AttendanceStatus } from '../shared/hrSchemas.ts';

export interface AttendanceImportRow {
  rowNumber: number;
  employee_code: string;
  employee_name?: string;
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
const STATUS_BY_CODE = new Map<string, AttendanceStatus>([
  ['P', 'presente'],
  ['A', 'atraso'],
  ['FJ', 'falta_justificada'],
  ['FI', 'falta_injustificada'],
  ['I', 'incompleto'],
  ['FE', 'feriado'],
  ['FO', 'folga'],
  ['FR', 'ferias'],
  ['L', 'licenca'],
  ['TE', 'trabalho_externo'],
  ['DS', 'descanso_semanal'],
]);
const PORTUGUESE_MONTHS = [
  'janeiro', 'fevereiro', 'marco', 'abril', 'maio', 'junho',
  'julho', 'agosto', 'setembro', 'outubro', 'novembro', 'dezembro',
];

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
  buffer: Buffer,
  selectedMonth?: string
): Promise<AttendanceImportPreview> {
  let rows: Array<{ rowNumber: number; values: Array<ExcelJS.CellValue | string> }>;
  if (fileName.toLowerCase().endsWith('.csv')) {
    rows = parseCsv(buffer).map((values, index) => ({ rowNumber: index + 1, values }));
  } else if (fileName.toLowerCase().endsWith('.xlsx')) {
    const workbook = new ExcelJS.Workbook();
    await workbook.xlsx.load(buffer as unknown as ArrayBuffer);
    const monthlySheets = workbook.worksheets.filter((worksheet) =>
      normalizeHeader(worksheet.getCell('C10').value) === 'colaborador'
      && normalizeHeader(worksheet.getCell('D10').value) === 'departamento'
      && normalizeHeader(worksheet.getCell('E10').value) === 'turno'
    );
    if (monthlySheets.length) {
      const monthForSheet = (worksheet: ExcelJS.Worksheet): string | null => {
        const title = worksheet.name.match(/^(.+?)\s+(\d{4})$/);
        const monthText = title?.[1] ?? excelCellText(worksheet.getCell('AC3').value);
        const year = title?.[2] ?? excelCellText(worksheet.getCell('AF3').value);
        const monthIndex = PORTUGUESE_MONTHS.indexOf(normalizeHeader(monthText));
        if (monthIndex < 0 || !/^\d{4}$/.test(year)) return null;
        return `${year}-${String(monthIndex + 1).padStart(2, '0')}`;
      };
      const matchingSheets = selectedMonth
        ? monthlySheets.filter((worksheet) => monthForSheet(worksheet) === selectedMonth)
        : monthlySheets;
      if (selectedMonth && matchingSheets.length === 0) {
        return {
          validRows: [],
          errors: [{ rowNumber: 1, message: `O ficheiro não contém a folha de ${selectedMonth}.` }],
        };
      }

      const validRows: AttendanceImportRow[] = [];
      const errors: AttendanceImportError[] = [];
      for (const worksheet of matchingSheets) {
        const periodMonth = monthForSheet(worksheet);
        if (!periodMonth) {
          errors.push({ rowNumber: 1, message: `Não foi possível identificar o mês da folha "${worksheet.name}".` });
          continue;
        }
        const [yearText, monthText] = periodMonth.split('-');
        const daysInMonth = new Date(Number(yearText), Number(monthText), 0).getDate();
        worksheet.eachRow({ includeEmpty: false }, (row, rowNumber) => {
          if (rowNumber < 11) return;
          const employeeCode = excelCellText(row.getCell(1).value as ExcelJS.CellValue);
          const employeeName = excelCellText(row.getCell(3).value as ExcelJS.CellValue);
          if (!employeeCode) return;
          const notes = excelCellText(row.getCell(41).value as ExcelJS.CellValue);
          for (let column = 6; column <= 36; column += 1) {
            const rawStatus = excelCellText(row.getCell(column).value as ExcelJS.CellValue).trim().toUpperCase();
            if (!rawStatus) continue;
            const day = column - 5;
            if (day > daysInMonth) {
              errors.push({ rowNumber, message: `${worksheet.name}, linha ${rowNumber}: o dia ${day} não existe neste mês.` });
              continue;
            }
            const status = STATUS_BY_CODE.get(rawStatus)
              ?? STATUS_BY_LABEL.get(normalizeHeader(rawStatus));
            if (!status) {
              errors.push({ rowNumber, message: `${worksheet.name}, linha ${rowNumber}, dia ${day}: sigla "${rawStatus}" inválida.` });
              continue;
            }
            if (!employeeCode && !employeeName) {
              errors.push({ rowNumber, message: `${worksheet.name}, linha ${rowNumber}: falta o código do colaborador.` });
              continue;
            }
            validRows.push({
              rowNumber,
              employee_code: employeeCode,
              ...(employeeName ? { employee_name: employeeName } : {}),
              work_date: `${periodMonth}-${String(day).padStart(2, '0')}`,
              status,
              ...(notes ? { notes } : {}),
            });
          }
        });
      }
      const seen = new Set<string>();
      const uniqueRows = validRows.filter((row) => {
        const identity = row.employee_code.toUpperCase() || normalizeHeader(row.employee_name);
        const key = `${identity}:${row.work_date}`;
        if (seen.has(key)) {
          errors.push({ rowNumber: row.rowNumber, message: `Colaborador e data repetidos no ficheiro: ${row.employee_code}, ${row.work_date}.` });
          return false;
        }
        seen.add(key);
        return true;
      });
      if (uniqueRows.length === 0 && errors.length === 0) {
        errors.push({ rowNumber: 1, message: 'Nenhuma presença preenchida foi encontrada na folha do mês seleccionado.' });
      }
      return { validRows: uniqueRows, errors };
    }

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
    if (selectedMonth && result.row!.work_date.slice(0, 7) !== selectedMonth) {
      errors.push({ rowNumber: item.rowNumber, message: `A data deve pertencer ao mês seleccionado (${selectedMonth}).` });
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
