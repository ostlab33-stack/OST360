import fs from 'node:fs';
import path from 'node:path';
import { Router } from 'express';
import multer from 'multer';
import ExcelJS from 'exceljs';
import { z } from 'zod';
import {
  ATTENDANCE_STATUSES,
  attendanceRecordSchema,
  closeAttendanceMonthSchema,
  employeeCreateSchema,
  employeeDocumentSchema,
  employeeUpdateSchema,
  holidaySchema,
  leaveRequestSchema,
  normalizeImportedGender,
  overtimeRequestSchema,
  shiftSchema,
} from '../../shared/hrSchemas.ts';
import {
  calculateForeignQuota,
  calculateLeaveBalance,
  countLeaveBusinessDays,
  sumApprovedVacationBusinessDays,
  checkOvertimeLimits,
  diffDaysFromToday,
} from '../../shared/mozambiqueLaborEngine.ts';
import {
  evaluateSegregationOfDuties,
  requirePermission,
  requireTenant,
  type AuthenticatedRequest,
} from '../auth.ts';
import { writeAuditLog } from '../audit.ts';
import { encryptSensitive } from '../crypto.ts';
import { withTenantTransaction } from '../db.ts';
import { parseAttendanceImport } from '../attendanceImport.ts';
import { buildAttendanceImportWorkbook } from '../attendanceWorkbook.ts';
import { attendancePayrollEntrySchema } from '../../shared/payrollSchemas.ts';
import { calculatePayrollRunInTransaction } from './payroll.ts';

const router = Router();
const uploadSheet = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 5 * 1024 * 1024 },
});

const employeeImportSchema = z.object({
  rows: z.array(employeeCreateSchema).min(1).max(2000),
});

const EMPLOYEE_TEMPLATE_COLUMNS = [
  { key: 'employee_code', label: 'Código do colaborador', required: true, format: 'Texto', example: 'COL-001', error: 'Obrigatório e único por empresa.' },
  { key: 'full_name', label: 'Nome completo', required: true, format: 'Texto', example: 'Nome do colaborador', error: 'Obrigatório, entre 2 e 160 caracteres.' },
  { key: 'id_doc_type', label: 'Tipo de documento', required: true, format: 'Lista', example: 'bi', error: 'Use bi, passaporte ou dire.' },
  { key: 'id_doc_number', label: 'Número do documento', required: true, format: 'Texto', example: '123456789', error: 'Obrigatório, entre 4 e 60 caracteres.' },
  { key: 'birth_date', label: 'Data de nascimento', required: false, format: 'AAAA-MM-DD', example: '1990-05-20', error: 'Use o formato AAAA-MM-DD.' },
  { key: 'gender', label: 'Género', required: false, format: 'Lista', example: 'Masculino', error: 'Use Masculino, Feminino ou Outro.' },
  { key: 'nationality', label: 'Nacionalidade', required: false, format: 'Texto', example: 'Moçambicana', error: 'Máximo 80 caracteres.' },
  { key: 'is_foreign', label: 'Estrangeiro', required: false, format: 'sim/não', example: 'não', error: 'Use sim ou não.' },
  { key: 'nuit', label: 'NUIT', required: false, format: 'Texto, 9 dígitos', example: '123456789', error: 'Deve conter exactamente 9 dígitos.' },
  { key: 'inss_number', label: 'Nº INSS', required: false, format: 'Texto', example: '123456', error: 'Máximo 40 caracteres.' },
  { key: 'email', label: 'E-mail', required: false, format: 'E-mail', example: 'nome@empresa.co.mz', error: 'Informe um e-mail válido.' },
  { key: 'phone', label: 'Telefone', required: false, format: 'Texto', example: '+258840000000', error: 'Formato de telefone inválido.' },
  { key: 'address', label: 'Morada', required: false, format: 'Texto', example: 'Bairro, cidade', error: 'Máximo 250 caracteres.' },
  { key: 'hire_date', label: 'Data de admissão', required: true, format: 'AAAA-MM-DD', example: '2026-01-15', error: 'Obrigatório no formato AAAA-MM-DD.' },
  { key: 'department', label: 'Departamento', required: false, format: 'Lista', example: 'Administrativo', error: 'Use um departamento existente.' },
  { key: 'job_title', label: 'Cargo', required: false, format: 'Lista', example: 'Assistente', error: 'Use um cargo existente.' },
  { key: 'base_salary', label: 'Salário base', required: true, format: 'Número >= 0', example: '45000', error: 'Use um número igual ou superior a zero.' },
  { key: 'payment_method', label: 'Método de pagamento', required: false, format: 'Lista', example: 'transferencia', error: 'Use um método disponível.' },
  { key: 'bank_name', label: 'Banco', required: false, format: 'Texto', example: 'Banco', error: 'Máximo 100 caracteres.' },
  { key: 'bank_account_number', label: 'Conta bancária', required: false, format: 'Texto', example: '0000000000', error: 'Máximo 60 caracteres.' },
  { key: 'bank_nib', label: 'NIB', required: false, format: 'Texto', example: '000000000000000000000', error: 'Máximo 40 caracteres.' },
  { key: 'mobile_money_number', label: 'Nº carteira móvel', required: false, format: 'Texto', example: '+258 84 000 0000', error: 'Obrigatório para métodos móveis.' },
] as const;

function normalizeHeader(value: unknown): string {
  return String(value ?? '')
    .replace(/\*/g, '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function excelHeaderMap(row: ExcelJS.Row): Map<string, number> {
  const map = new Map<string, number>();
  for (const column of EMPLOYEE_TEMPLATE_COLUMNS) {
    for (let cellNumber = 1; cellNumber <= row.cellCount; cellNumber += 1) {
      if (normalizeHeader(row.getCell(cellNumber).value) === normalizeHeader(column.label)) {
        map.set(column.key, cellNumber);
        break;
      }
    }
  }
  return map;
}

function parseCsvRows(buffer: Buffer): string[][] {
  const text = buffer.toString('utf8').replace(/^\uFEFF/, '');
  return text.split(/\r?\n/).filter((line) => line.trim()).map((line) => {
    const values: string[] = [];
    let current = '';
    let quoted = false;
    for (let index = 0; index < line.length; index += 1) {
      const char = line[index];
      if (char === '"') {
        if (quoted && line[index + 1] === '"') {
          current += '"';
          index += 1;
        } else {
          quoted = !quoted;
        }
      } else if ((char === ',' || char === ';') && !quoted) {
        values.push(current.trim());
        current = '';
      } else {
        current += char;
      }
    }
    values.push(current.trim());
    return values;
  });
}

function parseBoolean(value: unknown): boolean {
  const normalized = normalizeHeader(value);
  return normalized === 'sim' || normalized === 's' || normalized === 'true' || normalized === '1';
}

function parseEmployeeRow(
  values: Record<string, unknown>,
  departments: Map<string, string>,
  jobTitles: Map<string, string>
): Record<string, unknown> {
  const departmentName = String(values.department ?? '').trim();
  const jobTitleName = String(values.job_title ?? '').trim();
  const result: Record<string, unknown> = {
    employee_code: String(values.employee_code ?? '').trim(),
    full_name: String(values.full_name ?? '').trim(),
    id_doc_type: normalizeHeader(values.id_doc_type),
    id_doc_number: String(values.id_doc_number ?? '').trim(),
    birth_date: String(values.birth_date ?? '').trim() || undefined,
    gender: normalizeImportedGender(values.gender),
    nationality: String(values.nationality ?? '').trim() || 'Moçambicana',
    is_foreign: parseBoolean(values.is_foreign),
    nuit: String(values.nuit ?? '').trim() || undefined,
    inss_number: String(values.inss_number ?? '').trim() || undefined,
    email: String(values.email ?? '').trim() || undefined,
    phone: String(values.phone ?? '').trim() || undefined,
    address: String(values.address ?? '').trim() || undefined,
    hire_date: String(values.hire_date ?? '').trim(),
    department_id: departmentName ? departments.get(normalizeHeader(departmentName)) : undefined,
    job_title_id: jobTitleName ? jobTitles.get(normalizeHeader(jobTitleName)) : undefined,
    base_salary: String(values.base_salary ?? '').trim()
      ? Number(String(values.base_salary).replace(',', '.'))
      : Number.NaN,
    payment_method: normalizeHeader(values.payment_method) || 'transferencia',
    bank_name: String(values.bank_name ?? '').trim() || undefined,
    bank_account_number: String(values.bank_account_number ?? '').trim() || undefined,
    bank_nib: String(values.bank_nib ?? '').trim() || undefined,
    mobile_money_number: String(values.mobile_money_number ?? '').trim() || undefined,
  };
  if (departmentName && !result.department_id) {
    result.department_id = `__invalid_department__:${departmentName}`;
  }
  if (jobTitleName && !result.job_title_id) {
    result.job_title_id = `__invalid_job_title__:${jobTitleName}`;
  }
  return result;
}

async function createEmployeeRecord(
  client: import('pg').PoolClient,
  tenant: NonNullable<AuthenticatedRequest['tenant']>,
  d: z.infer<typeof employeeCreateSchema>,
  context: { ipPrefix?: string; requestId?: string }
) {
  const idDocEnc = encryptSensitive(d.id_doc_number);
  const idDocLast4 = d.id_doc_number.replace(/\s+/g, '').slice(-4);
  const bankAccEnc = d.bank_account_number ? encryptSensitive(d.bank_account_number) : null;
  const bankNibEnc = d.bank_nib ? encryptSensitive(d.bank_nib) : null;
  const bankNibLast4 = d.bank_nib ? d.bank_nib.replace(/\s+/g, '').slice(-4) : null;
  const bankLast4 = d.bank_account_number ? d.bank_account_number.replace(/\s+/g, '').slice(-4) : null;

  const r = await client.query(
    `INSERT INTO employees (
      company_id, employee_code, full_name, email, phone, birth_date, gender,
      nationality, is_foreign, id_doc_type, id_doc_number_enc, id_doc_last4, id_doc_expiry,
      nuit, inss_number, dependents_count, address,
      department_id, job_title_id, cost_center_id, establishment_id, manager_employee_id, membership_id,
      hire_date, technical_level, base_salary,
      bank_name, bank_account_enc, bank_nib_enc, bank_account_last4, bank_nib_last4,
      work_permit_number, work_permit_expiry,
      marital_status, birthplace, province, district, personal_email,
      alt_phone, professional_category, education_level, payment_method,
      mobile_money_number, photo_file_id
    ) VALUES (
      $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,
      $18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,
      $33,$34,$35,$36,$37,$38,$39,$40,$41,$42,$43,$44
    )
    RETURNING id, employee_code, full_name, is_foreign, hire_date, base_salary, status, id_doc_last4, bank_account_last4`,
    [
      tenant.companyId,
      d.employee_code,
      d.full_name,
      d.email || null,
      d.phone ?? null,
      d.birth_date || null,
      d.gender ?? null,
      d.nationality,
      d.is_foreign,
      d.id_doc_type,
      idDocEnc,
      idDocLast4,
      d.id_doc_expiry || null,
      d.nuit || null,
      d.inss_number ?? null,
      d.dependents.length > 0 ? d.dependents.length : d.dependents_count,
      d.address ?? null,
      d.department_id || null,
      d.job_title_id || null,
      d.cost_center_id || null,
      d.establishment_id || null,
      d.manager_employee_id || null,
      d.membership_id || null,
      d.hire_date,
      d.technical_level,
      d.base_salary,
      d.bank_name ?? null,
      bankAccEnc,
      bankNibEnc,
      bankLast4,
      bankNibLast4,
      d.work_permit_number ?? null,
      d.work_permit_expiry || null,
      d.marital_status ?? null,
      d.birthplace ?? null,
      d.province ?? null,
      d.district ?? null,
      d.personal_email || null,
      d.alt_phone ?? null,
      d.professional_category ?? null,
      d.education_level ?? null,
      d.payment_method,
      d.mobile_money_number ?? null,
      d.photo_file_id || null,
    ]
  );

  const emp = r.rows[0];
  for (const contact of d.emergency_contacts) {
    await client.query(
      `INSERT INTO employee_emergency_contacts (company_id, employee_id, full_name, relationship, phone)
       VALUES ($1,$2,$3,$4,$5)`,
      [tenant.companyId, emp.id, contact.full_name, contact.relationship, contact.phone]
    );
  }
  for (const dependent of d.dependents) {
    await client.query(
      `INSERT INTO employee_dependents (company_id, employee_id, full_name, relationship, birth_date)
       VALUES ($1,$2,$3,$4,$5)`,
      [tenant.companyId, emp.id, dependent.full_name, dependent.relationship, dependent.birth_date || null]
    );
  }
  await client.query(
    `INSERT INTO employee_history (
      company_id, employee_id, effective_date, change_type,
      new_job_title_id, new_department_id, new_salary, new_status,
      reason, recorded_by_membership_id
    )
     VALUES ($1,$2,$3,'admissao',$4,$5,$6,'active','Admissão inicial',$7)`,
    [tenant.companyId, emp.id, d.hire_date, d.job_title_id || null, d.department_id || null, d.base_salary, tenant.membershipId]
  );

  await writeAuditLog(client, {
    companyId: tenant.companyId,
    actorMembershipId: tenant.membershipId,
    actorEmail: tenant.email,
    action: 'employee.create',
    entityType: 'employees',
    entityId: emp.id,
    after: emp,
    ipPrefix: context.ipPrefix,
    requestId: context.requestId,
  });
  return emp;
}

function isUuid(v: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
}

/**
 * Garante escopo por perfil:
 * - colaborador: apenas o proprio registo (membership_id)
 * - supervisor: apenas colaboradores do seu departamento
 * - admin / rh / contabilista (com permissao): toda a empresa
 */
function buildEmployeeScopeSql(tenant: NonNullable<AuthenticatedRequest['tenant']>, startParamIndex = 1): {
  clause: string;
  params: unknown[];
} {
  if (tenant.role === 'colaborador') {
    return { clause: `e.membership_id = $${startParamIndex}`, params: [tenant.membershipId] };
  }
  if (tenant.role === 'supervisor') {
    if (tenant.departmentId) {
      return { clause: `e.department_id = $${startParamIndex}`, params: [tenant.departmentId] };
    }
    return { clause: `e.membership_id = $${startParamIndex}`, params: [tenant.membershipId] };
  }
  return { clause: 'TRUE', params: [] };
}

// =========================================================================
// M2. COLABORADORES, QUOTA ESTRANGEIROS, DOCUMENTOS, CONTRATOS E HISTORICO
// =========================================================================

router.get('/hr/lookups', requireTenant, requirePermission('pessoas', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const [departments, jobTitles, costCenters, establishments, managers, users] = await Promise.all([
      client.query(`SELECT id, name FROM departments ORDER BY name`),
      client.query(`SELECT id, name FROM job_titles ORDER BY name`),
      client.query(`SELECT id, name FROM cost_centers ORDER BY name`),
      client.query(`SELECT id, name FROM establishments ORDER BY name`),
      client.query(`SELECT id, full_name FROM employees WHERE status = 'active' ORDER BY full_name`),
      client.query(`SELECT id, full_name, email FROM company_memberships WHERE status = 'active' ORDER BY full_name`),
    ]);
    return {
      departments: departments.rows,
      jobTitles: jobTitles.rows,
      costCenters: costCenters.rows,
      establishments: establishments.rows,
      managers: managers.rows,
      users: users.rows,
    };
  });
  return res.json(data);
});

router.get('/hr/employees/import-template', requireTenant, requirePermission('pessoas', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const [companyRes, departmentsRes, jobTitlesRes] = await Promise.all([
      client.query(
        `SELECT c.name, c.nuit, c.address, c.phone, c.email,
                f.blob_data, f.mime_type
         FROM companies c
         LEFT JOIN company_files f ON f.id = c.logo_file_id
         WHERE c.id = $1`,
        [t.companyId]
      ),
      client.query(`SELECT name FROM departments ORDER BY name`),
      client.query(`SELECT name FROM job_titles ORDER BY name`),
    ]);
    return {
      company: companyRes.rows[0],
      departments: departmentsRes.rows.map((row) => String(row.name)),
      jobTitles: jobTitlesRes.rows.map((row) => String(row.name)),
    };
  });

  const company = data.company as {
    name: string;
    nuit: string;
    address: string | null;
    phone: string | null;
    email: string | null;
    blob_data: Uint8Array | null;
    mime_type: string | null;
  };
  const generatedAt = new Date();
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'OST Business360';
  workbook.created = generatedAt;
  workbook.modified = generatedAt;
  workbook.calcProperties.fullCalcOnLoad = true;

  const brand = '0F5C4D';
  const brandLight = 'E8F3F0';
  const accent = 'D9A441';
  const required = 'FCE8E6';
  const border = 'D5DDD9';
  const text = '1F2937';
  const muted = '64748B';
  const thinBorder: Partial<ExcelJS.Borders> = {
    top: { style: 'thin', color: { argb: border } },
    left: { style: 'thin', color: { argb: border } },
    bottom: { style: 'thin', color: { argb: border } },
    right: { style: 'thin', color: { argb: border } },
  };

  function setCompanyHeader(sheet: ExcelJS.Worksheet, title: string, columns: number) {
    const lastColumn = String.fromCharCode(64 + columns);
    sheet.mergeCells(`A1:${lastColumn}1`);
    sheet.getCell('A1').value = title;
    sheet.getCell('A1').font = { name: 'Arial', size: 18, bold: true, color: { argb: 'FFFFFF' } };
    sheet.getCell('A1').fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: brand } };
    sheet.getCell('A1').alignment = { horizontal: 'left', vertical: 'middle' };
    sheet.getRow(1).height = 34;

    sheet.mergeCells(`A2:${lastColumn}2`);
    sheet.getCell('A2').value = company.name || 'Não definido';
    sheet.getCell('A2').font = { name: 'Arial', size: 13, bold: true, color: { argb: text } };
    sheet.getCell('A2').alignment = { horizontal: 'left' };

    sheet.mergeCells(`A3:${lastColumn}3`);
    sheet.getCell('A3').value =
      `NUIT: ${company.nuit || 'Não definido'} · Endereço: ${company.address || 'Não definido'}`;
    sheet.getCell('A3').font = { name: 'Arial', size: 10, color: { argb: muted } };

    sheet.mergeCells(`A4:${lastColumn}4`);
    sheet.getCell('A4').value =
      `Telefone: ${company.phone || 'Não definido'} · E-mail: ${company.email || 'Não definido'} · Gerado em: ${generatedAt.toLocaleString('pt-MZ')}`;
    sheet.getCell('A4').font = { name: 'Arial', size: 10, color: { argb: muted } };

    sheet.getRow(2).height = 24;
    sheet.getRow(3).height = 22;
    sheet.getRow(4).height = 22;
  }

  const howTo = workbook.addWorksheet('Como usar', { views: [{ showGridLines: false }] });
  howTo.properties.defaultRowHeight = 20;
  setCompanyHeader(howTo, 'Importação de Colaboradores', 6);
  howTo.columns = [
    { width: 26 },
    { width: 15 },
    { width: 20 },
    { width: 24 },
    { width: 38 },
    { width: 4 },
  ];

  howTo.mergeCells('A6:F6');
  howTo.getCell('A6').value = 'Como usar este ficheiro';
  howTo.getCell('A6').font = { name: 'Arial', size: 14, bold: true, color: { argb: brand } };

  const steps = [
    '1. Preencher: complete a aba Colaboradores, sem alterar os títulos.',
    '2. Guardar: guarde o ficheiro no formato Excel (.xlsx).',
    '3. Carregar: envie o ficheiro no sistema.',
    '4. Rever erros: corrija todas as linhas indicadas.',
    '5. Confirmar: confirme a importação depois da revisão.',
  ];
  steps.forEach((step, index) => {
    const row = 7 + index;
    howTo.mergeCells(`A${row}:F${row}`);
    howTo.getCell(`A${row}`).value = step;
    howTo.getCell(`A${row}`).font = { name: 'Arial', size: 11, color: { argb: text } };
    howTo.getCell(`A${row}`).alignment = { wrapText: true };
  });

  const tableHeaderRow = 13;
  const tableHeaders = ['Coluna', 'Obrigatória', 'Formato', 'Exemplo', 'Erro comum', ''];
  tableHeaders.forEach((value, index) => {
    const cell = howTo.getRow(tableHeaderRow).getCell(index + 1);
    cell.value = value;
    cell.font = { name: 'Arial', bold: true, color: { argb: 'FFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: brand } };
    cell.alignment = { vertical: 'middle', wrapText: true };
    cell.border = thinBorder;
  });
  howTo.getRow(tableHeaderRow).height = 28;

  EMPLOYEE_TEMPLATE_COLUMNS.forEach((column, index) => {
    const rowNumber = tableHeaderRow + 1 + index;
    const values = [column.label, column.required ? 'Sim' : 'Não', column.format, column.example, column.error, ''];
    values.forEach((value, cellIndex) => {
      const cell = howTo.getRow(rowNumber).getCell(cellIndex + 1);
      cell.value = value;
      cell.font = { name: 'Arial', size: 10, color: { argb: text } };
      cell.alignment = { vertical: 'top', wrapText: true };
      cell.border = thinBorder;
      if (column.required && cellIndex === 1) {
        cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: required } };
      }
    });
    howTo.getRow(rowNumber).height = 34;
  });

  const warningRow = tableHeaderRow + EMPLOYEE_TEMPLATE_COLUMNS.length + 3;
  howTo.mergeCells(`A${warningRow}:F${warningRow}`);
  howTo.getCell(`A${warningRow}`).value =
    'Avisos: não altere os títulos das colunas. Departamentos e cargos devem existir no sistema. Códigos já existentes são ignorados. O ficheiro contém dados pessoais e deve ser protegido.';
  howTo.getCell(`A${warningRow}`).font = { name: 'Arial', size: 10, bold: true, color: { argb: text } };
  howTo.getCell(`A${warningRow}`).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FFF4D6' } };
  howTo.getCell(`A${warningRow}`).alignment = { wrapText: true, vertical: 'middle' };
  howTo.getRow(warningRow).height = 48;

  const collaborators = workbook.addWorksheet('Colaboradores', {
    views: [{ showGridLines: false }],
  });
  collaborators.properties.defaultRowHeight = 22;
  setCompanyHeader(collaborators, 'Importação de Colaboradores', 22);
  collaborators.columns = EMPLOYEE_TEMPLATE_COLUMNS.map((column) => ({
    width: column.key === 'full_name' || column.key === 'address'
      ? 26
      : column.key === 'employee_code'
        ? 18
        : 18,
  }));

  const groupRowNumber = 6;
  const headerRowNumber = 7;
  const groups = [
    { label: 'Identificação', from: 1, to: 10 },
    { label: 'Contactos', from: 11, to: 13 },
    { label: 'Função', from: 14, to: 16 },
    { label: 'Pagamento', from: 17, to: 22 },
  ];
  groups.forEach((group) => {
    collaborators.mergeCells(groupRowNumber, group.from, groupRowNumber, group.to);
    const cell = collaborators.getRow(groupRowNumber).getCell(group.from);
    cell.value = group.label;
    cell.font = { name: 'Arial', size: 11, bold: true, color: { argb: 'FFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: brand } };
    cell.alignment = { horizontal: 'center', vertical: 'middle' };
    for (let col = group.from; col <= group.to; col += 1) {
      collaborators.getRow(groupRowNumber).getCell(col).border = thinBorder;
    }
  });
  collaborators.getRow(groupRowNumber).height = 24;

  EMPLOYEE_TEMPLATE_COLUMNS.forEach((column, index) => {
    const cell = collaborators.getRow(headerRowNumber).getCell(index + 1);
    cell.value = `${column.label}${column.required ? '*' : ''}`;
    cell.font = { name: 'Arial', size: 10, bold: true, color: { argb: text } };
    cell.fill = {
      type: 'pattern',
      pattern: 'solid',
      fgColor: { argb: column.required ? required : brandLight },
    };
    cell.alignment = { horizontal: 'center', vertical: 'middle', wrapText: true };
    cell.border = thinBorder;
  });
  collaborators.getRow(headerRowNumber).height = 42;

  const dataStartRow = headerRowNumber + 1;
  const dataEndRow = dataStartRow + 1999;
  for (let rowNumber = dataStartRow; rowNumber <= dataEndRow; rowNumber += 1) {
    const row = collaborators.getRow(rowNumber);
    row.height = 21;
    for (let column = 1; column <= 22; column += 1) {
      const cell = row.getCell(column);
      cell.font = { name: 'Arial', size: 10, color: { argb: text } };
      cell.border = thinBorder;
      cell.alignment = { vertical: 'middle' };
    }
  }

  const textColumns = [1, 2, 4, 9, 10, 11, 12, 13, 19, 20, 21, 22];
  textColumns.forEach((column) => {
    for (let row = dataStartRow; row <= dataEndRow; row += 1) {
      collaborators.getCell(row, column).numFmt = '@';
    }
  });
  [5, 14].forEach((column) => {
    for (let row = dataStartRow; row <= dataEndRow; row += 1) {
      collaborators.getCell(row, column).numFmt = 'yyyy-mm-dd';
    }
  });
  for (let row = dataStartRow; row <= dataEndRow; row += 1) {
    collaborators.getCell(row, 17).numFmt = '#,##0.00';
  }

  const lists = workbook.addWorksheet('Listas', { views: [{ showGridLines: false }] });
  lists.columns = [{ width: 24 }, { width: 24 }, { width: 32 }, { width: 32 }];
  const listHeaders = ['Tipo documento', 'Género', 'Departamentos', 'Cargos'];
  listHeaders.forEach((value, index) => {
    const cell = lists.getRow(1).getCell(index + 1);
    cell.value = value;
    cell.font = { name: 'Arial', bold: true, color: { argb: 'FFFFFF' } };
    cell.fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: brand } };
    cell.border = thinBorder;
  });
  ['bi', 'passaporte', 'dire'].forEach((value, index) => {
    lists.getCell(index + 2, 1).value = value;
  });
  ['Masculino', 'Feminino', 'Outro'].forEach((value, index) => {
    lists.getCell(index + 2, 2).value = value;
  });
  data.departments.forEach((value, index) => {
    lists.getCell(index + 2, 3).value = value;
  });
  data.jobTitles.forEach((value, index) => {
    lists.getCell(index + 2, 4).value = value;
  });
  for (let row = 1; row <= Math.max(data.departments.length, data.jobTitles.length) + 1; row += 1) {
    for (let column = 1; column <= 4; column += 1) {
      const cell = lists.getCell(row, column);
      cell.font = { name: 'Arial', size: 10, color: { argb: text } };
      cell.border = thinBorder;
    }
  }

  workbook.definedNames.add(`Listas!$A$2:$A$4`, 'TipoDocumento');
  workbook.definedNames.add(`Listas!$B$2:$B$4`, 'Generos');
  workbook.definedNames.add(`Listas!$C$2:$C$${Math.max(2, data.departments.length + 1)}`, 'Departamentos');
  workbook.definedNames.add(`Listas!$D$2:$D$${Math.max(2, data.jobTitles.length + 1)}`, 'Cargos');

  const listValidations: Array<{ column: number; name: string }> = [
    { column: 3, name: 'TipoDocumento' },
    { column: 6, name: 'Generos' },
    { column: 15, name: 'Departamentos' },
    { column: 16, name: 'Cargos' },
  ];
  listValidations.forEach(({ column, name }) => {
    for (let row = dataStartRow; row <= dataEndRow; row += 1) {
      collaborators.getCell(row, column).dataValidation = {
        type: 'list',
        allowBlank: true,
        formulae: [`=${name}`],
        showErrorMessage: true,
        errorTitle: 'Valor inválido',
        error: 'Seleccione um valor da lista.',
      };
    }
  });

  for (let row = dataStartRow; row <= dataEndRow; row += 1) {
    collaborators.getCell(row, 5).dataValidation = {
      type: 'date',
      operator: 'between',
      allowBlank: true,
      formulae: [new Date(1900, 0, 1), new Date(2100, 0, 1)],
      showErrorMessage: true,
      errorTitle: 'Data inválida',
      error: 'Use uma data válida.',
    };
    collaborators.getCell(row, 14).dataValidation = {
      type: 'date',
      operator: 'between',
      allowBlank: false,
      formulae: [new Date(1900, 0, 1), new Date(2100, 0, 1)],
      showErrorMessage: true,
      errorTitle: 'Data inválida',
      error: 'Use uma data válida.',
    };
    collaborators.getCell(row, 17).dataValidation = {
      type: 'decimal',
      operator: 'greaterThanOrEqual',
      allowBlank: false,
      formulae: [0],
      showErrorMessage: true,
      errorTitle: 'Salário inválido',
      error: 'Use um número igual ou superior a zero.',
    };
    collaborators.getCell(row, 9).dataValidation = {
      type: 'custom',
      allowBlank: true,
      formulae: [`=OR(LEN(I${row})=0,AND(LEN(I${row})=9,ISNUMBER(--I${row})))`],
      showErrorMessage: true,
      errorTitle: 'NUIT inválido',
      error: 'Use exactamente 9 dígitos.',
    };
  }

  collaborators.views = [{
    state: 'frozen',
    ySplit: headerRowNumber,
    showGridLines: false,
  }];
  collaborators.autoFilter = {
    from: { row: headerRowNumber, column: 1 },
    to: { row: headerRowNumber, column: 22 },
  };
  collaborators.pageSetup = {
    orientation: 'landscape',
    fitToPage: true,
    fitToWidth: 1,
    fitToHeight: 0,
    paperSize: 9,
  };
  collaborators.pageSetup.printTitlesRow = `${headerRowNumber}:${headerRowNumber}`;

  const ostLogo = fs.readFileSync(path.resolve(process.cwd(), 'public', 'ost360-logo.png'));
  const ostLogoId = workbook.addImage({
    buffer: ostLogo as unknown as NonNullable<ExcelJS.Image['buffer']>,
    extension: 'png',
  });
  collaborators.addImage(ostLogoId, 'A1:D3');
  howTo.addImage(ostLogoId, 'E1:F3');

  if (company.blob_data && company.mime_type === 'image/png') {
    const companyLogoId = workbook.addImage({
      buffer: Buffer.from(
        company.blob_data.buffer as ArrayBuffer,
        company.blob_data.byteOffset,
        company.blob_data.byteLength
      ) as unknown as NonNullable<ExcelJS.Image['buffer']>,
      extension: 'png',
    });
    collaborators.addImage(companyLogoId, 'R1:V3');
    howTo.addImage(companyLogoId, 'A1:D3');
  } else if (company.blob_data && company.mime_type === 'image/jpeg') {
    const companyLogoId = workbook.addImage({
      buffer: Buffer.from(
        company.blob_data.buffer as ArrayBuffer,
        company.blob_data.byteOffset,
        company.blob_data.byteLength
      ) as unknown as NonNullable<ExcelJS.Image['buffer']>,
      extension: 'jpeg',
    });
    collaborators.addImage(companyLogoId, 'R1:V3');
    howTo.addImage(companyLogoId, 'A1:D3');
  }

  await lists.protect('', {
    selectLockedCells: true,
    selectUnlockedCells: true,
  });
  const buffer = await workbook.xlsx.writeBuffer();
  const safeName = company.name
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase() || 'empresa';
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader(
    'Content-Disposition',
    `attachment; filename="modelo-colaboradores-${safeName}.xlsx"`
  );
  return res.send(Buffer.from(buffer));
});

router.post(
  '/hr/employees/import-preview',
  requireTenant,
  requirePermission('pessoas', 'can_create'),
  uploadSheet.single('file'),
  async (req: AuthenticatedRequest, res) => {
    const file = req.file;
    if (!file) {
      return res.status(400).json({ error: 'Envie um ficheiro Excel (.xlsx) ou CSV.' });
    }

    const t = req.tenant!;
    try {
      const [departmentsRes, jobTitlesRes, existingRes] = await withTenantTransaction(
        { companyId: t.companyId, membershipId: t.membershipId },
        async (client) => Promise.all([
          client.query(`SELECT id, name FROM departments ORDER BY name`),
          client.query(`SELECT id, name FROM job_titles ORDER BY name`),
          client.query(`SELECT employee_code FROM employees WHERE company_id = $1`, [t.companyId]),
        ])
      );
      const departments = new Map(
        departmentsRes.rows.map((row) => [normalizeHeader(row.name), String(row.id)])
      );
      const jobTitles = new Map(
        jobTitlesRes.rows.map((row) => [normalizeHeader(row.name), String(row.id)])
      );
      const existingCodes = new Set(
        existingRes.rows.map((row) => String(row.employee_code).toUpperCase())
      );

      let rowValues: Array<{ rowNumber: number; values: Record<string, unknown> }> = [];
      if (file.originalname.toLowerCase().endsWith('.csv')) {
        const csvRows = parseCsvRows(file.buffer);
        let headerRowNumber = 0;
        let headerMap = new Map<string, number>();
        for (let index = 0; index < csvRows.length; index += 1) {
          const candidate = new Map<string, number>();
          EMPLOYEE_TEMPLATE_COLUMNS.forEach((column) => {
            csvRows[index].forEach((value, cellIndex) => {
              if (normalizeHeader(value) === normalizeHeader(column.label)) {
                candidate.set(column.key, cellIndex);
              }
            });
          });
          if (candidate.has('employee_code') && candidate.has('full_name')) {
            headerRowNumber = index + 1;
            headerMap = candidate;
            break;
          }
        }
        if (!headerRowNumber) {
          return res.status(400).json({ error: 'Não foi encontrada a linha de títulos na aba Colaboradores.' });
        }
        rowValues = csvRows.slice(headerRowNumber).map((row, index) => {
          const values: Record<string, unknown> = {};
          headerMap.forEach((cellIndex, key) => {
            values[key] = row[cellIndex] ?? '';
          });
          return { rowNumber: headerRowNumber + index + 1, values };
        });
      } else {
        const workbook = new ExcelJS.Workbook();
        await workbook.xlsx.load(file.buffer as unknown as ArrayBuffer);
        const sheet = workbook.worksheets.find((item) => item.name === 'Colaboradores');
        if (!sheet) {
          return res.status(400).json({ error: 'O ficheiro não contém a aba "Colaboradores".' });
        }
        let headerRowNumber = 0;
        let headerMap = new Map<string, number>();
        sheet.eachRow((row, rowNumber) => {
          if (headerRowNumber) return;
          const candidate = excelHeaderMap(row);
          if (candidate.has('employee_code') && candidate.has('full_name')) {
            headerRowNumber = rowNumber;
            headerMap = candidate;
          }
        });
        if (!headerRowNumber) {
          return res.status(400).json({ error: 'Não foi encontrada a linha de títulos na aba Colaboradores.' });
        }
        sheet.eachRow((row, rowNumber) => {
          if (rowNumber <= headerRowNumber) return;
          const values: Record<string, unknown> = {};
          headerMap.forEach((cellNumber, key) => {
            const value = row.getCell(cellNumber).value;
            if (value instanceof Date) {
              values[key] = value.toISOString().slice(0, 10);
            } else if (typeof value === 'object' && value !== null && 'text' in value) {
              values[key] = String((value as { text: unknown }).text);
            } else {
              values[key] = value;
            }
          });
          rowValues.push({ rowNumber, values });
        });
      }

      const validRows: Array<{ rowNumber: number; data: z.infer<typeof employeeCreateSchema> }> = [];
      const errors: Array<{ rowNumber: number; message: string }> = [];
      const ignoredExisting: Array<{ rowNumber: number; employee_code: string }> = [];
      const seenCodes = new Set<string>();

      for (const item of rowValues) {
        const values = item.values;
        const hasContent = Object.values(values).some((value) => String(value ?? '').trim());
        if (!hasContent) continue;

        const parsedRow = parseEmployeeRow(values, departments, jobTitles);
        const parsed = employeeCreateSchema.safeParse(parsedRow);
        if (!parsed.success) {
          errors.push({
            rowNumber: item.rowNumber,
            message: parsed.error.issues[0]?.message ?? 'Dados do colaborador inválidos.',
          });
          continue;
        }

        const code = parsed.data.employee_code.toUpperCase();
        if (seenCodes.has(code)) {
          errors.push({ rowNumber: item.rowNumber, message: `Código duplicado no ficheiro: ${parsed.data.employee_code}` });
          continue;
        }
        seenCodes.add(code);
        if (existingCodes.has(code)) {
          ignoredExisting.push({ rowNumber: item.rowNumber, employee_code: parsed.data.employee_code });
          continue;
        }
        validRows.push({ rowNumber: item.rowNumber, data: parsed.data });
      }

      return res.json({
        validRows,
        errors,
        ignoredExisting,
        totalValid: validRows.length,
        totalErrors: errors.length,
      });
    } catch {
      return res.status(400).json({ error: 'Não foi possível ler o ficheiro. Use um .xlsx ou .csv válido.' });
    }
  }
);

router.post('/hr/employees/import-commit', requireTenant, requirePermission('pessoas', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = employeeImportSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados de importação inválidos.' });
  }
  const t = req.tenant!;

  try {
    const result = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const existingRes = await client.query(
        `SELECT employee_code FROM employees WHERE company_id = $1`,
        [t.companyId]
      );
      const existingCodes = new Set(
        existingRes.rows.map((row) => String(row.employee_code).toUpperCase())
      );
      const seenCodes = new Set<string>();
      let inserted = 0;
      let skippedExisting = 0;

      for (const row of parsed.data.rows) {
        const code = row.employee_code.toUpperCase();
        if (existingCodes.has(code) || seenCodes.has(code)) {
          skippedExisting += 1;
          continue;
        }
        seenCodes.add(code);
        await createEmployeeRecord(client, t, row, {
          ipPrefix: req.ipPrefix,
          requestId: req.requestId,
        });
        inserted += 1;
      }

      return { inserted, skippedExisting };
    });
    return res.json(result);
  } catch (err) {
    const code = (err as { code?: string }).code;
    if (code === '23505') {
      return res.status(409).json({ error: 'Já existe um colaborador com o mesmo código.' });
    }
    return res.status(500).json({ error: 'Não foi possível importar os colaboradores.' });
  }
});

router.get('/hr/employees', requireTenant, requirePermission('pessoas', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const scope = buildEmployeeScopeSql(t, 1);

  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const listRes = await client.query(
      `SELECT e.id, e.company_id, e.employee_code, e.full_name, e.email, e.phone,
              e.birth_date, e.gender, e.nationality, e.is_foreign,
              e.id_doc_type, e.id_doc_last4, e.id_doc_expiry,
              e.nuit, e.inss_number, e.dependents_count, e.address,
              e.department_id, d.name AS department_name,
              e.job_title_id, jt.name AS job_title_name,
              e.cost_center_id, e.establishment_id, e.manager_employee_id,
              e.membership_id, e.hire_date, e.technical_level, e.base_salary,
              e.bank_name, e.bank_account_last4,
              e.bank_nib_last4,
              e.work_permit_number, e.work_permit_expiry,
              e.marital_status, e.birthplace, e.province, e.district,
              e.personal_email, e.alt_phone, e.professional_category,
              e.education_level, e.payment_method, e.mobile_money_number,
              e.photo_file_id,
              current_contract.id AS active_contract_id,
              current_contract.contract_type AS active_contract_type,
              current_contract.start_date AS active_contract_start_date,
              current_contract.end_date AS active_contract_end_date,
              current_contract.contract_file_id AS active_contract_file_id,
              current_contract.document_name AS active_contract_document_name,
              e.status, e.created_at
       FROM employees e
       LEFT JOIN departments d ON d.id = e.department_id
       LEFT JOIN job_titles jt ON jt.id = e.job_title_id
       LEFT JOIN LATERAL (
         SELECT c.id, c.contract_type, c.start_date::text AS start_date,
                c.end_date::text AS end_date, c.contract_file_id,
                f.original_name AS document_name
         FROM employment_contracts c
         LEFT JOIN company_files f
           ON f.id = c.contract_file_id AND f.company_id = c.company_id
         WHERE c.company_id = e.company_id
           AND c.employee_id = e.id
           AND c.status = 'active'
         ORDER BY c.start_date DESC, c.created_at DESC
         LIMIT 1
       ) current_contract ON true
       WHERE ${scope.clause}
       ORDER BY e.full_name ASC`,
      scope.params
    );

    const activeCountRes = await client.query(
      `SELECT
         count(*)::int AS total,
         count(*) FILTER (WHERE is_foreign)::int AS foreign_count
       FROM employees
       WHERE status = 'active'`
    );

    const quota = calculateForeignQuota(
      Number(activeCountRes.rows[0]?.total ?? 0),
      Number(activeCountRes.rows[0]?.foreign_count ?? 0)
    );

    // Alertas de documentos/autorizacoes a expirar em 45 dias
    const expiringDocs = listRes.rows
      .flatMap((emp) => {
        const items: Array<{ employee_id: string; full_name: string; label: string; expiry_date: string; days_left: number }> = [];
        const docDays = diffDaysFromToday(emp.id_doc_expiry);
        if (docDays !== null && docDays <= 45) {
          items.push({
            employee_id: emp.id,
            full_name: emp.full_name,
            label: `${String(emp.id_doc_type).toUpperCase()}`,
            expiry_date: emp.id_doc_expiry,
            days_left: docDays,
          });
        }
        const permitDays = diffDaysFromToday(emp.work_permit_expiry);
        if (permitDays !== null && permitDays <= 45) {
          items.push({
            employee_id: emp.id,
            full_name: emp.full_name,
            label: 'Autorização de trabalho / DIRE',
            expiry_date: emp.work_permit_expiry,
            days_left: permitDays,
          });
        }
        return items;
      });

    return {
      employees: listRes.rows,
      foreignQuota: quota,
      expiringDocs,
    };
  });

  return res.json(data);
});

router.post('/hr/employees', requireTenant, requirePermission('pessoas', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = employeeCreateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados de colaborador inválidos.' });
  }
  if (!parsed.data.department_id) {
    return res.status(400).json({ error: 'Seleccione o departamento do colaborador.' });
  }
  const t = req.tenant!;
  const d = parsed.data;

  try {
    const idDocEnc = encryptSensitive(d.id_doc_number);
    const idDocLast4 = d.id_doc_number.replace(/\s+/g, '').slice(-4);
    const bankAccEnc = d.bank_account_number ? encryptSensitive(d.bank_account_number) : null;
    const bankNibEnc = d.bank_nib ? encryptSensitive(d.bank_nib) : null;
    const bankNibLast4 = d.bank_nib ? d.bank_nib.replace(/\s+/g, '').slice(-4) : null;
    const bankLast4 = d.bank_account_number ? d.bank_account_number.replace(/\s+/g, '').slice(-4) : null;

    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const r = await client.query(
        `INSERT INTO employees (
          company_id, employee_code, full_name, email, phone, birth_date, gender,
          nationality, is_foreign, id_doc_type, id_doc_number_enc, id_doc_last4, id_doc_expiry,
          nuit, inss_number, dependents_count, address,
          department_id, job_title_id, cost_center_id, establishment_id, manager_employee_id, membership_id,
          hire_date, technical_level, base_salary,
          bank_name, bank_account_enc, bank_nib_enc, bank_account_last4, bank_nib_last4,
          work_permit_number, work_permit_expiry,
          marital_status, birthplace, province, district, personal_email,
          alt_phone, professional_category, education_level, payment_method,
          mobile_money_number, photo_file_id
        ) VALUES (
          $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,
          $18,$19,$20,$21,$22,$23,$24,$25,$26,$27,$28,$29,$30,$31,$32,
          $33,$34,$35,$36,$37,$38,$39,$40,$41,$42,$43,$44
        )
        RETURNING id, employee_code, full_name, is_foreign, hire_date, base_salary, status, id_doc_last4, bank_account_last4`,
        [
          t.companyId,
          d.employee_code,
          d.full_name,
          d.email || null,
          d.phone ?? null,
          d.birth_date || null,
          d.gender ?? null,
          d.nationality,
          d.is_foreign,
          d.id_doc_type,
          idDocEnc,
          idDocLast4,
          d.id_doc_expiry || null,
          d.nuit || null,
          d.inss_number ?? null,
          d.dependents.length > 0 ? d.dependents.length : d.dependents_count,
          d.address ?? null,
          d.department_id || null,
          d.job_title_id || null,
          d.cost_center_id || null,
          d.establishment_id || null,
          d.manager_employee_id || null,
          d.membership_id || null,
          d.hire_date,
          d.technical_level,
          d.base_salary,
          d.bank_name ?? null,
          bankAccEnc,
          bankNibEnc,
          bankLast4,
          bankNibLast4,
          d.work_permit_number ?? null,
          d.work_permit_expiry || null,
          d.marital_status ?? null,
          d.birthplace ?? null,
          d.province ?? null,
          d.district ?? null,
          d.personal_email || null,
          d.alt_phone ?? null,
          d.professional_category ?? null,
          d.education_level ?? null,
          d.payment_method,
          d.mobile_money_number ?? null,
          d.photo_file_id || null,
        ]
      );

      const emp = r.rows[0];
      for (const contact of d.emergency_contacts) {
        await client.query(
          `INSERT INTO employee_emergency_contacts (company_id, employee_id, full_name, relationship, phone)
           VALUES ($1,$2,$3,$4,$5)`,
          [t.companyId, emp.id, contact.full_name, contact.relationship, contact.phone]
        );
      }
      for (const dependent of d.dependents) {
        await client.query(
          `INSERT INTO employee_dependents (company_id, employee_id, full_name, relationship, birth_date)
           VALUES ($1,$2,$3,$4,$5)`,
          [t.companyId, emp.id, dependent.full_name, dependent.relationship, dependent.birth_date || null]
        );
      }
      await client.query(
        `INSERT INTO employee_history (
          company_id, employee_id, effective_date, change_type,
          new_job_title_id, new_department_id, new_salary, new_status,
          reason, recorded_by_membership_id
        )
         VALUES ($1,$2,$3,'admissao',$4,$5,$6,'active','Admissão inicial',$7)`,
        [t.companyId, emp.id, d.hire_date, d.job_title_id || null, d.department_id || null, d.base_salary, t.membershipId]
      );

      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'employee.create',
        entityType: 'employees',
        entityId: emp.id,
        after: emp,
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });

      return emp;
    });

    return res.status(201).json(created);
  } catch (err: unknown) {
    const pgErr = err as { code?: string };
    if (pgErr.code === '23505') {
      return res.status(409).json({ error: 'Já existe um colaborador com este código.' });
    }
    return res.status(500).json({ error: 'Não foi possível registar o colaborador. Tente novamente.' });
  }
});

router.patch('/hr/employees/:id', requireTenant, requirePermission('pessoas', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = employeeUpdateSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  }
  const t = req.tenant!;
  const d = parsed.data;
  const updateFields = Object.keys(d).filter((key) => key !== 'change_reason');
  if (updateFields.length === 0) {
    return res.status(400).json({ error: 'Nenhum campo foi enviado para actualizar.' });
  }

  let updated;
  try {
    updated = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const beforeRes = await client.query(`SELECT * FROM employees WHERE id = $1 FOR UPDATE`, [id]);
    const before = beforeRes.rows[0];
    if (!before) return null;
    if (d.manager_employee_id === id) {
      throw new Error('MANAGER_SELF');
    }
    if (d.base_salary !== undefined && Number(d.base_salary) !== Number(before.base_salary)) {
      throw new Error('SALARY_VIA_ATTENDANCE');
    }
    const hireDate = d.hire_date ?? before.hire_date;
    const isForeign = d.is_foreign ?? before.is_foreign;
    if (isForeign && d.work_permit_expiry && d.work_permit_expiry <= hireDate) {
      throw new Error('WORK_PERMIT_DATE');
    }

    const nullableEmptyFields = new Set([
      'email', 'phone', 'birth_date', 'gender', 'id_doc_expiry', 'nuit',
      'inss_number', 'address', 'department_id', 'job_title_id',
      'cost_center_id', 'establishment_id', 'manager_employee_id',
      'membership_id', 'bank_name', 'work_permit_number', 'work_permit_expiry',
      'marital_status', 'birthplace', 'province', 'district',
      'personal_email', 'alt_phone', 'professional_category', 'education_level',
      'mobile_money_number', 'photo_file_id',
    ]);
    const updateMap: Record<string, string> = {
      employee_code: 'employee_code',
      full_name: 'full_name',
      email: 'email',
      phone: 'phone',
      birth_date: 'birth_date',
      gender: 'gender',
      nationality: 'nationality',
      is_foreign: 'is_foreign',
      id_doc_type: 'id_doc_type',
      id_doc_expiry: 'id_doc_expiry',
      nuit: 'nuit',
      inss_number: 'inss_number',
      dependents_count: 'dependents_count',
      address: 'address',
      department_id: 'department_id',
      job_title_id: 'job_title_id',
      cost_center_id: 'cost_center_id',
      establishment_id: 'establishment_id',
      manager_employee_id: 'manager_employee_id',
      membership_id: 'membership_id',
      hire_date: 'hire_date',
      technical_level: 'technical_level',
      base_salary: 'base_salary',
      bank_name: 'bank_name',
      work_permit_number: 'work_permit_number',
      work_permit_expiry: 'work_permit_expiry',
      marital_status: 'marital_status',
      birthplace: 'birthplace',
      province: 'province',
      district: 'district',
      personal_email: 'personal_email',
      alt_phone: 'alt_phone',
      professional_category: 'professional_category',
      education_level: 'education_level',
      payment_method: 'payment_method',
      mobile_money_number: 'mobile_money_number',
      photo_file_id: 'photo_file_id',
      status: 'status',
    };
    const assignments: string[] = [];
    const params: unknown[] = [id];
    for (const [field, column] of Object.entries(updateMap)) {
      if (!Object.prototype.hasOwnProperty.call(d, field)) continue;
      let value = d[field as keyof typeof d];
      if (nullableEmptyFields.has(field) && value === '') value = null;
      params.push(value);
      assignments.push(`${column} = $${params.length}`);
    }

    if (typeof d.id_doc_number === 'string' && d.id_doc_number.trim()) {
      params.push(encryptSensitive(d.id_doc_number));
      assignments.push(`id_doc_number_enc = $${params.length}`);
      params.push(d.id_doc_number.replace(/\s+/g, '').slice(-4));
      assignments.push(`id_doc_last4 = $${params.length}`);
    }
    if (typeof d.bank_account_number === 'string' && d.bank_account_number.trim()) {
      params.push(encryptSensitive(d.bank_account_number));
      assignments.push(`bank_account_enc = $${params.length}`);
      params.push(d.bank_account_number.replace(/\s+/g, '').slice(-4));
      assignments.push(`bank_account_last4 = $${params.length}`);
    }
    if (typeof d.bank_nib === 'string' && d.bank_nib.trim()) {
      params.push(encryptSensitive(d.bank_nib));
      assignments.push(`bank_nib_enc = $${params.length}`);
      params.push(d.bank_nib.replace(/\s+/g, '').slice(-4));
      assignments.push(`bank_nib_last4 = $${params.length}`);
    }

    if (d.emergency_contacts !== undefined) {
      await client.query(`DELETE FROM employee_emergency_contacts WHERE employee_id = $1`, [id]);
      for (const contact of d.emergency_contacts) {
        await client.query(
          `INSERT INTO employee_emergency_contacts (company_id, employee_id, full_name, relationship, phone)
           VALUES ($1,$2,$3,$4,$5)`,
          [t.companyId, id, contact.full_name, contact.relationship, contact.phone]
        );
      }
    }
    if (d.dependents !== undefined) {
      await client.query(`DELETE FROM employee_dependents WHERE employee_id = $1`, [id]);
      for (const dependent of d.dependents) {
        await client.query(
          `INSERT INTO employee_dependents (company_id, employee_id, full_name, relationship, birth_date)
           VALUES ($1,$2,$3,$4,$5)`,
          [t.companyId, id, dependent.full_name, dependent.relationship, dependent.birth_date || null]
        );
      }
    }

    const r = assignments.length > 0
      ? await client.query(
          `UPDATE employees SET ${assignments.join(', ')}
           WHERE id = $1
           RETURNING id, employee_code, full_name, status, base_salary, job_title_id,
                     department_id, dependents_count, id_doc_last4, bank_account_last4`,
          params
        )
      : await client.query(
          `SELECT id, employee_code, full_name, status, base_salary, job_title_id,
                  department_id, dependents_count, id_doc_last4, bank_account_last4
           FROM employees WHERE id = $1`,
          [id]
        );
    const after = r.rows[0];

    if (d.job_title_id !== undefined && d.job_title_id !== before.job_title_id) {
      await client.query(
        `INSERT INTO employee_history (company_id, employee_id, effective_date, change_type, previous_job_title_id, new_job_title_id, reason, recorded_by_membership_id)
         VALUES ($1,$2,CURRENT_DATE,'promocao',$3,$4,$5,$6)`,
        [t.companyId, id, before.job_title_id, d.job_title_id || null, d.change_reason ?? 'Alteração de cargo', t.membershipId]
      );
    }

    if (d.department_id !== undefined && d.department_id !== before.department_id) {
      await client.query(
        `INSERT INTO employee_history (company_id, employee_id, effective_date, change_type,
                                       previous_department_id, new_department_id, reason, recorded_by_membership_id)
         VALUES ($1,$2,CURRENT_DATE,'transferencia',$3,$4,$5,$6)`,
        [t.companyId, id, before.department_id, d.department_id || null, d.change_reason ?? 'Alteração de departamento', t.membershipId]
      );
    }

    if (d.status !== undefined && d.status !== before.status) {
      await client.query(
        `INSERT INTO employee_history (company_id, employee_id, effective_date, change_type,
                                       previous_status, new_status, reason, recorded_by_membership_id)
         VALUES ($1,$2,CURRENT_DATE,'alteracao_estado',$3,$4,$5,$6)`,
        [t.companyId, id, before.status, d.status, d.change_reason ?? `Estado alterado de ${before.status} para ${d.status}`, t.membershipId]
      );
    }

    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: 'employee.update',
      entityType: 'employees',
      entityId: id,
      before: { full_name: before.full_name, base_salary: before.base_salary, status: before.status },
      after,
      reason: d.change_reason ?? null,
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
      });
      return after;
    });
    } catch (err) {
      if (err instanceof Error && err.message === 'MANAGER_SELF') {
        return res.status(400).json({ error: 'A chefia não pode ser o próprio colaborador.', fieldErrors: { manager_employee_id: 'Seleccione outro colaborador.' } });
      }
      if (err instanceof Error && err.message === 'WORK_PERMIT_DATE') {
        return res.status(400).json({ error: 'A validade da autorização deve ser posterior à admissão.', fieldErrors: { work_permit_expiry: 'Data inválida.' } });
      }
      if (err instanceof Error && err.message === 'SALARY_VIA_ATTENDANCE') {
        return res.status(400).json({ error: 'Registe as alterações salariais através da Assiduidade.' });
      }
      throw err;
    }

  if (!updated) return res.status(404).json({ error: 'Colaborador não encontrado.' });
  return res.json(updated);
});

router.get('/hr/employees/:id/history', requireTenant, requirePermission('pessoas', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const t = req.tenant!;
  const scope = buildEmployeeScopeSql(t, 2);

  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const check = await client.query(`SELECT e.id FROM employees e WHERE e.id = $1 AND ${scope.clause}`, [id, ...scope.params]);
    if (!check.rowCount) return null;
    const [employee, hist, docs, emergencyContacts, dependents] = await Promise.all([
      client.query(`SELECT * FROM employees WHERE id = $1`, [id]),
      client.query(`SELECT * FROM employee_history WHERE employee_id = $1 ORDER BY effective_date DESC, created_at DESC`, [id]),
      client.query(`SELECT id, doc_type, doc_last4, issue_date, expiry_date, file_id, notes, created_at FROM employee_documents WHERE employee_id = $1 ORDER BY created_at DESC`, [id]),
      client.query(`SELECT id, full_name, relationship, phone FROM employee_emergency_contacts WHERE employee_id = $1 ORDER BY created_at ASC`, [id]),
      client.query(`SELECT id, full_name, relationship, birth_date FROM employee_dependents WHERE employee_id = $1 ORDER BY created_at ASC`, [id]),
    ]);
    const employeeRow = employee.rows[0];
    if (!employeeRow) return null;
    const {
      id_doc_number_enc: _idDocEnc,
      bank_account_enc: _bankEnc,
      bank_nib_enc: _bankNibEnc,
      ...safeEmployee
    } = employeeRow;
    return {
      employee: safeEmployee,
      history: hist.rows,
      documents: docs.rows,
      emergencyContacts: emergencyContacts.rows,
      dependents: dependents.rows,
    };
  });

  if (!data) return res.status(404).json({ error: 'Colaborador não encontrado ou sem permissão.' });
  return res.json(data);
});

router.post('/hr/employees/:id/documents', requireTenant, requirePermission('pessoas', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = employeeDocumentSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;

  const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const docEnc = d.doc_number ? encryptSensitive(d.doc_number) : null;
    const docLast4 = d.doc_number ? d.doc_number.replace(/\s+/g, '').slice(-4) : null;
    const r = await client.query(
      `INSERT INTO employee_documents (company_id, employee_id, doc_type, doc_number_enc, doc_last4, issue_date, expiry_date, file_id, notes)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
       RETURNING id, doc_type, doc_last4, issue_date, expiry_date, file_id, notes, created_at`,
      [t.companyId, id, d.doc_type, docEnc, docLast4, d.issue_date || null, d.expiry_date || null, d.file_id || null, d.notes ?? null]
    );
    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: 'employee_document.create',
      entityType: 'employee_documents',
      entityId: r.rows[0].id,
      after: r.rows[0],
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });
    return r.rows[0];
  });
  return res.status(201).json(created);
});

// =========================================================================
// M3. ASSIDUIDADE, TURNOS, HORAS EXTRA E FECHO MENSAL
// =========================================================================

router.get('/hr/shifts', requireTenant, requirePermission('pessoas', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const rows = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    return (await client.query(`SELECT * FROM work_shifts ORDER BY name ASC`)).rows;
  });
  return res.json(rows);
});

router.post('/hr/shifts', requireTenant, requirePermission('pessoas', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = shiftSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const r = await client.query(
        `INSERT INTO work_shifts (company_id, code, name, start_time, end_time, break_minutes, is_night_shift, daily_hours)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
        [t.companyId, d.code, d.name, d.start_time, d.end_time, d.break_minutes, d.is_night_shift, d.daily_hours]
      );
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'shift.create',
        entityType: 'work_shifts',
        entityId: r.rows[0].id,
        after: r.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return r.rows[0];
    });
    return res.status(201).json(created);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') return res.status(409).json({ error: 'Código de turno já existe.' });
    return res.status(500).json({ error: 'Erro ao criar turno.' });
  }
});

router.get('/hr/attendance', requireTenant, requirePermission('pessoas', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const month = typeof req.query.month === 'string' && /^\d{4}-\d{2}$/.test(req.query.month)
    ? req.query.month
    : new Date().toISOString().slice(0, 7);
  const scope = buildEmployeeScopeSql(t, 2);

  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const [records, closure, overtime, payrollEntries, payrollItems] = await Promise.all([
      client.query(
        `SELECT a.*, e.full_name AS employee_name, e.employee_code
         FROM attendance_records a
         JOIN employees e ON e.id = a.employee_id
         WHERE to_char(a.work_date, 'YYYY-MM') = $1 AND ${scope.clause}
         ORDER BY a.work_date DESC, e.full_name ASC`,
        [month, ...scope.params]
      ),
      client.query(`SELECT * FROM attendance_closures WHERE period_month = $1`, [month]),
      client.query(
        `SELECT o.*, e.full_name AS employee_name, e.employee_code
         FROM overtime_requests o
         JOIN employees e ON e.id = o.employee_id
         WHERE to_char(o.work_date, 'YYYY-MM') = $1 AND ${scope.clause}
         ORDER BY o.work_date DESC`,
        [month, ...scope.params]
      ),
      client.query(
        `SELECT a.id, a.employee_id, e.full_name AS employee_name, e.employee_code,
                a.work_date::text AS work_date, a.entry_type, a.payroll_item_id,
                i.name AS item_name, i.kind, a.amount, a.notes
         FROM attendance_payroll_entries a
         JOIN employees e ON e.id = a.employee_id
         LEFT JOIN payroll_items i ON i.id = a.payroll_item_id
         WHERE to_char(a.work_date, 'YYYY-MM') = $1 AND ${scope.clause}
         ORDER BY a.work_date DESC, e.full_name ASC, a.created_at DESC`,
        [month, ...scope.params]
      ),
      client.query(
        `SELECT id, name, kind
         FROM payroll_items
         WHERE is_active = true
         ORDER BY kind ASC, name ASC`
      ),
    ]);
    return {
      month,
      closed: closure.rowCount ? closure.rows[0] : null,
      records: records.rows,
      overtimeRequests: overtime.rows,
      payrollEntries: payrollEntries.rows,
      payrollItems: payrollItems.rows,
      zktecoStatus: 'Não integrado',
    };
  });
  return res.json(data);
});

router.post('/hr/attendance/payroll-entries', requireTenant, requirePermission('pessoas', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = attendancePayrollEntrySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Lançamento salarial inválido.' });
  const t = req.tenant!;
  const entry = parsed.data;
  const employeeScope = buildEmployeeScopeSql(t, 2);

  try {
    const saved = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))`, [t.companyId, entry.work_date.slice(0, 7)]);
      const employeeResult = await client.query(
        `SELECT e.id, e.hire_date::text AS hire_date, e.base_salary
         FROM employees e
         WHERE e.id = $1 AND ${employeeScope.clause}
         FOR UPDATE`,
        [entry.employee_id, ...employeeScope.params]
      );
      const employee = employeeResult.rows[0] as { id: string; hire_date: string; base_salary: string } | undefined;
      if (!employee) throw new Error('Colaborador não encontrado ou sem acesso.');
      if (entry.work_date < employee.hire_date.slice(0, 10)) {
        throw new Error('A data do lançamento não pode ser anterior à admissão.');
      }

      const closed = await client.query(
        `SELECT 1 FROM attendance_closures
         WHERE company_id = $1 AND period_month = $2`,
        [t.companyId, entry.work_date.slice(0, 7)]
      );
      if (closed.rowCount) throw new Error('O período de assiduidade está fechado.');

      let item: { name: string; kind: 'earning' | 'deduction' } | undefined;
      let previousSalary: number | null = null;
      if (entry.entry_type === 'rubric') {
        const itemResult = await client.query(
          `SELECT name, kind FROM payroll_items
           WHERE id = $1 AND is_active = true`,
          [entry.payroll_item_id]
        );
        item = itemResult.rows[0];
        if (!item) throw new Error('A rubrica não existe ou está inactiva.');
      } else {
        const latest = await client.query(
          `SELECT effective_date::text AS effective_date, new_salary
           FROM employee_history
           WHERE employee_id = $1 AND change_type = 'ajuste_salarial'
             AND new_salary IS NOT NULL
           ORDER BY effective_date DESC, created_at DESC
           LIMIT 1`,
          [entry.employee_id]
        );
        if (latest.rowCount && entry.work_date <= String(latest.rows[0].effective_date).slice(0, 10)) {
          throw new Error('Registe a nova alteração salarial depois da última data efectiva.');
        }
        previousSalary = Number(latest.rows[0]?.new_salary ?? employee.base_salary);
        if (previousSalary === entry.amount) {
          throw new Error('O novo salário base é igual ao salário vigente.');
        }
      }

      let salaryHistoryId: string | null = null;
      if (entry.entry_type === 'base_salary') {
        const history = await client.query(
          `INSERT INTO employee_history (
             company_id, employee_id, effective_date, change_type,
             previous_salary, new_salary, reason, recorded_by_membership_id
           ) VALUES ($1,$2,$3,'ajuste_salarial',$4,$5,$6,$7)
           RETURNING id`,
          [t.companyId, entry.employee_id, entry.work_date, previousSalary, entry.amount, entry.notes, t.membershipId]
        );
        salaryHistoryId = history.rows[0].id;
      }

      const created = await client.query(
        `INSERT INTO attendance_payroll_entries (
           company_id, employee_id, work_date, entry_type, payroll_item_id,
           salary_history_id, amount, notes, recorded_by_membership_id
         ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9)
         RETURNING id, employee_id, work_date::text AS work_date, entry_type,
                   payroll_item_id, salary_history_id, amount, notes`,
        [
          t.companyId,
          entry.employee_id,
          entry.work_date,
          entry.entry_type,
          entry.payroll_item_id ?? null,
          salaryHistoryId,
          entry.amount,
          entry.notes,
          t.membershipId,
        ]
      );
      const row = created.rows[0];

      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: entry.entry_type === 'base_salary' ? 'attendance.salary_change' : 'attendance.payroll_entry',
        entityType: 'attendance_payroll_entries',
        entityId: row.id,
        after: { ...row, item_name: item?.name ?? null, kind: item?.kind ?? null },
        reason: entry.notes,
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return { ...row, item_name: item?.name ?? null, kind: item?.kind ?? null };
    });
    return res.status(201).json(saved);
  } catch (err) {
    const databaseError = err as { code?: string };
    if (databaseError.code === '23505') {
      return res.status(409).json({ error: 'Já existe uma alteração salarial para este colaborador e data efectiva.' });
    }
    if (databaseError.code) {
      return res.status(500).json({ error: 'Erro ao registar lançamento salarial.' });
    }
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao registar lançamento salarial.' });
  }
});

router.delete('/hr/attendance/payroll-entries/:id', requireTenant, requirePermission('pessoas', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id)) {
    return res.status(400).json({ error: 'Identificador inválido.' });
  }
  const t = req.tenant!;

  try {
    await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const current = await client.query(
        `SELECT id, company_id, employee_id, work_date::text AS work_date,
                entry_type, salary_history_id
         FROM attendance_payroll_entries WHERE id = $1 FOR UPDATE`,
        [id]
      );
      const entry = current.rows[0] as {
        id: string;
        company_id: string;
        employee_id: string;
        work_date: string;
        entry_type: 'base_salary' | 'rubric';
        salary_history_id: string | null;
      } | undefined;
      if (!entry) throw new Error('Lançamento salarial não encontrado.');
      const workDate = String(entry.work_date).slice(0, 10);
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))`, [t.companyId, workDate.slice(0, 7)]);
      if (entry.entry_type === 'base_salary') {
        const laterSalary = await client.query(
          `SELECT 1 FROM attendance_payroll_entries
           WHERE employee_id = $1 AND entry_type = 'base_salary' AND work_date > $2
           LIMIT 1`,
          [entry.employee_id, workDate]
        );
        if (laterSalary.rowCount) throw new Error('Remova primeiro a alteração salarial mais recente.');
      }
      const deleted = await client.query(
        `DELETE FROM attendance_payroll_entries WHERE id = $1 RETURNING *`,
        [id]
      );
      if (entry.salary_history_id) {
        await client.query(`DELETE FROM employee_history WHERE id = $1`, [entry.salary_history_id]);
      }
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: entry.entry_type === 'base_salary' ? 'attendance.salary_change.delete' : 'attendance.payroll_entry.delete',
        entityType: 'attendance_payroll_entries',
        entityId: id,
        before: deleted.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
    });
    return res.json({ ok: true });
  } catch (err) {
    if ((err as { code?: string }).code) {
      return res.status(500).json({ error: 'Erro ao remover lançamento.' });
    }
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao remover lançamento.' });
  }
});

router.post('/hr/attendance', requireTenant, requirePermission('pessoas', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = attendanceRecordSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;

  try {
    const saved = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const existingRes = await client.query(
        `SELECT * FROM attendance_records WHERE employee_id = $1 AND work_date = $2`,
        [d.employee_id, d.work_date]
      );
      if (existingRes.rowCount && !d.correction_reason?.trim()) {
        throw new Error('Para corrigir um registo existente é obrigatório indicar a justificação.');
      }

      const r = await client.query(
        `INSERT INTO attendance_records (
          company_id, employee_id, work_date, shift_id, check_in, check_out, status,
          late_minutes, worked_hours, night_hours, source, notes, correction_reason, recorded_by_membership_id
        ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,'manual',$11,$12,$13)
        ON CONFLICT (company_id, employee_id, work_date) DO UPDATE SET
          shift_id = EXCLUDED.shift_id,
          check_in = EXCLUDED.check_in,
          check_out = EXCLUDED.check_out,
          status = EXCLUDED.status,
          late_minutes = EXCLUDED.late_minutes,
          worked_hours = EXCLUDED.worked_hours,
          night_hours = EXCLUDED.night_hours,
          notes = EXCLUDED.notes,
          correction_reason = EXCLUDED.correction_reason,
          updated_at = now()
        RETURNING *`,
        [
          t.companyId,
          d.employee_id,
          d.work_date,
          d.shift_id || null,
          d.check_in || null,
          d.check_out || null,
          d.status,
          d.late_minutes,
          d.worked_hours,
          d.night_hours,
          d.notes ?? null,
          d.correction_reason ?? null,
          t.membershipId,
        ]
      );

      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: existingRes.rowCount ? 'attendance.correction' : 'attendance.create',
        entityType: 'attendance_records',
        entityId: r.rows[0].id,
        before: existingRes.rows[0] ?? null,
        after: r.rows[0],
        reason: d.correction_reason ?? null,
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return r.rows[0];
    });
    return res.status(201).json(saved);
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao registar presença.' });
  }
});

router.get('/hr/attendance/import-template', requireTenant, requirePermission('pessoas', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const employeeScope = buildEmployeeScopeSql(t, 2);
    const [company, employees] = await Promise.all([
      client.query(`SELECT name FROM companies WHERE id = $1`, [t.companyId]),
      client.query(
        `SELECT e.employee_code, e.full_name, d.name AS department_name
         FROM employees e
         LEFT JOIN departments d ON d.id = e.department_id
         WHERE e.status = 'active' AND ${employeeScope.clause}
         ORDER BY e.full_name`,
        employeeScope.params
      ),
    ]);
    return {
      companyName: String(company.rows[0]?.name ?? 'Empresa'),
      employees: employees.rows.map((row) => ({
        employee_code: String(row.employee_code),
        full_name: String(row.full_name),
        department_name: row.department_name ? String(row.department_name) : null,
      })),
    };
  });
  const buffer = await buildAttendanceImportWorkbook(data.companyName, data.employees);
  const safeName = data.companyName
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-zA-Z0-9]+/g, '-')
    .replace(/^-|-$/g, '')
    .toLowerCase() || 'empresa';
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', `attachment; filename="modelo-assiduidade-${safeName}.xlsx"`);
  return res.send(buffer);
});

// Importação de assiduidade em Excel/CSV com pré-visualização antes de gravar.
router.post('/hr/attendance/import-preview', requireTenant, requirePermission('pessoas', 'can_create'), uploadSheet.single('file'), async (req: AuthenticatedRequest, res) => {
  const file = req.file;
  if (!file) return res.status(400).json({ error: 'Envie um ficheiro Excel (.xlsx) ou CSV.' });
  try {
    const selectedMonth = typeof req.query.month === 'string' ? req.query.month : '';
    if (!/^\d{4}-(0[1-9]|1[0-2])$/.test(selectedMonth)) {
      return res.status(400).json({ error: 'Selecione um mês válido antes de importar.' });
    }
    const preview = await parseAttendanceImport(file.originalname, file.buffer, selectedMonth);
    if (preview.validRows.length > 5000) {
      return res.status(400).json({ error: 'A importação está limitada a 5.000 registos por mês.' });
    }

    const t = req.tenant!;
    const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const codes = [...new Set(preview.validRows.map((row) => row.employee_code.toUpperCase()))];
      const names = [...new Set(preview.validRows.flatMap((row) => row.employee_name ? [row.employee_name.trim().toLowerCase()] : []))];
      const employeeScope = buildEmployeeScopeSql(t, 3);
      const employees = codes.length || names.length
        ? await client.query(
          `SELECT e.id, e.employee_code, e.full_name
           FROM employees e
           WHERE (upper(e.employee_code) = ANY($1::text[]) OR lower(btrim(e.full_name)) = ANY($2::text[]))
             AND ${employeeScope.clause}`,
          [codes, names, ...employeeScope.params]
        )
        : { rows: [] as Array<{ id: string; employee_code: string; full_name: string }> };
      const employeeByCode = new Map(
        employees.rows.map((employee) => [String(employee.employee_code).toUpperCase(), employee])
      );
      const employeesByName = new Map<string, typeof employees.rows>();
      for (const employee of employees.rows) {
        const key = String(employee.full_name).trim().toLowerCase();
        employeesByName.set(key, [...(employeesByName.get(key) ?? []), employee]);
      }
      const errors = [...preview.errors];
      const matchedRows = preview.validRows.flatMap((row) => {
        const byCode = employeeByCode.get(row.employee_code.toUpperCase());
        const nameMatches = row.employee_name ? employeesByName.get(row.employee_name.trim().toLowerCase()) ?? [] : [];
        const employee = byCode ?? (nameMatches.length === 1 ? nameMatches[0] : undefined);
        if (!employee) {
          const label = row.employee_code || row.employee_name || 'sem identificação';
          errors.push({
            rowNumber: row.rowNumber,
            message: nameMatches.length > 1
              ? `O nome "${label}" corresponde a mais de um colaborador; use o modelo actualizado com códigos da empresa.`
              : `Colaborador "${label}" não encontrado ou sem acesso.`,
          });
          return [];
        }
        return [{ ...row, employee_code: String(employee.employee_code), employee_id: String(employee.id) }];
      });

      if (matchedRows.length) {
        const existing = await client.query(
          `SELECT a.employee_id, a.work_date::text AS work_date
           FROM attendance_records a
           JOIN unnest($1::uuid[], $2::date[]) AS incoming(employee_id, work_date)
             ON a.employee_id = incoming.employee_id AND a.work_date = incoming.work_date`,
          [matchedRows.map((row) => row.employee_id), matchedRows.map((row) => row.work_date)]
        );
        const existingKeys = new Set(existing.rows.map((row) => `${row.employee_id}:${String(row.work_date).slice(0, 10)}`));
        for (const row of matchedRows) {
          if (existingKeys.has(`${row.employee_id}:${row.work_date}`)) {
            errors.push({ rowNumber: row.rowNumber, message: 'Já existe uma marcação para este colaborador e data. Use a correcção manual.' });
          }
        }

        const months = [...new Set(matchedRows.map((row) => row.work_date.slice(0, 7)))];
        const closed = await client.query(
          `SELECT period_month FROM attendance_closures WHERE period_month = ANY($1::text[])`,
          [months]
        );
        const closedMonths = new Set(closed.rows.map((row) => String(row.period_month)));
        for (const row of matchedRows) {
          if (closedMonths.has(row.work_date.slice(0, 7))) {
            errors.push({ rowNumber: row.rowNumber, message: `O período ${row.work_date.slice(0, 7)} está fechado.` });
          }
        }
      }

      const invalidRows = new Set(errors.map((error) => error.rowNumber));
      return {
        errors,
        validRows: matchedRows
          .filter((row) => !invalidRows.has(row.rowNumber))
          .map(({ employee_id: _employeeId, ...row }) => row),
      };
    });
    return res.json(data);
  } catch (err) {
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Não foi possível ler o ficheiro de assiduidade.' });
  }
});

const attendanceImportCommitSchema = z.object({
  rows: z.array(z.object({
    rowNumber: z.number().int().positive(),
    employee_code: z.string().trim().min(1).max(24),
    work_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
    status: z.enum(ATTENDANCE_STATUSES),
    check_in: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    check_out: z.string().regex(/^\d{2}:\d{2}$/).optional(),
    worked_hours: z.number().min(0).max(24).optional(),
    notes: z.string().max(300).optional(),
  })).min(1).max(5000),
}).superRefine((value, context) => {
  value.rows.forEach((row, index) => {
    const parsedDate = new Date(`${row.work_date}T00:00:00.000Z`);
    if (Number.isNaN(parsedDate.getTime()) || parsedDate.toISOString().slice(0, 10) !== row.work_date) {
      context.addIssue({
        code: 'custom',
        path: ['rows', index, 'work_date'],
        message: 'A data da marcação não é válida.',
      });
    }
  });
});

router.post('/hr/attendance/import-commit', requireTenant, requirePermission('pessoas', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = attendanceImportCommitSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados de importação inválidos.' });
  const t = req.tenant!;
  const rows = parsed.data.rows;
  const duplicateRows = new Set<string>();
  for (const row of rows) {
    const key = `${row.employee_code.toUpperCase()}:${row.work_date}`;
    if (duplicateRows.has(key)) return res.status(400).json({ error: `O ficheiro contém mais de uma marcação para ${row.employee_code} em ${row.work_date}.` });
    duplicateRows.add(key);
  }

  try {
    const result = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const codes = [...new Set(rows.map((row) => row.employee_code.toUpperCase()))];
      const employeeScope = buildEmployeeScopeSql(t, 2);
      const employees = await client.query(
        `SELECT e.id, e.employee_code
         FROM employees e
         WHERE upper(e.employee_code) = ANY($1::text[]) AND ${employeeScope.clause}`,
        [codes, ...employeeScope.params]
      );
      const employeeByCode = new Map(
        employees.rows.map((employee) => [String(employee.employee_code).toUpperCase(), String(employee.id)])
      );
      if (rows.some((row) => !employeeByCode.has(row.employee_code.toUpperCase()))) {
        return { status: 400 as const, error: 'Um ou mais colaboradores não existem ou não estão disponíveis para este utilizador. Gere uma nova pré-visualização.' };
      }

      const employeeIds = rows.map((row) => employeeByCode.get(row.employee_code.toUpperCase())!);
      const existing = await client.query(
        `SELECT a.employee_id, a.work_date::text AS work_date
         FROM attendance_records a
         JOIN unnest($1::uuid[], $2::date[]) AS incoming(employee_id, work_date)
           ON a.employee_id = incoming.employee_id AND a.work_date = incoming.work_date`,
        [employeeIds, rows.map((row) => row.work_date)]
      );
      if (existing.rowCount) {
        return { status: 409 as const, error: 'Uma ou mais marcações já existem. Nenhuma linha foi importada; reveja a pré-visualização.' };
      }

      const months = [...new Set(rows.map((row) => row.work_date.slice(0, 7)))];
      const closed = await client.query(
        `SELECT period_month FROM attendance_closures WHERE period_month = ANY($1::text[])`,
        [months]
      );
      if (closed.rowCount) {
        return { status: 409 as const, error: `Período fechado: ${closed.rows.map((row) => row.period_month).join(', ')}. Nenhuma linha foi importada.` };
      }

      const saved = [];
      for (let index = 0; index < rows.length; index += 1) {
        const row = rows[index];
        const employeeId = employeeIds[index];
        const workedHours = row.worked_hours ?? (['presente', 'atraso', 'trabalho_externo'].includes(row.status) ? 8 : 0);
        const inserted = await client.query(
          `INSERT INTO attendance_records (
             company_id, employee_id, work_date, check_in, check_out, status,
             worked_hours, source, notes, recorded_by_membership_id
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,'excel_import',$8,$9)
           RETURNING id, work_date, status`,
          [
            t.companyId,
            employeeId,
            row.work_date,
            row.check_in ?? null,
            row.check_out ?? null,
            row.status,
            workedHours,
            row.notes ?? null,
            t.membershipId,
          ]
        );
        const record = inserted.rows[0];
        await writeAuditLog(client, {
          companyId: t.companyId,
          actorMembershipId: t.membershipId,
          actorEmail: t.email,
          action: 'attendance.import',
          entityType: 'attendance_records',
          entityId: record.id,
          after: record,
          requestId: req.requestId,
          ipPrefix: req.ipPrefix,
        });
        saved.push(record);
      }
      return { status: 201 as const, imported: saved.length };
    });
    if (result.status !== 201) return res.status(result.status).json({ error: result.error });
    return res.status(201).json({ imported: result.imported });
  } catch (err) {
    if ((err as { code?: string }).code === '23505') {
      return res.status(409).json({ error: 'Uma marcação já foi registada por outro utilizador. Nenhuma linha foi importada.' });
    }
    return res.status(500).json({ error: 'Erro ao importar marcações de assiduidade.' });
  }
});

router.post('/hr/overtime', requireTenant, requirePermission('pessoas', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = overtimeRequestSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;

  const result = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const totalsRes = await client.query(
      `SELECT
         COALESCE(SUM(hours) FILTER (WHERE date_trunc('week', work_date) = date_trunc('week', $2::date)), 0)::float AS week_h,
         COALESCE(SUM(hours) FILTER (WHERE date_trunc('quarter', work_date) = date_trunc('quarter', $2::date)), 0)::float AS quarter_h,
         COALESCE(SUM(hours) FILTER (WHERE date_trunc('year', work_date) = date_trunc('year', $2::date)), 0)::float AS year_h
       FROM overtime_requests
       WHERE employee_id = $1 AND status IN ('pending', 'approved')`,
      [d.employee_id, d.work_date]
    );
    const totals = totalsRes.rows[0];
    const compliance = checkOvertimeLimits({
      requestedHours: d.hours,
      alreadyWeekHours: Number(totals.week_h),
      alreadyQuarterHours: Number(totals.quarter_h),
      alreadyYearHours: Number(totals.year_h),
      category: d.category,
    });

    const r = await client.query(
      `INSERT INTO overtime_requests (company_id, employee_id, work_date, hours, category, reason, status, limit_warning, created_by_membership_id)
       VALUES ($1,$2,$3,$4,$5,$6,'pending',$7,$8) RETURNING *`,
      [
        t.companyId,
        d.employee_id,
        d.work_date,
        d.hours,
        d.category,
        d.reason,
        compliance.warnings.length > 0 ? compliance.warnings.join(' ') : null,
        t.membershipId,
      ]
    );

    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: 'overtime.request',
      entityType: 'overtime_requests',
      entityId: r.rows[0].id,
      after: r.rows[0],
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });

    return { request: r.rows[0], compliance };
  });

  return res.status(201).json(result);
});

router.post('/hr/overtime/:id/decide', requireTenant, requirePermission('pessoas', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  const decision = req.body?.decision === 'approved' ? 'approved' : req.body?.decision === 'rejected' ? 'rejected' : null;
  if (!isUuid(id) || !decision) return res.status(400).json({ error: 'Decisão inválida.' });
  const t = req.tenant!;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const reqRes = await client.query(`SELECT * FROM overtime_requests WHERE id = $1 FOR UPDATE`, [id]);
    const item = reqRes.rows[0];
    if (!item || item.status !== 'pending') return { status: 404, error: 'Pedido não encontrado ou já decidido.' };

    const sod = await evaluateSegregationOfDuties(client, t.companyId, item.created_by_membership_id, t.membershipId);
    if (!sod.allowed) return { status: 403, error: sod.reason };

    const u = await client.query(
      `UPDATE overtime_requests SET status = $2, approved_by_membership_id = $3, approved_at = now() WHERE id = $1 RETURNING *`,
      [id, decision, t.membershipId]
    );
    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: sod.singleUserOverride ? `overtime.${decision}_single_user_override` : `overtime.${decision}`,
      entityType: 'overtime_requests',
      entityId: id,
      after: u.rows[0],
      reason: sod.reason ?? null,
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });
    return { status: 200, data: u.rows[0], singleUserOverride: sod.singleUserOverride };
  });

  if (out.status !== 200) return res.status(out.status).json({ error: out.error });
  return res.json(out);
});

router.post('/hr/attendance/close-month', requireTenant, requirePermission('pessoas', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const parsed = closeAttendanceMonthSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Período inválido.' });
  const t = req.tenant!;
  const { period_month, notes } = parsed.data;

  try {
    const closed = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      await client.query(`SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))`, [t.companyId, period_month]);
      const statsRes = await client.query(
        `SELECT
           count(*)::int AS total_records,
           count(*) FILTER (WHERE status IN ('falta_injustificada','falta_justificada'))::int AS total_absences
         FROM attendance_records WHERE to_char(work_date, 'YYYY-MM') = $1`,
        [period_month]
      );
      const otRes = await client.query(
        `SELECT COALESCE(SUM(hours), 0)::numeric(10,2) AS ot
         FROM overtime_requests WHERE to_char(work_date, 'YYYY-MM') = $1 AND status = 'approved'`,
        [period_month]
      );
      const r = await client.query(
        `INSERT INTO attendance_closures (company_id, period_month, status, total_records, total_absences, total_overtime_hours, notes, closed_by_membership_id)
         VALUES ($1,$2,'closed',$3,$4,$5,$6,$7) RETURNING *`,
        [t.companyId, period_month, statsRes.rows[0].total_records, statsRes.rows[0].total_absences, otRes.rows[0].ot, notes ?? null, t.membershipId]
      );
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'attendance.close_month',
        entityType: 'attendance_closures',
        entityId: r.rows[0].id,
        after: r.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      let runResult = await client.query(
        `SELECT id, status FROM payroll_runs
         WHERE company_id = $1 AND period_month = $2 AND run_type = 'regular'
         FOR UPDATE`,
        [t.companyId, period_month]
      );
      if (!runResult.rowCount) {
        runResult = await client.query(
          `INSERT INTO payroll_runs (
             company_id, period_month, run_type, status, notes, created_by_membership_id
           ) VALUES ($1,$2,'regular','draft',$3,$4)
           ON CONFLICT (company_id, period_month) WHERE run_type = 'regular' DO NOTHING
           RETURNING id, status`,
          [t.companyId, period_month, `Criada automaticamente ao fechar Assiduidade ${period_month}.`, t.membershipId]
        );
        if (!runResult.rowCount) {
          runResult = await client.query(
            `SELECT id, status FROM payroll_runs
             WHERE company_id = $1 AND period_month = $2 AND run_type = 'regular'
             FOR UPDATE`,
            [t.companyId, period_month]
          );
        } else {
          await writeAuditLog(client, {
            companyId: t.companyId,
            actorMembershipId: t.membershipId,
            actorEmail: t.email,
            action: 'payroll_run.create_from_attendance',
            entityType: 'payroll_runs',
            entityId: runResult.rows[0].id,
            after: runResult.rows[0],
            ipPrefix: req.ipPrefix,
            requestId: req.requestId,
          });
        }
      }

      const currentRun = runResult.rows[0] as { id: string; status: string } | undefined;
      if (!currentRun) throw new Error('Não foi possível criar ou localizar o processamento salarial.');
      let payrollCalculated = false;
      if (['draft', 'calculated'].includes(currentRun.status)) {
        const calculation = await calculatePayrollRunInTransaction(
          client,
          currentRun.id,
          t,
          req
        );
        if (calculation.status !== 200) {
          throw new Error(calculation.error ?? 'Não foi possível calcular automaticamente os salários.');
        }
        payrollCalculated = true;
      }
      return { ...r.rows[0], payrollCalculated };
    });
    return res.status(201).json(closed);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') return res.status(409).json({ error: `O mês ${period_month} já se encontra fechado.` });
    if ((err as { code?: string }).code) return res.status(500).json({ error: 'Erro ao fechar assiduidade e calcular os salários.' });
    return res.status(400).json({ error: err instanceof Error ? err.message : 'Erro ao fechar assiduidade.' });
  }
});

// =========================================================================
// M4. FERIAS, LICENCAS, SALDOS E FERIADOS
// =========================================================================

router.get('/hr/leaves', requireTenant, requirePermission('pessoas', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const t = req.tenant!;
  const scope = buildEmployeeScopeSql(t, 1);
  const requestedYear = Number(req.query.year ?? new Date().getFullYear());
  const year = Number.isInteger(requestedYear) && requestedYear >= 1900 && requestedYear <= 9999
    ? requestedYear
    : new Date().getFullYear();
  const todayIso = new Date().toISOString().slice(0, 10);

  const data = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const [requests, employees, holidays] = await Promise.all([
      client.query(
        `SELECT l.*, e.full_name AS employee_name, e.employee_code,
                e.department_id, d.name AS department_name
         FROM leave_requests l
         JOIN employees e ON e.id = l.employee_id AND e.company_id = l.company_id
         LEFT JOIN departments d ON d.id = e.department_id AND d.company_id = e.company_id
         WHERE ${scope.clause}
         ORDER BY l.start_date DESC`,
        scope.params
      ),
      client.query(
        `SELECT e.id, e.full_name, e.employee_code, e.hire_date
         FROM employees e
         WHERE e.status = 'active' AND ${scope.clause}
         ORDER BY e.full_name ASC`,
        scope.params
      ),
      client.query(
        `SELECT id, holiday_date::text AS holiday_date, name, is_national
         FROM company_holidays
         WHERE company_id = $1
         ORDER BY holiday_date ASC`,
        [t.companyId]
      ),
    ]);

    const holidayDates = holidays.rows.map((holiday) => String(holiday.holiday_date).slice(0, 10));
    const normalizedRequests = requests.rows.map((request) => {
      const businessDays = request.leave_type === 'ferias'
        ? countLeaveBusinessDays(
          String(request.start_date).slice(0, 10),
          String(request.end_date).slice(0, 10),
          holidayDates
        )
        : Number(request.days_requested);
      return {
        ...request,
        days_requested: String(businessDays),
        business_days: businessDays,
      };
    });

    const balances = employees.rows.map((emp) => {
      const usedDays = sumApprovedVacationBusinessDays(
        normalizedRequests.filter((request) => request.employee_id === emp.id),
        year,
        holidayDates
      );
      return {
        employee_id: emp.id,
        full_name: emp.full_name,
        employee_code: emp.employee_code,
        ...calculateLeaveBalance({
          hireDateIso: String(emp.hire_date).slice(0, 10),
          referenceDateIso: todayIso,
          carriedOverDays: 0,
          usedDays,
        }),
      };
    });

    return {
      requests: normalizedRequests,
      balances,
      holidays: holidays.rows,
    };
  });

  return res.json(data);
});

router.post('/hr/leaves', requireTenant, requirePermission('pessoas', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = leaveRequestSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;
  if (d.end_date < d.start_date) return res.status(400).json({ error: 'A data de fim não pode ser anterior à data de início.' });

  const result = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const employee = await client.query(
      `SELECT id FROM employees WHERE id = $1 AND company_id = $2 AND status = 'active' FOR SHARE`,
      [d.employee_id, t.companyId]
    );
    if (!employee.rowCount) return { error: 'Colaborador activo não encontrado nesta empresa.', status: 404 as const };

    let daysRequested = d.days_requested;
    if (d.leave_type === 'ferias') {
      const holidays = await client.query(
        `SELECT holiday_date::text AS holiday_date
         FROM company_holidays
         WHERE company_id = $1`,
        [t.companyId]
      );
      daysRequested = countLeaveBusinessDays(
        d.start_date,
        d.end_date,
        holidays.rows.map((holiday) => String(holiday.holiday_date).slice(0, 10))
      );
      if (daysRequested < 1) {
        return { error: 'O período seleccionado não contém dias úteis de férias.', status: 400 as const };
      }
    }

    const r = await client.query(
      `INSERT INTO leave_requests (company_id, employee_id, leave_type, start_date, end_date, days_requested, reason, status, created_by_membership_id)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',$8) RETURNING *`,
      [t.companyId, d.employee_id, d.leave_type, d.start_date, d.end_date, daysRequested, d.reason ?? null, t.membershipId]
    );
    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: 'leave.request',
      entityType: 'leave_requests',
      entityId: r.rows[0].id,
      after: r.rows[0],
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });
    return { data: r.rows[0], status: 201 as const };
  });
  if ('error' in result) return res.status(result.status).json({ error: result.error });
  return res.status(201).json(result.data);
});

router.post('/hr/leaves/:id/decide', requireTenant, requirePermission('pessoas', 'can_approve'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  const decision = req.body?.decision === 'approved' ? 'approved' : req.body?.decision === 'rejected' ? 'rejected' : null;
  if (!isUuid(id) || !decision) return res.status(400).json({ error: 'Decisão inválida.' });
  const t = req.tenant!;

  const out = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
    const lRes = await client.query(`SELECT * FROM leave_requests WHERE id = $1 FOR UPDATE`, [id]);
    const item = lRes.rows[0];
    if (!item || item.status !== 'pending') return { status: 404, error: 'Pedido não encontrado ou já decidido.' };

    const sod = await evaluateSegregationOfDuties(client, t.companyId, item.created_by_membership_id, t.membershipId);
    if (!sod.allowed) return { status: 403, error: sod.reason };

    const u = await client.query(
      `UPDATE leave_requests SET status = $2, approved_by_membership_id = $3, approved_at = now() WHERE id = $1 RETURNING *`,
      [id, decision, t.membershipId]
    );
    await writeAuditLog(client, {
      companyId: t.companyId,
      actorMembershipId: t.membershipId,
      actorEmail: t.email,
      action: sod.singleUserOverride ? `leave.${decision}_single_user_override` : `leave.${decision}`,
      entityType: 'leave_requests',
      entityId: id,
      after: u.rows[0],
      reason: sod.reason ?? null,
      ipPrefix: req.ipPrefix,
      requestId: req.requestId,
    });
    return { status: 200, data: u.rows[0], singleUserOverride: sod.singleUserOverride };
  });

  if (out.status !== 200) return res.status(out.status).json({ error: out.error });
  return res.json(out);
});

router.post('/hr/holidays', requireTenant, requirePermission('pessoas', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = holidaySchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const t = req.tenant!;
  const d = parsed.data;
  try {
    const created = await withTenantTransaction({ companyId: t.companyId, membershipId: t.membershipId }, async (client) => {
      const r = await client.query(
        `INSERT INTO company_holidays (company_id, holiday_date, name, is_national) VALUES ($1,$2,$3,$4) RETURNING *`,
        [t.companyId, d.holiday_date, d.name, d.is_national]
      );
      await writeAuditLog(client, {
        companyId: t.companyId,
        actorMembershipId: t.membershipId,
        actorEmail: t.email,
        action: 'holiday.create',
        entityType: 'company_holidays',
        entityId: r.rows[0].id,
        after: r.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return r.rows[0];
    });
    return res.status(201).json(created);
  } catch (err: unknown) {
    if ((err as { code?: string }).code === '23505') return res.status(409).json({ error: 'Já existe um feriado registado nesta data.' });
    return res.status(500).json({ error: 'Erro ao registar feriado.' });
  }
});

export default router;
