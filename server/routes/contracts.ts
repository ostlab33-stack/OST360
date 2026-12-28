import { Router, type NextFunction, type Request, type Response } from 'express';
import { timingSafeEqual } from 'node:crypto';
import multer from 'multer';
import ExcelJS from 'exceljs';
import { Unzip, UnzipInflate, UnzipPassThrough } from 'fflate';
import { z } from 'zod';
import {
  contractAmendmentSchema,
  contractCreateSchema,
  type TechnicalLevel,
} from '../../shared/hrSchemas.ts';
import {
  addIsoDays,
  addIsoMonths,
  buildContractAlertPlans,
  calculateProbationEndDate,
  contractAlertSeverity,
  daysBetween,
  getProbationMaximum,
  isFixedTermExceptionEligible,
  maputoToday,
  type ContractAlertInput,
  type ProbationUnit,
} from '../../shared/contractRules.ts';
import {
  requirePermission,
  requireTenant,
  type AuthenticatedRequest,
} from '../auth.ts';
import { writeAuditLog } from '../audit.ts';
import { getPool, withTenantTransaction } from '../db.ts';
import { sha256Hex } from '../crypto.ts';

const router = Router();
const documentUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 1024 * 1024, files: 1 },
});
const bulkUpload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: 15 * 1024 * 1024, files: 2 },
});
const uploadErrorHandler = (error: unknown, _req: Request, res: Response, next: NextFunction) => {
  if (error instanceof multer.MulterError) {
    const status = error.code === 'LIMIT_FILE_SIZE' ? 413 : 400;
    return res.status(status).json({
      error: error.code === 'LIMIT_FILE_SIZE'
        ? 'O ficheiro excede o limite permitido.'
        : 'Os ficheiros enviados não são válidos.',
    });
  }
  return next(error);
};

const contractImportColumns = [
  { key: 'employee_code', label: 'Código do colaborador*' },
  { key: 'contract_type', label: 'Tipo de contrato*' },
  { key: 'start_date', label: 'Data de início (vazio usa admissão)' },
  { key: 'end_date', label: 'Data de fim' },
  { key: 'justification', label: 'Justificação' },
  { key: 'work_location', label: 'Local de trabalho' },
  { key: 'base_salary', label: 'Salário base (vazio usa o do colaborador)' },
  { key: 'salary_periodicity', label: 'Periodicidade salarial' },
  { key: 'weekly_hours', label: 'Horas semanais*' },
  { key: 'probation_in_writing', label: 'Período probatório' },
  { key: 'probation_duration_value', label: 'Duração probatório' },
  { key: 'probation_duration_unit', label: 'Unidade probatório' },
  { key: 'notes', label: 'Observações' },
] as const;

const alertStatusSchema = z.object({
  status: z.enum(['por_tratar', 'resolvido']),
});

const terminationSchema = z.object({
  termination_date: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  reason: z.string().trim().min(3).max(500),
});

const contractSettingsSchema = z.object({
  auto_renewal_enabled: z.boolean().optional(),
  alerts_enabled: z.boolean().optional(),
}).strict().refine(
  (value) => value.auto_renewal_enabled !== undefined || value.alerts_enabled !== undefined,
  'Seleccione uma preferência para actualizar.'
);

interface TenantEmployee {
  id: string;
  employee_code: string;
  full_name: string;
  status: string;
  technical_level: TechnicalLevel;
  professional_category: string | null;
  hire_date: string;
  base_salary: string;
}

interface ContractWrite {
  employee_id: string;
  contract_type: 'sem_termo' | 'prazo_certo' | 'prazo_incerto';
  start_date: string;
  end_date?: string | null;
  justification?: string | null;
  work_location?: string | null;
  salary_periodicity: 'mensal' | 'quinzenal' | 'semanal';
  probation_in_writing: boolean;
  probation_duration_value?: number | null;
  probation_duration_unit?: ProbationUnit | null;
  weekly_hours: number;
  base_salary: number;
  renewal_number: number;
  notes?: string | null;
}

interface StoredDocument {
  originalName: string;
  mimeType: 'application/pdf' | 'image/jpeg' | 'image/png';
  buffer: Buffer;
}

class ContractRuleError extends Error {}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

function labelCategory(employee: Pick<TenantEmployee, 'technical_level' | 'professional_category'>): string {
  if (employee.professional_category?.trim()) return employee.professional_category.trim();
  if (employee.technical_level === 'medio') return 'Técnico médio';
  if (employee.technical_level === 'superior_chefia') return 'Técnico superior / chefia / direcção';
  return 'Básico / geral';
}

function employeeScope(
  tenant: NonNullable<AuthenticatedRequest['tenant']>,
  employeeAlias = 'e'
): { clause: string; values: unknown[] } {
  if (tenant.role === 'colaborador') {
    return { clause: `${employeeAlias}.membership_id = $`, values: [tenant.membershipId] };
  }
  if (tenant.role === 'supervisor') {
    return tenant.departmentId
      ? { clause: `${employeeAlias}.department_id = $`, values: [tenant.departmentId] }
      : { clause: `${employeeAlias}.membership_id = $`, values: [tenant.membershipId] };
  }
  return { clause: '', values: [] };
}

async function getCompanyRules(client: import('pg').PoolClient, companyId: string) {
  const [companyRes, headcountRes] = await Promise.all([
    client.query(`SELECT incorporation_date::text AS incorporation_date FROM companies WHERE id = $1`, [companyId]),
    client.query(`SELECT count(*)::int AS c FROM employees WHERE company_id = $1 AND status = 'active'`, [companyId]),
  ]);
  return {
    incorporationDate: companyRes.rows[0]?.incorporation_date ?? null,
    employeeCount: Number(headcountRes.rows[0]?.c ?? 0),
  };
}

function validateContractRules(
  data: ContractWrite,
  employee: Pick<TenantEmployee, 'technical_level'>,
  company: { incorporationDate: string | null; employeeCount: number }
): { probationEndDate: string | null; exceptionApplied: boolean } {
  let exceptionApplied = false;
  if (data.contract_type === 'prazo_certo' && data.end_date) {
    exceptionApplied = isFixedTermExceptionEligible({
      employeeCount: company.employeeCount,
      incorporationDate: company.incorporationDate,
      contractStartDate: data.start_date,
    });
    if (!exceptionApplied && data.end_date > addIsoMonths(data.start_date, 24)) {
      throw new ContractRuleError('O prazo certo não pode exceder dois anos por período, salvo a excepção aplicável a PME nos primeiros oito anos.');
    }
  }

  if (!data.probation_in_writing) {
    return { probationEndDate: null, exceptionApplied };
  }
  const duration = data.probation_duration_value;
  const unit = data.probation_duration_unit;
  if (!duration || !unit) throw new ContractRuleError('Informe a duração do período probatório.');
  const maximum = getProbationMaximum({
    contractType: data.contract_type,
    technicalLevel: employee.technical_level,
    startDate: data.start_date,
    endDate: data.end_date,
  });
  if (unit !== maximum.unit || duration > maximum.value) {
    throw new ContractRuleError(`O período probatório máximo permitido é ${maximum.value} ${maximum.unit}.`);
  }
  const probationEndDate = calculateProbationEndDate(data.start_date, duration, unit);
  if (data.end_date && probationEndDate > data.end_date) {
    throw new ContractRuleError('O período probatório não pode ultrapassar o fim do contrato.');
  }
  return { probationEndDate, exceptionApplied };
}

function toAlertInput(row: Record<string, unknown>): ContractAlertInput {
  return {
    contract_type: String(row.contract_type),
    start_date: String(row.start_date).slice(0, 10),
    end_date: row.end_date ? String(row.end_date).slice(0, 10) : null,
    probation_end_date: row.probation_end_date ? String(row.probation_end_date).slice(0, 10) : null,
    probation_duration_value: row.probation_duration_value == null ? null : Number(row.probation_duration_value),
    probation_duration_unit: row.probation_duration_unit === 'dias' || row.probation_duration_unit === 'meses'
      ? row.probation_duration_unit
      : null,
    status: String(row.status),
    has_document: Boolean(row.contract_file_id),
    alerts_enabled: row.alerts_enabled !== false,
  };
}

async function synchronizeContractAlerts(
  client: import('pg').PoolClient,
  companyId: string,
  contractId: string
): Promise<void> {
  const contractRes = await client.query(
    `SELECT * FROM employment_contracts WHERE id = $1 AND company_id = $2`,
    [contractId, companyId]
  );
  const contract = contractRes.rows[0];
  if (!contract) return;

  const alertsEnabled = contract.alerts_enabled !== false;
  const plans = buildContractAlertPlans(toAlertInput(contract));
  const plannedKeys = new Set(plans.map((plan) => `${plan.type}:${plan.dueDate}`));
  for (const plan of plans) {
    await client.query(
      `INSERT INTO contract_alerts (company_id, contract_id, alert_type, due_date, event_date)
       VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (company_id, contract_id, alert_type, due_date)
       DO UPDATE SET
         status = CASE
           WHEN contract_alerts.event_date IS DISTINCT FROM EXCLUDED.event_date
             OR contract_alerts.resolution_reason = 'alertas_desactivados' THEN 'por_tratar'
           ELSE contract_alerts.status
         END,
         event_date = EXCLUDED.event_date,
         resolution_reason = CASE
           WHEN contract_alerts.event_date IS DISTINCT FROM EXCLUDED.event_date
             OR contract_alerts.resolution_reason = 'alertas_desactivados' THEN NULL
           ELSE contract_alerts.resolution_reason
         END,
         resolved_by_membership_id = CASE
           WHEN contract_alerts.event_date IS DISTINCT FROM EXCLUDED.event_date
             OR contract_alerts.resolution_reason = 'alertas_desactivados' THEN NULL
           ELSE contract_alerts.resolved_by_membership_id
         END,
         resolved_at = CASE
           WHEN contract_alerts.event_date IS DISTINCT FROM EXCLUDED.event_date
             OR contract_alerts.resolution_reason = 'alertas_desactivados' THEN NULL
           ELSE contract_alerts.resolved_at
         END`,
      [companyId, contractId, plan.type, plan.dueDate, plan.eventDate]
    );
  }

  const pendingRes = await client.query(
    `SELECT id, alert_type, due_date::text AS due_date
     FROM contract_alerts
     WHERE company_id = $1 AND contract_id = $2 AND status = 'por_tratar'`,
    [companyId, contractId]
  );
  for (const alert of pendingRes.rows) {
    const key = `${alert.alert_type}:${String(alert.due_date).slice(0, 10)}`;
    if (!plannedKeys.has(key)) {
      await client.query(
        `UPDATE contract_alerts
         SET status = 'resolvido',
             resolution_reason = CASE WHEN $2 THEN 'contrato_alterado' ELSE 'alertas_desactivados' END,
             resolved_at = now()
         WHERE id = $1`,
        [alert.id, alertsEnabled]
      );
    }
  }
}

function detectDocument(buffer: Buffer): StoredDocument['mimeType'] | null {
  if (buffer.subarray(0, 5).toString('ascii') === '%PDF-') return 'application/pdf';
  if (buffer.length >= 8 && buffer.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]))) {
    return 'image/png';
  }
  if (buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  return null;
}

function validateDocument(file: Express.Multer.File): StoredDocument {
  const mimeType = detectDocument(file.buffer);
  if (!mimeType || file.mimetype !== mimeType) {
    throw new ContractRuleError('O ficheiro deve ser um PDF, JPG ou PNG válido.');
  }
  if (file.size > 1024 * 1024) throw new ContractRuleError('O ficheiro não pode exceder 1 MB.');
  return {
    originalName: file.originalname.slice(0, 120),
    mimeType,
    buffer: file.buffer,
  };
}

async function saveContractDocument(
  client: import('pg').PoolClient,
  tenant: NonNullable<AuthenticatedRequest['tenant']>,
  contractId: string,
  document: StoredDocument
): Promise<{ id: string; original_name: string }> {
  const checksum = sha256Hex(document.buffer);
  const fileRes = await client.query(
    `INSERT INTO company_files (
       company_id, storage_driver, storage_key, original_name, mime_type,
       size_bytes, sha256, category, blob_data, uploaded_by_membership_id
     ) VALUES ($1, 'pg', $2, $3, $4, $5, $6, 'employment_contract', $7, $8)
     RETURNING id, original_name`,
    [
      tenant.companyId,
      `contracts/${tenant.companyId}/${contractId}/${checksum}`,
      document.originalName,
      document.mimeType,
      document.buffer.length,
      checksum,
      document.buffer,
      tenant.membershipId,
    ]
  );
  const file = fileRes.rows[0] as { id: string; original_name: string };
  await client.query(
    `UPDATE employment_contracts SET contract_file_id = $3 WHERE id = $1 AND company_id = $2`,
    [contractId, tenant.companyId, file.id]
  );
  await client.query(
    `UPDATE contract_alerts
     SET status = 'resolvido', resolution_reason = 'documento_anexado', resolved_at = now()
     WHERE company_id = $1 AND contract_id = $2 AND alert_type = 'documento_em_falta'
       AND status = 'por_tratar'`,
    [tenant.companyId, contractId]
  );
  return file;
}

function addTenantScope(
  tenant: NonNullable<AuthenticatedRequest['tenant']>,
  params: unknown[],
  alias = 'e'
): string {
  const scope = employeeScope(tenant, alias);
  if (!scope.values.length) return '';
  params.push(...scope.values);
  return scope.clause.replace('$', `$${params.length}`);
}

function queryValue(value: unknown): string {
  return String(value ?? '').trim();
}

function normalizeText(value: unknown): string {
  return String(value ?? '')
    .replace(/\*/g, '')
    .trim()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '');
}

function cellValue(value: ExcelJS.CellValue): unknown {
  if (value instanceof Date) {
    const year = value.getFullYear();
    const month = String(value.getMonth() + 1).padStart(2, '0');
    const day = String(value.getDate()).padStart(2, '0');
    return `${year}-${month}-${day}`;
  }
  if (value && typeof value === 'object' && 'text' in value) {
    return String((value as { text: unknown }).text);
  }
  return value;
}

function importDate(value: unknown): string | null {
  if (value instanceof Date) return String(cellValue(value));
  const raw = String(value ?? '').trim();
  if (!raw) return null;
  const dmy = /^(\d{2})\/(\d{2})\/(\d{4})$/.exec(raw);
  if (dmy) return `${dmy[3]}-${dmy[2]}-${dmy[1]}`;
  return raw;
}

function importNumber(value: unknown): number {
  if (typeof value === 'number') return value;
  const raw = String(value ?? '').trim();
  if (!raw) return Number.NaN;
  const normalized = raw.includes(',')
    ? raw.replace(/\./g, '').replace(',', '.')
    : raw;
  return Number(normalized);
}

function importBoolean(value: unknown): boolean {
  return ['sim', 's', 'true', '1', 'yes'].includes(normalizeText(value));
}

function importContractType(value: unknown): string {
  const normalized = normalizeText(value);
  if (['sem_termo', 'sem termo', 'contrato sem termo'].includes(normalized)) return 'sem_termo';
  if (['prazo_certo', 'prazo certo', 'contrato a prazo certo'].includes(normalized)) return 'prazo_certo';
  if (['prazo_incerto', 'prazo incerto', 'contrato a prazo incerto'].includes(normalized)) return 'prazo_incerto';
  return normalized;
}

async function readContractWorkbook(file: Express.Multer.File): Promise<Array<{ rowNumber: number; values: Record<string, unknown> }>> {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(file.buffer as unknown as ArrayBuffer);
  } catch {
    throw new ContractRuleError('Não foi possível ler o ficheiro Excel.');
  }
  const sheet = workbook.worksheets.find((item) => item.name === 'Contratos');
  if (!sheet) throw new ContractRuleError('O ficheiro Excel deve conter a aba "Contratos".');

  const headerKeys = new Map<string, string>(contractImportColumns.map((column) => [
    normalizeText(column.label),
    column.key,
  ]));
  let headerRow = 0;
  let headerMap = new Map<string, number>();
  sheet.eachRow((row, rowNumber) => {
    if (headerRow) return;
    const candidate = new Map<string, number>();
    for (let column = 1; column <= row.cellCount; column += 1) {
      const key = headerKeys.get(normalizeText(row.getCell(column).value));
      if (key) candidate.set(key, column);
    }
    if (candidate.has('employee_code') && candidate.has('contract_type') && candidate.has('start_date')) {
      headerRow = rowNumber;
      headerMap = candidate;
    }
  });
  if (!headerRow) throw new ContractRuleError('Não foram encontrados os títulos da aba "Contratos".');

  const rows: Array<{ rowNumber: number; values: Record<string, unknown> }> = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber <= headerRow) return;
    const values: Record<string, unknown> = {};
    for (const [key, column] of headerMap) values[key] = cellValue(row.getCell(column).value);
    if (Object.values(values).some((value) => String(value ?? '').trim())) {
      rows.push({ rowNumber, values });
    }
  });
  if (!rows.length) throw new ContractRuleError('A aba "Contratos" não contém linhas preenchidas.');
  return rows;
}

async function readContractArchive(buffer: Buffer): Promise<{
  documents: Map<string, StoredDocument>;
  errors: string[];
}> {
  if (buffer.length > 15 * 1024 * 1024) throw new ContractRuleError('O ficheiro ZIP não pode exceder 15 MB.');
  return new Promise<{ documents: Map<string, StoredDocument>; errors: string[] }>((resolve, reject) => {
    const documents = new Map<string, StoredDocument>();
    const errors: string[] = [];
    let activeFiles = 0;
    let totalBytes = 0;
    let entryCount = 0;
    let inputComplete = false;
    let settled = false;
    const finishIfReady = () => {
      if (!settled && inputComplete && activeFiles === 0) {
        settled = true;
        resolve({ documents, errors });
      }
    };
    const unzip = new Unzip((file) => {
      entryCount += 1;
      if (entryCount > 2000) {
        errors.push('O ZIP contém mais de 2.000 ficheiros.');
        return;
      }
      if (file.name.endsWith('/') || file.name.split(/[\\/]/).some((part) => part === '..')) return;
      const filename = file.name.split(/[\\/]/).pop() ?? '';
      if (filename === '.DS_Store' || filename.startsWith('._') || file.name.includes('__MACOSX/')) return;
      const dot = filename.lastIndexOf('.');
      const code = dot > 0 ? filename.slice(0, dot).trim().toUpperCase() : '';
      const extension = dot > 0 ? filename.slice(dot + 1).toLowerCase() : '';
      if (!code || !['pdf', 'jpg', 'jpeg', 'png'].includes(extension)) {
        errors.push(`Ficheiro ZIP não suportado: ${filename || file.name}.`);
        return;
      }
      if (documents.has(code)) {
        errors.push(`Há mais de um documento ZIP para o colaborador ${code}.`);
        return;
      }
      if ((file.originalSize ?? 0) > 1024 * 1024) {
        errors.push(`O documento ${filename} excede 1 MB.`);
        return;
      }
      if ((file.originalSize ?? 0) === 0) {
        errors.push(`O documento ${filename} está vazio.`);
        return;
      }

      activeFiles += 1;
      const chunks: Buffer[] = [];
      let outputSize = 0;
      file.ondata = (error, data, final) => {
        if (error) {
          errors.push(`Não foi possível ler ${filename} no ZIP.`);
          activeFiles -= 1;
          finishIfReady();
          return;
        }
        outputSize += data.length;
        totalBytes += data.length;
        if (outputSize > 1024 * 1024 || totalBytes > 40 * 1024 * 1024) {
          errors.push('O conteúdo descompactado do ZIP excede o limite permitido.');
          file.terminate();
          activeFiles -= 1;
          finishIfReady();
          return;
        }
        chunks.push(Buffer.from(data));
        if (final) {
          const buffer = Buffer.concat(chunks);
          const mimeType = detectDocument(buffer);
          const expectedMime = extension === 'pdf'
            ? 'application/pdf'
            : extension === 'png'
              ? 'image/png'
              : 'image/jpeg';
          if (mimeType !== expectedMime) {
            errors.push(`O conteúdo de ${filename} não corresponde à extensão do ficheiro.`);
          } else {
            documents.set(code, { originalName: filename, mimeType, buffer });
          }
          activeFiles -= 1;
          finishIfReady();
        }
      };
      try {
        file.start();
      } catch {
        errors.push(`O ZIP usa um formato de compressão não suportado em ${filename}.`);
        activeFiles -= 1;
        finishIfReady();
      }
    });
    unzip.register(UnzipInflate);
    unzip.register(UnzipPassThrough);
    try {
      unzip.push(new Uint8Array(buffer), true);
      inputComplete = true;
      finishIfReady();
    } catch {
      settled = true;
      reject(new ContractRuleError('O ficheiro ZIP está danificado ou não é válido.'));
    }
  }).then((archive) => {
    if (!archive.documents.size && !archive.errors.length) {
      archive.errors.push('O ZIP não contém documentos PDF, JPG ou PNG.');
    }
    return archive;
  });
}

function contractDataFromImport(values: Record<string, unknown>, employee: TenantEmployee): unknown {
  const periodicity = normalizeText(values.salary_periodicity) || 'mensal';
  const probationEnabled = importBoolean(values.probation_in_writing);
  const salary = importNumber(values.base_salary);
  return {
    employee_id: employee.id,
    contract_type: importContractType(values.contract_type),
    start_date: importDate(values.start_date) || employee.hire_date,
    end_date: importDate(values.end_date),
    justification: String(values.justification ?? '').trim() || null,
    work_location: String(values.work_location ?? '').trim() || null,
    base_salary: Number.isFinite(salary) ? salary : Number(employee.base_salary),
    salary_periodicity: periodicity,
    weekly_hours: importNumber(values.weekly_hours),
    probation_in_writing: probationEnabled,
    probation_duration_value: probationEnabled ? importNumber(values.probation_duration_value) : null,
    probation_duration_unit: probationEnabled ? normalizeText(values.probation_duration_unit) : null,
    notes: String(values.notes ?? '').trim() || null,
  };
}

interface PreparedBulkContract {
  rowNumber: number;
  employeeCode: string;
  employeeName: string;
  data: ContractWrite;
  document: StoredDocument | null;
  existingContractId: string | null;
}

interface PreparedBulkImport {
  rows: PreparedBulkContract[];
  errors: Array<{ rowNumber: number; message: string }>;
}

async function prepareBulkImport(
  tenant: NonNullable<AuthenticatedRequest['tenant']>,
  files: { spreadsheet?: Express.Multer.File; archive?: Express.Multer.File }
): Promise<PreparedBulkImport> {
  if (!files.spreadsheet && !files.archive) {
    throw new ContractRuleError('Seleccione o modelo Excel, um ZIP de documentos ou ambos.');
  }
  const spreadsheetRows = files.spreadsheet ? await readContractWorkbook(files.spreadsheet) : [];
  const archive = files.archive ? await readContractArchive(files.archive.buffer) : { documents: new Map<string, StoredDocument>(), errors: [] };
  const codes = new Set<string>();
  for (const row of spreadsheetRows) {
    const code = String(row.values.employee_code ?? '').trim().toUpperCase();
    if (code) codes.add(code);
  }
  for (const code of archive.documents.keys()) codes.add(code);

  const context = await withTenantTransaction(
    { companyId: tenant.companyId, membershipId: tenant.membershipId },
    async (client) => {
      const [employeesRes, contractsRes, companyRules] = await Promise.all([
        client.query(
          `SELECT id, employee_code, full_name, status, technical_level, professional_category, hire_date::text, base_salary
           FROM employees
           WHERE company_id = $1 AND upper(employee_code) = ANY($2::text[])`,
          [tenant.companyId, [...codes]]
        ),
        client.query(
          `SELECT c.id, upper(e.employee_code) AS employee_code
           FROM employment_contracts c JOIN employees e ON e.id = c.employee_id AND e.company_id = c.company_id
           WHERE c.company_id = $1 AND c.status = 'active' AND upper(e.employee_code) = ANY($2::text[])`,
          [tenant.companyId, [...codes]]
        ),
        getCompanyRules(client, tenant.companyId),
      ]);
      return {
        employees: employeesRes.rows as TenantEmployee[],
        activeContracts: contractsRes.rows as Array<{ id: string; employee_code: string }>,
        companyRules,
      };
    }
  );
  const employees = new Map(context.employees.map((employee) => [employee.employee_code.toUpperCase(), employee]));
  const activeContracts = new Map<string, string[]>();
  for (const contract of context.activeContracts) {
    activeContracts.set(contract.employee_code, [...(activeContracts.get(contract.employee_code) ?? []), contract.id]);
  }
  const errors = archive.errors.map((message) => ({ rowNumber: 0, message }));
  const rows: PreparedBulkContract[] = [];
  const inputCodes = new Set<string>();
  const spreadsheetCodeToRow = new Map<string, PreparedBulkContract>();

  for (const item of spreadsheetRows) {
    const employeeCode = String(item.values.employee_code ?? '').trim().toUpperCase();
    if (!employeeCode) {
      errors.push({ rowNumber: item.rowNumber, message: 'Informe o código do colaborador.' });
      continue;
    }
    if (inputCodes.has(employeeCode)) {
      errors.push({ rowNumber: item.rowNumber, message: `O código ${employeeCode} está repetido no ficheiro.` });
      continue;
    }
    inputCodes.add(employeeCode);
    const employee = employees.get(employeeCode);
    if (!employee || employee.status !== 'active') {
      errors.push({ rowNumber: item.rowNumber, message: `Não existe colaborador activo com o código ${employeeCode} nesta empresa.` });
      continue;
    }
    if ((activeContracts.get(employeeCode) ?? []).length > 0) {
      errors.push({ rowNumber: item.rowNumber, message: `${employee.full_name} já tem um contrato activo. Edite-o ou registe uma renovação.` });
      continue;
    }
    const parsed = contractCreateSchema.safeParse(contractDataFromImport(item.values, employee));
    if (!parsed.success) {
      errors.push({ rowNumber: item.rowNumber, message: parsed.error.issues[0]?.message ?? 'Dados do contrato inválidos.' });
      continue;
    }
    const data = parsed.data as ContractWrite;
    try {
      validateContractRules(data, employee, context.companyRules);
    } catch (error) {
      errors.push({ rowNumber: item.rowNumber, message: error instanceof Error ? error.message : 'Dados do contrato inválidos.' });
      continue;
    }
    const prepared: PreparedBulkContract = {
      rowNumber: item.rowNumber,
      employeeCode,
      employeeName: employee.full_name,
      data,
      document: archive.documents.get(employeeCode) ?? null,
      existingContractId: null,
    };
    rows.push(prepared);
    spreadsheetCodeToRow.set(employeeCode, prepared);
  }

  for (const [code, document] of archive.documents) {
    if (spreadsheetCodeToRow.has(code)) continue;
    const matchingContracts = activeContracts.get(code) ?? [];
    if (!employees.has(code)) {
      errors.push({ rowNumber: 0, message: `O documento ${document.originalName} não corresponde a um colaborador desta empresa.` });
      continue;
    }
    if (matchingContracts.length !== 1) {
      errors.push({ rowNumber: 0, message: `Não foi possível associar ${document.originalName} a um único contrato activo.` });
      continue;
    }
    const employee = employees.get(code)!;
    rows.push({
      rowNumber: 0,
      employeeCode: code,
      employeeName: employee.full_name,
      data: {} as ContractWrite,
      document,
      existingContractId: matchingContracts[0],
    });
  }

  return { rows, errors };
}

router.get('/hr/contracts/import-template', requireTenant, requirePermission('pessoas', 'can_view'), async (_req, res) => {
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'OST Business360';
  const sheet = workbook.addWorksheet('Contratos', { views: [{ state: 'frozen', ySplit: 1, showGridLines: false }] });
  sheet.columns = contractImportColumns.map((column) => ({
    header: column.label,
    key: column.key,
    width: column.key === 'justification' || column.key === 'notes' ? 34 : 22,
  }));
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F5C4D' } };
  sheet.autoFilter = { from: 'A1', to: `${String.fromCharCode(64 + contractImportColumns.length)}1` };
  const endRow = 2000;
  for (let row = 2; row <= endRow; row += 1) {
    sheet.getCell(`C${row}`).numFmt = 'dd/mm/yyyy';
    sheet.getCell(`D${row}`).numFmt = 'dd/mm/yyyy';
    sheet.getCell(`G${row}`).numFmt = '#,##0.00';
    sheet.getCell(`I${row}`).numFmt = '0.0';
    sheet.getCell(`J${row}`).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: ['"sim,não"'],
    };
    sheet.getCell(`B${row}`).dataValidation = {
      type: 'list',
      allowBlank: false,
      formulae: ['"sem_termo,prazo_certo,prazo_incerto"'],
    };
    sheet.getCell(`H${row}`).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: ['"mensal,quinzenal,semanal"'],
    };
    sheet.getCell(`L${row}`).dataValidation = {
      type: 'list',
      allowBlank: true,
      formulae: ['"dias,meses"'],
    };
  }
  const buffer = await workbook.xlsx.writeBuffer();
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="modelo-importacao-contratos.xlsx"');
  return res.send(Buffer.from(buffer));
});

router.get('/hr/contracts/export', requireTenant, requirePermission('pessoas', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const tenant = req.tenant!;
  const params: unknown[] = [tenant.companyId];
  const scope = addTenantScope(tenant, params, 'e');
  const rows = await withTenantTransaction(
    { companyId: tenant.companyId, membershipId: tenant.membershipId },
    async (client) => (await client.query(
      `SELECT e.employee_code, e.full_name, c.category_snapshot, c.contract_type,
              c.start_date::text AS start_date, c.end_date::text AS end_date,
              c.status, c.base_salary, c.salary_periodicity, c.weekly_hours,
              c.probation_duration_value, c.probation_duration_unit,
              c.justification, c.work_location, c.probation_in_writing,
              c.probation_end_date::text AS probation_end_date,
              c.auto_renewal_enabled, c.alerts_enabled,
              f.original_name AS document_name, c.notes
       FROM employment_contracts c
       JOIN employees e ON e.id = c.employee_id AND e.company_id = c.company_id
       LEFT JOIN company_files f
         ON f.id = c.contract_file_id AND f.company_id = c.company_id
       WHERE c.company_id = $1${scope ? ` AND ${scope}` : ''}
       ORDER BY e.full_name, c.start_date DESC`,
      params
    )).rows
  );
  const workbook = new ExcelJS.Workbook();
  workbook.creator = 'OST Business360';
  const sheet = workbook.addWorksheet('Contratos', { views: [{ state: 'frozen', ySplit: 1, showGridLines: false }] });
  sheet.columns = [
    { header: contractImportColumns[0].label, key: 'employee_code', width: 22 },
    { header: contractImportColumns[1].label, key: 'contract_type', width: 22 },
    { header: contractImportColumns[2].label, key: 'start_date', width: 22 },
    { header: contractImportColumns[3].label, key: 'end_date', width: 16 },
    { header: contractImportColumns[4].label, key: 'justification', width: 36 },
    { header: contractImportColumns[5].label, key: 'work_location', width: 26 },
    { header: contractImportColumns[6].label, key: 'base_salary', width: 18 },
    { header: contractImportColumns[7].label, key: 'salary_periodicity', width: 18 },
    { header: contractImportColumns[8].label, key: 'weekly_hours', width: 18 },
    { header: contractImportColumns[9].label, key: 'probation_in_writing', width: 24 },
    { header: contractImportColumns[10].label, key: 'probation_duration_value', width: 20 },
    { header: contractImportColumns[11].label, key: 'probation_duration_unit', width: 20 },
    { header: contractImportColumns[12].label, key: 'notes', width: 36 },
    { header: 'Colaborador', key: 'full_name', width: 30 },
    { header: 'Categoria', key: 'category_snapshot', width: 24 },
    { header: 'Estado', key: 'status', width: 16 },
    { header: 'Fim do período probatório', key: 'probation_end_date', width: 22 },
    { header: 'Ficheiro do contrato', key: 'document_name', width: 30 },
    { header: 'Auto-renovação pretendida', key: 'auto_renewal_enabled', width: 26 },
    { header: 'Alertas activos', key: 'alerts_enabled', width: 18 },
  ];
  sheet.getRow(1).font = { bold: true, color: { argb: 'FFFFFFFF' } };
  sheet.getRow(1).fill = { type: 'pattern', pattern: 'solid', fgColor: { argb: 'FF0F5C4D' } };
  const toExcelDate = (value: string | null) => {
    if (!value) return null;
    const [year, month, day] = value.slice(0, 10).split('-').map(Number);
    return new Date(Date.UTC(year, month - 1, day));
  };
  for (const row of rows) {
    sheet.addRow({
      ...row,
      contract_type: row.contract_type === 'sem_termo'
        ? 'Sem termo'
        : row.contract_type === 'prazo_certo'
          ? 'Prazo certo'
          : row.contract_type === 'prazo_incerto'
            ? 'Prazo incerto'
            : row.contract_type,
      start_date: toExcelDate(row.start_date),
      end_date: toExcelDate(row.end_date),
      base_salary: Number(row.base_salary),
      weekly_hours: Number(row.weekly_hours),
      status: ({ active: 'Activo', expired: 'Terminado', terminated: 'Cessado', renewed: 'Renovado' } as Record<string, string>)[row.status] ?? row.status,
      probation_in_writing: row.probation_in_writing ? 'Sim' : 'Não',
      probation_end_date: toExcelDate(row.probation_end_date),
      auto_renewal_enabled: row.auto_renewal_enabled ? 'Sim' : 'Não',
      alerts_enabled: row.alerts_enabled ? 'Sim' : 'Não',
    });
  }
  for (const column of [3, 4, 17]) {
    sheet.getColumn(column).numFmt = 'dd/mm/yyyy';
  }
  sheet.getColumn(7).numFmt = '#,##0.00';
  sheet.getColumn(9).numFmt = '0.0';
  if (rows.length > 0) sheet.autoFilter = { from: 'A1', to: `T${rows.length + 1}` };
  const buffer = await workbook.xlsx.writeBuffer();
  res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
  res.setHeader('Content-Disposition', 'attachment; filename="contratos.xlsx"');
  return res.send(Buffer.from(buffer));
});

router.post(
  '/hr/contracts/import-preview',
  requireTenant,
  requirePermission('pessoas', 'can_create'),
  bulkUpload.fields([{ name: 'spreadsheet', maxCount: 1 }, { name: 'archive', maxCount: 1 }]),
  uploadErrorHandler,
  async (req: AuthenticatedRequest, res: Response) => {
    const uploads = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
    const tenant = req.tenant!;
    try {
      const prepared = await prepareBulkImport(tenant, {
        spreadsheet: uploads.spreadsheet?.[0],
        archive: uploads.archive?.[0],
      });
      return res.json({
        validRows: prepared.rows.map((row) => ({
          rowNumber: row.rowNumber,
          employeeCode: row.employeeCode,
          employeeName: row.employeeName,
          action: row.existingContractId ? 'anexar_documento' : 'criar_contrato',
          contractType: row.data.contract_type || null,
          documentName: row.document?.originalName ?? null,
        })),
        errors: prepared.errors,
        contractCount: prepared.rows.filter((row) => !row.existingContractId).length,
        documentCount: prepared.rows.filter((row) => row.document).length,
      });
    } catch (error) {
      if (error instanceof ContractRuleError) return res.status(400).json({ error: error.message });
      throw error;
    }
  }
);

router.post(
  '/hr/contracts/import-commit',
  requireTenant,
  requirePermission('pessoas', 'can_create'),
  bulkUpload.fields([{ name: 'spreadsheet', maxCount: 1 }, { name: 'archive', maxCount: 1 }]),
  uploadErrorHandler,
  async (req: AuthenticatedRequest, res: Response) => {
    const uploads = (req.files ?? {}) as Record<string, Express.Multer.File[]>;
    const tenant = req.tenant!;
    try {
      const prepared = await prepareBulkImport(tenant, {
        spreadsheet: uploads.spreadsheet?.[0],
        archive: uploads.archive?.[0],
      });
      if (prepared.errors.length) {
        return res.status(400).json({
          error: 'A pré-visualização contém erros. Corrija-os antes de confirmar.',
          errors: prepared.errors,
        });
      }

      const result = await withTenantTransaction(
        { companyId: tenant.companyId, membershipId: tenant.membershipId },
        async (client) => {
          const companyRules = await getCompanyRules(client, tenant.companyId);
          const currentEmployeeIds = [...new Set(
            prepared.rows.filter((row) => !row.existingContractId).map((row) => row.data.employee_id)
          )];
          const activeContractsRes = currentEmployeeIds.length
            ? await client.query(
              `SELECT employee_id FROM employment_contracts
               WHERE company_id = $1 AND status = 'active' AND employee_id = ANY($2::uuid[])`,
              [tenant.companyId, currentEmployeeIds]
            )
            : { rows: [] as Array<{ employee_id: string }> };
          const activeEmployeeIds = new Set(activeContractsRes.rows.map((row) => row.employee_id));
          let contractsCreated = 0;
          let documentsAttached = 0;

          for (const row of prepared.rows) {
            let contractId = row.existingContractId;
            if (!contractId) {
              const employeeRes = await client.query(
                `SELECT id, employee_code, full_name, status, technical_level, professional_category, base_salary
                 FROM employees WHERE id = $1 AND company_id = $2 AND status = 'active' FOR UPDATE`,
                [row.data.employee_id, tenant.companyId]
              );
              const employee = employeeRes.rows[0] as TenantEmployee | undefined;
              if (!employee) throw new ContractRuleError(`O colaborador ${row.employeeCode} já não está activo.`);
              if (activeEmployeeIds.has(employee.id)) {
                throw new ContractRuleError(`${employee.full_name} já tem um contrato activo.`);
              }
              const rules = validateContractRules(row.data, employee, companyRules);
              const inserted = await client.query(
                `INSERT INTO employment_contracts (
                   company_id, employee_id, contract_type, start_date, end_date,
                   probation_end_date, probation_in_writing, weekly_hours, base_salary,
                   renewal_number, notes, created_by_membership_id, category_snapshot,
                   justification, work_location, salary_periodicity, probation_duration_value,
                   probation_duration_unit, fixed_term_exception_applied
                 ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,0,$10,$11,$12,$13,$14,$15,$16,$17,$18)
                 RETURNING *`,
                [
                  tenant.companyId, row.data.employee_id, row.data.contract_type, row.data.start_date,
                  row.data.end_date || null, rules.probationEndDate, row.data.probation_in_writing,
                  row.data.weekly_hours, row.data.base_salary, row.data.notes || null,
                  tenant.membershipId, labelCategory(employee), row.data.justification || null,
                  row.data.work_location || null, row.data.salary_periodicity,
                  row.data.probation_in_writing ? row.data.probation_duration_value : null,
                  row.data.probation_in_writing ? row.data.probation_duration_unit : null,
                  rules.exceptionApplied,
                ]
              );
              contractId = inserted.rows[0].id;
              if (!contractId) throw new Error('A base de dados não devolveu o contrato criado.');
              activeEmployeeIds.add(employee.id);
              contractsCreated += 1;
              await synchronizeContractAlerts(client, tenant.companyId, contractId);
              await writeAuditLog(client, {
                companyId: tenant.companyId,
                actorMembershipId: tenant.membershipId,
                actorEmail: tenant.email,
                action: 'contract.import_create',
                entityType: 'employment_contracts',
                entityId: contractId,
                after: inserted.rows[0],
                ipPrefix: req.ipPrefix,
                requestId: req.requestId,
              });
            }
            if (row.document && contractId) {
              const saved = await saveContractDocument(client, tenant, contractId, row.document);
              documentsAttached += 1;
              await writeAuditLog(client, {
                companyId: tenant.companyId,
                actorMembershipId: tenant.membershipId,
                actorEmail: tenant.email,
                action: 'contract.document_upload',
                entityType: 'employment_contracts',
                entityId: contractId,
                after: { file_id: saved.id, original_name: saved.original_name },
                ipPrefix: req.ipPrefix,
                requestId: req.requestId,
              });
            }
          }
          return { contractsCreated, documentsAttached };
        }
      );
      return res.json(result);
    } catch (error) {
      if (error instanceof ContractRuleError) return res.status(400).json({ error: error.message });
      throw error;
    }
  }
);

router.get('/hr/contracts', requireTenant, requirePermission('pessoas', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const tenant = req.tenant!;
  const page = Math.max(1, Number.parseInt(queryValue(req.query.page), 10) || 1);
  const pageSize = Math.min(100, Math.max(10, Number.parseInt(queryValue(req.query.pageSize), 10) || 25));
  const today = maputoToday();
  const thirtyDays = addIsoDays(today, 30);
  const params: unknown[] = [tenant.companyId];
  const conditions = ['c.company_id = $1'];
  const scope = addTenantScope(tenant, params);
  if (scope) conditions.push(scope);

  const search = queryValue(req.query.search);
  if (search) {
    params.push(`%${search}%`);
    const p = `$${params.length}`;
    conditions.push(`(
      e.full_name ILIKE ${p} OR e.employee_code ILIKE ${p} OR e.nuit ILIKE ${p}
      OR jt.name ILIKE ${p} OR d.name ILIKE ${p}
    )`);
  }
  const type = queryValue(req.query.contractType);
  if (['sem_termo', 'prazo_certo', 'prazo_incerto', 'tempo_parcial', 'prestacao_servicos'].includes(type)) {
    params.push(type);
    conditions.push(`c.contract_type = $${params.length}`);
  }
  const departmentId = queryValue(req.query.departmentId);
  if (isUuid(departmentId)) {
    params.push(departmentId);
    conditions.push(`e.department_id = $${params.length}`);
  }
  const document = queryValue(req.query.document);
  if (document === 'com_documento') conditions.push('c.contract_file_id IS NOT NULL');
  if (document === 'sem_documento') conditions.push('c.contract_file_id IS NULL');

  const state = queryValue(req.query.state);
  if (state === 'ativos') conditions.push(`c.status = 'active' AND (c.end_date IS NULL OR c.end_date >= '${today}')`);
  if (state === 'terminam_30_dias') conditions.push(`c.status = 'active' AND c.end_date BETWEEN '${today}' AND '${thirtyDays}'`);
  if (state === 'expirados') conditions.push(`(c.status = 'expired' OR (c.status = 'active' AND c.end_date < '${today}'))`);
  if (state === 'sem_termo') conditions.push(`c.status = 'active' AND c.contract_type = 'sem_termo'`);
  if (state === 'probatorio') conditions.push(`c.status = 'active' AND c.start_date <= '${today}' AND c.probation_end_date >= '${today}'`);
  if (state === 'sem_documento') conditions.push(`c.status = 'active' AND c.contract_file_id IS NULL`);
  const status = queryValue(req.query.status);
  if (['active', 'expired', 'terminated', 'renewed'].includes(status)) {
    params.push(status);
    conditions.push(`c.status = $${params.length}`);
  }

  const whereSql = conditions.join(' AND ');
  const sortBy = queryValue(req.query.sortBy);
  const sortDirection = queryValue(req.query.sortDirection).toLowerCase() === 'desc' ? 'DESC' : 'ASC';
  const sortColumn = ({
    end_date: 'c.end_date',
    name: 'e.full_name',
    salary: 'c.base_salary',
    start_date: 'c.start_date',
  } as Record<string, string>)[sortBy] ?? 'c.end_date';
  const orderSql = sortBy === 'end_date'
    ? `${sortColumn} ${sortDirection} NULLS LAST, e.full_name ASC`
    : `${sortColumn} ${sortDirection}, e.full_name ASC`;
  const dateParamIndex = params.length + 1;
  const limitParamIndex = params.length + 2;
  const offsetParamIndex = params.length + 3;
  const kpiParams: unknown[] = [tenant.companyId];
  const kpiScope = addTenantScope(tenant, kpiParams);
  kpiParams.push(today, thirtyDays);
  const kpiTodayParam = kpiParams.length - 1;
  const kpiThirtyDaysParam = kpiParams.length;
  const data = await withTenantTransaction(
    { companyId: tenant.companyId, membershipId: tenant.membershipId },
    async (client) => {
      const [listRes, countRes, kpiRes] = await Promise.all([
        client.query(
          `SELECT c.*, e.full_name AS employee_name, e.employee_code, e.email AS employee_email,
                  d.name AS department_name, jt.name AS job_title_name,
                  c.category_snapshot AS category,
                  f.original_name AS document_name, f.mime_type AS document_mime_type,
                  CASE
                    WHEN c.status = 'active' AND c.end_date < $${dateParamIndex} THEN 'expired'
                    ELSE c.status
                  END AS display_status
           FROM employment_contracts c
           JOIN employees e ON e.id = c.employee_id AND e.company_id = c.company_id
           LEFT JOIN departments d ON d.id = e.department_id AND d.company_id = e.company_id
           LEFT JOIN job_titles jt ON jt.id = e.job_title_id AND jt.company_id = e.company_id
           LEFT JOIN company_files f ON f.id = c.contract_file_id AND f.company_id = c.company_id
           WHERE ${whereSql}
           ORDER BY ${orderSql}
           LIMIT $${limitParamIndex} OFFSET $${offsetParamIndex}`,
          [...params, today, pageSize, (page - 1) * pageSize]
        ),
        client.query(
          `SELECT count(*)::int AS total
           FROM employment_contracts c JOIN employees e ON e.id = c.employee_id AND e.company_id = c.company_id
           LEFT JOIN departments d ON d.id = e.department_id AND d.company_id = e.company_id
           LEFT JOIN job_titles jt ON jt.id = e.job_title_id AND jt.company_id = e.company_id
           WHERE ${whereSql}`,
          params
        ),
        client.query(
          `SELECT
             count(*)::int AS total,
             count(*) FILTER (WHERE c.status = 'active' AND (c.end_date IS NULL OR c.end_date >= $${kpiTodayParam}))::int AS active,
             count(*) FILTER (WHERE c.status = 'active' AND c.end_date BETWEEN $${kpiTodayParam} AND $${kpiThirtyDaysParam})::int AS ending_30,
             count(*) FILTER (WHERE c.status = 'expired' OR (c.status = 'active' AND c.end_date < $${kpiTodayParam}))::int AS expired,
             count(*) FILTER (WHERE c.status = 'active' AND c.contract_type = 'sem_termo')::int AS permanent,
             count(*) FILTER (WHERE c.status = 'active' AND c.start_date <= $${kpiTodayParam} AND c.probation_end_date >= $${kpiTodayParam})::int AS probation,
             count(*) FILTER (WHERE c.status = 'active' AND c.contract_file_id IS NULL)::int AS without_document
           FROM employment_contracts c JOIN employees e ON e.id = c.employee_id AND e.company_id = c.company_id
           WHERE c.company_id = $1${kpiScope ? ` AND ${kpiScope}` : ''}`,
          kpiParams
        ),
      ]);
      return {
        items: listRes.rows,
        total: Number(countRes.rows[0]?.total ?? 0),
        page,
        pageSize,
        today,
        indicators: {
          total: Number(kpiRes.rows[0]?.total ?? 0),
          active: Number(kpiRes.rows[0]?.active ?? 0),
          ending_30: Number(kpiRes.rows[0]?.ending_30 ?? 0),
          expired: Number(kpiRes.rows[0]?.expired ?? 0),
          permanent: Number(kpiRes.rows[0]?.permanent ?? 0),
          probation: Number(kpiRes.rows[0]?.probation ?? 0),
          without_document: Number(kpiRes.rows[0]?.without_document ?? 0),
        },
      };
    }
  );
  return res.json(data);
});

router.get('/hr/contracts/employees', requireTenant, requirePermission('pessoas', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const tenant = req.tenant!;
  const search = queryValue(req.query.search);
  const params: unknown[] = [tenant.companyId];
  const conditions = [`e.company_id = $1`, `e.status = 'active'`];
  const scope = addTenantScope(tenant, params);
  if (scope) conditions.push(scope);
  if (search) {
    params.push(`%${search}%`);
    conditions.push(`(e.full_name ILIKE $${params.length} OR e.employee_code ILIKE $${params.length})`);
  }
  params.push(50);
  const data = await withTenantTransaction(
    { companyId: tenant.companyId, membershipId: tenant.membershipId },
    async (client) => (await client.query(
      `SELECT e.id, e.employee_code, e.full_name, e.hire_date::text AS hire_date,
              e.technical_level, e.professional_category, e.base_salary
       FROM employees e
       WHERE ${conditions.join(' AND ')}
       ORDER BY e.full_name ASC
       LIMIT $${params.length}`,
      params
    )).rows
  );
  return res.json(data);
});

router.get('/hr/contracts/options', requireTenant, requirePermission('pessoas', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const tenant = req.tenant!;
  const search = queryValue(req.query.search);
  const params: unknown[] = [tenant.companyId];
  const conditions = ['c.company_id = $1'];
  const scope = addTenantScope(tenant, params);
  if (scope) conditions.push(scope);
  if (search) {
    params.push(`%${search}%`);
    conditions.push(`(e.full_name ILIKE $${params.length} OR e.employee_code ILIKE $${params.length})`);
  }
  params.push(50);
  const rows = await withTenantTransaction(
    { companyId: tenant.companyId, membershipId: tenant.membershipId },
    async (client) => (await client.query(
      `SELECT c.id, c.employee_id, c.contract_type, c.start_date, c.end_date,
              e.full_name AS employee_name, e.employee_code
       FROM employment_contracts c JOIN employees e ON e.id = c.employee_id
       WHERE ${conditions.join(' AND ')}
       ORDER BY c.start_date DESC LIMIT $${params.length}`,
      params
    )).rows
  );
  return res.json(rows);
});

router.post('/hr/contracts', requireTenant, requirePermission('pessoas', 'can_create'), async (req: AuthenticatedRequest, res) => {
  const parsed = contractCreateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const tenant = req.tenant!;
  const data = parsed.data as ContractWrite;

  try {
    const contract = await withTenantTransaction(
      { companyId: tenant.companyId, membershipId: tenant.membershipId },
      async (client) => {
        const employeeRes = await client.query(
          `SELECT id, employee_code, full_name, status, technical_level, professional_category, base_salary
           FROM employees WHERE id = $1 AND company_id = $2 AND status = 'active' FOR SHARE`,
          [data.employee_id, tenant.companyId]
        );
        const employee = employeeRes.rows[0] as TenantEmployee | undefined;
        if (!employee) throw new ContractRuleError('Seleccione um colaborador activo desta empresa.');
        const companyRules = await getCompanyRules(client, tenant.companyId);
        const rules = validateContractRules(data, employee, companyRules);
        const inserted = await client.query(
          `INSERT INTO employment_contracts (
             company_id, employee_id, contract_type, start_date, end_date,
             probation_end_date, probation_in_writing, weekly_hours, base_salary,
             renewal_number, notes, created_by_membership_id, category_snapshot,
             justification, work_location, salary_periodicity, probation_duration_value,
             probation_duration_unit, fixed_term_exception_applied
           ) VALUES (
             $1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19
           ) RETURNING *`,
          [
            tenant.companyId, data.employee_id, data.contract_type, data.start_date,
            data.end_date || null, rules.probationEndDate, data.probation_in_writing,
            data.weekly_hours, data.base_salary, data.renewal_number, data.notes || null,
            tenant.membershipId, labelCategory(employee), data.justification || null,
            data.work_location || null, data.salary_periodicity,
            data.probation_in_writing ? data.probation_duration_value : null,
            data.probation_in_writing ? data.probation_duration_unit : null,
            rules.exceptionApplied,
          ]
        );
        const created = inserted.rows[0];
        await synchronizeContractAlerts(client, tenant.companyId, created.id);
        await writeAuditLog(client, {
          companyId: tenant.companyId,
          actorMembershipId: tenant.membershipId,
          actorEmail: tenant.email,
          action: 'contract.create',
          entityType: 'employment_contracts',
          entityId: created.id,
          after: created,
          ipPrefix: req.ipPrefix,
          requestId: req.requestId,
        });
        return created;
      }
    );
    return res.status(201).json(contract);
  } catch (error) {
    if (error instanceof ContractRuleError) return res.status(400).json({ error: error.message });
    throw error;
  }
});

router.patch('/hr/contracts/:id', requireTenant, requirePermission('pessoas', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = contractCreateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const tenant = req.tenant!;
  const data = parsed.data as ContractWrite;
  try {
    const updated = await withTenantTransaction(
      { companyId: tenant.companyId, membershipId: tenant.membershipId },
      async (client) => {
        const beforeRes = await client.query(
          `SELECT * FROM employment_contracts WHERE id = $1 AND company_id = $2 FOR UPDATE`,
          [id, tenant.companyId]
        );
        const before = beforeRes.rows[0];
        if (!before) return null;
        if (before.status !== 'active') throw new ContractRuleError('Só é possível editar contratos activos.');
        if (before.employee_id !== data.employee_id) {
          throw new ContractRuleError('O colaborador associado não pode ser alterado num contrato existente.');
        }
        const employeeRes = await client.query(
          `SELECT technical_level, professional_category FROM employees
           WHERE id = $1 AND company_id = $2 AND status = 'active'`,
          [data.employee_id, tenant.companyId]
        );
        const employee = employeeRes.rows[0] as Pick<TenantEmployee, 'technical_level' | 'professional_category'> | undefined;
        if (!employee) throw new ContractRuleError('O colaborador já não está activo nesta empresa.');
        const rules = validateContractRules(data, employee, await getCompanyRules(client, tenant.companyId));
        const updateRes = await client.query(
          `UPDATE employment_contracts
           SET contract_type = $3, start_date = $4, end_date = $5,
               probation_end_date = $6, probation_in_writing = $7,
               weekly_hours = $8, base_salary = $9, notes = $10,
               category_snapshot = $11, justification = $12, work_location = $13,
               salary_periodicity = $14, probation_duration_value = $15,
               probation_duration_unit = $16, fixed_term_exception_applied = $17,
               auto_renewal_enabled = auto_renewal_enabled AND $3 = 'prazo_certo' AND $5 IS NOT NULL
           WHERE id = $1 AND company_id = $2 RETURNING *`,
          [
            id, tenant.companyId, data.contract_type, data.start_date, data.end_date || null,
            rules.probationEndDate, data.probation_in_writing, data.weekly_hours,
            data.base_salary, data.notes || null, labelCategory(employee),
            data.justification || null, data.work_location || null, data.salary_periodicity,
            data.probation_in_writing ? data.probation_duration_value : null,
            data.probation_in_writing ? data.probation_duration_unit : null,
            rules.exceptionApplied,
          ]
        );
        await synchronizeContractAlerts(client, tenant.companyId, id);
        await writeAuditLog(client, {
          companyId: tenant.companyId,
          actorMembershipId: tenant.membershipId,
          actorEmail: tenant.email,
          action: 'contract.update',
          entityType: 'employment_contracts',
          entityId: id,
          before,
          after: updateRes.rows[0],
          ipPrefix: req.ipPrefix,
          requestId: req.requestId,
        });
        return updateRes.rows[0];
      }
    );
    if (!updated) return res.status(404).json({ error: 'Contrato não encontrado.' });
    return res.json(updated);
  } catch (error) {
    if (error instanceof ContractRuleError) return res.status(400).json({ error: error.message });
    throw error;
  }
});

router.patch('/hr/contracts/:id/settings', requireTenant, requirePermission('pessoas', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = contractSettingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Preferências inválidas.' });
  const tenant = req.tenant!;
  const params: unknown[] = [id, tenant.companyId];
  const scope = addTenantScope(tenant, params, 'e');
  const scopeSql = scope ? ` AND ${scope}` : '';
  const result = await withTenantTransaction(
    { companyId: tenant.companyId, membershipId: tenant.membershipId },
    async (client) => {
      const beforeRes = await client.query(
        `SELECT c.*
         FROM employment_contracts c
         JOIN employees e ON e.id = c.employee_id AND e.company_id = c.company_id
         WHERE c.id = $1 AND c.company_id = $2${scopeSql}
         FOR UPDATE OF c`,
        params
      );
      const before = beforeRes.rows[0];
      if (!before) return null;
      if (before.status !== 'active') throw new ContractRuleError('Só é possível alterar preferências de contratos activos.');

      const autoRenewalEnabled = parsed.data.auto_renewal_enabled ?? before.auto_renewal_enabled;
      if (autoRenewalEnabled && (before.contract_type !== 'prazo_certo' || !before.end_date)) {
        throw new ContractRuleError('A preferência de renovação só se aplica a contratos a prazo certo com data de fim.');
      }

      const updatedRes = await client.query(
        `UPDATE employment_contracts
         SET auto_renewal_enabled = $3, alerts_enabled = $4
         WHERE id = $1 AND company_id = $2
         RETURNING *`,
        [
          id,
          tenant.companyId,
          autoRenewalEnabled,
          parsed.data.alerts_enabled ?? before.alerts_enabled,
        ]
      );
      if (parsed.data.alerts_enabled !== undefined) {
        await synchronizeContractAlerts(client, tenant.companyId, id);
      }
      await writeAuditLog(client, {
        companyId: tenant.companyId,
        actorMembershipId: tenant.membershipId,
        actorEmail: tenant.email,
        action: 'contract.settings_update',
        entityType: 'employment_contracts',
        entityId: id,
        before,
        after: updatedRes.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return updatedRes.rows[0];
    }
  );
  if (!result) return res.status(404).json({ error: 'Contrato não encontrado.' });
  return res.json(result);
});

router.post('/hr/contracts/:id/amendments', requireTenant, requirePermission('pessoas', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = contractAmendmentSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const tenant = req.tenant!;
  const data = parsed.data;
  try {
    const amendment = await withTenantTransaction(
      { companyId: tenant.companyId, membershipId: tenant.membershipId },
      async (client) => {
        const contractRes = await client.query(
          `SELECT * FROM employment_contracts WHERE id = $1 AND company_id = $2 FOR UPDATE`,
          [id, tenant.companyId]
        );
        const contract = contractRes.rows[0];
        if (!contract) return null;
        if (contract.status !== 'active') throw new ContractRuleError('Só é possível alterar um contrato activo.');
        if (data.amendment_type === 'renovacao') {
          if (contract.contract_type !== 'prazo_certo') {
            throw new ContractRuleError('Só os contratos a prazo certo podem ser renovados.');
          }
          if (!data.new_end_date) throw new ContractRuleError('Informe a nova data de fim.');
          const companyRules = await getCompanyRules(client, tenant.companyId);
          const exception = isFixedTermExceptionEligible({
            employeeCount: companyRules.employeeCount,
            incorporationDate: companyRules.incorporationDate,
            contractStartDate: data.effective_date,
          });
          if (!exception && Number(contract.renewal_number) >= 2) {
            throw new ContractRuleError('Este contrato já atingiu o máximo de duas renovações.');
          }
          if (!exception && data.new_end_date > addIsoMonths(data.effective_date, 24)) {
            throw new ContractRuleError('Cada período renovado não pode exceder dois anos, salvo a excepção aplicável a PME.');
          }
          if (data.new_end_date <= data.effective_date) {
            throw new ContractRuleError('A data de fim deve ser posterior ao início do período renovado.');
          }
        }

        const inserted = await client.query(
          `INSERT INTO contract_amendments (
             company_id, contract_id, amendment_type, effective_date,
             new_end_date, new_base_salary, summary, created_by_membership_id
           ) VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,
          [
            tenant.companyId, id, data.amendment_type, data.effective_date,
            data.new_end_date || null, data.new_base_salary ?? null, data.summary,
            tenant.membershipId,
          ]
        );
        if (data.amendment_type === 'renovacao') {
          await client.query(
            `UPDATE employment_contracts
             SET end_date = $3, renewal_number = renewal_number + 1, status = 'active'
             WHERE id = $1 AND company_id = $2`,
            [id, tenant.companyId, data.new_end_date]
          );
          await synchronizeContractAlerts(client, tenant.companyId, id);
        }
        if (data.new_base_salary !== undefined && data.new_base_salary !== null) {
          await client.query(
            `UPDATE employment_contracts SET base_salary = $3 WHERE id = $1 AND company_id = $2`,
            [id, tenant.companyId, data.new_base_salary]
          );
          const employeeRes = await client.query(
            `SELECT base_salary FROM employees
             WHERE id = $1 AND company_id = $2 FOR UPDATE`,
            [contract.employee_id, tenant.companyId]
          );
          const employee = employeeRes.rows[0] as { base_salary: string } | undefined;
          if (!employee) throw new ContractRuleError('O colaborador associado não pertence à empresa.');
          if (Number(employee.base_salary) !== Number(data.new_base_salary)) {
            await client.query(
              `UPDATE employees SET base_salary = $3 WHERE id = $1 AND company_id = $2`,
              [contract.employee_id, tenant.companyId, data.new_base_salary]
            );
            await client.query(
              `INSERT INTO employee_history (
                 company_id, employee_id, effective_date, change_type, previous_salary,
                 new_salary, reason, recorded_by_membership_id
               ) VALUES ($1,$2,$3,'ajuste_salarial',$4,$5,$6,$7)`,
              [
                tenant.companyId, contract.employee_id, data.effective_date,
                employee.base_salary, data.new_base_salary, data.summary,
                tenant.membershipId,
              ]
            );
          }
        }
        await writeAuditLog(client, {
          companyId: tenant.companyId,
          actorMembershipId: tenant.membershipId,
          actorEmail: tenant.email,
          action: 'contract.amendment',
          entityType: 'contract_amendments',
          entityId: inserted.rows[0].id,
          after: inserted.rows[0],
          ipPrefix: req.ipPrefix,
          requestId: req.requestId,
        });
        return inserted.rows[0];
      }
    );
    if (!amendment) return res.status(404).json({ error: 'Contrato não encontrado.' });
    return res.status(201).json(amendment);
  } catch (error) {
    if (error instanceof ContractRuleError) return res.status(400).json({ error: error.message });
    throw error;
  }
});

router.post('/hr/contracts/:id/terminate', requireTenant, requirePermission('pessoas', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = terminationSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: parsed.error.issues[0]?.message ?? 'Dados inválidos.' });
  const tenant = req.tenant!;
  const result = await withTenantTransaction(
    { companyId: tenant.companyId, membershipId: tenant.membershipId },
    async (client) => {
      const beforeRes = await client.query(
        `SELECT * FROM employment_contracts WHERE id = $1 AND company_id = $2 FOR UPDATE`,
        [id, tenant.companyId]
      );
      const before = beforeRes.rows[0];
      if (!before) return null;
      const updated = await client.query(
        `UPDATE employment_contracts SET status = 'terminated', terminated_at = $3,
         termination_reason = $4 WHERE id = $1 AND company_id = $2 RETURNING *`,
        [id, tenant.companyId, parsed.data.termination_date, parsed.data.reason]
      );
      await client.query(
        `UPDATE contract_alerts
         SET status = 'resolvido', resolution_reason = 'contrato_terminado', resolved_at = now()
         WHERE company_id = $1 AND contract_id = $2 AND status = 'por_tratar'`,
        [tenant.companyId, id]
      );
      await writeAuditLog(client, {
        companyId: tenant.companyId,
        actorMembershipId: tenant.membershipId,
        actorEmail: tenant.email,
        action: 'contract.terminate',
        entityType: 'employment_contracts',
        entityId: id,
        before,
        after: updated.rows[0],
        ipPrefix: req.ipPrefix,
        requestId: req.requestId,
      });
      return updated.rows[0];
    }
  );
  if (!result) return res.status(404).json({ error: 'Contrato não encontrado.' });
  return res.json(result);
});

router.post(
  '/hr/contracts/:id/document',
  requireTenant,
  requirePermission('pessoas', 'can_edit'),
  documentUpload.single('file'),
  uploadErrorHandler,
  async (req: AuthenticatedRequest, res: Response) => {
    const id = req.params.id;
    if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
    if (!req.file) return res.status(400).json({ error: 'Seleccione um PDF, JPG ou PNG até 1 MB.' });
    const tenant = req.tenant!;
    try {
      const document = validateDocument(req.file);
      const file = await withTenantTransaction(
        { companyId: tenant.companyId, membershipId: tenant.membershipId },
        async (client) => {
          const contractRes = await client.query(
            `SELECT id FROM employment_contracts WHERE id = $1 AND company_id = $2 FOR UPDATE`,
            [id, tenant.companyId]
          );
          if (!contractRes.rowCount) return null;
          const saved = await saveContractDocument(client, tenant, id, document);
          await writeAuditLog(client, {
            companyId: tenant.companyId,
            actorMembershipId: tenant.membershipId,
            actorEmail: tenant.email,
            action: 'contract.document_upload',
            entityType: 'employment_contracts',
            entityId: id,
            after: { file_id: saved.id, original_name: saved.original_name },
            ipPrefix: req.ipPrefix,
            requestId: req.requestId,
          });
          return saved;
        }
      );
      if (!file) return res.status(404).json({ error: 'Contrato não encontrado.' });
      return res.status(201).json(file);
    } catch (error) {
      if (error instanceof ContractRuleError) return res.status(400).json({ error: error.message });
      throw error;
    }
  }
);

router.get('/hr/contracts/alerts', requireTenant, requirePermission('pessoas', 'can_view'), async (req: AuthenticatedRequest, res) => {
  const tenant = req.tenant!;
  const today = maputoToday();
  const includeResolved = queryValue(req.query.status) === 'resolvido';
  const rows = await withTenantTransaction(
    { companyId: tenant.companyId, membershipId: tenant.membershipId },
    async (client) => {
      const params: unknown[] = [tenant.companyId, today];
      const scope = employeeScope(tenant);
      const scopeSql = scope.values.length
        ? (params.push(...scope.values), ` AND ${scope.clause.replace('$', `$${params.length}`)}`)
        : '';
      const statusSql = includeResolved
        ? `a.status = 'resolvido'`
        : `a.status = 'por_tratar' AND a.due_date <= $2`;
      const result = await client.query(
        `SELECT a.id, a.contract_id, a.alert_type, a.due_date::text AS due_date,
                a.event_date::text AS event_date, a.status, e.full_name AS employee_name,
                e.employee_code, c.contract_type,
                count(*) OVER()::int AS total_count,
                CASE
                  WHEN a.alert_type = 'fim_contrato' THEN 'Fim de contrato a prazo certo'
                  WHEN a.alert_type = 'aviso_nao_renovacao' THEN 'Aviso de não renovação'
                  WHEN a.alert_type = 'fim_probatorio' THEN 'Fim do período probatório'
                  ELSE 'Documento do contrato em falta'
                END AS title
         FROM contract_alerts a
         JOIN employment_contracts c ON c.id = a.contract_id
         JOIN employees e ON e.id = c.employee_id
         WHERE a.company_id = $1 AND ${statusSql}${scopeSql}
         ORDER BY a.due_date ASC, a.created_at ASC LIMIT 200`,
        params
      );
      return result.rows.map((row) => ({
        ...row,
        severity: contractAlertSeverity(String(row.event_date).slice(0, 10), today),
      }));
    }
  );
  const pendingCount = includeResolved ? undefined : Number(rows[0]?.total_count ?? 0);
  return res.json({
    alerts: rows.map(({ total_count: _totalCount, ...row }) => row),
    pendingCount,
  });
});

router.patch('/hr/contracts/alerts/:id', requireTenant, requirePermission('pessoas', 'can_edit'), async (req: AuthenticatedRequest, res) => {
  const id = req.params.id;
  if (!isUuid(id)) return res.status(400).json({ error: 'Identificador inválido.' });
  const parsed = alertStatusSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Estado do alerta inválido.' });
  const tenant = req.tenant!;
  const updated = await withTenantTransaction(
    { companyId: tenant.companyId, membershipId: tenant.membershipId },
    async (client) => {
      const beforeRes = await client.query(
        `SELECT * FROM contract_alerts WHERE id = $1 AND company_id = $2 FOR UPDATE`,
        [id, tenant.companyId]
      );
      const before = beforeRes.rows[0];
      if (!before) return null;
      const result = await client.query(
        `UPDATE contract_alerts
         SET status = $3,
             resolved_at = CASE WHEN $3 = 'resolvido' THEN now() ELSE NULL END,
             resolved_by_membership_id = CASE WHEN $3 = 'resolvido' THEN $4 ELSE NULL END,
             resolution_reason = CASE WHEN $3 = 'resolvido' THEN 'resolvido_pelo_utilizador' ELSE NULL END
         WHERE id = $1 AND company_id = $2 RETURNING *`,
        [id, tenant.companyId, parsed.data.status, tenant.membershipId]
      );
      const after = result.rows[0] ?? null;
      if (after) {
        await writeAuditLog(client, {
          companyId: tenant.companyId,
          actorMembershipId: tenant.membershipId,
          actorEmail: tenant.email,
          action: 'contract.alert_status',
          entityType: 'contract_alerts',
          entityId: id,
          before,
          after,
          ipPrefix: req.ipPrefix,
          requestId: req.requestId,
        });
      }
      return after;
    }
  );
  if (!updated) return res.status(404).json({ error: 'Alerta não encontrado.' });
  return res.json(updated);
});

function escapeHtml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => ({
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;',
  })[character] ?? character);
}

router.get('/hr/contracts/alerts/run', async (req, res) => {
  const expectedSecret = process.env.CRON_SECRET?.trim();
  const authorization = req.get('authorization') ?? '';
  const suppliedSecret = authorization.startsWith('Bearer ') ? authorization.slice(7).trim() : '';
  if (!expectedSecret) {
    return res.status(503).json({ error: 'O agendamento seguro de alertas não está configurado.' });
  }
  const expectedBytes = Buffer.from(expectedSecret);
  const suppliedBytes = Buffer.from(suppliedSecret);
  if (
    expectedBytes.length !== suppliedBytes.length
    || !timingSafeEqual(expectedBytes, suppliedBytes)
  ) {
    return res.status(401).json({ error: 'Acesso não autorizado.' });
  }

  const companyIds = await getPool().query(
    `SELECT ost_list_company_ids_for_contract_alerts() AS id`
  );
  const result = { companiesChecked: 0, contractsRechecked: 0, summariesSent: 0, summariesFailed: 0 };

  for (const { id: companyId } of companyIds.rows as Array<{ id: string }>) {
    result.companiesChecked += 1;
    const today = maputoToday();
    try {
      const summary = await withTenantTransaction({ companyId }, async (client) => {
        const expiredRes = await client.query(
          `UPDATE employment_contracts
           SET status = 'expired'
           WHERE company_id = $1 AND status = 'active'
             AND contract_type = 'prazo_certo' AND end_date < $2
           RETURNING *`,
          [companyId, today]
        );
        for (const contract of expiredRes.rows) {
          await client.query(
            `UPDATE contract_alerts SET status = 'resolvido',
               resolution_reason = 'contrato_expirado', resolved_at = now()
             WHERE company_id = $1 AND contract_id = $2 AND status = 'por_tratar'`,
            [companyId, contract.id]
          );
          await writeAuditLog(client, {
            companyId,
            actorMembershipId: null,
            actorEmail: 'Sistema de alertas',
            action: 'contract.expire',
            entityType: 'employment_contracts',
            entityId: contract.id,
            before: { status: 'active' },
            after: contract,
            reason: 'Fim do prazo do contrato.',
          });
        }

        const activeContracts = await client.query(
          `SELECT id FROM employment_contracts WHERE company_id = $1 AND status = 'active'`,
          [companyId]
        );
        for (const contract of activeContracts.rows) {
          await synchronizeContractAlerts(client, companyId, contract.id);
          result.contractsRechecked += 1;
        }

        const [alertsRes, adminsRes] = await Promise.all([
          client.query(
            `SELECT a.id, a.alert_type, a.due_date::text AS due_date,
                    a.event_date::text AS event_date, e.full_name AS employee_name,
                    e.employee_code,
                    CASE
                      WHEN a.alert_type = 'fim_contrato' THEN 'Fim de contrato a prazo certo'
                      WHEN a.alert_type = 'aviso_nao_renovacao' THEN 'Aviso de não renovação'
                      WHEN a.alert_type = 'fim_probatorio' THEN 'Fim do período probatório'
                      ELSE 'Documento do contrato em falta'
                    END AS title
             FROM contract_alerts a
             JOIN employment_contracts c ON c.id = a.contract_id
             JOIN employees e ON e.id = c.employee_id
             WHERE a.company_id = $1 AND a.status = 'por_tratar' AND a.due_date <= $2
             ORDER BY a.due_date ASC`,
            [companyId, today]
          ),
          client.query(
            `SELECT email FROM company_memberships
             WHERE company_id = $1 AND role = 'admin' AND status = 'active'
             ORDER BY email`,
            [companyId]
          ),
        ]);
        if (!alertsRes.rows.length) return null;

        const recipients = [...new Set(adminsRes.rows.map((row) => String(row.email).trim()).filter(Boolean))];
        const claim = await client.query(
          `INSERT INTO contract_alert_email_logs (
             company_id, summary_date, recipient_emails, status, alert_count
           ) VALUES ($1, $2, $3, 'sending', $4)
           ON CONFLICT (company_id, summary_date) DO UPDATE
             SET recipient_emails = EXCLUDED.recipient_emails,
                 status = 'sending',
                 alert_count = EXCLUDED.alert_count,
                 error_message = NULL
             WHERE contract_alert_email_logs.status = 'failed'
                OR (contract_alert_email_logs.status = 'sending'
                    AND contract_alert_email_logs.created_at < now() - interval '15 minutes')
           RETURNING id`,
          [companyId, today, recipients, alertsRes.rows.length]
        );
        if (!claim.rowCount) return { skipped: true };
        return {
          logId: claim.rows[0].id as string,
          recipients,
          alerts: alertsRes.rows as Array<{
            id: string;
            alert_type: string;
            due_date: string;
            event_date: string;
            employee_name: string;
            employee_code: string;
            title: string;
          }>,
        };
      });

      if (!summary || 'skipped' in summary) continue;
      try {
        if (!summary.recipients.length) throw new Error('Não há administradores activos com e-mail.');
        const apiKey = process.env.RESEND_API_KEY?.trim();
        const from = process.env.RESEND_FROM_EMAIL?.trim();
        if (!apiKey || !from) throw new Error('Resend não está configurado no servidor.');
        const rowsHtml = summary.alerts.map((alert) => (
          `<li><strong>${escapeHtml(alert.title)}</strong>: ${escapeHtml(alert.employee_name)} ` +
          `(${escapeHtml(alert.employee_code)}), prazo ${escapeHtml(alert.due_date)}.</li>`
        )).join('');
        const response = await fetch('https://api.resend.com/emails', {
          method: 'POST',
          headers: { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' },
          body: JSON.stringify({
            from,
            to: summary.recipients,
            subject: `OST Business360 · ${summary.alerts.length} alerta(s) de contratos`,
            html: `<p>Resumo de alertas de contratos para ${escapeHtml(today)}.</p><ul>${rowsHtml}</ul>`,
          }),
        });
        if (!response.ok) {
          const detail = (await response.text()).slice(0, 1000);
          throw new Error(`O serviço de e-mail recusou o envio (${response.status}): ${detail}`);
        }
        const providerResult = await response.json() as { id?: string };
        await withTenantTransaction({ companyId }, async (client) => {
          await client.query(
            `UPDATE contract_alert_email_logs
             SET status = 'sent', provider_reference = $3, sent_at = now(), error_message = NULL
             WHERE id = $1 AND company_id = $2`,
            [summary.logId, companyId, providerResult.id ?? null]
          );
        });
        result.summariesSent += 1;
      } catch (error) {
        const message = error instanceof Error ? error.message : 'Falha ao enviar o resumo.';
        await withTenantTransaction({ companyId }, async (client) => {
          await client.query(
            `UPDATE contract_alert_email_logs
             SET status = 'failed', error_message = $3
             WHERE id = $1 AND company_id = $2`,
            [summary.logId, companyId, message.slice(0, 1000)]
          );
        });
        result.summariesFailed += 1;
      }
    } catch (error) {
      console.error('[CONTRACT_ALERTS] Falha ao verificar uma empresa:', error instanceof Error ? error.message : 'erro desconhecido');
      result.summariesFailed += 1;
    }
  }
  return res.json(result);
});

export default router;
