import ExcelJS from 'exceljs';
import { ATTENDANCE_STATUSES, ATTENDANCE_STATUS_LABELS } from '../shared/hrSchemas.ts';

export interface AttendanceRosterEntry {
  employee_code: string;
  full_name: string;
  department_name: string | null;
}

const MONTH_NAMES = [
  'Janeiro', 'Fevereiro', 'Março', 'Abril', 'Maio', 'Junho',
  'Julho', 'Agosto', 'Setembro', 'Outubro', 'Novembro', 'Dezembro',
];

const STATUS_CODES: Record<(typeof ATTENDANCE_STATUSES)[number], string> = {
  presente: 'P',
  atraso: 'A',
  falta_justificada: 'FJ',
  falta_injustificada: 'FI',
  incompleto: 'I',
  feriado: 'FE',
  folga: 'FO',
  ferias: 'FR',
  licenca: 'L',
  trabalho_externo: 'TE',
  descanso_semanal: 'DS',
};

const PALETTE = {
  brand: '0F5C4D',
  dark: '173B35',
  light: 'E8F3F0',
  input: 'FFF2CC',
  border: 'D5DDD9',
  ink: '1F2937',
  muted: '64748B',
  white: 'FFFFFF',
  unavailable: 'CBD5E1',
};

export async function buildAttendanceImportWorkbook(
  companyName: string,
  employees: AttendanceRosterEntry[]
): Promise<Buffer> {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'OST Business360';
  workbook.created = new Date();
  workbook.modified = new Date();
  workbook.calcProperties.fullCalcOnLoad = true;

  const border: Partial<ExcelJS.Borders> = {
    top: { style: 'thin', color: { argb: PALETTE.border } },
    left: { style: 'thin', color: { argb: PALETTE.border } },
    bottom: { style: 'thin', color: { argb: PALETTE.border } },
    right: { style: 'thin', color: { argb: PALETTE.border } },
  };
  const monthPeriods = Array.from({ length: 13 }, (_, index) => {
    const date = new Date(Date.UTC(2026, 11 + index, 1));
    return { year: date.getUTCFullYear(), month: date.getUTCMonth() + 1 };
  });

  for (const period of monthPeriods) {
    const monthName = MONTH_NAMES[period.month - 1];
    const sheet = workbook.addWorksheet(`${monthName} ${period.year}`, {
      views: [{ state: 'frozen', xSplit: 5, ySplit: 10, showGridLines: false }],
    });
    sheet.columns = [
      { width: 24, hidden: true },
      { width: 7 },
      { width: 34 },
      { width: 28 },
      { width: 13 },
      ...Array.from({ length: 31 }, () => ({ width: 4.5 })),
      { width: 7 },
      { width: 7 },
      { width: 7 },
      { width: 7 },
      { width: 30 },
    ];

    sheet.mergeCells('B2:M2');
    sheet.mergeCells('B3:M3');
    sheet.mergeCells('B4:M4');
    sheet.mergeCells('N2:AB2');
    sheet.mergeCells('N3:AB3');
    sheet.mergeCells('AC2:AE2');
    sheet.mergeCells('AC3:AE3');
    sheet.mergeCells('AF2:AG2');
    sheet.mergeCells('AF3:AG3');
    sheet.mergeCells('AH2:AJ2');
    sheet.mergeCells('AH3:AJ3');
    sheet.getCell('B2').value = companyName;
    sheet.getCell('B3').value = 'Mapa mensal de assiduidade';
    sheet.getCell('B4').value = 'Preencha as siglas dos dias; deixe em branco quando não houver registo.';
    sheet.getCell('N2').value = 'MAPA DE ASSIDUIDADE MENSAL';
    sheet.getCell('N3').value = 'Registo manual de presenças';
    sheet.getCell('AC2').value = 'MÊS';
    sheet.getCell('AC3').value = monthName;
    sheet.getCell('AF2').value = 'ANO';
    sheet.getCell('AF3').value = period.year;
    sheet.getCell('AH2').value = 'DIAS NO MÊS';
    const daysInMonth = new Date(Date.UTC(period.year, period.month, 0)).getUTCDate();
    sheet.getCell('AH3').value = daysInMonth;

    for (const address of ['B2', 'B3', 'B4', 'N2', 'N3', 'AC2', 'AC3', 'AF2', 'AF3', 'AH2', 'AH3']) {
      const cell = sheet.getCell(address);
      cell.font = {
        name: 'Arial',
        size: address.endsWith('2') ? 9 : 10,
        bold: address.endsWith('2') || address === 'N2',
        color: { argb: address.endsWith('2') ? PALETTE.white : PALETTE.ink },
      };
      cell.alignment = { vertical: 'middle', horizontal: 'center', wrapText: true };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: address.endsWith('2') ? PALETTE.brand : PALETTE.light } };
      cell.border = border;
    }
    sheet.getCell('B2').alignment = { vertical: 'middle', horizontal: 'left' };
    sheet.getRow(2).height = 23;
    sheet.getRow(3).height = 24;
    sheet.getRow(4).height = 22;

    sheet.mergeCells('C6:E7');
    sheet.getCell('C6').value = 'LEGENDA DE SIGLAS\nSelecione uma sigla na lista de cada dia.';
    sheet.getCell('C6').font = { name: 'Arial', size: 9, bold: true, color: { argb: PALETTE.ink } };
    sheet.getCell('C6').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALETTE.light } };
    sheet.getCell('C6').alignment = { wrapText: true, vertical: 'middle', horizontal: 'center' };
    sheet.getCell('C6').border = border;

    const legendStatuses = ATTENDANCE_STATUSES;
    legendStatuses.forEach((status, index) => {
      const row = index < 6 ? 6 : 7;
      const group = index < 6 ? index : index - 6;
      const codeColumn = 6 + group * 5;
      const labelStart = codeColumn + 1;
      sheet.mergeCells(row, labelStart, row, labelStart + 3);
      const code = sheet.getCell(row, codeColumn);
      code.value = STATUS_CODES[status];
      code.font = { name: 'Arial', size: 9, bold: true, color: { argb: PALETTE.white } };
      code.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALETTE.brand } };
      code.alignment = { horizontal: 'center', vertical: 'middle' };
      code.border = border;
      const label = sheet.getCell(row, labelStart);
      label.value = ATTENDANCE_STATUS_LABELS[status];
      label.font = { name: 'Arial', size: 8, color: { argb: PALETTE.ink } };
      label.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALETTE.light } };
      label.alignment = { horizontal: 'left', vertical: 'middle', wrapText: true };
      label.border = border;
    });

    for (let day = 1; day <= 31; day += 1) {
      const column = day + 5;
      const letter = sheet.getColumn(column).letter;
      const actualDay = day <= daysInMonth;
      const weekday = actualDay ? new Date(Date.UTC(period.year, period.month - 1, day)).getUTCDay() : 0;
      const dateFormula = `DATE($AF$3,${period.month},${letter}$10)`;
      sheet.getCell(8, column).value = actualDay
        ? { formula: `WEEKDAY(${dateFormula},2)` }
        : null;
      sheet.getCell(9, column).value = actualDay
        ? { formula: `CHOOSE(${letter}8,"S","T","Q","Q","S","S","D")` }
        : null;
      sheet.getCell(10, column).value = actualDay ? day : null;
      for (const rowNumber of [8, 9, 10]) {
        const cell = sheet.getCell(rowNumber, column);
        cell.font = { name: 'Arial', size: rowNumber === 10 ? 9 : 8, bold: rowNumber === 10, color: { argb: actualDay && (weekday === 0 || weekday === 6) ? '9A3412' : PALETTE.ink } };
        cell.fill = {
          type: 'pattern',
          pattern: 'solid',
          fgColor: { argb: actualDay ? (weekday === 0 || weekday === 6 ? 'FDE8D7' : PALETTE.light) : PALETTE.unavailable },
        };
        cell.alignment = { horizontal: 'center', vertical: 'middle' };
        cell.border = border;
      }
    }

    for (const [column, label] of [[37, 'P'], [38, 'A'], [39, 'FJ'], [40, 'FI'], [41, 'OBSERVAÇÕES']] as const) {
      const cell = sheet.getCell(10, column);
      cell.value = label;
      cell.font = { name: 'Arial', size: 8, bold: true, color: { argb: PALETTE.white } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALETTE.dark } };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      cell.border = border;
    }

    const headerLabels = new Map<number, string>([
      [3, 'COLABORADOR'],
      [4, 'DEPARTAMENTO'],
      [5, 'TURNO'],
    ]);
    for (const [column, label] of headerLabels) {
      const cell = sheet.getCell(10, column);
      cell.value = label;
      cell.font = { name: 'Arial', size: 9, bold: true, color: { argb: PALETTE.white } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALETTE.dark } };
      cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
      cell.border = border;
    }
    sheet.getRow(10).height = 30;

    const firstEmployeeRow = 11;
    employees.forEach((employee, index) => {
      const rowNumber = firstEmployeeRow + index;
      sheet.getCell(rowNumber, 1).value = employee.employee_code;
      sheet.getCell(rowNumber, 2).value = {
        formula: `IFERROR(UPPER(LEFT(C${rowNumber},1))&UPPER(MID(C${rowNumber},FIND(" ",C${rowNumber}&" ")+1,1)),"")`,
      };
      sheet.getCell(rowNumber, 3).value = employee.full_name;
      sheet.getCell(rowNumber, 4).value = employee.department_name ?? '';
      sheet.getCell(rowNumber, 5).value = '';
      for (let column = 2; column <= 41; column += 1) {
        const cell = sheet.getCell(rowNumber, column);
        cell.font = { name: 'Arial', size: column === 3 || column === 4 ? 9 : 8, color: { argb: PALETTE.ink } };
        cell.alignment = { horizontal: column >= 6 && column <= 40 ? 'center' : 'left', vertical: 'middle', wrapText: column === 41 };
        cell.border = border;
        if (column >= 6 && column <= 36) {
          const day = column - 5;
          cell.fill = {
            type: 'pattern',
            pattern: 'solid',
            fgColor: { argb: day <= daysInMonth ? PALETTE.input : PALETTE.unavailable },
          };
          if (day <= daysInMonth) {
            cell.dataValidation = {
              type: 'list',
              allowBlank: true,
              formulae: ['=Legenda!$B$5:$B$15'],
              showErrorMessage: true,
              errorStyle: 'stop',
              errorTitle: 'Sigla inválida',
              error: 'Seleccione uma sigla válida da lista.',
            };
          }
        }
      }
      sheet.getCell(rowNumber, 1).numFmt = '@';
      sheet.getCell(rowNumber, 2).alignment = { horizontal: 'center', vertical: 'middle' };
      for (let column = 37; column <= 40; column += 1) {
        const code = STATUS_CODES[(['presente', 'atraso', 'falta_justificada', 'falta_injustificada'] as const)[column - 37]];
        sheet.getCell(rowNumber, column).value = { formula: `COUNTIF(F${rowNumber}:AJ${rowNumber},"${code}")` };
        sheet.getCell(rowNumber, column).alignment = { horizontal: 'center', vertical: 'middle' };
        sheet.getCell(rowNumber, column).font = { name: 'Arial', size: 8, color: { argb: PALETTE.ink } };
        sheet.getCell(rowNumber, column).border = border;
      }
      sheet.getRow(rowNumber).height = 22;
    });

    const lastEmployeeRow = firstEmployeeRow + employees.length - 1;
    const totalsRow = Math.max(firstEmployeeRow, lastEmployeeRow + 1);
    sheet.getCell(totalsRow, 3).value = 'TOTAL DE REGISTOS';
    sheet.getCell(totalsRow, 3).font = { name: 'Arial', size: 9, bold: true, color: { argb: PALETTE.white } };
    sheet.getCell(totalsRow, 3).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALETTE.dark } };
    for (let column = 6; column <= 40; column += 1) {
      const letter = sheet.getColumn(column).letter;
      const cell = sheet.getCell(totalsRow, column);
      cell.value = employees.length
        ? { formula: `COUNTA(${letter}${firstEmployeeRow}:${letter}${lastEmployeeRow})` }
        : 0;
      cell.font = { name: 'Arial', size: 8, bold: true, color: { argb: PALETTE.white } };
      cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALETTE.dark } };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.border = border;
    }
    sheet.getCell(totalsRow, 3).border = border;
    sheet.getRow(totalsRow).height = 24;

    const signatureRow = totalsRow + 2;
    sheet.mergeCells(signatureRow, 3, signatureRow, 14);
    sheet.mergeCells(signatureRow, 20, signatureRow, 30);
    sheet.getCell(signatureRow, 3).value = 'Elaborado por (Recursos Humanos)    Data: ____/____/______';
    sheet.getCell(signatureRow, 20).value = 'Aprovado pela Direcção    Data: ____/____/______';
    for (const column of [3, 20]) {
      const cell = sheet.getCell(signatureRow, column);
      cell.font = { name: 'Arial', size: 8, italic: true, color: { argb: PALETTE.muted } };
      cell.alignment = { horizontal: 'center', vertical: 'middle' };
      cell.border = border;
    }
    sheet.getRow(signatureRow).height = 28;
    sheet.autoFilter = { from: { row: 10, column: 3 }, to: { row: Math.max(10, lastEmployeeRow), column: 5 } };
    sheet.pageSetup = { orientation: 'landscape', fitToPage: true, fitToWidth: 1, fitToHeight: 1, paperSize: 9 };
    sheet.pageSetup.printTitlesRow = '1:10';
  }

  const companySheet = workbook.addWorksheet('Empresa', { views: [{ showGridLines: false }] });
  companySheet.columns = [{ width: 4 }, { width: 30 }, { width: 48 }, { width: 48 }];
  companySheet.mergeCells('B2:D2');
  companySheet.mergeCells('B3:D3');
  companySheet.getCell('B2').value = 'DADOS DA EMPRESA';
  companySheet.getCell('B3').value = 'Confirme ou complete as células amarelas. O nome da empresa já vem preenchido.';
  for (const address of ['B2', 'B3']) {
    const cell = companySheet.getCell(address);
    cell.font = { name: 'Arial', size: address === 'B2' ? 16 : 10, bold: address === 'B2', color: { argb: address === 'B2' ? PALETTE.white : PALETTE.muted } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: address === 'B2' ? PALETTE.brand : PALETTE.light } };
    cell.alignment = { vertical: 'middle', wrapText: true };
  }
  const companyFields = [
    ['Nome da empresa', companyName, 'Nome legal completo.'],
    ['NUIT', '', '9 dígitos.'],
    ['Morada', '', 'Rua/Avenida, número, bairro e cidade.'],
    ['Telefone', '', 'Contacto geral.'],
    ['Email', '', 'Email geral.'],
    ['Responsável de RH', '', 'Nome do responsável pelo mapa.'],
    ['Horário de trabalho padrão', '', 'Formato HH:MM-HH:MM.'],
  ];
  companyFields.forEach(([label, value, hint], index) => {
    const rowNumber = index + 5;
    companySheet.getCell(rowNumber, 2).value = label;
    companySheet.getCell(rowNumber, 3).value = value;
    companySheet.getCell(rowNumber, 4).value = hint;
    for (let column = 2; column <= 4; column += 1) {
      const cell = companySheet.getCell(rowNumber, column);
      cell.font = { name: 'Arial', size: 10, bold: column === 2, color: { argb: PALETTE.ink } };
      cell.alignment = { vertical: 'middle', wrapText: true };
      cell.border = border;
    }
    companySheet.getCell(rowNumber, 3).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: rowNumber === 5 ? PALETTE.light : PALETTE.input } };
    companySheet.getRow(rowNumber).height = 25;
  });
  companySheet.getRow(2).height = 30;
  companySheet.getRow(3).height = 30;

  const legend = workbook.addWorksheet('Legenda', { views: [{ showGridLines: false }] });
  legend.columns = [{ width: 5 }, { width: 12 }, { width: 28 }, { width: 72 }];
  legend.mergeCells('B2:D2');
  legend.getCell('B2').value = 'LEGENDA DE SIGLAS';
  legend.getCell('B2').font = { name: 'Arial', size: 16, bold: true, color: { argb: PALETTE.white } };
  legend.getCell('B2').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALETTE.brand } };
  legend.getCell('B2').alignment = { vertical: 'middle' };
  legend.getRow(2).height = 30;
  ['Sigla', 'Estado no sistema', 'Quando usar'].forEach((value, index) => {
    const cell = legend.getCell(4, index + 2);
    cell.value = value;
    cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: PALETTE.white } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALETTE.dark } };
    cell.border = border;
  });
  const statusDescriptions: Record<(typeof ATTENDANCE_STATUSES)[number], string> = {
    presente: 'Compareceu e cumpriu o horário.',
    atraso: 'Compareceu depois da hora de entrada.',
    falta_justificada: 'Faltou com justificação aceite.',
    falta_injustificada: 'Faltou sem justificação.',
    incompleto: 'Falta a marcação de entrada ou de saída.',
    feriado: 'Dia de feriado.',
    folga: 'Folga atribuída.',
    ferias: 'Em gozo de férias.',
    licenca: 'Em licença aprovada.',
    trabalho_externo: 'A trabalhar fora das instalações.',
    descanso_semanal: 'Dia de descanso semanal.',
  };
  ATTENDANCE_STATUSES.forEach((status, index) => {
    const rowNumber = index + 5;
    const values = [STATUS_CODES[status], ATTENDANCE_STATUS_LABELS[status], statusDescriptions[status]];
    values.forEach((value, columnIndex) => {
      const cell = legend.getCell(rowNumber, columnIndex + 2);
      cell.value = value;
      cell.font = { name: 'Arial', size: 10, color: { argb: PALETTE.ink } };
      cell.border = border;
      cell.alignment = { vertical: 'middle', wrapText: true };
      if (columnIndex === 0) {
        cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: PALETTE.white } };
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALETTE.brand } };
      }
    });
    legend.getRow(rowNumber).height = 24;
  });
  legend.views = [{ state: 'frozen', ySplit: 4, showGridLines: false }];
  legend.autoFilter = { from: { row: 4, column: 2 }, to: { row: ATTENDANCE_STATUSES.length + 4, column: 4 } };

  const instructions = workbook.addWorksheet('Instruções', { views: [{ showGridLines: false }] });
  instructions.columns = [{ width: 4 }, { width: 28 }, ...Array.from({ length: 12 }, () => ({ width: 14 }))];
  instructions.mergeCells('A1:N1');
  instructions.getCell('A1').value = 'MODELO DE PRESENÇAS MANUAIS — INSTRUÇÕES';
  instructions.getCell('A1').font = { name: 'Arial', size: 16, bold: true, color: { argb: PALETTE.white } };
  instructions.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALETTE.brand } };
  instructions.getCell('A1').alignment = { vertical: 'middle' };
  instructions.getRow(1).height = 32;
  const instructionRows = [
    ['1. Dados da empresa', 'Confirme a folha "Empresa". O nome da empresa já está preenchido.'],
    ['2. Período', 'Use uma folha por mês, de Dezembro 2026 a Dezembro 2027. A folha mensal não deve ser renomeada.'],
    ['3. Preenchimento', 'Na grelha do colaborador, escolha a sigla correspondente a cada dia. Células em branco são ignoradas.'],
    ['4. Colaboradores', 'Não altere a coluna A, que identifica o colaborador, nem os nomes e departamentos.'],
    ['5. Importação', 'Na Assiduidade, selecione o mesmo mês da folha e carregue o ficheiro. A pré-visualização importa apenas esse mês.'],
    ['6. Revisão', 'O sistema valida as siglas, datas, períodos fechados e registos existentes antes de gravar.'],
  ];
  instructionRows.forEach(([label, detail], index) => {
    const rowNumber = index + 3;
    instructions.mergeCells(rowNumber, 3, rowNumber, 14);
    instructions.getCell(rowNumber, 2).value = label;
    instructions.getCell(rowNumber, 3).value = detail;
    for (const column of [2, 3]) {
      const cell = instructions.getCell(rowNumber, column);
      cell.font = { name: 'Arial', size: 10, bold: column === 2, color: { argb: PALETTE.ink } };
      cell.alignment = { vertical: 'middle', wrapText: true };
      cell.border = border;
    }
    instructions.getCell(rowNumber, 2).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: PALETTE.light } };
    instructions.getRow(rowNumber).height = 34;
  });
  instructions.mergeCells('B11:N11');
  instructions.getCell('B11').value = 'As siglas válidas estão disponíveis na folha "Legenda".';
  instructions.getCell('B11').font = { name: 'Arial', size: 10, bold: true, color: { argb: PALETTE.ink } };
  instructions.getCell('B11').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF4D6' } };
  instructions.getCell('B11').alignment = { vertical: 'middle', wrapText: true };
  instructions.getRow(11).height = 30;

  return Buffer.from(await workbook.xlsx.writeBuffer());
}
