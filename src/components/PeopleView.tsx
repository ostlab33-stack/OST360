import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { AlertTriangle, ArrowUpDown, Bell, Briefcase, Building2, Calculator, CalendarDays, CheckCircle2, ChevronDown, ChevronLeft, ChevronRight, Clock, Download, Eye, FileSpreadsheet, FileText, Lock, Paperclip, Pencil, Plus, Printer, RefreshCw, Search, ShieldCheck, Target, Trash2, Upload, UserCheck, Users, UserX, X } from 'lucide-react';
import {
  ATTENDANCE_STATUSES,
  ATTENDANCE_STATUS_LABELS,
  CONTRACT_TYPES,
  CONTRACT_TYPE_LABELS,
  DOC_TYPES,
  DOC_TYPE_LABELS,
  LEAVE_TYPES,
  LEAVE_TYPE_LABELS,
  PAYMENT_METHODS,
  PAYMENT_METHOD_LABELS,
  TECHNICAL_LEVELS,
  TECHNICAL_LEVEL_LABELS,
  type AttendanceStatus,
  type ContractRecord,
  type ContractType,
  type EmployeeDocType,
  type EmployeeRecord,
  type ForeignQuotaSummary,
  type LeaveType,
  type PaymentMethod,
  type TechnicalLevel,
} from '../../shared/hrSchemas.ts';
import { MOZAMBIQUE_PROVINCES } from '../../shared/constants.ts';
import {
  countLeaveBusinessDays,
} from '../../shared/mozambiqueLaborEngine.ts';
import {
  calculateProbationEndDate,
  daysBetween,
  formatMaputoDate,
  getProbationMaximum,
  maputoToday,
} from '../../shared/contractRules.ts';
import type { CalculationExplanation, SessionContext } from '../../shared/types.ts';
import { formatDateMz, formatMzn } from '../../shared/mozambiqueTaxEngine.ts';
import { apiRequest, downloadProtectedFile } from '../lib/api.ts';
import { HrLifecycleView } from './HrLifecycleView.tsx';
import { ZktecoOptionalPanel } from './ZktecoOptionalPanel.tsx';
import { calculateWorkedAndNightHours, isNonWorkingAttendanceStatus } from '../../shared/attendanceHelpers.ts';
import { CalculationModal, EmptyState, LoadingRows, SectionHeader, StateBanner } from './ui.tsx';

export type PeopleTab =
  | 'colaboradores'
  | 'contratos'
  | 'assiduidade'
  | 'ferias'
  | 'disciplina'
  | 'cessacao'
  | 'recrutamento'
  | 'desempenho'
  | 'portal';

const TABS: Array<{ key: PeopleTab; label: string; icon: typeof Users }> = [
  { key: 'colaboradores', label: 'Colaboradores', icon: Users },
  { key: 'contratos', label: 'Contratos', icon: FileText },
  { key: 'assiduidade', label: 'Assiduidade', icon: Clock },
  { key: 'ferias', label: 'Férias e Licenças', icon: CalendarDays },
  { key: 'disciplina', label: 'Disciplina', icon: Lock },
  { key: 'cessacao', label: 'Cessação', icon: UserX },
  { key: 'recrutamento', label: 'Recrutamento', icon: Briefcase },
  { key: 'desempenho', label: 'Desempenho', icon: Target },
  { key: 'portal', label: 'Portal', icon: UserCheck },
];

interface EmployeeFormState {
  employee_code: string;
  full_name: string;
  email: string;
  phone: string;
  birth_date: string;
  gender: '' | 'M' | 'F' | 'outro';
  nationality: string;
  is_foreign: boolean;
  id_doc_type: 'bi' | 'passaporte' | 'dire';
  id_doc_number: string;
  id_doc_expiry: string;
  nuit: string;
  inss_number: string;
  dependents_count: string;
  address: string;
  department_id: string;
  job_title_id: string;
  cost_center_id: string;
  establishment_id: string;
  manager_employee_id: string;
  membership_id: string;
  hire_date: string;
  technical_level: TechnicalLevel;
  base_salary: string;
  bank_name: string;
  bank_account_number: string;
  bank_nib: string;
  work_permit_number: string;
  work_permit_expiry: string;
  marital_status: string;
  birthplace: string;
  province: string;
  district: string;
  personal_email: string;
  alt_phone: string;
  professional_category: string;
  education_level: string;
  payment_method: PaymentMethod;
  mobile_money_number: string;
  photo_file_id: string;
  status: 'active' | 'inactive' | 'terminated';
  emergency_contacts: Array<{ full_name: string; relationship: string; phone: string }>;
  dependents: Array<{ full_name: string; relationship: string; birth_date: string }>;
}

interface EmployeeLookups {
  departments: Array<{ id: string; name: string }>;
  jobTitles: Array<{ id: string; name: string }>;
  costCenters: Array<{ id: string; name: string }>;
  establishments: Array<{ id: string; name: string }>;
  managers: Array<{ id: string; full_name: string }>;
  users: Array<{ id: string; full_name: string; email: string }>;
}

interface ContractEmployeeOption {
  id: string;
  employee_code: string;
  full_name: string;
  hire_date: string;
  technical_level: TechnicalLevel;
  professional_category: string | null;
  base_salary: string;
}

interface ContractIndicators {
  total: number;
  active: number;
  ending_30: number;
  expired: number;
  permanent: number;
  probation: number;
  without_document: number;
}

interface ContractAlertRecord {
  id: string;
  contract_id: string;
  alert_type: string;
  due_date: string;
  event_date: string;
  status: 'por_tratar' | 'resolvido';
  employee_name: string;
  employee_code: string;
  contract_type: ContractType;
  title: string;
  severity: 'urgente' | 'atencao' | 'informativo';
}

interface ContractImportPreview {
  validRows: Array<{
    rowNumber: number;
    employeeCode: string;
    employeeName: string;
    action: 'criar_contrato' | 'anexar_documento';
    contractType: string | null;
    documentName: string | null;
  }>;
  errors: Array<{ rowNumber: number; message: string }>;
  contractCount: number;
  documentCount: number;
}

const CONTRACT_FILTERS_EMPTY = {
  search: '',
  contractType: '',
  departmentId: '',
  state: '',
  sortBy: 'end_date',
  sortDirection: 'asc',
};

const EMPTY_EMPLOYEE_FORM: EmployeeFormState = {
  employee_code: '',
  full_name: '',
  email: '',
  phone: '',
  birth_date: '',
  gender: '',
  nationality: 'Moçambicana',
  is_foreign: false,
  id_doc_type: 'bi',
  id_doc_number: '',
  id_doc_expiry: '',
  nuit: '',
  inss_number: '',
  dependents_count: '0',
  address: '',
  department_id: '',
  job_title_id: '',
  cost_center_id: '',
  establishment_id: '',
  manager_employee_id: '',
  membership_id: '',
  hire_date: new Date().toISOString().slice(0, 10),
  technical_level: 'basico',
  base_salary: '',
  bank_name: '',
  bank_account_number: '',
  bank_nib: '',
  work_permit_number: '',
  work_permit_expiry: '',
  marital_status: '',
  birthplace: '',
  province: '',
  district: '',
  personal_email: '',
  alt_phone: '',
  professional_category: '',
  education_level: '',
  payment_method: 'transferencia',
  mobile_money_number: '',
  photo_file_id: '',
  status: 'active',
  emergency_contacts: [],
  dependents: [],
};

function maskSensitive(value: string | null | undefined): string {
  if (!value) return '—';
  const normalized = value.replace(/\s+/g, '');
  if (normalized.length <= 4) return '••••';
  return `••••${normalized.slice(-4)}`;
}

async function validateContractDocumentInBrowser(file: File): Promise<File> {
  if (file.size === 0 || file.size > 1024 * 1024) {
    throw new Error('O documento deve ter conteúdo e não pode exceder 1 MB.');
  }
  const bytes = new Uint8Array(await file.slice(0, 8).arrayBuffer());
  let mimeType: string | null = null;
  if (String.fromCharCode(...bytes.slice(0, 5)) === '%PDF-') mimeType = 'application/pdf';
  if (bytes.length >= 8 && [137, 80, 78, 71, 13, 10, 26, 10].every((value, index) => bytes[index] === value)) {
    mimeType = 'image/png';
  }
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) mimeType = 'image/jpeg';
  if (!mimeType) throw new Error('O ficheiro não é um PDF, JPG ou PNG válido.');
  return file.type === mimeType ? file : new File([file], file.name, { type: mimeType });
}

function FormField({
  label,
  error,
  children,
  className = '',
}: {
  label: string;
  error?: string;
  children: ReactNode;
  className?: string;
}) {
  return (
    <label className={`block ${className}`}>
      <span className="block text-[11px] font-medium text-slate-600 mb-1">{label}</span>
      {children}
      {error && <span className="block mt-1 text-[11px] text-red-700">{error}</span>}
    </label>
  );
}

function EmployeeFormFields({
  form,
  onChange,
  lookups,
  errors,
  editing,
  onSubmit,
  onCancel,
  saving,
}: {
  form: EmployeeFormState;
  onChange: (next: EmployeeFormState) => void;
  lookups: EmployeeLookups;
  errors: Record<string, string>;
  editing: boolean;
  onSubmit: (event: FormEvent) => void;
  onCancel: () => void;
  saving: boolean;
}) {
  const inputClass = 'w-full rounded-lg border border-slate-300 px-3 py-2 text-xs min-h-[40px]';
  const set = <K extends keyof EmployeeFormState>(key: K, value: EmployeeFormState[K]) =>
    onChange({ ...form, [key]: value });

  return (
    <form noValidate onSubmit={onSubmit} className="bg-white border border-slate-200 rounded-xl p-5 space-y-6">
      <div className="flex items-center justify-between gap-3">
        <div>
          <p className="text-sm font-semibold text-slate-900">{editing ? 'Editar colaborador' : 'Registar novo colaborador'}</p>
          <p className="mt-1 text-xs text-slate-500">Campos sensíveis vazios mantêm o valor actual na edição.</p>
        </div>
        {editing && (
          <button type="button" onClick={onCancel} className="text-xs font-medium text-slate-600 hover:underline">
            Cancelar edição
          </button>
        )}
      </div>

      <section className="space-y-3">
        <h3 className="text-xs font-bold tracking-wide text-slate-500 uppercase">Pessoais</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <FormField label="Código do colaborador" error={errors.employee_code}>
            <input required={!editing} value={form.employee_code} onChange={(e) => set('employee_code', e.target.value)} className={inputClass} />
          </FormField>
          <FormField label="Nome completo" error={errors.full_name} className="sm:col-span-2">
            <input required={!editing} value={form.full_name} onChange={(e) => set('full_name', e.target.value)} className={inputClass} />
          </FormField>
          <FormField label="Data de nascimento" error={errors.birth_date}>
            <input type="date" value={form.birth_date} onChange={(e) => set('birth_date', e.target.value)} className={inputClass} />
          </FormField>
          <FormField label="Género">
            <select value={form.gender} onChange={(e) => set('gender', e.target.value as EmployeeFormState['gender'])} className={inputClass}>
              <option value="">Não informado</option>
              <option value="M">Masculino</option>
              <option value="F">Feminino</option>
              <option value="outro">Outro</option>
            </select>
          </FormField>
          <FormField label="Estado civil">
            <input value={form.marital_status} onChange={(e) => set('marital_status', e.target.value)} className={inputClass} />
          </FormField>
          <FormField label="Naturalidade">
            <input value={form.birthplace} onChange={(e) => set('birthplace', e.target.value)} className={inputClass} />
          </FormField>
          <FormField label="Dependentes (legado)">
            <input type="number" min="0" value={form.dependents_count} onChange={(e) => set('dependents_count', e.target.value)} className={`${inputClass} font-mono`} />
          </FormField>
          <FormField label="Nacionalidade">
            <input value={form.nationality} onChange={(e) => set('nationality', e.target.value)} className={inputClass} />
          </FormField>
          <label className="flex items-center gap-2 text-xs text-slate-700 min-h-[40px] mt-5">
            <input type="checkbox" checked={form.is_foreign} onChange={(e) => set('is_foreign', e.target.checked)} />
            Trabalhador estrangeiro
          </label>
        </div>
      </section>
      <section className="space-y-3">
        <h3 className="text-xs font-bold tracking-wide text-slate-500 uppercase">Contactos</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <FormField label="E-mail profissional" error={errors.email}>
            <input type="email" value={form.email} onChange={(e) => set('email', e.target.value)} className={inputClass} />
          </FormField>
          <FormField label="E-mail pessoal" error={errors.personal_email}>
            <input type="email" value={form.personal_email} onChange={(e) => set('personal_email', e.target.value)} className={inputClass} />
          </FormField>
          <FormField label="Telefone principal" error={errors.phone}>
            <input value={form.phone} onChange={(e) => set('phone', e.target.value)} className={inputClass} />
          </FormField>
          <FormField label="Telefone alternativo" error={errors.alt_phone}>
            <input value={form.alt_phone} onChange={(e) => set('alt_phone', e.target.value)} className={inputClass} />
          </FormField>
          <FormField label="Província">
            <select value={form.province} onChange={(e) => set('province', e.target.value)} className={inputClass}>
              <option value="">Seleccione</option>
              {MOZAMBIQUE_PROVINCES.map((province) => <option key={province} value={province}>{province}</option>)}
            </select>
          </FormField>
          <FormField label="Distrito">
            <input value={form.district} onChange={(e) => set('district', e.target.value)} className={inputClass} />
          </FormField>
          <FormField label="Morada" className="sm:col-span-2">
            <input value={form.address} onChange={(e) => set('address', e.target.value)} className={inputClass} />
          </FormField>
        </div>
      </section>

      <section className="space-y-3">
        <h3 className="text-xs font-bold tracking-wide text-slate-500 uppercase">Identificação</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <FormField label="Tipo de documento">
            <select value={form.id_doc_type} onChange={(e) => set('id_doc_type', e.target.value as EmployeeFormState['id_doc_type'])} className={inputClass}>
              <option value="bi">BI</option>
              <option value="passaporte">Passaporte</option>
              <option value="dire">DIRE</option>
            </select>
          </FormField>
          <FormField label={editing ? 'Novo nº do documento (vazio mantém)' : 'N.º do documento'} error={errors.id_doc_number}>
            <input required={!editing} value={form.id_doc_number} onChange={(e) => set('id_doc_number', e.target.value)} className={`${inputClass} font-mono`} />
          </FormField>
          <FormField label="Validade do documento" error={errors.id_doc_expiry}>
            <input type="date" value={form.id_doc_expiry} onChange={(e) => set('id_doc_expiry', e.target.value)} className={inputClass} />
          </FormField>
          <FormField label="NUIT (9 dígitos)" error={errors.nuit}>
            <input value={form.nuit} maxLength={9} onChange={(e) => set('nuit', e.target.value.replace(/\D/g, ''))} className={`${inputClass} font-mono`} />
          </FormField>
          <FormField label="N.º INSS">
            <input value={form.inss_number} onChange={(e) => set('inss_number', e.target.value)} className={`${inputClass} font-mono`} />
          </FormField>
          {form.is_foreign && (
            <>
              <FormField label="Autorização de trabalho" error={errors.work_permit_number}>
                <input value={form.work_permit_number} onChange={(e) => set('work_permit_number', e.target.value)} className={inputClass} />
              </FormField>
              <FormField label="Validade da autorização" error={errors.work_permit_expiry}>
                <input type="date" value={form.work_permit_expiry} onChange={(e) => set('work_permit_expiry', e.target.value)} className={inputClass} />
              </FormField>
            </>
          )}
        </div>
      </section>

      <section className="space-y-3">
        <h3 className="text-xs font-bold tracking-wide text-slate-500 uppercase">Organização</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <FormField label={editing ? 'Departamento' : 'Departamento *'} error={errors.department_id}>
            <select required={!editing} value={form.department_id} onChange={(e) => set('department_id', e.target.value)} className={inputClass}>
              <option value="">{editing ? 'Não atribuído' : 'Seleccione o departamento'}</option>
              {lookups.departments.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </FormField>
          <FormField label="Cargo">
            <select value={form.job_title_id} onChange={(e) => set('job_title_id', e.target.value)} className={inputClass}>
              <option value="">Não atribuído</option>
              {lookups.jobTitles.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </FormField>
          <FormField label="Centro de custo">
            <select value={form.cost_center_id} onChange={(e) => set('cost_center_id', e.target.value)} className={inputClass}>
              <option value="">Não atribuído</option>
              {lookups.costCenters.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </FormField>
          <FormField label="Estabelecimento">
            <select value={form.establishment_id} onChange={(e) => set('establishment_id', e.target.value)} className={inputClass}>
              <option value="">Não atribuído</option>
              {lookups.establishments.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </FormField>
          <FormField label="Chefia directa" error={errors.manager_employee_id}>
            <select value={form.manager_employee_id} onChange={(e) => set('manager_employee_id', e.target.value)} className={inputClass}>
              <option value="">Sem chefia</option>
              {lookups.managers.map((item) => <option key={item.id} value={item.id}>{item.full_name}</option>)}
            </select>
          </FormField>
          <FormField label="Utilizador associado">
            <select value={form.membership_id} onChange={(e) => set('membership_id', e.target.value)} className={inputClass}>
              <option value="">Não associado</option>
              {lookups.users.map((item) => <option key={item.id} value={item.id}>{item.full_name} · {item.email}</option>)}
            </select>
          </FormField>
          <FormField label="Data de admissão" error={errors.hire_date}>
            <input required={!editing} type="date" value={form.hire_date} onChange={(e) => set('hire_date', e.target.value)} className={inputClass} />
          </FormField>
          <FormField label="Nível técnico">
            <select value={form.technical_level} onChange={(e) => set('technical_level', e.target.value as TechnicalLevel)} className={inputClass}>
              {TECHNICAL_LEVELS.map((level) => <option key={level} value={level}>{TECHNICAL_LEVEL_LABELS[level]}</option>)}
            </select>
          </FormField>
          <FormField label="Categoria profissional">
            <input value={form.professional_category} onChange={(e) => set('professional_category', e.target.value)} className={inputClass} />
          </FormField>
          <FormField label="Habilitações">
            <input value={form.education_level} onChange={(e) => set('education_level', e.target.value)} className={inputClass} />
          </FormField>
          {editing && (
            <FormField label="Estado">
              <select value={form.status} onChange={(e) => set('status', e.target.value as EmployeeFormState['status'])} className={inputClass}>
                <option value="active">Activo</option>
                <option value="inactive">Inactivo</option>
                <option value="terminated">Terminado</option>
              </select>
            </FormField>
          )}
        </div>
      </section>

      <section className="space-y-3">
        <h3 className="text-xs font-bold tracking-wide text-slate-500 uppercase">Remuneração / Pagamento</h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
          <FormField label="Salário base (MT)" error={errors.base_salary}>
            <input required={!editing} type="number" min="0" step="0.01" value={form.base_salary} onChange={(e) => set('base_salary', e.target.value)} className={`${inputClass} font-mono`} />
          </FormField>
          <FormField label="Método de pagamento">
            <select value={form.payment_method} onChange={(e) => set('payment_method', e.target.value as PaymentMethod)} className={inputClass}>
              {PAYMENT_METHODS.map((method) => <option key={method} value={method}>{PAYMENT_METHOD_LABELS[method]}</option>)}
            </select>
          </FormField>
          <FormField label="Banco">
            <input value={form.bank_name} onChange={(e) => set('bank_name', e.target.value)} className={inputClass} />
          </FormField>
          <FormField label={editing ? 'Nova conta bancária (vazio mantém)' : 'Conta bancária'} error={errors.bank_account_number}>
            <input value={form.bank_account_number} onChange={(e) => set('bank_account_number', e.target.value)} className={`${inputClass} font-mono`} />
          </FormField>
          <FormField label={editing ? 'Novo NIB (vazio mantém)' : 'NIB'} error={errors.bank_nib}>
            <input value={form.bank_nib} onChange={(e) => set('bank_nib', e.target.value)} className={`${inputClass} font-mono`} />
          </FormField>
          {['mpesa', 'emola', 'mkesh'].includes(form.payment_method) && (
            <FormField label="N.º móvel para pagamento" error={errors.mobile_money_number}>
              <input value={form.mobile_money_number} onChange={(e) => set('mobile_money_number', e.target.value)} className={`${inputClass} font-mono`} />
            </FormField>
          )}
          <FormField label="Foto (file_id)">
            <input value={form.photo_file_id} onChange={(e) => set('photo_file_id', e.target.value)} className={`${inputClass} font-mono`} />
          </FormField>
        </div>
      </section>

      <section className="space-y-3">
        <h3 className="text-xs font-bold tracking-wide text-slate-500 uppercase">Dependentes</h3>
        {form.dependents.map((dependent, index) => (
          <div key={index} className="grid grid-cols-1 sm:grid-cols-4 gap-2 border border-slate-200 rounded-lg p-3">
            <input placeholder="Nome" value={dependent.full_name} onChange={(e) => {
              const dependents = [...form.dependents]; dependents[index] = { ...dependent, full_name: e.target.value }; set('dependents', dependents);
            }} className={inputClass} />
            <input placeholder="Parentesco" value={dependent.relationship} onChange={(e) => {
              const dependents = [...form.dependents]; dependents[index] = { ...dependent, relationship: e.target.value }; set('dependents', dependents);
            }} className={inputClass} />
            <input type="date" value={dependent.birth_date} onChange={(e) => {
              const dependents = [...form.dependents]; dependents[index] = { ...dependent, birth_date: e.target.value }; set('dependents', dependents);
            }} className={inputClass} />
            <button type="button" onClick={() => set('dependents', form.dependents.filter((_, i) => i !== index))} className="text-xs text-red-700">Remover</button>
          </div>
        ))}
        <button type="button" onClick={() => set('dependents', [...form.dependents, { full_name: '', relationship: '', birth_date: '' }])} className="text-xs font-semibold text-brand-700">
          + Adicionar dependente
        </button>
      </section>

      <section className="space-y-3">
        <h3 className="text-xs font-bold tracking-wide text-slate-500 uppercase">Contacto de emergência</h3>
        {form.emergency_contacts.map((contact, index) => (
          <div key={index} className="grid grid-cols-1 sm:grid-cols-4 gap-2 border border-slate-200 rounded-lg p-3">
            <input placeholder="Nome" value={contact.full_name} onChange={(e) => {
              const emergency_contacts = [...form.emergency_contacts]; emergency_contacts[index] = { ...contact, full_name: e.target.value }; set('emergency_contacts', emergency_contacts);
            }} className={inputClass} />
            <input placeholder="Parentesco" value={contact.relationship} onChange={(e) => {
              const emergency_contacts = [...form.emergency_contacts]; emergency_contacts[index] = { ...contact, relationship: e.target.value }; set('emergency_contacts', emergency_contacts);
            }} className={inputClass} />
            <input placeholder="Telefone" value={contact.phone} onChange={(e) => {
              const emergency_contacts = [...form.emergency_contacts]; emergency_contacts[index] = { ...contact, phone: e.target.value }; set('emergency_contacts', emergency_contacts);
            }} className={inputClass} />
            <button type="button" onClick={() => set('emergency_contacts', form.emergency_contacts.filter((_, i) => i !== index))} className="text-xs text-red-700">Remover</button>
          </div>
        ))}
        <button type="button" onClick={() => set('emergency_contacts', [...form.emergency_contacts, { full_name: '', relationship: '', phone: '' }])} className="text-xs font-semibold text-brand-700">
          + Adicionar contacto
        </button>
      </section>

      <div className="flex justify-end gap-2">
        <button type="button" disabled={saving} onClick={onCancel} className="px-4 py-2 text-xs font-semibold border border-slate-300 rounded-lg disabled:opacity-50">Cancelar</button>
        <button type="submit" disabled={saving} className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 disabled:opacity-50 min-h-[40px]">
          {saving ? 'A guardar…' : editing ? 'Guardar alterações' : 'Registar colaborador'}
        </button>
      </div>
    </form>
  );
}

export function PeopleView({
  session,
  activeTab,
  onTabChange,
}: {
  session: SessionContext;
  activeTab: PeopleTab;
  onTabChange: (tab: PeopleTab) => void;
}) {
  const perms = session.permissions?.pessoas;
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error' | 'warning'; text: string } | null>(null);
  const [calcModal, setCalcModal] = useState<CalculationExplanation | null>(null);

  // M2
  const [employees, setEmployees] = useState<EmployeeRecord[]>([]);
  const [quota, setQuota] = useState<ForeignQuotaSummary | null>(null);
  const [expiringDocs, setExpiringDocs] = useState<Array<{ employee_id: string; full_name: string; label: string; expiry_date: string; days_left: number }>>([]);
  const [empForm, setEmpForm] = useState<EmployeeFormState>({ ...EMPTY_EMPLOYEE_FORM });
  const [employeeFormOpen, setEmployeeFormOpen] = useState(false);
  const [employeeFormError, setEmployeeFormError] = useState<string | null>(null);
  const [employeeSaving, setEmployeeSaving] = useState(false);
  const [editingEmployeeId, setEditingEmployeeId] = useState<string | null>(null);
  const [employeeFieldErrors, setEmployeeFieldErrors] = useState<Record<string, string>>({});
  const [lookups, setLookups] = useState<EmployeeLookups>({
    departments: [],
    jobTitles: [],
    costCenters: [],
    establishments: [],
    managers: [],
    users: [],
  });
  const [selectedEmpId, setSelectedEmpId] = useState<string | null>(null);
  const [empDetail, setEmpDetail] = useState<{
    employee: EmployeeRecord;
    history: Array<{ id: string; effective_date: string; change_type: string; previous_salary: string | null; new_salary: string | null; reason: string | null }>;
    documents: Array<{ id: string; doc_type: EmployeeDocType; doc_last4: string | null; issue_date: string | null; expiry_date: string | null; file_id: string | null; notes: string | null }>;
    emergencyContacts: Array<{ id: string; full_name: string; relationship: string; phone: string }>;
    dependents: Array<{ id: string; full_name: string; relationship: string; birth_date: string | null }>;
  } | null>(null);
  const [docForm, setDocForm] = useState({ doc_type: 'bi' as EmployeeDocType, doc_number: '', issue_date: '', expiry_date: '', notes: '', file_id: '' });
  const [employeeImportPreview, setEmployeeImportPreview] = useState<{
    validRows: Array<{ rowNumber: number; data: Record<string, unknown> }>;
    errors: Array<{ rowNumber: number; message: string }>;
    ignoredExisting: Array<{ rowNumber: number; employee_code: string }>;
  } | null>(null);
  const [employeeImportLoading, setEmployeeImportLoading] = useState(false);
  const [employeeImportStage, setEmployeeImportStage] = useState<'preview' | 'commit' | null>(null);
  const [employeeActionsOpen, setEmployeeActionsOpen] = useState(false);

  // Contratos
  const [contracts, setContracts] = useState<ContractRecord[]>([]);
  const [contractTotal, setContractTotal] = useState(0);
  const [contractPage, setContractPage] = useState(1);
  const [contractIndicators, setContractIndicators] = useState<ContractIndicators>({
    total: 0,
    active: 0,
    ending_30: 0,
    expired: 0,
    permanent: 0,
    probation: 0,
    without_document: 0,
  });
  const [contractFilters, setContractFilters] = useState(CONTRACT_FILTERS_EMPTY);
  const [contractEmployees, setContractEmployees] = useState<ContractEmployeeOption[]>([]);
  const [contractEmployeeSearch, setContractEmployeeSearch] = useState('');
  const [contractAlerts, setContractAlerts] = useState<ContractAlertRecord[]>([]);
  const [contractAlertsCount, setContractAlertsCount] = useState(0);
  const [contractAlertsOpen, setContractAlertsOpen] = useState(false);
  const [showResolvedContractAlerts, setShowResolvedContractAlerts] = useState(false);
  const [contractDrawerOpen, setContractDrawerOpen] = useState(false);
  const [contractEditingId, setContractEditingId] = useState<string | null>(null);
  const [contractSaving, setContractSaving] = useState(false);
  const [contractFormError, setContractFormError] = useState<string | null>(null);
  const [contractDocumentBusy, setContractDocumentBusy] = useState(false);
  const [contractPreferenceBusy, setContractPreferenceBusy] = useState<Record<string, boolean>>({});
  const [contractViewTarget, setContractViewTarget] = useState<ContractRecord | null>(null);
  const [contractTerminationTarget, setContractTerminationTarget] = useState<ContractRecord | null>(null);
  const [contractTerminationForm, setContractTerminationForm] = useState({
    termination_date: maputoToday(),
    reason: '',
  });
  const [massImportOpen, setMassImportOpen] = useState(false);
  const [massSpreadsheet, setMassSpreadsheet] = useState<File | null>(null);
  const [massPreview, setMassPreview] = useState<ContractImportPreview | null>(null);
  const [massBusy, setMassBusy] = useState(false);
  const [contractForm, setContractForm] = useState({
    employee_id: '',
    contract_type: 'prazo_certo' as 'sem_termo' | 'prazo_certo' | 'prazo_incerto',
    start_date: maputoToday(),
    end_date: '',
    justification: '',
    work_location: '',
    salary_periodicity: 'mensal' as 'mensal' | 'quinzenal' | 'semanal',
    probation_in_writing: false,
    probation_duration_value: '',
    probation_duration_unit: 'dias' as 'dias' | 'meses',
    weekly_hours: '48',
    base_salary: '',
    notes: '',
  });
  const [amendContractId, setAmendContractId] = useState<string | null>(null);
  const [amendForm, setAmendForm] = useState({
    amendment_type: 'renovacao' as 'renovacao' | 'adenda' | 'ajuste_salarial' | 'alteracao_cargo',
    effective_date: maputoToday(),
    new_end_date: '',
    new_base_salary: '',
    summary: '',
  });

  // M3
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const [attendanceClosed, setAttendanceClosed] = useState<{ closed_at: string; total_records: number; total_absences: number } | null>(null);
  const [attendanceRows, setAttendanceRows] = useState<Array<{
    id: string;
    employee_id: string;
    employee_name: string;
    work_date: string;
    shift_id: string | null;
    status: AttendanceStatus;
    check_in: string | null;
    check_out: string | null;
    worked_hours: string;
    night_hours: string;
    late_minutes: number;
    source: string;
    notes: string | null;
    correction_reason: string | null;
  }>>([]);
  const [overtimeRows, setOvertimeRows] = useState<Array<{ id: string; employee_name: string; work_date: string; hours: string; category: string; status: string; limit_warning: string | null }>>([]);
  const [shifts, setShifts] = useState<Array<{ id: string; code: string; name: string; start_time: string; end_time: string; is_night_shift: boolean }>>([]);
  const [shiftForm, setShiftForm] = useState({ code: '', name: '', start_time: '08:00', end_time: '17:00', is_night_shift: false });
  const [attForm, setAttForm] = useState({
    employee_id: '',
    work_date: new Date().toISOString().slice(0, 10),
    shift_id: '',
    status: 'presente' as AttendanceStatus,
    check_in: '08:00',
    check_out: '17:00',
    worked_hours: '8',
    night_hours: '0',
    late_minutes: '0',
    notes: '',
    correction_reason: '',
  });
  const [otForm, setOtForm] = useState({
    employee_id: '',
    work_date: new Date().toISOString().slice(0, 10),
    hours: '2',
    category: 'normal_50' as 'normal_50' | 'apos_20h_100' | 'excepcional_100',
    reason: '',
  });
  const [attPreview, setAttPreview] = useState<{
    source: 'excel_import' | 'zkteco_file';
    validRows: Array<{
      rowNumber: number;
      employee_id: string;
      employee_code: string;
      employee_name: string;
      work_date: string;
      status: AttendanceStatus;
      check_in: string | null;
      check_out: string | null;
      worked_hours: number;
      night_hours: number;
      late_minutes: number;
      notes: string | null;
      will_update: boolean;
    }>;
    errors: Array<{ rowNumber: number; message: string }>;
  } | null>(null);
  const [attCommitting, setAttCommitting] = useState(false);

  // M4
  const [leaveRequests, setLeaveRequests] = useState<Array<{
    id: string;
    employee_name: string;
    employee_code?: string;
    department_id?: string | null;
    department_name?: string | null;
    leave_type: LeaveType;
    start_date: string;
    end_date: string;
    days_requested: string;
    business_days?: number;
    status: string;
    reason: string | null;
    created_at?: string;
    approved_at?: string | null;
  }>>([]);
  const [leaveBalances, setLeaveBalances] = useState<Array<{ employee_id: string; full_name: string; entitledDays: number; usedDays: number; availableDays: number; explanation: CalculationExplanation }>>([]);
  const [holidays, setHolidays] = useState<Array<{ id: string; holiday_date: string; name: string; is_national: boolean }>>([]);
  const [leaveSubview, setLeaveSubview] = useState<'requests' | 'balances' | 'calendar' | 'history'>('requests');
  const [leaveFormOpen, setLeaveFormOpen] = useState(false);
  const [leaveSearch, setLeaveSearch] = useState('');
  const [leaveStatusFilter, setLeaveStatusFilter] = useState('');
  const [leaveDepartmentFilter, setLeaveDepartmentFilter] = useState('');
  const [leaveMonth, setLeaveMonth] = useState(maputoToday().slice(0, 7));
  const [leaveDetailTarget, setLeaveDetailTarget] = useState<(typeof leaveRequests)[number] | null>(null);
  const [leaveForm, setLeaveForm] = useState({
    employee_id: '',
    leave_type: 'ferias' as LeaveType,
    start_date: maputoToday(),
    end_date: maputoToday(),
    days_requested: '1',
    reason: '',
  });
  const [holidayForm, setHolidayForm] = useState({ holiday_date: '', name: '' });

  const loadEmployees = useCallback(async () => {
    const res = await apiRequest<{
      employees: EmployeeRecord[];
      foreignQuota: ForeignQuotaSummary;
      expiringDocs: typeof expiringDocs;
    }>('/api/hr/employees');
    setEmployees(res.employees);
    setQuota(res.foreignQuota);
    setExpiringDocs(res.expiringDocs);
  }, []);

  const loadLookups = useCallback(async () => {
    setLookups(await apiRequest<EmployeeLookups>('/api/hr/lookups'));
  }, []);

  const loadContracts = useCallback(async () => {
    const query = new URLSearchParams({
      page: String(contractPage),
      pageSize: '25',
      ...contractFilters,
    });
    const [pageData, alertData, pendingAlertData] = await Promise.all([
      apiRequest<{
        items: ContractRecord[];
        total: number;
        indicators: ContractIndicators;
      }>(`/api/hr/contracts?${query.toString()}`),
      apiRequest<{ alerts: ContractAlertRecord[]; pendingCount?: number }>(
        `/api/hr/contracts/alerts${showResolvedContractAlerts ? '?status=resolvido' : ''}`
      ),
      showResolvedContractAlerts
        ? apiRequest<{ alerts: ContractAlertRecord[]; pendingCount?: number }>('/api/hr/contracts/alerts')
        : Promise.resolve(null),
    ]);
    setContracts(pageData.items);
    setContractTotal(pageData.total);
    setContractIndicators(pageData.indicators);
    setContractAlerts(alertData.alerts);
    setContractAlertsCount(
      pendingAlertData?.pendingCount ?? alertData.pendingCount ?? 0
    );
  }, [contractFilters, contractPage, showResolvedContractAlerts]);

  const loadContractEmployees = useCallback(async (search: string) => {
    const query = new URLSearchParams();
    if (search.trim()) query.set('search', search.trim());
    const results = await apiRequest<ContractEmployeeOption[]>(
      `/api/hr/contracts/employees${query.size ? `?${query.toString()}` : ''}`
    );
    setContractEmployees(results);
  }, []);

  const loadTab = useCallback(async (tab: PeopleTab) => {
    setLoading(true);
    setMessage(null);
    try {
      if (tab === 'contratos') {
        await Promise.all([loadContracts(), loadLookups()]);
        return;
      }
      await loadEmployees();
      if (tab === 'colaboradores') {
        await loadLookups();
      }
      if (tab === 'assiduidade') {
        const [att, sh] = await Promise.all([
          apiRequest<{
            closed: typeof attendanceClosed;
            records: typeof attendanceRows;
            overtimeRequests: typeof overtimeRows;
          }>(`/api/hr/attendance?month=${month}`),
          apiRequest<typeof shifts>('/api/hr/shifts'),
        ]);
        setAttendanceClosed(att.closed);
        setAttendanceRows(att.records);
        setOvertimeRows(att.overtimeRequests);
        setShifts(sh);
      } else if (tab === 'ferias') {
        const data = await apiRequest<{
          requests: typeof leaveRequests;
          balances: typeof leaveBalances;
          holidays: typeof holidays;
        }>('/api/hr/leaves');
        setLeaveRequests(data.requests);
        setLeaveBalances(data.balances);
        setHolidays(data.holidays);
      }
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao carregar dados de Pessoas.' });
    } finally {
      setLoading(false);
    }
  }, [loadContracts, loadEmployees, loadLookups, month]);

  async function previewEmployeeImport(file: File) {
    setEmployeeImportLoading(true);
    setEmployeeImportStage('preview');
    setMessage(null);
    try {
      const formData = new FormData();
      formData.append('file', file);
      const preview = await apiRequest<{
        validRows: Array<{ rowNumber: number; data: Record<string, unknown> }>;
        errors: Array<{ rowNumber: number; message: string }>;
        ignoredExisting: Array<{ rowNumber: number; employee_code: string }>;
      }>('/api/hr/employees/import-preview', {
        method: 'POST',
        body: formData,
      });
      setEmployeeImportPreview(preview);
      setMessage({
        tone: preview.errors.length > 0 ? 'warning' : 'success',
        text: `${preview.validRows.length} linha(s) pronta(s), ${preview.errors.length} erro(s), ${preview.ignoredExisting.length} código(s) existente(s) ignorado(s).`,
      });
    } catch (err) {
      setEmployeeImportPreview(null);
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao ler o ficheiro.' });
    } finally {
      setEmployeeImportLoading(false);
      setEmployeeImportStage(null);
    }
  }

  async function commitEmployeeImport() {
    if (!employeeImportPreview || employeeImportPreview.validRows.length === 0) return;
    setEmployeeImportLoading(true);
    setEmployeeImportStage('commit');
    setMessage(null);
    try {
      const result = await apiRequest<{ inserted: number; skippedExisting: number }>(
        '/api/hr/employees/import-commit',
        {
          method: 'POST',
          body: JSON.stringify({
            rows: employeeImportPreview.validRows.map((row) => row.data),
          }),
        }
      );
      setEmployeeImportPreview(null);
      setMessage({
        tone: 'success',
        text: `${result.inserted} colaborador(es) importado(s). ${result.skippedExisting} código(s) existente(s) ignorado(s).`,
      });
      await loadTab('colaboradores');
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao importar colaboradores.' });
    } finally {
      setEmployeeImportLoading(false);
      setEmployeeImportStage(null);
    }
  }

  useEffect(() => {
    void loadTab(activeTab);
  }, [activeTab, loadTab]);

  useEffect(() => {
    if (activeTab !== 'contratos' || !contractDrawerOpen) return;
    const timer = window.setTimeout(() => {
      void loadContractEmployees(contractEmployeeSearch).catch((err) => {
        setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao procurar colaboradores.' });
      });
    }, 250);
    return () => window.clearTimeout(timer);
  }, [activeTab, contractDrawerOpen, contractEmployeeSearch, loadContractEmployees]);

  function openContractForm(contract?: ContractRecord) {
    if (contract && !['sem_termo', 'prazo_certo', 'prazo_incerto'].includes(contract.contract_type)) {
      setMessage({ tone: 'error', text: 'Este registo pertence a uma modalidade antiga e não pode ser alterado neste formulário.' });
      return;
    }
    setContractFormError(null);
    setContractEditingId(contract?.id ?? null);
    setContractForm(contract ? {
      employee_id: contract.employee_id,
      contract_type: contract.contract_type === 'prazo_certo' || contract.contract_type === 'prazo_incerto'
        ? contract.contract_type
        : 'sem_termo',
      start_date: String(contract.start_date).slice(0, 10),
      end_date: contract.end_date ? String(contract.end_date).slice(0, 10) : '',
      justification: contract.justification ?? '',
      work_location: contract.work_location ?? '',
      salary_periodicity: contract.salary_periodicity ?? 'mensal',
      probation_in_writing: contract.probation_in_writing,
      probation_duration_value: contract.probation_duration_value ? String(contract.probation_duration_value) : '',
      probation_duration_unit: contract.probation_duration_unit ?? 'dias',
      weekly_hours: String(contract.weekly_hours),
      base_salary: String(contract.base_salary),
      notes: contract.notes ?? '',
    } : {
      employee_id: '',
      contract_type: 'prazo_certo',
      start_date: maputoToday(),
      end_date: '',
      justification: '',
      work_location: '',
      salary_periodicity: 'mensal',
      probation_in_writing: false,
      probation_duration_value: '',
      probation_duration_unit: 'dias',
      weekly_hours: '48',
      base_salary: '',
      notes: '',
    });
    setContractEmployeeSearch(contract ? `${contract.employee_name ?? ''} ${contract.employee_code ?? ''}`.trim() : '');
    setContractDrawerOpen(true);
  }

  async function saveContract(e: FormEvent) {
    e.preventDefault();
    setContractSaving(true);
    setContractFormError(null);
    try {
      const payload = {
        ...contractForm,
        end_date: contractForm.contract_type === 'prazo_certo' ? contractForm.end_date || null : null,
        weekly_hours: Number(contractForm.weekly_hours),
        base_salary: Number(contractForm.base_salary),
        probation_duration_value: contractForm.probation_in_writing
          ? Number(contractForm.probation_duration_value)
          : null,
        probation_duration_unit: contractForm.probation_in_writing
          ? contractForm.probation_duration_unit
          : null,
      };
      await apiRequest(
        contractEditingId ? `/api/hr/contracts/${contractEditingId}` : '/api/hr/contracts',
        {
          method: contractEditingId ? 'PATCH' : 'POST',
          body: JSON.stringify(payload),
        }
      );
      setContractDrawerOpen(false);
      await loadTab('contratos');
      setMessage({ tone: 'success', text: contractEditingId ? 'Contrato actualizado.' : 'Contrato criado.' });
    } catch (err) {
      setContractFormError(err instanceof Error ? err.message : 'Não foi possível gravar o contrato.');
    } finally {
      setContractSaving(false);
    }
  }

  async function uploadContractDocument(contractId: string, file: File | null): Promise<boolean> {
    if (!file) return false;
    setContractDocumentBusy(true);
    setMessage(null);
    try {
      const validatedFile = await validateContractDocumentInBrowser(file);
      const formData = new FormData();
      formData.append('file', validatedFile);
      await apiRequest(`/api/hr/contracts/${contractId}/document`, { method: 'POST', body: formData });
      await loadTab(activeTab);
      setMessage({ tone: 'success', text: 'Documento do contrato anexado.' });
      return true;
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Não foi possível anexar o documento.' });
      return false;
    } finally {
      setContractDocumentBusy(false);
    }
  }

  async function previewContractImport() {
    if (!massSpreadsheet) {
      setMessage({ tone: 'error', text: 'Seleccione o ficheiro Excel com os dados dos contratos.' });
      return;
    }
    setMassBusy(true);
    setMassPreview(null);
    setMessage(null);
    try {
      const formData = new FormData();
      formData.append('spreadsheet', massSpreadsheet);
      const result = await apiRequest<ContractImportPreview>('/api/hr/contracts/import-preview', {
        method: 'POST',
        body: formData,
      });
      setMassPreview(result);
      setMessage({
        tone: result.errors.length ? 'warning' : 'success',
        text: `${result.contractCount} contrato(s) prontos para revisão.`,
      });
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Não foi possível pré-visualizar os ficheiros.' });
    } finally {
      setMassBusy(false);
    }
  }

  async function commitContractImport() {
    if (!massPreview || massPreview.errors.length > 0) return;
    setMassBusy(true);
    setMessage(null);
    try {
      const formData = new FormData();
      if (massSpreadsheet) formData.append('spreadsheet', massSpreadsheet);
      const result = await apiRequest<{ contractsCreated: number; documentsAttached: number }>(
        '/api/hr/contracts/import-commit',
        { method: 'POST', body: formData }
      );
      setMassImportOpen(false);
      setMassSpreadsheet(null);
      setMassPreview(null);
      setMessage({
        tone: 'success',
        text: `${result.contractsCreated} contrato(s) gravados.`,
      });
      await loadTab('contratos');
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Não foi possível confirmar a importação.' });
    } finally {
      setMassBusy(false);
    }
  }

  async function changeContractAlertStatus(alert: ContractAlertRecord, status: 'por_tratar' | 'resolvido') {
    try {
      await apiRequest(`/api/hr/contracts/alerts/${alert.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      await loadContracts();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Não foi possível actualizar o alerta.' });
    }
  }

  async function decideLeaveRequest(id: string, decision: 'approved' | 'rejected') {
    try {
      await apiRequest(`/api/hr/leaves/${id}/decide`, {
        method: 'POST',
        body: JSON.stringify({ decision }),
      });
      await loadTab('ferias');
      setMessage({
        tone: 'success',
        text: decision === 'approved' ? 'Solicitação aprovada e saldo actualizado.' : 'Solicitação rejeitada.',
      });
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Não foi possível decidir a solicitação.' });
    }
  }

  async function updateContractPreference(
    contract: ContractRecord,
    preference: { auto_renewal_enabled?: boolean; alerts_enabled?: boolean }
  ) {
    setContractPreferenceBusy((current) => ({ ...current, [contract.id]: true }));
    try {
      await apiRequest(`/api/hr/contracts/${contract.id}/settings`, {
        method: 'PATCH',
        body: JSON.stringify(preference),
      });
      await loadContracts();
      setMessage({ tone: 'success', text: 'Preferência do contrato actualizada.' });
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Não foi possível actualizar a preferência.' });
    } finally {
      setContractPreferenceBusy((current) => ({ ...current, [contract.id]: false }));
    }
  }

  async function openContractDocument(fileId: string | null | undefined, filename: string | null | undefined) {
    if (!fileId) return;
    try {
      await downloadProtectedFile(
        `/api/files/${fileId}`,
        filename ?? 'documento-contrato.pdf'
      );
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Não foi possível abrir o documento.' });
    }
  }

  async function openEmployeeDetail(id: string) {
    setSelectedEmpId(id);
    const data = await apiRequest<NonNullable<typeof empDetail>>(`/api/hr/employees/${id}/history`);
    setEmpDetail(data);
  }

  function validateEmployeeForm(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (!empForm.employee_code.trim()) errors.employee_code = 'Código obrigatório.';
    if (empForm.full_name.trim().length < 2) errors.full_name = 'Nome completo obrigatório.';
    if (!/^\d{4}-\d{2}-\d{2}$/.test(empForm.hire_date)) errors.hire_date = 'Data de admissão obrigatória.';
    if (!editingEmployeeId && !empForm.department_id) errors.department_id = 'Seleccione o departamento do colaborador.';
    if (empForm.nuit && !/^\d{9}$/.test(empForm.nuit)) errors.nuit = 'O NUIT deve ter 9 dígitos.';
    if (empForm.email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(empForm.email)) errors.email = 'E-mail inválido.';
    if (empForm.personal_email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(empForm.personal_email)) errors.personal_email = 'E-mail inválido.';
    const phonePattern = /^(?:\+?[1-9]\d{7,14}|(?:2|8)\d{7})$/;
    if (empForm.phone && !phonePattern.test(empForm.phone.replace(/[()\s-]/g, ''))) errors.phone = 'Telefone moçambicano ou internacional inválido.';
    if (empForm.alt_phone && !phonePattern.test(empForm.alt_phone.replace(/[()\s-]/g, ''))) errors.alt_phone = 'Telefone alternativo inválido.';
    if (['mpesa', 'emola', 'mkesh'].includes(empForm.payment_method) && !empForm.mobile_money_number.trim()) {
      errors.mobile_money_number = 'Número móvel obrigatório para este método.';
    }
    if (editingEmployeeId && empForm.manager_employee_id === editingEmployeeId) {
      errors.manager_employee_id = 'A chefia não pode ser o próprio colaborador.';
    }
    if (empForm.is_foreign && empForm.work_permit_expiry && empForm.work_permit_expiry <= empForm.hire_date) {
      errors.work_permit_expiry = 'A validade deve ser posterior à admissão.';
    }
    if (!editingEmployeeId && empForm.id_doc_number.trim().length < 4) errors.id_doc_number = 'Indique um número de documento válido.';
    const salary = Number(empForm.base_salary);
    if (!empForm.base_salary.trim() || !Number.isFinite(salary) || salary < 0) {
      errors.base_salary = 'Indique um salário base válido.';
    }
    return errors;
  }

  async function handleSaveEmployee(e: FormEvent) {
    e.preventDefault();
    const errors = validateEmployeeForm();
    setEmployeeFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      setEmployeeFormError('Corrija os campos assinalados antes de guardar.');
      return;
    }

    setEmployeeSaving(true);
    setEmployeeFormError(null);
    try {
      const payload = {
        ...empForm,
        dependents_count: Number(empForm.dependents_count) || 0,
        base_salary: Number(empForm.base_salary) || 0,
        email: empForm.email || null,
        phone: empForm.phone || null,
        birth_date: empForm.birth_date || null,
        gender: empForm.gender || null,
        id_doc_expiry: empForm.id_doc_expiry || null,
        nuit: empForm.nuit || null,
        inss_number: empForm.inss_number || null,
        address: empForm.address || null,
        department_id: empForm.department_id || null,
        job_title_id: empForm.job_title_id || null,
        cost_center_id: empForm.cost_center_id || null,
        establishment_id: empForm.establishment_id || null,
        manager_employee_id: empForm.manager_employee_id || null,
        membership_id: empForm.membership_id || null,
        bank_name: empForm.bank_name || null,
        bank_account_number: empForm.bank_account_number || null,
        bank_nib: empForm.bank_nib || null,
        work_permit_number: empForm.work_permit_number || null,
        work_permit_expiry: empForm.work_permit_expiry || null,
        marital_status: empForm.marital_status || null,
        birthplace: empForm.birthplace || null,
        province: empForm.province || null,
        district: empForm.district || null,
        personal_email: empForm.personal_email || null,
        alt_phone: empForm.alt_phone || null,
        professional_category: empForm.professional_category || null,
        education_level: empForm.education_level || null,
        mobile_money_number: empForm.mobile_money_number || null,
        photo_file_id: empForm.photo_file_id || null,
        dependents: empForm.dependents.map((item) => ({ ...item, birth_date: item.birth_date || null })),
      };
      if (editingEmployeeId) {
        await apiRequest(`/api/hr/employees/${editingEmployeeId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
      } else {
        await apiRequest('/api/hr/employees', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
      }
      setEmpForm({ ...EMPTY_EMPLOYEE_FORM });
      setEditingEmployeeId(null);
      setEmployeeFieldErrors({});
      setEmployeeFormOpen(false);
      await loadTab('colaboradores');
      setMessage({ tone: 'success', text: editingEmployeeId ? 'Colaborador actualizado.' : 'Colaborador registado.' });
    } catch (err) {
      setEmployeeFormError(err instanceof Error ? err.message : 'Erro ao guardar colaborador.');
    } finally {
      setEmployeeSaving(false);
    }
  }

  async function startEditingEmployee(employee: EmployeeRecord) {
    const detail = await apiRequest<NonNullable<typeof empDetail>>(`/api/hr/employees/${employee.id}/history`);
    setEmpDetail(detail);
    setEditingEmployeeId(employee.id);
    setEmployeeFormOpen(true);
    setSelectedEmpId(null);
    setEmployeeFieldErrors({});
    setEmployeeFormError(null);
    setEmpForm({
      ...EMPTY_EMPLOYEE_FORM,
      employee_code: detail.employee.employee_code,
      full_name: detail.employee.full_name,
      email: detail.employee.email ?? '',
      phone: detail.employee.phone ?? '',
      birth_date: detail.employee.birth_date ?? '',
      gender: (detail.employee.gender as EmployeeFormState['gender']) ?? '',
      nationality: detail.employee.nationality,
      is_foreign: detail.employee.is_foreign,
      id_doc_type: detail.employee.id_doc_type,
      id_doc_expiry: detail.employee.id_doc_expiry ?? '',
      nuit: detail.employee.nuit ?? '',
      inss_number: detail.employee.inss_number ?? '',
      dependents_count: String(detail.employee.dependents_count),
      address: detail.employee.address ?? '',
      department_id: detail.employee.department_id ?? '',
      job_title_id: detail.employee.job_title_id ?? '',
      cost_center_id: detail.employee.cost_center_id ?? '',
      establishment_id: detail.employee.establishment_id ?? '',
      manager_employee_id: detail.employee.manager_employee_id ?? '',
      membership_id: detail.employee.membership_id ?? '',
      hire_date: detail.employee.hire_date,
      technical_level: detail.employee.technical_level,
      base_salary: detail.employee.base_salary,
      bank_name: detail.employee.bank_name ?? '',
      work_permit_number: detail.employee.work_permit_number ?? '',
      work_permit_expiry: detail.employee.work_permit_expiry ?? '',
      marital_status: detail.employee.marital_status ?? '',
      birthplace: detail.employee.birthplace ?? '',
      province: detail.employee.province ?? '',
      district: detail.employee.district ?? '',
      personal_email: detail.employee.personal_email ?? '',
      alt_phone: detail.employee.alt_phone ?? '',
      professional_category: detail.employee.professional_category ?? '',
      education_level: detail.employee.education_level ?? '',
      payment_method: detail.employee.payment_method,
      mobile_money_number: detail.employee.mobile_money_number ?? '',
      photo_file_id: detail.employee.photo_file_id ?? '',
      status: detail.employee.status,
      emergency_contacts: detail.emergencyContacts,
      dependents: detail.dependents.map((item) => ({ ...item, birth_date: item.birth_date ?? '' })),
    });
  }

  const selectedContractEmployee = contractEmployees.find((employee) => employee.id === contractForm.employee_id);
  const contractPageSize = 25;
  const contractPageCount = Math.max(1, Math.ceil(contractTotal / contractPageSize));
  const selectedProbationMaximum = selectedContractEmployee
    ? getProbationMaximum({
      contractType: contractForm.contract_type,
      technicalLevel: selectedContractEmployee.technical_level,
      startDate: contractForm.start_date,
      endDate: contractForm.end_date || null,
    })
    : null;
  const probationEndPreview = (() => {
    if (!contractForm.probation_in_writing || !contractForm.probation_duration_value) return null;
    try {
      return calculateProbationEndDate(
        contractForm.start_date,
        Number(contractForm.probation_duration_value),
        contractForm.probation_duration_unit
      );
    } catch {
      return null;
    }
  })();
  const employeeDashboardToday = maputoToday();
  const activeEmployees = employees.filter((employee) => employee.status === 'active');
  const inactiveEmployees = employees.filter((employee) => employee.status === 'inactive');
  const terminatedEmployees = employees.filter((employee) => employee.status === 'terminated');
  const monthlyBasePayroll = activeEmployees.reduce((sum, employee) => sum + (Number(employee.base_salary) || 0), 0);
  const averageBaseSalary = activeEmployees.length ? monthlyBasePayroll / activeEmployees.length : 0;
  const activeHiresLast30Days = activeEmployees.filter((employee) => {
    const daysSinceHire = daysBetween(String(employee.hire_date).slice(0, 10), employeeDashboardToday);
    return daysSinceHire >= 0 && daysSinceHire <= 30;
  }).length;
  const paymentDetailsMissing = activeEmployees.filter((employee) => (
    employee.payment_method === 'transferencia'
      ? !employee.bank_account_last4 || !employee.bank_nib_last4
      : ['mpesa', 'emola', 'mkesh'].includes(employee.payment_method)
        ? !employee.mobile_money_number?.trim()
        : false
  )).length;
  const departmentCounts = new Map<string, number>();
  for (const employee of activeEmployees) {
    const departmentName = employee.department_name?.trim() || 'Sem departamento';
    departmentCounts.set(departmentName, (departmentCounts.get(departmentName) ?? 0) + 1);
  }
  const topDepartments = [...departmentCounts.entries()]
    .sort((left, right) => right[1] - left[1] || left[0].localeCompare(right[0], 'pt'))
    .slice(0, 5);
  const topDepartmentCount = Math.max(1, ...topDepartments.map(([, count]) => count));
  const currentMonth = employeeDashboardToday.slice(0, 7).split('-').map(Number);
  const hiringTrend = Array.from({ length: 6 }, (_, index) => {
    const monthDate = new Date(Date.UTC(currentMonth[0], currentMonth[1] - 1 - (5 - index), 1));
    const monthKey = monthDate.toISOString().slice(0, 7);
    return {
      month: new Intl.DateTimeFormat('pt-MZ', { month: 'short', year: '2-digit', timeZone: 'UTC' })
        .format(monthDate)
        .replace('.', ''),
      count: employees.filter((employee) => String(employee.hire_date).slice(0, 7) === monthKey).length,
    };
  });
  const maxMonthlyHires = Math.max(1, ...hiringTrend.map((month) => month.count));
  const genderCounts = [
    { label: 'Mulheres', count: activeEmployees.filter((employee) => employee.gender === 'F').length, color: 'bg-fuchsia-500' },
    { label: 'Homens', count: activeEmployees.filter((employee) => employee.gender === 'M').length, color: 'bg-sky-500' },
    { label: 'Outro / não informado', count: activeEmployees.filter((employee) => employee.gender !== 'F' && employee.gender !== 'M').length, color: 'bg-slate-400' },
  ];
  const activeDepartmentCount = new Set(
    activeEmployees.map((employee) => employee.department_id).filter((departmentId): departmentId is string => Boolean(departmentId))
  ).size;
  const employeesWithExpiringDocuments = new Set(expiringDocs.map((document) => document.employee_id));
  const employeesNeedingFollowUp = activeEmployees.filter((employee) => (
    !employee.department_id
    || employeesWithExpiringDocuments.has(employee.id)
    || (employee.payment_method === 'transferencia'
      ? !employee.bank_account_last4 || !employee.bank_nib_last4
      : ['mpesa', 'emola', 'mkesh'].includes(employee.payment_method)
        ? !employee.mobile_money_number?.trim()
        : false)
  )).length;
  const leaveHolidayDates = holidays.map((holiday) => holiday.holiday_date.slice(0, 10));
  const leaveBusinessDaysPreview = leaveForm.leave_type === 'ferias'
    ? countLeaveBusinessDays(leaveForm.start_date, leaveForm.end_date, leaveHolidayDates)
    : Number(leaveForm.days_requested) || 0;
  const leaveSearchValue = leaveSearch.trim().toLocaleLowerCase('pt');
  const filteredLeaveRequests = leaveRequests.filter((request) => {
    const matchesSearch = !leaveSearchValue || [
      request.employee_name,
      request.employee_code ?? '',
      LEAVE_TYPE_LABELS[request.leave_type],
      request.reason ?? '',
      request.department_name ?? '',
    ].some((value) => value.toLocaleLowerCase('pt').includes(leaveSearchValue));
    const matchesStatus = !leaveStatusFilter || request.status === leaveStatusFilter;
    const matchesDepartment = !leaveDepartmentFilter || request.department_id === leaveDepartmentFilter;
    return matchesSearch && matchesStatus && matchesDepartment;
  });
  const pendingLeaveCount = leaveRequests.filter((request) => request.status === 'pending').length;
  const approvedLeaveCount = leaveRequests.filter((request) => request.status === 'approved').length;
  const [leaveCalendarYear, leaveCalendarMonth] = leaveMonth.split('-').map(Number);
  const leaveCalendarDateCount = new Date(Date.UTC(leaveCalendarYear, leaveCalendarMonth, 0)).getUTCDate();
  const leaveCalendarOffset = (new Date(Date.UTC(leaveCalendarYear, leaveCalendarMonth - 1, 1)).getUTCDay() + 6) % 7;
  const leaveCalendarCellCount = Math.ceil((leaveCalendarOffset + leaveCalendarDateCount) / 7) * 7;
  const leaveCalendarCells = Array.from({ length: leaveCalendarCellCount }, (_, index) => {
    const day = index - leaveCalendarOffset + 1;
    if (day < 1 || day > leaveCalendarDateCount) return null;
    return `${leaveMonth}-${String(day).padStart(2, '0')}`;
  });
  const leaveCalendarLabel = new Intl.DateTimeFormat('pt-MZ', {
    month: 'long',
    year: 'numeric',
    timeZone: 'UTC',
  }).format(new Date(Date.UTC(leaveCalendarYear, leaveCalendarMonth - 1, 1)));
  const approvedLeavesThisMonth = leaveRequests.filter((request) => (
    request.status === 'approved'
    && request.end_date >= `${leaveMonth}-01`
    && request.start_date <= `${leaveMonth}-${String(leaveCalendarDateCount).padStart(2, '0')}`
  )).length;

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-1 overflow-x-auto pb-1 border-b border-slate-200">
        {TABS.map((tab) => {
          const Icon = tab.icon;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => onTabChange(tab.key)}
              className={`inline-flex items-center gap-2 px-3.5 py-2.5 text-xs font-semibold whitespace-nowrap shrink-0 border-b-2 transition-colors min-h-[40px] ${
                activeTab === tab.key
                  ? 'border-brand-700 text-brand-800'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <Icon className="w-3.5 h-3.5" aria-hidden="true" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {message && <StateBanner tone={message.tone} message={message.text} onDismiss={() => setMessage(null)} />}

      {loading ? (
        <LoadingRows rows={5} />
      ) : (
        <>
          {/* M2. COLABORADORES */}
          {activeTab === 'colaboradores' && (
            <div className="space-y-6">
              <header className="flex flex-col gap-4 rounded-2xl border border-blue-100 bg-white px-5 py-4 shadow-sm sm:flex-row sm:items-center sm:justify-between">
                <div className="flex min-w-0 items-center gap-3">
                  <span className="flex h-14 w-14 shrink-0 items-center justify-center rounded-2xl border border-blue-200 bg-blue-50 text-blue-700">
                    <Users className="h-6 w-6" aria-hidden="true" />
                  </span>
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-xl font-bold tracking-tight text-slate-950">Colaboradores</h2>
                      <span className="rounded-full border border-emerald-200 bg-emerald-50 px-2.5 py-1 text-xs font-semibold text-emerald-800">{activeEmployees.length} activos</span>
                    </div>
                    <p className="mt-1 text-sm text-slate-500">Gestão e acompanhamento da equipa.</p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2 sm:justify-end">
                  <div className="relative">
                    <button
                      type="button"
                      aria-haspopup="menu"
                      aria-expanded={employeeActionsOpen}
                      onClick={() => setEmployeeActionsOpen((open) => !open)}
                      className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-blue-100 bg-white px-4 py-2 text-sm font-semibold text-slate-700 hover:bg-blue-50"
                    >
                      Mais acções <ChevronDown className={`h-4 w-4 transition-transform ${employeeActionsOpen ? 'rotate-180' : ''}`} />
                    </button>
                    {employeeActionsOpen && (
                      <div role="menu" className="absolute right-0 top-full z-30 mt-2 w-72 rounded-xl border border-blue-100 bg-white p-2 shadow-xl">
                        <button
                          type="button"
                          role="menuitem"
                          onClick={() => {
                            setEmployeeActionsOpen(false);
                            void downloadProtectedFile('/api/hr/employees/import-template', 'modelo-importacao-colaboradores.xlsx').catch((err) => setMessage({
                              tone: 'error',
                              text: err instanceof Error ? err.message : 'Erro ao descarregar o modelo.',
                            }));
                          }}
                          className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-slate-800 hover:bg-blue-50"
                        >
                          <FileSpreadsheet className="h-4 w-4 text-blue-700" /> Baixar Modelo Excel (.xlsx)
                        </button>
                        {perms?.can_create && (
                          <button
                            type="button"
                            role="menuitem"
                            disabled={employeeImportLoading}
                            onClick={() => {
                              setEmployeeActionsOpen(false);
                              const input = document.getElementById('employee-import-menu-file');
                              if (input instanceof HTMLInputElement) input.click();
                            }}
                            className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-slate-800 hover:bg-blue-50 disabled:cursor-not-allowed disabled:opacity-50"
                          >
                            <Upload className="h-4 w-4 text-blue-700" /> Importar Excel ou CSV
                          </button>
                        )}
                      </div>
                    )}
                  </div>
                  {perms?.can_create && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingEmployeeId(null);
                        setEmpForm({ ...EMPTY_EMPLOYEE_FORM });
                        setEmployeeFieldErrors({});
                        setEmployeeFormError(null);
                        setEmployeeFormOpen(true);
                      }}
                      className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"
                    >
                      <Plus className="h-4 w-4" /> Cadastrar colaborador
                    </button>
                  )}
                  {perms?.can_create && (
                    <input
                      id="employee-import-menu-file"
                      type="file"
                      accept=".xlsx,.csv"
                      disabled={employeeImportLoading}
                      onChange={(event) => {
                        const file = event.target.files?.[0];
                        if (file) void previewEmployeeImport(file);
                        event.target.value = '';
                      }}
                      className="sr-only"
                    />
                  )}
                </div>
              </header>

              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
                {[
                  { label: 'Total colaboradores', value: employees.length, detail: 'Quadro registado', icon: Users, tone: 'blue' },
                  { label: 'Colaboradores activos', value: activeEmployees.length, detail: `${inactiveEmployees.length + terminatedEmployees.length} inactivos ou terminados`, icon: CheckCircle2, tone: 'blue' },
                  { label: 'Departamentos', value: activeDepartmentCount, detail: 'Com colaboradores activos', icon: Building2, tone: 'blue' },
                  { label: 'Atenção necessária', value: employeesNeedingFollowUp, detail: 'Dados por completar ou documentos a rever', icon: AlertTriangle, tone: employeesNeedingFollowUp ? 'amber' : 'blue' },
                ].map((card) => {
                  const Icon = card.icon;
                  return (
                    <article key={card.label} className={`rounded-2xl border bg-white p-4 shadow-sm ${card.tone === 'amber' ? 'border-amber-200' : 'border-blue-100'}`}>
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-xs font-bold uppercase tracking-wide text-slate-500">{card.label}</h3>
                        <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${card.tone === 'amber' ? 'bg-amber-50 text-amber-700' : 'bg-blue-50 text-blue-700'}`}>
                          <Icon className="h-5 w-5" aria-hidden="true" />
                        </span>
                      </div>
                      <p className={`mt-2 text-2xl font-bold tabular-nums ${card.tone === 'amber' ? 'text-amber-800' : 'text-slate-950'}`}>{card.value}</p>
                      <p className="mt-1 text-sm text-slate-500">{card.detail}</p>
                    </article>
                  );
                })}
              </div>

              <div className="grid grid-cols-2 gap-3 xl:grid-cols-5">
                <article className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="text-xs font-medium text-slate-500">Admissões activas · últimos 30 dias</p>
                  <p className="mt-1 text-xl font-semibold tabular-nums text-slate-900">{activeHiresLast30Days}</p>
                  <p className="mt-1 text-xs text-slate-500">Novos colaboradores ainda activos</p>
                </article>
                <article className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="text-xs font-medium text-slate-500">Massa salarial base mensal</p>
                  <p className="mt-1 text-xl font-semibold tabular-nums text-slate-900">{formatMzn(monthlyBasePayroll)}</p>
                  <p className="mt-1 text-xs text-slate-500">Estimativa; não inclui encargos</p>
                </article>
                <article className="rounded-xl border border-slate-200 bg-white p-4">
                  <p className="text-xs font-medium text-slate-500">Salário base médio</p>
                  <p className="mt-1 text-xl font-semibold tabular-nums text-slate-900">{formatMzn(averageBaseSalary)}</p>
                  <p className="mt-1 text-xs text-slate-500">Entre colaboradores activos</p>
                </article>
                <article className={`rounded-xl border p-4 ${paymentDetailsMissing ? 'border-amber-200 bg-amber-50/50' : 'border-slate-200 bg-white'}`}>
                  <p className="text-xs font-medium text-slate-500">Dados de pagamento em falta</p>
                  <p className="mt-1 text-xl font-semibold tabular-nums text-slate-900">{paymentDetailsMissing}</p>
                  <p className="mt-1 text-xs text-slate-500">Pode afectar o processamento salarial</p>
                </article>
                <article className={`rounded-xl border p-4 ${expiringDocs.length ? 'border-amber-200 bg-amber-50/50' : 'border-slate-200 bg-white'}`}>
                  <p className="text-xs font-medium text-slate-500">Documentos a expirar ou expirados</p>
                  <p className="mt-1 text-xl font-semibold tabular-nums text-slate-900">{expiringDocs.length}</p>
                  <p className="mt-1 text-xs text-slate-500">Verifique autorizações e documentos pessoais</p>
                </article>
              </div>

              <div className="grid grid-cols-1 gap-4 xl:grid-cols-3">
                <section className="rounded-xl border border-slate-200 bg-white p-4">
                  <div className="mb-4 flex items-center justify-between">
                    <div><h3 className="text-sm font-semibold text-slate-900">Distribuição por departamento</h3><p className="text-xs text-slate-500">Colaboradores activos</p></div>
                    <Users className="h-4 w-4 text-brand-700" />
                  </div>
                  {topDepartments.length === 0 ? <p className="text-sm text-slate-500">Ainda não há colaboradores activos.</p> : (
                    <div className="space-y-3">
                      {topDepartments.map(([name, count]) => (
                        <div key={name}>
                          <div className="mb-1 flex justify-between gap-2 text-xs"><span className="truncate text-slate-700">{name}</span><span className="font-semibold tabular-nums text-slate-900">{count}</span></div>
                          <div className="h-2 overflow-hidden rounded-full bg-slate-100"><div className="h-full rounded-full bg-brand-600" style={{ width: `${(count / topDepartmentCount) * 100}%` }} /></div>
                        </div>
                      ))}
                    </div>
                  )}
                  {activeEmployees.length > 0 && <p className="mt-3 border-t border-slate-100 pt-3 text-xs text-slate-500">{activeEmployees.filter((employee) => !employee.department_id).length} sem departamento atribuído</p>}
                </section>

                <section className="rounded-xl border border-slate-200 bg-white p-4">
                  <div className="mb-4 flex items-center justify-between">
                    <div><h3 className="text-sm font-semibold text-slate-900">Admissões por mês</h3><p className="text-xs text-slate-500">Últimos seis meses registados</p></div>
                    <CalendarDays className="h-4 w-4 text-brand-700" />
                  </div>
                  <div className="flex h-32 items-end justify-around gap-2 border-b border-slate-100 px-1">
                    {hiringTrend.map((month) => (
                      <div key={month.month} className="flex h-full flex-1 flex-col items-center justify-end gap-1">
                        <span className="text-[10px] tabular-nums text-slate-600">{month.count}</span>
                        <div className="w-full max-w-8 rounded-t bg-brand-500" style={{ height: `${Math.max(4, (month.count / maxMonthlyHires) * 82)}%` }} />
                        <span className="text-[10px] text-slate-500">{month.month}</span>
                      </div>
                    ))}
                  </div>
                  <div className="mt-3 flex justify-between text-xs text-slate-500"><span>Inactivos: {inactiveEmployees.length}</span><span>Terminados: {terminatedEmployees.length}</span></div>
                </section>

                <section className="rounded-xl border border-slate-200 bg-white p-4">
                  <div className="mb-4 flex items-center justify-between">
                    <div><h3 className="text-sm font-semibold text-slate-900">Perfil da equipa</h3><p className="text-xs text-slate-500">Composição dos colaboradores activos</p></div>
                    <Users className="h-4 w-4 text-brand-700" />
                  </div>
                  <div className="space-y-3">
                    {genderCounts.map((group) => (
                      <div key={group.label}>
                        <div className="mb-1 flex justify-between text-xs"><span className="text-slate-700">{group.label}</span><span className="font-semibold tabular-nums">{group.count}</span></div>
                        <div className="h-2 overflow-hidden rounded-full bg-slate-100"><div className={`h-full rounded-full ${group.color}`} style={{ width: activeEmployees.length ? `${(group.count / activeEmployees.length) * 100}%` : '0%' }} /></div>
                      </div>
                    ))}
                  </div>
                  {quota && <div className="mt-4 border-t border-slate-100 pt-3">
                    <div className="flex justify-between text-xs"><span className="text-slate-600">Trabalhadores estrangeiros</span><strong>{quota.foreignEmployees} / {quota.totalEmployees}</strong></div>
                    <div className="mt-1 flex justify-between text-xs"><span className="text-slate-600">Referência de quota</span><strong>{quota.maxAllowedPercent}% ({quota.maxAllowedCount})</strong></div>
                    <p className={`mt-2 text-xs font-semibold ${quota.withinQuota ? 'text-emerald-700' : 'text-rose-700'}`}>{quota.withinQuota ? 'Dentro do limite calculado' : 'Acima do limite calculado'} · situação por confirmar</p>
                  </div>}
                </section>
              </div>

              {expiringDocs.length > 0 && (
                <StateBanner
                  tone="warning"
                  title={`${expiringDocs.length} documento(s) / autorização(ões) a expirar ou expirados`}
                  message={expiringDocs.map((d) => `${d.full_name} (${d.label}: ${formatDateMz(d.expiry_date)})`).join(' · ')}
                />
              )}

              {(employeeImportLoading || employeeImportPreview) && (
                <section className="space-y-3 rounded-xl border border-blue-100 bg-white p-5 shadow-sm">
                  <h3 className="text-sm font-semibold text-slate-900">Importação de colaboradores</h3>
                  {employeeImportLoading && (
                    <div role="status" aria-live="polite" className="space-y-2">
                      <p className="text-xs font-medium text-slate-700">
                        {employeeImportStage === 'commit'
                          ? 'A guardar os colaboradores...'
                          : 'A enviar e validar o ficheiro...'}
                      </p>
                      <div
                        role="progressbar"
                        aria-label="Importação de colaboradores"
                        aria-valuetext={employeeImportStage === 'commit' ? 'A guardar os colaboradores' : 'A enviar e validar o ficheiro'}
                        className="h-2 w-full overflow-hidden rounded-full bg-slate-100"
                      >
                        <div className="employee-import-progress h-full w-1/3 rounded-full bg-brand-700" />
                      </div>
                    </div>
                  )}
                  {employeeImportPreview && (
                    <div className="space-y-3">
                      <p className="text-xs text-slate-700">
                        {employeeImportPreview.validRows.length} linha(s) válida(s) ·{' '}
                        {employeeImportPreview.errors.length} erro(s) ·{' '}
                        {employeeImportPreview.ignoredExisting.length} código(s) existente(s) ignorado(s).
                      </p>
                      {employeeImportPreview.errors.length > 0 && (
                        <div className="max-h-40 overflow-y-auto rounded-lg border border-red-200 bg-red-50 p-3">
                          {employeeImportPreview.errors.map((error, index) => (
                            <p key={`${error.rowNumber}-${index}`} className="text-xs text-red-700">
                              Linha {error.rowNumber}: {error.message}
                            </p>
                          ))}
                        </div>
                      )}
                      {employeeImportPreview.validRows.length > 0 && (
                        <button
                          type="button"
                          disabled={employeeImportLoading || employeeImportPreview.errors.length > 0}
                          onClick={() => void commitEmployeeImport()}
                          className="px-4 py-2 text-sm font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 disabled:opacity-60 min-h-[40px]"
                        >
                          Confirmar importação
                        </button>
                      )}
                    </div>
                  )}
                </section>
              )}

              {employeeFormOpen && (perms?.can_create || (perms?.can_edit && editingEmployeeId)) && (
                <div
                  className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/40 p-2 sm:p-4"
                  onMouseDown={(event) => {
                    if (event.target === event.currentTarget && !employeeSaving) {
                      setEmployeeFormOpen(false);
                      setEditingEmployeeId(null);
                      setEmpForm({ ...EMPTY_EMPLOYEE_FORM });
                      setEmployeeFieldErrors({});
                      setEmployeeFormError(null);
                    }
                  }}
                >
                  <section role="dialog" aria-modal="true" aria-labelledby="employee-form-title" className="flex max-h-[96vh] w-full max-w-5xl flex-col overflow-hidden rounded-xl border border-slate-200 bg-white shadow-2xl">
                    <header className="flex shrink-0 items-center justify-between border-b border-slate-200 px-5 py-4">
                      <div>
                        <h3 id="employee-form-title" className="text-base font-semibold text-slate-900">{editingEmployeeId ? 'Editar colaborador' : 'Registar colaborador'}</h3>
                        <p className="mt-1 text-xs text-slate-500">Preencha os dados necessários e guarde para actualizar a equipa.</p>
                      </div>
                      <button
                        type="button"
                        disabled={employeeSaving}
                        aria-label="Fechar formulário"
                        onClick={() => {
                          setEmployeeFormOpen(false);
                          setEditingEmployeeId(null);
                          setEmpForm({ ...EMPTY_EMPLOYEE_FORM });
                          setEmployeeFieldErrors({});
                          setEmployeeFormError(null);
                        }}
                        className="rounded-lg p-2 text-slate-500 hover:bg-slate-100 disabled:opacity-50"
                      >
                        <X className="h-5 w-5" />
                      </button>
                    </header>
                    <div className="overflow-y-auto p-4 sm:p-5">
                      {employeeFormError && <div className="mb-4"><StateBanner tone="error" message={employeeFormError} /></div>}
                      <EmployeeFormFields
                        form={empForm}
                        onChange={(next) => {
                          setEmpForm(next);
                          setEmployeeFormError(null);
                        }}
                        lookups={lookups}
                        errors={employeeFieldErrors}
                        editing={Boolean(editingEmployeeId)}
                        onSubmit={handleSaveEmployee}
                        saving={employeeSaving}
                        onCancel={() => {
                          setEmployeeFormOpen(false);
                          setEditingEmployeeId(null);
                          setEmpForm({ ...EMPTY_EMPLOYEE_FORM });
                          setEmployeeFieldErrors({});
                          setEmployeeFormError(null);
                        }}
                      />
                    </div>
                  </section>
                </div>
              )}

              {employees.length === 0 ? (
                <EmptyState title="Sem colaboradores registados" description="Adicione o primeiro colaborador para activar contratos, assiduidade e férias." />
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-2.5">Código</th>
                        <th className="px-4 py-2.5">Nome</th>
                        <th className="px-4 py-2.5">Doc.</th>
                        <th className="px-4 py-2.5">Admissão</th>
                        <th className="px-4 py-2.5 text-right">Dep.</th>
                        <th className="px-4 py-2.5 text-right">Salário base</th>
                        <th className="px-4 py-2.5 text-right">Ficha</th>
                        <th className="px-4 py-2.5">Contrato</th>
                        <th className="px-4 py-2.5">Ficheiro do contrato</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {employees.map((e) => {
                        const endDate = e.active_contract_end_date?.slice(0, 10) ?? null;
                        const daysToEnd = endDate ? daysBetween(employeeDashboardToday, endDate) : null;
                        const contractStatus = !e.active_contract_id
                          ? 'Sem contrato'
                          : daysToEnd !== null && daysToEnd < 0
                            ? 'Vencido'
                            : daysToEnd !== null && daysToEnd <= 30
                              ? 'A terminar'
                              : 'Activo';
                        return (
                        <tr key={e.id} className="hover:bg-slate-50">
                          <td className="px-4 py-2.5 font-mono">{e.employee_code}</td>
                          <td className="px-4 py-2.5 font-medium text-slate-900">
                            {e.full_name}{e.is_foreign ? ' · Estrangeiro' : ''}
                          </td>
                          <td className="px-4 py-2.5 font-mono text-slate-600">{e.id_doc_type.toUpperCase()} ••••{e.id_doc_last4}</td>
                          <td className="px-4 py-2.5 font-mono">{formatDateMz(e.hire_date)}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{e.dependents_count}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatMzn(e.base_salary)}</td>
                          <td className="px-4 py-2.5 text-right space-x-3">
                            {perms?.can_edit && (
                              <button type="button" onClick={() => void startEditingEmployee(e)} className="text-brand-700 font-medium hover:underline">Editar</button>
                            )}
                            <button type="button" onClick={() => void openEmployeeDetail(e.id)} className="text-brand-700 font-medium hover:underline">Ficha / Docs</button>
                          </td>
                          <td className="px-4 py-2.5">
                            {e.active_contract_id ? (
                              <>
                                <span className="block font-medium text-slate-800">
                                  {(e.active_contract_type && CONTRACT_TYPE_LABELS[e.active_contract_type]) || 'Contrato activo'}
                                </span>
                                <span className={contractStatus === 'Vencido' ? 'text-rose-700' : contractStatus === 'A terminar' ? 'text-amber-700' : 'text-slate-500'}>
                                  {endDate ? `${contractStatus} · ${formatDateMz(endDate)}` : `${contractStatus} · sem data de fim`}
                                </span>
                              </>
                            ) : <span className="text-slate-500">Sem contrato activo</span>}
                          </td>
                          <td className="px-4 py-2.5">
                            {e.active_contract_id ? (
                              <div className="flex items-center gap-3">
                                {e.active_contract_file_id ? (
                                  <button
                                    type="button"
                                    onClick={() => void openContractDocument(e.active_contract_file_id, e.active_contract_document_name)}
                                    className="inline-flex items-center gap-1 font-medium text-brand-700 hover:underline"
                                  >
                                    <Eye className="h-3.5 w-3.5" /> Ver
                                  </button>
                                ) : <span className="text-slate-500">Em falta</span>}
                                {perms?.can_edit && (
                                  <label className={`cursor-pointer font-medium text-slate-700 hover:underline ${contractDocumentBusy ? 'pointer-events-none opacity-50' : ''}`}>
                                    {e.active_contract_file_id ? 'Substituir' : 'Anexar'}
                                    <input
                                      type="file"
                                      accept=".pdf,.jpg,.jpeg,.png,application/pdf,image/jpeg,image/png"
                                      className="sr-only"
                                      disabled={contractDocumentBusy}
                                      onChange={(event) => {
                                        const file = event.currentTarget.files?.[0] ?? null;
                                        event.currentTarget.value = '';
                                        if (e.active_contract_id) void uploadContractDocument(e.active_contract_id, file);
                                      }}
                                    />
                                  </label>
                                )}
                              </div>
                            ) : <span className="text-slate-400">—</span>}
                          </td>
                        </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}

              {selectedEmpId && empDetail && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4">
                  <div className="w-full max-w-2xl bg-white rounded-xl border border-slate-200 p-6 space-y-5 max-h-[85vh] overflow-y-auto">
                    <div className="flex justify-between items-center border-b border-slate-100 pb-3">
                      <h3 className="font-semibold text-slate-900">Ficha, histórico e documentos</h3>
                      <button type="button" onClick={() => setSelectedEmpId(null)} className="text-xs font-medium text-slate-600 hover:underline">Fechar</button>
                    </div>
                    <section className="space-y-3">
                      <div className="flex items-center justify-between gap-3">
                        <p className="text-xs font-semibold text-slate-800">Dados pessoais e organização</p>
                        <select
                          value={empDetail.employee.status}
                          onChange={async (e) => {
                            await apiRequest(`/api/hr/employees/${selectedEmpId}`, {
                              method: 'PATCH',
                              body: JSON.stringify({ status: e.target.value }),
                            });
                            await openEmployeeDetail(selectedEmpId);
                            void loadTab('colaboradores');
                          }}
                          className="rounded border border-slate-300 px-2 py-1 text-xs"
                        >
                          <option value="active">Activo</option>
                          <option value="inactive">Inactivo</option>
                          <option value="terminated">Terminado</option>
                        </select>
                      </div>
                      <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 text-xs">
                        {[
                          ['Nome', empDetail.employee.full_name],
                          ['Código', empDetail.employee.employee_code],
                          ['E-mail', empDetail.employee.email],
                          ['Telefone', empDetail.employee.phone],
                          ['Nacionalidade', empDetail.employee.nationality],
                          ['Data de nascimento', empDetail.employee.birth_date],
                          ['Estado civil', empDetail.employee.marital_status],
                          ['Naturalidade', empDetail.employee.birthplace],
                          ['Província', empDetail.employee.province],
                          ['Distrito', empDetail.employee.district],
                          ['Morada', empDetail.employee.address],
                          ['Departamento', empDetail.employee.department_name],
                          ['Cargo', empDetail.employee.job_title_name],
                          ['Centro de custo', empDetail.employee.cost_center_id],
                          ['Estabelecimento', empDetail.employee.establishment_id],
                          ['Chefia', empDetail.employee.manager_employee_id],
                          ['Utilizador', empDetail.employee.membership_id],
                          ['Admissão', empDetail.employee.hire_date],
                          ['Nível técnico', empDetail.employee.technical_level],
                          ['Categoria profissional', empDetail.employee.professional_category],
                          ['Habilitações', empDetail.employee.education_level],
                          ['Salário base', formatMzn(empDetail.employee.base_salary)],
                          ['Pagamento', empDetail.employee.payment_method],
                          ['N.º móvel', empDetail.employee.mobile_money_number],
                          ['NUIT', maskSensitive(empDetail.employee.nuit)],
                          ['Documento', `${empDetail.employee.id_doc_type.toUpperCase()} ${maskSensitive(empDetail.employee.id_doc_last4)}`],
                          ['Conta bancária', maskSensitive(empDetail.employee.bank_account_last4)],
                          ['NIB', maskSensitive(empDetail.employee.bank_nib_last4)],
                          ['Autorização', empDetail.employee.work_permit_number],
                          ['Validade autorização', empDetail.employee.work_permit_expiry],
                          ['Foto file_id', empDetail.employee.photo_file_id],
                        ].map(([label, value]) => (
                          <div key={label} className="border border-slate-200 rounded-lg p-2">
                            <p className="text-slate-500">{label}</p>
                            <p className="mt-0.5 font-medium text-slate-900 break-words">{value || '—'}</p>
                          </div>
                        ))}
                      </div>
                    </section>
                    <section className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div>
                        <p className="text-xs font-semibold text-slate-800 mb-2">Dependentes</p>
                        <ul className="border border-slate-200 rounded-lg divide-y divide-slate-100 text-xs">
                          {empDetail.dependents.length === 0 ? <li className="p-3 text-slate-500">Sem dependentes.</li> : empDetail.dependents.map((item) => (
                            <li key={item.id} className="p-3">
                              <p className="font-medium">{item.full_name} · {item.relationship}</p>
                              <p className="text-slate-500">{item.birth_date ? formatDateMz(item.birth_date) : 'Data não informada'}</p>
                            </li>
                          ))}
                        </ul>
                      </div>
                      <div>
                        <p className="text-xs font-semibold text-slate-800 mb-2">Emergência</p>
                        <ul className="border border-slate-200 rounded-lg divide-y divide-slate-100 text-xs">
                          {empDetail.emergencyContacts.length === 0 ? <li className="p-3 text-slate-500">Sem contactos.</li> : empDetail.emergencyContacts.map((item) => (
                            <li key={item.id} className="p-3">
                              <p className="font-medium">{item.full_name} · {item.relationship}</p>
                              <p className="text-slate-500">{item.phone}</p>
                            </li>
                          ))}
                        </ul>
                      </div>
                    </section>
                    <div className="space-y-2 text-xs">
                      <p className="font-semibold text-slate-800">Histórico de cargos e salários</p>
                      <ul className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                        {empDetail.history.map((h) => (
                          <li key={h.id} className="px-3 py-2 flex justify-between gap-2">
                            <span><span className="font-mono">{formatDateMz(h.effective_date)}</span> · {h.change_type} · {h.reason ?? ''}</span>
                            <span className="font-mono tabular-nums">{h.new_salary ? formatMzn(h.new_salary) : '—'}</span>
                          </li>
                        ))}
                      </ul>
                    </div>
                    {perms?.can_create && (
                      <form
                        onSubmit={async (e) => {
                          e.preventDefault();
                          if (docForm.issue_date && docForm.expiry_date && docForm.expiry_date <= docForm.issue_date) {
                            setMessage({ tone: 'error', text: 'A validade do documento deve ser posterior à emissão.' });
                            return;
                          }
                          await apiRequest(`/api/hr/employees/${selectedEmpId}/documents`, { method: 'POST', body: JSON.stringify(docForm) });
                          setDocForm({ doc_type: 'bi', doc_number: '', issue_date: '', expiry_date: '', notes: '', file_id: '' });
                          void openEmployeeDetail(selectedEmpId);
                        }}
                        className="grid grid-cols-1 sm:grid-cols-6 gap-2 pt-3 border-t border-slate-100"
                      >
                        <select value={docForm.doc_type} onChange={(e) => setDocForm({ ...docForm, doc_type: e.target.value as EmployeeDocType })} className="rounded border border-slate-300 px-2 py-1.5 text-xs">
                          {DOC_TYPES.map((d) => <option key={d} value={d}>{DOC_TYPE_LABELS[d]}</option>)}
                        </select>
                        <input placeholder="N.º (cifrado)" value={docForm.doc_number} onChange={(e) => setDocForm({ ...docForm, doc_number: e.target.value })} className="rounded border border-slate-300 px-2 py-1.5 text-xs" />
                        <input type="date" title="Data de emissão" value={docForm.issue_date} onChange={(e) => setDocForm({ ...docForm, issue_date: e.target.value })} className="rounded border border-slate-300 px-2 py-1.5 text-xs font-mono" />
                        <input type="date" value={docForm.expiry_date} onChange={(e) => setDocForm({ ...docForm, expiry_date: e.target.value })} className="rounded border border-slate-300 px-2 py-1.5 text-xs font-mono" />
                        <input placeholder="Anexo file_id" value={docForm.file_id} onChange={(e) => setDocForm({ ...docForm, file_id: e.target.value })} className="rounded border border-slate-300 px-2 py-1.5 text-xs font-mono" />
                        <input placeholder="Observações" value={docForm.notes} onChange={(e) => setDocForm({ ...docForm, notes: e.target.value })} className="rounded border border-slate-300 px-2 py-1.5 text-xs" />
                        <button type="submit" className="px-3 py-1.5 text-xs font-semibold text-white bg-brand-700 rounded">Adicionar doc</button>
                      </form>
                    )}
                    <ul className="divide-y divide-slate-100 border border-slate-200 rounded-lg text-xs">
                      {empDetail.documents.length === 0 ? <li className="px-3 py-2 text-slate-500">Sem documentos extra registados.</li> : empDetail.documents.map((d) => (
                        <li key={d.id} className="px-3 py-2 flex justify-between">
                          <span>{DOC_TYPE_LABELS[d.doc_type]} {d.doc_last4 ? `••••${d.doc_last4}` : ''}</span>
                          <span className="font-mono text-slate-500">
                            Emissão: {formatDateMz(d.issue_date)} · Val.: {formatDateMz(d.expiry_date)} · Anexo: {d.file_id ?? '—'}
                          </span>
                        </li>
                      ))}
                    </ul>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Contratos */}
          {activeTab === 'contratos' && (
            <section className="space-y-5">
              <header className="flex flex-col gap-5 rounded-xl border border-blue-100 bg-white px-5 py-4 shadow-sm xl:flex-row xl:items-center xl:justify-between">
                <div>
                  <h2 className="text-xl font-bold text-slate-900">Contratos</h2>
                  <p className="mt-1 text-sm text-slate-500">Acompanhe vínculos, prazos e documentação da equipa.</p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <button
                    type="button"
                    title="Descarregar o modelo Excel para criar contratos"
                    onClick={() => void downloadProtectedFile('/api/hr/contracts/import-template', 'modelo-criacao-contratos.xlsx').catch((err) => setMessage({
                      tone: 'error',
                      text: err instanceof Error ? err.message : 'Não foi possível descarregar o modelo.',
                    }))}
                    className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-blue-100 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-blue-50"
                  >
                    <FileText className="h-4 w-4 text-blue-700" /> Criação de contratos
                  </button>
                  <button
                    type="button"
                    onClick={() => void downloadProtectedFile('/api/hr/contracts/export', 'contratos-ost-business360.xlsx').catch((err) => setMessage({
                      tone: 'error',
                      text: err instanceof Error ? err.message : 'Não foi possível exportar os contratos.',
                    }))}
                    className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-blue-100 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-blue-50"
                  >
                    <FileSpreadsheet className="h-4 w-4 text-blue-700" /> Exportar Excel
                  </button>
                  {perms?.can_create && (
                    <>
                      <button type="button" onClick={() => setMassImportOpen(true)} className="inline-flex min-h-11 items-center gap-2 rounded-xl border border-blue-100 px-4 py-2 text-sm font-semibold text-slate-600 hover:bg-blue-50">
                        <Upload className="h-4 w-4 text-blue-700" /> Importar Excel
                      </button>
                      <button type="button" onClick={() => openContractForm()} className="inline-flex min-h-11 items-center gap-2 rounded-xl bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800">
                        <Plus className="h-4 w-4" /> Registar Novo Contrato
                      </button>
                    </>
                  )}
                  <button
                    type="button"
                    aria-label="Abrir alertas"
                    title="Alertas"
                    onClick={() => setContractAlertsOpen((open) => !open)}
                    className="relative inline-flex h-11 w-11 items-center justify-center rounded-xl border border-blue-100 text-slate-600 hover:bg-blue-50"
                  >
                    <Bell className="h-4 w-4" />
                    {contractAlertsCount > 0 && <span className="absolute -right-1 -top-1 rounded-full bg-rose-600 px-1.5 py-0.5 text-[10px] font-semibold text-white">{contractAlertsCount}</span>}
                  </button>
                </div>
              </header>

              <div className="grid grid-cols-2 gap-3 xl:grid-cols-5">
                {[
                  { key: 'total', label: 'Total contratos', value: contractIndicators.total, icon: FileText, state: '' },
                  { key: 'active', label: 'Activos & regulares', value: contractIndicators.active, icon: CheckCircle2, state: 'ativos' },
                  { key: 'ending', label: 'A caducar ≤ 30d', value: contractIndicators.ending_30, icon: AlertTriangle, state: 'terminam_30_dias' },
                  { key: 'expired', label: 'Caducados / expirados', value: contractIndicators.expired, icon: Clock, state: 'expirados' },
                  { key: 'permanent', label: 'Efectivos (sem termo)', value: contractIndicators.permanent, icon: ShieldCheck, state: 'sem_termo' },
                ].map((item) => {
                  const Icon = item.icon;
                  const colorClass = item.key === 'ending' ? 'text-amber-700' : item.key === 'expired' ? 'text-rose-700' : 'text-blue-800';
                  return (
                    <button key={item.key} type="button" onClick={() => { setContractFilters({ ...contractFilters, state: item.state }); setContractPage(1); }} className={`rounded-xl border border-blue-100 bg-white p-4 text-left shadow-sm transition hover:border-blue-300 ${contractFilters.state === item.state ? 'ring-1 ring-blue-200' : ''}`}>
                      <span className={`flex items-center justify-between text-xs font-bold uppercase tracking-wide ${colorClass}`}>{item.label}<Icon className="h-4 w-4" /></span>
                      <span className="mt-2 block text-xl font-bold tabular-nums text-slate-900">{item.value}</span>
                    </button>
                  );
                })}
              </div>

              <div className="rounded-xl border border-blue-100 bg-white p-4 shadow-sm sm:p-5">
                <div className="mb-4">
                  <h3 className="text-sm font-bold text-slate-900">Pesquisar e filtrar</h3>
                  <p className="mt-1 text-xs text-slate-500">{contractTotal} de {contractIndicators.total} contratos</p>
                </div>
                <div className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-[1.25fr_1.2fr_1.2fr_1fr_auto]">
                  <label className="block text-xs font-medium text-slate-500">
                    Pesquisa
                    <span className="relative mt-1 block">
                      <Search className="pointer-events-none absolute left-3 top-3 h-4 w-4 text-slate-400" />
                      <input value={contractFilters.search} onChange={(event) => { setContractFilters({ ...contractFilters, search: event.target.value }); setContractPage(1); }} placeholder="Nome, cargo, NUIT ou departamento" className="min-h-11 w-full rounded-xl border border-blue-100 bg-slate-50 py-2 pl-9 pr-3 text-sm text-slate-800 placeholder:text-slate-400" />
                    </span>
                  </label>
                  <label className="block text-xs font-medium text-slate-500">
                    Departamento
                    <select value={contractFilters.departmentId} onChange={(event) => { setContractFilters({ ...contractFilters, departmentId: event.target.value }); setContractPage(1); }} className="mt-1 min-h-11 w-full rounded-xl border border-blue-100 bg-slate-50 px-3 py-2 text-sm text-slate-800">
                      <option value="">Todos os departamentos</option>
                      {lookups.departments.map((department) => <option key={department.id} value={department.id}>{department.name}</option>)}
                    </select>
                  </label>
                  <label className="block text-xs font-medium text-slate-500">
                    Modalidade
                    <select value={contractFilters.contractType} onChange={(event) => { setContractFilters({ ...contractFilters, contractType: event.target.value }); setContractPage(1); }} className="mt-1 min-h-11 w-full rounded-xl border border-blue-100 bg-slate-50 px-3 py-2 text-sm text-slate-800">
                      <option value="">Todas as modalidades</option>
                      {CONTRACT_TYPES.map((type) => <option key={type} value={type}>{CONTRACT_TYPE_LABELS[type]}</option>)}
                    </select>
                  </label>
                  <label className="block text-xs font-medium text-slate-500">
                    Ordenar por
                    <select value={contractFilters.sortBy} onChange={(event) => { setContractFilters({ ...contractFilters, sortBy: event.target.value }); setContractPage(1); }} className="mt-1 min-h-11 w-full rounded-xl border border-blue-100 bg-slate-50 px-3 py-2 text-sm text-slate-800">
                      <option value="end_date">Caducidade</option>
                      <option value="name">Nome</option>
                      <option value="salary">Salário base</option>
                      <option value="start_date">Data de início</option>
                    </select>
                  </label>
                  <button type="button" aria-label="Inverter ordem" title="Inverter ordem" onClick={() => setContractFilters({ ...contractFilters, sortDirection: contractFilters.sortDirection === 'asc' ? 'desc' : 'asc' })} className="mt-5 inline-flex h-11 w-11 items-center justify-center self-end rounded-xl border border-blue-100 text-blue-700 hover:bg-blue-50">
                    <ArrowUpDown className="h-4 w-4" />
                  </button>
                </div>
                <div className="mt-4 flex flex-wrap items-center gap-2 border-t border-blue-100 pt-3">
                  <span className="mr-1 text-xs font-medium text-slate-500">Validade</span>
                  {[
                    { label: 'Todos os contratos', state: '' },
                    { label: 'A caducar (≤ 30 dias)', state: 'terminam_30_dias' },
                    { label: 'Caducados', state: 'expirados' },
                    { label: 'Válidos & regulares', state: 'ativos' },
                    { label: 'Sem termo (efectivos)', state: 'sem_termo' },
                    { label: 'Em período probatório', state: 'probatorio' },
                    { label: 'Sem documento', state: 'sem_documento' },
                  ].map((filter) => (
                    <button key={filter.state || 'all'} type="button" onClick={() => { setContractFilters({ ...contractFilters, state: filter.state }); setContractPage(1); }} className={`rounded-lg border px-3 py-2 text-xs font-semibold transition ${contractFilters.state === filter.state ? 'border-blue-200 bg-blue-50 text-blue-900' : 'border-blue-100 bg-white text-slate-600 hover:bg-slate-50'}`}>
                      {filter.label}
                    </button>
                  ))}
                </div>
              </div>

              {loading ? <LoadingRows rows={5} /> : contracts.length === 0 ? (
                <EmptyState title="Sem contratos para mostrar" description="Altere os filtros ou registe um contrato para começar." />
              ) : (
                <div className="overflow-x-auto rounded-xl border border-blue-100 bg-white shadow-sm">
                  <table className="w-full min-w-[1250px] text-left text-xs">
                    <thead className="border-b border-blue-100 bg-slate-50 text-[11px] font-bold uppercase tracking-wide text-slate-500">
                      <tr>
                        <th className="px-5 py-4">Colaborador</th>
                        <th className="px-4 py-4">Modalidade</th>
                        <th className="px-4 py-4">Vigência &amp; caducidade</th>
                        <th className="px-4 py-4">Salário base</th>
                        <th className="px-4 py-4">Auto-renovação</th>
                        <th className="px-4 py-4">Documentos</th>
                        <th className="px-4 py-4">Estado</th>
                        <th className="px-4 py-4 text-right">Acções rápidas</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {contracts.map((contract) => {
                        const today = maputoToday();
                        const daysToEnd = contract.end_date ? daysBetween(today, String(contract.end_date).slice(0, 10)) : null;
                        const inProbation = contract.probation_end_date && contract.start_date <= today && contract.probation_end_date >= today;
                        const displayStatus = contract.display_status ?? contract.status;
                        const statusText = displayStatus !== 'active'
                          ? ({ expired: 'Caducado', terminated: 'Cessado', renewed: 'Renovado' } as const)[displayStatus]
                          : inProbation ? 'Em período probatório'
                            : daysToEnd !== null && daysToEnd < 0 ? 'Caducado'
                              : daysToEnd !== null && daysToEnd <= 30 ? 'A caducar'
                                : 'Activo';
                        const managedType = ['sem_termo', 'prazo_certo', 'prazo_incerto'].includes(contract.contract_type);
                        const canAutoRenew = contract.contract_type === 'prazo_certo' && Boolean(contract.end_date) && (daysToEnd === null || daysToEnd >= 0);
                        const initials = (contract.employee_name ?? 'Colaborador')
                          .split(/\s+/)
                          .filter(Boolean)
                          .slice(0, 2)
                          .map((part) => part[0]?.toUpperCase() ?? '')
                          .join('');
                        const statusClass = statusText === 'Caducado' || statusText === 'Cessado'
                          ? 'bg-rose-50 text-rose-700'
                          : statusText === 'A caducar' || statusText === 'Em período probatório'
                            ? 'bg-amber-50 text-amber-800'
                            : 'bg-blue-50 text-blue-800';
                        return (
                          <tr key={contract.id} className="hover:bg-blue-50/40">
                            <td className="px-5 py-4">
                              <div className="flex min-w-64 items-center gap-3">
                                <span className="inline-flex h-11 w-11 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-sm font-bold text-white">{initials}</span>
                                <span className="min-w-0">
                                  <span className="block truncate font-bold text-slate-900">{contract.employee_name}</span>
                                  <span className="block truncate text-slate-500">{contract.job_title_name || contract.category || 'Colaborador'}{contract.department_name ? ` • ${contract.department_name}` : ''}</span>
                                  {contract.employee_email && <span className="block truncate text-slate-500">{contract.employee_email}</span>}
                                </span>
                              </div>
                            </td>
                            <td className="px-4 py-4 font-semibold text-slate-800">{CONTRACT_TYPE_LABELS[contract.contract_type]}{contract.renewal_number ? <span className="block pt-1 text-[11px] font-normal text-slate-500">Renovação {contract.renewal_number}</span> : null}</td>
                            <td className="px-4 py-4">
                              <span className="flex items-center gap-2 text-slate-700"><CalendarDays className="h-3.5 w-3.5 text-slate-500" /> Início: {formatMaputoDate(String(contract.start_date).slice(0, 10))}</span>
                              <span className="mt-1 flex items-center gap-2 text-slate-700"><Clock className="h-3.5 w-3.5 text-slate-500" /> Fim: {contract.end_date ? formatMaputoDate(String(contract.end_date).slice(0, 10)) : 'Sem caducidade'}</span>
                              <span className={`mt-1 block pl-5 ${daysToEnd !== null && daysToEnd <= 30 ? 'font-semibold text-amber-700' : 'text-slate-500'}`}>
                                {daysToEnd === null ? 'Prazo indeterminado' : daysToEnd < 0 ? `${Math.abs(daysToEnd)} dias vencido(s)` : `${daysToEnd} dias restantes`}
                              </span>
                            </td>
                            <td className="whitespace-nowrap px-4 py-4 font-bold tabular-nums text-slate-900">{formatMzn(contract.base_salary)}</td>
                            <td className="px-4 py-4">
                              <div className="space-y-2">
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    role="switch"
                                    aria-checked={Boolean(contract.auto_renewal_enabled)}
                                    aria-label={`Auto-renovar contrato de ${contract.employee_name}`}
                                    title="Marca a intenção de renovar; a renovação continua a exigir confirmação."
                                    disabled={!perms?.can_edit || contract.status !== 'active' || !canAutoRenew || contractPreferenceBusy[contract.id]}
                                    onClick={() => void updateContractPreference(contract, { auto_renewal_enabled: !contract.auto_renewal_enabled })}
                                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${contract.auto_renewal_enabled ? 'bg-blue-700' : 'bg-slate-300'}`}
                                  >
                                    <span className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${contract.auto_renewal_enabled ? 'translate-x-4' : 'translate-x-0.5'}`} />
                                  </button>
                                  <span className="text-slate-600">Auto-Renovar</span>
                                </div>
                                <div className="flex items-center gap-2">
                                  <button
                                    type="button"
                                    role="switch"
                                    aria-checked={contract.alerts_enabled !== false}
                                    aria-label={`Alertas activos para ${contract.employee_name}`}
                                    disabled={!perms?.can_edit || contract.status !== 'active' || contractPreferenceBusy[contract.id]}
                                    onClick={() => void updateContractPreference(contract, { alerts_enabled: contract.alerts_enabled === false })}
                                    className={`relative inline-flex h-5 w-9 shrink-0 items-center rounded-full transition-colors disabled:cursor-not-allowed disabled:opacity-50 ${contract.alerts_enabled !== false ? 'bg-blue-700' : 'bg-slate-300'}`}
                                  >
                                    <span className={`inline-block h-4 w-4 rounded-full bg-white shadow transition-transform ${contract.alerts_enabled !== false ? 'translate-x-4' : 'translate-x-0.5'}`} />
                                  </button>
                                  <span className="text-slate-600">Alertas activos</span>
                                </div>
                              </div>
                            </td>
                            <td className="px-4 py-4">
                              <button
                                type="button"
                                disabled={!contract.contract_file_id}
                                onClick={() => void openContractDocument(contract.contract_file_id, contract.document_name)}
                                title={contract.contract_file_id ? `Abrir ${contract.document_name ?? 'documento'}` : 'Sem documentos anexados'}
                                className="inline-flex items-center gap-1.5 rounded-full bg-blue-50 px-3 py-1.5 font-semibold text-blue-800 disabled:cursor-default disabled:text-slate-500"
                              >
                                <Paperclip className="h-3.5 w-3.5" /> {contract.contract_file_id ? '1 doc' : '0 docs'}
                              </button>
                            </td>
                            <td className="px-4 py-4"><span className={`inline-flex items-center gap-1.5 rounded-full px-3 py-1.5 font-semibold ${statusClass}`}><CheckCircle2 className="h-3.5 w-3.5" /> {statusText}</span></td>
                            <td className="px-4 py-4 text-right">
                              <div className="inline-flex items-center gap-1">
                                <button type="button" title="Ver contrato" aria-label="Ver contrato" onClick={() => setContractViewTarget(contract)} className="rounded-lg p-2 text-slate-500 hover:bg-blue-50 hover:text-blue-700"><Eye className="h-4 w-4" /></button>
                                <button
                                  type="button"
                                  title={contract.status === 'active' && contract.contract_type === 'prazo_certo' ? 'Renovar contrato' : 'Renovação indisponível'}
                                  aria-label="Renovar contrato"
                                  disabled={!perms?.can_edit || contract.status !== 'active' || contract.contract_type !== 'prazo_certo'}
                                  onClick={() => { setAmendContractId(contract.id); setAmendForm({ ...amendForm, amendment_type: 'renovacao', effective_date: maputoToday(), new_end_date: '', new_base_salary: '', summary: '' }); }}
                                  className="rounded-lg p-2 text-slate-500 hover:bg-blue-50 hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-30"
                                ><RefreshCw className="h-4 w-4" /></button>
                                <button type="button" title="Editar contrato" aria-label="Editar contrato" disabled={!perms?.can_edit || !managedType || contract.status !== 'active'} onClick={() => openContractForm(contract)} className="rounded-lg p-2 text-slate-500 hover:bg-blue-50 hover:text-blue-700 disabled:cursor-not-allowed disabled:opacity-30"><Pencil className="h-4 w-4" /></button>
                                <button type="button" title="Terminar contrato" aria-label="Terminar contrato" disabled={!perms?.can_edit || contract.status !== 'active'} onClick={() => { setContractTerminationTarget(contract); setContractTerminationForm({ termination_date: maputoToday(), reason: '' }); }} className="rounded-lg p-2 text-slate-500 hover:bg-rose-50 hover:text-rose-700 disabled:cursor-not-allowed disabled:opacity-30"><Trash2 className="h-4 w-4" /></button>
                              </div>
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-600">
                <span>{contractTotal} contrato(s) · Página {contractPage} de {contractPageCount}</span>
                <div className="flex gap-2">
                  <button type="button" disabled={contractPage <= 1} onClick={() => setContractPage((page) => page - 1)} className="inline-flex items-center gap-1 rounded border border-slate-300 px-3 py-1.5 disabled:opacity-40"><ChevronLeft className="h-3.5 w-3.5" /> Anterior</button>
                  <button type="button" disabled={contractPage >= contractPageCount} onClick={() => setContractPage((page) => page + 1)} className="inline-flex items-center gap-1 rounded border border-slate-300 px-3 py-1.5 disabled:opacity-40">Seguinte <ChevronRight className="h-3.5 w-3.5" /></button>
                </div>
              </div>

              {contractViewTarget && (
                <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/40 p-3" onMouseDown={(event) => { if (event.target === event.currentTarget) setContractViewTarget(null); }}>
                  <section role="dialog" aria-modal="true" aria-labelledby="contract-detail-title" className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-5 shadow-2xl sm:p-6">
                    <header className="mb-5 flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
                      <div>
                        <h2 id="contract-detail-title" className="text-lg font-bold text-slate-900">Detalhes do contrato</h2>
                        <p className="mt-1 text-sm text-slate-500">{contractViewTarget.employee_name} · {contractViewTarget.employee_code}</p>
                      </div>
                      <button type="button" aria-label="Fechar detalhes" onClick={() => setContractViewTarget(null)} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"><X className="h-5 w-5" /></button>
                    </header>
                    <dl className="grid grid-cols-1 gap-4 text-sm sm:grid-cols-2">
                      <div><dt className="text-xs font-medium text-slate-500">Modalidade</dt><dd className="mt-1 font-semibold text-slate-900">{CONTRACT_TYPE_LABELS[contractViewTarget.contract_type]}</dd></div>
                      <div><dt className="text-xs font-medium text-slate-500">Estado</dt><dd className="mt-1 font-semibold text-slate-900">{({ active: 'Activo', expired: 'Caducado', terminated: 'Cessado', renewed: 'Renovado' } as const)[contractViewTarget.display_status ?? contractViewTarget.status]}</dd></div>
                      <div><dt className="text-xs font-medium text-slate-500">Início</dt><dd className="mt-1 text-slate-900">{formatMaputoDate(String(contractViewTarget.start_date).slice(0, 10))}</dd></div>
                      <div><dt className="text-xs font-medium text-slate-500">Fim</dt><dd className="mt-1 text-slate-900">{contractViewTarget.end_date ? formatMaputoDate(String(contractViewTarget.end_date).slice(0, 10)) : 'Sem caducidade'}</dd></div>
                      <div><dt className="text-xs font-medium text-slate-500">Salário base</dt><dd className="mt-1 font-semibold text-slate-900">{formatMzn(contractViewTarget.base_salary)}</dd></div>
                      <div><dt className="text-xs font-medium text-slate-500">Periodicidade</dt><dd className="mt-1 text-slate-900">{({ mensal: 'Mensal', quinzenal: 'Quinzenal', semanal: 'Semanal' } as const)[contractViewTarget.salary_periodicity ?? 'mensal']}</dd></div>
                      <div><dt className="text-xs font-medium text-slate-500">Horas semanais</dt><dd className="mt-1 text-slate-900">{contractViewTarget.weekly_hours}</dd></div>
                      <div><dt className="text-xs font-medium text-slate-500">Categoria</dt><dd className="mt-1 text-slate-900">{contractViewTarget.category || '—'}</dd></div>
                      <div><dt className="text-xs font-medium text-slate-500">Departamento</dt><dd className="mt-1 text-slate-900">{contractViewTarget.department_name || '—'}</dd></div>
                      <div><dt className="text-xs font-medium text-slate-500">Local de trabalho</dt><dd className="mt-1 text-slate-900">{contractViewTarget.work_location || '—'}</dd></div>
                      <div className="sm:col-span-2"><dt className="text-xs font-medium text-slate-500">Justificação</dt><dd className="mt-1 whitespace-pre-wrap text-slate-900">{contractViewTarget.justification || '—'}</dd></div>
                      <div className="sm:col-span-2"><dt className="text-xs font-medium text-slate-500">Observações</dt><dd className="mt-1 whitespace-pre-wrap text-slate-900">{contractViewTarget.notes || '—'}</dd></div>
                    </dl>
                    <div className="mt-5 flex flex-wrap items-center justify-between gap-3 border-t border-slate-100 pt-4">
                      <p className="text-xs text-slate-500">A opção de renovação é uma preferência; a renovação requer confirmação.</p>
                      {contractViewTarget.contract_file_id && <button type="button" onClick={() => void openContractDocument(contractViewTarget.contract_file_id, contractViewTarget.document_name)} className="inline-flex items-center gap-2 rounded-lg border border-blue-100 px-3 py-2 text-sm font-semibold text-blue-800 hover:bg-blue-50"><Paperclip className="h-4 w-4" /> Ver documento</button>}
                    </div>
                  </section>
                </div>
              )}

              {contractAlertsOpen && (
                <div className="rounded-xl border border-slate-200 bg-white p-4">
                  <div className="mb-3 flex items-center justify-between">
                    <h3 className="text-sm font-semibold text-slate-900">{showResolvedContractAlerts ? 'Alertas resolvidos' : 'Alertas por tratar'}</h3>
                    <button type="button" onClick={() => setShowResolvedContractAlerts((show) => !show)} className="text-xs font-medium text-brand-700 hover:underline">
                      {showResolvedContractAlerts ? 'Ver por tratar' : 'Ver resolvidos'}
                    </button>
                  </div>
                  {contractAlerts.length === 0 ? <p className="text-sm text-slate-500">{showResolvedContractAlerts ? 'Não há alertas resolvidos.' : 'Não há alertas por tratar.'}</p> : (
                    <ul className="divide-y divide-slate-100">
                      {contractAlerts.map((alert) => (
                        <li key={alert.id} className="flex flex-col gap-3 py-3 sm:flex-row sm:items-center">
                          <a href="#contratos" onClick={() => { setContractAlertsOpen(false); setContractFilters({ ...CONTRACT_FILTERS_EMPTY, search: alert.employee_code }); }} className="min-w-0 flex-1">
                            <span className={`mr-2 rounded-full px-2 py-1 text-[10px] font-semibold ${alert.severity === 'urgente' ? 'bg-rose-100 text-rose-700' : alert.severity === 'atencao' ? 'bg-amber-100 text-amber-700' : 'bg-sky-100 text-sky-700'}`}>{alert.severity === 'atencao' ? 'Atenção' : alert.severity === 'urgente' ? 'Urgente' : 'Informativo'}</span>
                            <span className="font-medium text-slate-900">{alert.title}</span><span className="ml-2 text-slate-500">{alert.employee_name} · {formatMaputoDate(alert.due_date)}</span>
                          </a>
                          {perms?.can_edit && <button type="button" onClick={() => void changeContractAlertStatus(alert, alert.status === 'resolvido' ? 'por_tratar' : 'resolvido')} className="shrink-0 rounded border border-slate-300 px-3 py-1.5 text-xs font-medium text-slate-700">{alert.status === 'resolvido' ? 'Reabrir' : 'Marcar resolvido'}</button>}
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              )}

              {amendContractId && (
                <form onSubmit={async (event) => {
                  event.preventDefault();
                  try {
                    await apiRequest(`/api/hr/contracts/${amendContractId}/amendments`, {
                      method: 'POST',
                      body: JSON.stringify({ ...amendForm, new_end_date: amendForm.new_end_date || null, new_base_salary: amendForm.new_base_salary ? Number(amendForm.new_base_salary) : null }),
                    });
                    setAmendContractId(null);
                    setMessage({ tone: 'success', text: 'Alteração do contrato registada.' });
                    await loadTab('contratos');
                  } catch (err) {
                    setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Não foi possível gravar a alteração.' });
                  }
                }} className="grid grid-cols-1 gap-3 rounded-xl border border-brand-200 bg-white p-5 md:grid-cols-4">
                  <h3 className="text-sm font-semibold md:col-span-4">Renovar ou alterar contrato</h3>
                  <select value={amendForm.amendment_type} onChange={(event) => setAmendForm({ ...amendForm, amendment_type: event.target.value as typeof amendForm.amendment_type })} className="rounded border border-slate-300 px-3 py-2 text-sm">
                    <option value="renovacao">Renovação</option><option value="adenda">Adenda</option><option value="ajuste_salarial">Ajuste salarial</option>
                  </select>
                  <label className="text-xs font-medium text-slate-700">Data efectiva<input required type="date" value={amendForm.effective_date} onChange={(event) => setAmendForm({ ...amendForm, effective_date: event.target.value })} className="mt-1 block w-full rounded border border-slate-300 px-3 py-2 text-sm" /></label>
                  <label className="text-xs font-medium text-slate-700">Nova data de fim<input type="date" value={amendForm.new_end_date} onChange={(event) => setAmendForm({ ...amendForm, new_end_date: event.target.value })} className="mt-1 block w-full rounded border border-slate-300 px-3 py-2 text-sm" /></label>
                  <label className="text-xs font-medium text-slate-700">Novo salário (opcional)<input type="number" min="0" step="0.01" value={amendForm.new_base_salary} onChange={(event) => setAmendForm({ ...amendForm, new_base_salary: event.target.value })} className="mt-1 block w-full rounded border border-slate-300 px-3 py-2 text-sm" /></label>
                  <input required placeholder="Descreva a alteração" value={amendForm.summary} onChange={(event) => setAmendForm({ ...amendForm, summary: event.target.value })} className="rounded border border-slate-300 px-3 py-2 text-sm md:col-span-3" />
                  <div className="flex gap-2"><button type="submit" className="rounded bg-brand-700 px-4 py-2 text-sm font-semibold text-white">Guardar</button><button type="button" onClick={() => setAmendContractId(null)} className="rounded border border-slate-300 px-4 py-2 text-sm">Cancelar</button></div>
                </form>
              )}

              {contractDrawerOpen && (
                <div className="fixed inset-0 z-50 flex justify-end bg-slate-950/40" onMouseDown={(event) => { if (event.target === event.currentTarget && !contractSaving) setContractDrawerOpen(false); }}>
                  <form onSubmit={(event) => void saveContract(event)} className="flex h-full w-full max-w-2xl flex-col bg-white shadow-2xl">
                    <header className="flex items-start justify-between border-b border-slate-200 px-5 py-4">
                      <div><h2 className="text-lg font-semibold text-slate-900">{contractEditingId ? 'Editar contrato' : 'Novo contrato'}</h2><p className="mt-1 text-xs text-slate-500">Os dados são validados antes de serem guardados.</p></div>
                      <button type="button" disabled={contractSaving} onClick={() => setContractDrawerOpen(false)} aria-label="Fechar" className="rounded p-2 text-slate-500 hover:bg-slate-100 disabled:opacity-50"><X className="h-5 w-5" /></button>
                    </header>
                    <div className="flex-1 space-y-4 overflow-y-auto p-5">
                      {contractFormError && <StateBanner tone="error" message={contractFormError} />}
                      {!contractEditingId && <div>
                        <label className="mb-1 block text-xs font-semibold text-slate-700">Colaborador *</label>
                        <div className="relative"><Search className="absolute left-3 top-2.5 h-4 w-4 text-slate-400" /><input value={contractEmployeeSearch} onChange={(event) => { setContractEmployeeSearch(event.target.value); setContractForm({ ...contractForm, employee_id: '', base_salary: '', start_date: maputoToday() }); }} placeholder="Pesquisar nome ou código" className="w-full rounded-lg border border-slate-300 py-2 pl-9 pr-3 text-sm" /></div>
                        <select required value={contractForm.employee_id} onChange={(event) => {
                          const employee = contractEmployees.find((item) => item.id === event.target.value);
                          setContractForm({
                            ...contractForm,
                            employee_id: event.target.value,
                            base_salary: employee?.base_salary ?? '',
                            start_date: employee?.hire_date || maputoToday(),
                          });
                        }} className="mt-2 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm">
                          <option value="">Escolher colaborador</option>
                          {contractEmployees.map((employee) => <option key={employee.id} value={employee.id}>{employee.full_name} · {employee.employee_code}</option>)}
                        </select>
                        {selectedContractEmployee && <p className="mt-1 text-xs text-slate-500">Categoria: {selectedContractEmployee.professional_category || TECHNICAL_LEVEL_LABELS[selectedContractEmployee.technical_level]}</p>}
                      </div>}
                      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <label className="text-xs font-semibold text-slate-700">Tipo de contrato *
                          <select required value={contractForm.contract_type} onChange={(event) => {
                            const contractType = event.target.value as typeof contractForm.contract_type;
                            const maximum = selectedContractEmployee ? getProbationMaximum({
                              contractType,
                              technicalLevel: selectedContractEmployee.technical_level,
                              startDate: contractForm.start_date,
                              endDate: contractForm.end_date || null,
                            }) : null;
                            setContractForm({
                              ...contractForm,
                              contract_type: contractType,
                              ...(contractForm.probation_in_writing && maximum
                                ? { probation_duration_value: String(maximum.value), probation_duration_unit: maximum.unit }
                                : {}),
                            });
                          }} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal">
                            {CONTRACT_TYPES.filter((type) => type === 'sem_termo' || type === 'prazo_certo' || type === 'prazo_incerto').map((type) => <option key={type} value={type}>{CONTRACT_TYPE_LABELS[type]}</option>)}
                          </select>
                        </label>
                        <label className="text-xs font-semibold text-slate-700">Data de início *
                          <input required type="date" value={contractForm.start_date} onChange={(event) => setContractForm({ ...contractForm, start_date: event.target.value })} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal" />
                        </label>
                        {contractForm.contract_type === 'prazo_certo' && <label className="text-xs font-semibold text-slate-700">Data de fim *
                          <input required type="date" min={contractForm.start_date} value={contractForm.end_date} onChange={(event) => {
                            const endDate = event.target.value;
                            const maximum = selectedContractEmployee ? getProbationMaximum({
                              contractType: contractForm.contract_type,
                              technicalLevel: selectedContractEmployee.technical_level,
                              startDate: contractForm.start_date,
                              endDate: endDate || null,
                            }) : null;
                            setContractForm({
                              ...contractForm,
                              end_date: endDate,
                              ...(contractForm.probation_in_writing && maximum
                                ? { probation_duration_value: String(maximum.value), probation_duration_unit: maximum.unit }
                                : {}),
                            });
                          }} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal" />
                        </label>}
                        {contractForm.contract_type !== 'sem_termo' && <label className="text-xs font-semibold text-slate-700 sm:col-span-2">Justificação do prazo *
                          <textarea required value={contractForm.justification} onChange={(event) => setContractForm({ ...contractForm, justification: event.target.value })} rows={2} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal" />
                        </label>}
                        <label className="text-xs font-semibold text-slate-700">Local de trabalho
                          <input value={contractForm.work_location} onChange={(event) => setContractForm({ ...contractForm, work_location: event.target.value })} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal" />
                        </label>
                        <label className="text-xs font-semibold text-slate-700">Salário base (MT) *
                          <input required type="number" min="0" step="0.01" value={contractForm.base_salary} onChange={(event) => setContractForm({ ...contractForm, base_salary: event.target.value })} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal" />
                        </label>
                        <label className="text-xs font-semibold text-slate-700">Periodicidade *
                          <select value={contractForm.salary_periodicity} onChange={(event) => setContractForm({ ...contractForm, salary_periodicity: event.target.value as typeof contractForm.salary_periodicity })} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal"><option value="mensal">Mensal</option><option value="quinzenal">Quinzenal</option><option value="semanal">Semanal</option></select>
                        </label>
                        <label className="text-xs font-semibold text-slate-700">Horas semanais (máximo 48) *
                          <input required type="number" min="1" max="48" step="0.5" value={contractForm.weekly_hours} onChange={(event) => setContractForm({ ...contractForm, weekly_hours: event.target.value })} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal" />
                        </label>
                      </div>
                      <div className="rounded-lg border border-slate-200 p-3">
                        <label className="flex items-center gap-2 text-sm font-medium text-slate-800"><input type="checkbox" checked={contractForm.probation_in_writing} onChange={(event) => {
                          const checked = event.target.checked;
                          setContractForm({
                            ...contractForm,
                            probation_in_writing: checked,
                            probation_duration_value: checked && selectedProbationMaximum ? String(selectedProbationMaximum.value) : '',
                            probation_duration_unit: selectedProbationMaximum?.unit ?? 'dias',
                          });
                        }} /> Prever período probatório por escrito</label>
                        {contractForm.probation_in_writing && (
                          <div className="mt-3 grid grid-cols-2 gap-3">
                            <label className="text-xs font-semibold text-slate-700">Duração *
                              <input required type="number" min="1" max={selectedProbationMaximum?.value} value={contractForm.probation_duration_value} onChange={(event) => setContractForm({ ...contractForm, probation_duration_value: event.target.value })} className="mt-1 block w-full rounded border border-slate-300 px-3 py-2 text-sm font-normal" />
                              {selectedProbationMaximum && <span className="mt-1 block font-normal text-slate-500">Máximo: {selectedProbationMaximum.value} {selectedProbationMaximum.unit}</span>}
                            </label>
                            <label className="text-xs font-semibold text-slate-700">Unidade
                              <select value={contractForm.probation_duration_unit} onChange={(event) => setContractForm({ ...contractForm, probation_duration_unit: event.target.value as typeof contractForm.probation_duration_unit })} className="mt-1 block w-full rounded border border-slate-300 px-3 py-2 text-sm font-normal"><option value="dias">Dias</option><option value="meses">Meses</option></select>
                            </label>
                            {probationEndPreview && <p className="text-xs text-slate-600 sm:col-span-2">Fim previsto: <strong>{formatMaputoDate(probationEndPreview)}</strong></p>}
                          </div>
                        )}
                      </div>
                      <label className="block text-xs font-semibold text-slate-700">Observações
                        <textarea value={contractForm.notes} onChange={(event) => setContractForm({ ...contractForm, notes: event.target.value })} rows={3} className="mt-1 block w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-normal" />
                      </label>
                    </div>
                    <footer className="flex justify-end gap-2 border-t border-slate-200 p-4">
                      <button type="button" disabled={contractSaving} onClick={() => setContractDrawerOpen(false)} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-medium disabled:opacity-50">Cancelar</button>
                      <button type="submit" disabled={contractSaving} className="rounded-lg bg-brand-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{contractSaving ? 'A guardar…' : 'Guardar contrato'}</button>
                    </footer>
                  </form>
                </div>
              )}

              {massImportOpen && (
                <div className="fixed inset-0 z-50 flex items-center justify-center overflow-y-auto bg-slate-950/40 p-3">
                  <div className="my-auto w-full max-w-2xl rounded-xl bg-white p-5 shadow-2xl">
                    <div className="mb-4 flex items-center justify-between"><div><h2 className="text-lg font-semibold">Importar contratos em massa</h2><p className="text-xs text-slate-500">Reveja todos os registos antes de confirmar.</p></div><button type="button" onClick={() => setMassImportOpen(false)} aria-label="Fechar"><X className="h-5 w-5" /></button></div>
                    <button type="button" onClick={async () => {
                      try {
                        await downloadProtectedFile('/api/hr/contracts/import-template', 'modelo-importacao-contratos.xlsx');
                      } catch (err) {
                        setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Não foi possível descarregar o modelo.' });
                      }
                    }} className="mb-4 text-sm font-semibold text-brand-700 hover:underline">Descarregar modelo Excel</button>
                    <label className="block rounded-lg border border-slate-200 p-3 text-xs font-semibold">Ficheiro de contratos (Excel)
                      <input type="file" accept=".xlsx,.xls" onChange={(event) => { setMassSpreadsheet(event.currentTarget.files?.[0] ?? null); setMassPreview(null); }} className="mt-2 block w-full text-xs font-normal" />
                    </label>
                    <p className="mt-2 text-xs text-slate-500">Se a data de início ou o salário estiverem vazios, serão usados os dados do colaborador. Os documentos são anexados na linha de cada colaborador.</p>
                    <div className="mt-4 flex flex-wrap justify-end gap-2">
                      <button type="button" disabled={massBusy} onClick={() => void previewContractImport()} className="rounded-lg border border-slate-300 px-4 py-2 text-sm font-semibold disabled:opacity-50">{massBusy ? 'A verificar…' : 'Pré-visualizar'}</button>
                      <button type="button" disabled={massBusy || !massPreview || massPreview.errors.length > 0} onClick={() => void commitContractImport()} className="rounded-lg bg-brand-700 px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">{massBusy ? 'A gravar…' : 'Confirmar importação'}</button>
                    </div>
                    {massPreview && <div className="mt-4 max-h-72 overflow-auto rounded-lg border border-slate-200">
                      <div className="sticky top-0 flex justify-between bg-slate-50 px-3 py-2 text-xs font-semibold"><span>{massPreview.validRows.length} registo(s) válido(s)</span><span>{massPreview.errors.length} erro(s)</span></div>
                      <ul className="divide-y divide-slate-100 text-xs">
                        {massPreview.validRows.map((row) => <li key={`${row.rowNumber}-${row.employeeCode}-${row.action}`} className="px-3 py-2"><strong>Linha {row.rowNumber}</strong> · {row.employeeName} ({row.employeeCode}) · {row.action === 'criar_contrato' ? 'Novo contrato' : 'Anexar documento'}{row.documentName ? ` · ${row.documentName}` : ''}</li>)}
                        {massPreview.errors.map((error, index) => <li key={`${error.rowNumber}-${index}`} className="bg-rose-50 px-3 py-2 text-rose-800"><strong>Linha {error.rowNumber}</strong> · {error.message}</li>)}
                      </ul>
                    </div>}
                  </div>
                </div>
              )}

              {contractTerminationTarget && (
                <div className="fixed inset-0 z-[60] flex items-center justify-center bg-slate-950/40 p-3">
                  <form onSubmit={async (event) => {
                    event.preventDefault();
                    try {
                      await apiRequest(`/api/hr/contracts/${contractTerminationTarget.id}/terminate`, { method: 'POST', body: JSON.stringify(contractTerminationForm) });
                      setContractTerminationTarget(null);
                      setMessage({ tone: 'success', text: 'Contrato terminado e alertas relacionados resolvidos.' });
                      await loadTab('contratos');
                    } catch (err) {
                      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Não foi possível terminar o contrato.' });
                    }
                  }} className="w-full max-w-md space-y-4 rounded-xl bg-white p-5 shadow-2xl">
                    <h2 className="text-lg font-semibold">Terminar contrato</h2><p className="text-sm text-slate-600">{contractTerminationTarget.employee_name} · {CONTRACT_TYPE_LABELS[contractTerminationTarget.contract_type]}</p>
                    <label className="block text-xs font-semibold">Data de término<input required type="date" value={contractTerminationForm.termination_date} onChange={(event) => setContractTerminationForm({ ...contractTerminationForm, termination_date: event.target.value })} className="mt-1 block w-full rounded border border-slate-300 px-3 py-2 text-sm" /></label>
                    <label className="block text-xs font-semibold">Motivo<input required value={contractTerminationForm.reason} onChange={(event) => setContractTerminationForm({ ...contractTerminationForm, reason: event.target.value })} className="mt-1 block w-full rounded border border-slate-300 px-3 py-2 text-sm" /></label>
                    <div className="flex justify-end gap-2"><button type="button" onClick={() => setContractTerminationTarget(null)} className="rounded border border-slate-300 px-3 py-2 text-sm">Cancelar</button><button type="submit" className="rounded bg-rose-700 px-3 py-2 text-sm font-semibold text-white">Terminar contrato</button></div>
                  </form>
                </div>
              )}
            </section>
          )}

          {/* M3. ASSIDUIDADE */}
          {activeTab === 'assiduidade' && (
            <div className="space-y-6">
              <SectionHeader
                title="Assiduidade e horas extra"
                subtitle="Registo directo no sistema ou importação Excel/CSV ligados aos salários. Relógios ZKTeco disponíveis como opção."
                action={
                  <div className="flex items-center gap-2">
                    <input type="month" value={month} onChange={(e) => setMonth(e.target.value)} className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono min-h-[36px]" />
                    {perms?.can_approve && !attendanceClosed && (
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            await apiRequest('/api/hr/attendance/close-month', { method: 'POST', body: JSON.stringify({ period_month: month }) });
                            setMessage({ tone: 'success', text: `Assiduidade de ${month} fechada e bloqueada.` });
                            void loadTab('assiduidade');
                          } catch (err) {
                            setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao fechar mês.' });
                          }
                        }}
                        className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 rounded-lg min-h-[36px]"
                      >
                        <Lock className="w-3.5 h-3.5" />
                        Fechar mês
                      </button>
                    )}
                  </div>
                }
              />

              {attendanceClosed && (
                <StateBanner
                  tone="info"
                  title={`Período ${month} fechado (imutável)`}
                  message={`Total de ${attendanceClosed.total_records} registo(s) e ${attendanceClosed.total_absences} falta(s). Esta informação será usada nos salários.`}
                />
              )}

              {!attendanceClosed && perms?.can_create && (
                <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      try {
                        const nonWork = isNonWorkingAttendanceStatus(attForm.status);
                        await apiRequest('/api/hr/attendance', {
                          method: 'POST',
                          body: JSON.stringify({
                            employee_id: attForm.employee_id,
                            work_date: attForm.work_date,
                            shift_id: attForm.shift_id || null,
                            status: attForm.status,
                            check_in: nonWork ? null : (attForm.check_in || null),
                            check_out: nonWork ? null : (attForm.check_out || null),
                            worked_hours: nonWork ? 0 : (Number(attForm.worked_hours) || 0),
                            night_hours: nonWork ? 0 : (Number(attForm.night_hours) || 0),
                            late_minutes: nonWork ? 0 : (Number(attForm.late_minutes) || 0),
                            notes: attForm.notes.trim() || null,
                            correction_reason: attForm.correction_reason.trim() || null,
                          }),
                        });
                        setMessage({ tone: 'success', text: 'Registo de assiduidade gravado e disponível para o processamento salarial.' });
                        setAttForm((prev) => ({ ...prev, notes: '', correction_reason: '' }));
                        void loadTab('assiduidade');
                      } catch (err) {
                        setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao gravar presença.' });
                      }
                    }}
                    className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
                  >
                    <p className="text-sm font-semibold text-slate-900">Registo manual / correcção no sistema</p>
                    <div className="grid grid-cols-2 gap-2.5">
                      <select required value={attForm.employee_id} onChange={(e) => setAttForm({ ...attForm, employee_id: e.target.value })} className="rounded border border-slate-300 px-2.5 py-2 text-xs col-span-2">
                        <option value="">Colaborador</option>
                        {employees.map((e) => <option key={e.id} value={e.id}>{e.employee_code} — {e.full_name}</option>)}
                      </select>
                      <input required type="date" value={attForm.work_date} onChange={(e) => setAttForm({ ...attForm, work_date: e.target.value })} className="rounded border border-slate-300 px-2.5 py-2 text-xs font-mono" />
                      <select
                        value={attForm.status}
                        onChange={(e) => {
                          const nextStatus = e.target.value as AttendanceStatus;
                          if (isNonWorkingAttendanceStatus(nextStatus)) {
                            setAttForm({ ...attForm, status: nextStatus, worked_hours: '0', night_hours: '0', late_minutes: '0' });
                          } else {
                            const auto = calculateWorkedAndNightHours(attForm.check_in, attForm.check_out);
                            setAttForm({
                              ...attForm,
                              status: nextStatus,
                              worked_hours: String(auto?.workedHours ?? 8),
                              night_hours: String(auto?.nightHours ?? 0),
                            });
                          }
                        }}
                        className="rounded border border-slate-300 px-2.5 py-2 text-xs"
                      >
                        {ATTENDANCE_STATUSES.map((s) => <option key={s} value={s}>{ATTENDANCE_STATUS_LABELS[s]}</option>)}
                      </select>
                      <input
                        type="time"
                        disabled={isNonWorkingAttendanceStatus(attForm.status)}
                        value={attForm.check_in}
                        onChange={(e) => {
                          const nextIn = e.target.value;
                          const auto = calculateWorkedAndNightHours(nextIn, attForm.check_out);
                          setAttForm({
                            ...attForm,
                            check_in: nextIn,
                            worked_hours: auto ? String(auto.workedHours) : attForm.worked_hours,
                            night_hours: auto ? String(auto.nightHours) : attForm.night_hours,
                          });
                        }}
                        className="rounded border border-slate-300 px-2.5 py-2 text-xs font-mono disabled:bg-slate-50"
                      />
                      <input
                        type="time"
                        disabled={isNonWorkingAttendanceStatus(attForm.status)}
                        value={attForm.check_out}
                        onChange={(e) => {
                          const nextOut = e.target.value;
                          const auto = calculateWorkedAndNightHours(attForm.check_in, nextOut);
                          setAttForm({
                            ...attForm,
                            check_out: nextOut,
                            worked_hours: auto ? String(auto.workedHours) : attForm.worked_hours,
                            night_hours: auto ? String(auto.nightHours) : attForm.night_hours,
                          });
                        }}
                        className="rounded border border-slate-300 px-2.5 py-2 text-xs font-mono disabled:bg-slate-50"
                      />
                      <label className="text-[11px] text-slate-600">
                        Horas trab.
                        <input type="number" step="0.25" min="0" max="24" disabled={isNonWorkingAttendanceStatus(attForm.status)} value={attForm.worked_hours} onChange={(e) => setAttForm({ ...attForm, worked_hours: e.target.value })} className="mt-0.5 w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs font-mono disabled:bg-slate-50" />
                      </label>
                      <label className="text-[11px] text-slate-600">
                        Nocturnas (+25%)
                        <input type="number" step="0.25" min="0" max="24" disabled={isNonWorkingAttendanceStatus(attForm.status)} value={attForm.night_hours} onChange={(e) => setAttForm({ ...attForm, night_hours: e.target.value })} className="mt-0.5 w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs font-mono disabled:bg-slate-50" />
                      </label>
                      <label className="text-[11px] text-slate-600">
                        Atraso (min)
                        <input type="number" min="0" max="600" disabled={isNonWorkingAttendanceStatus(attForm.status)} value={attForm.late_minutes} onChange={(e) => setAttForm({ ...attForm, late_minutes: e.target.value })} className="mt-0.5 w-full rounded border border-slate-300 px-2.5 py-1.5 text-xs font-mono disabled:bg-slate-50" />
                      </label>
                      <label className="text-[11px] text-slate-600">
                        Turno (opcional)
                        <select value={attForm.shift_id} onChange={(e) => setAttForm({ ...attForm, shift_id: e.target.value })} className="mt-0.5 w-full rounded border border-slate-300 px-2 py-1.5 text-xs">
                          <option value="">Sem turno</option>
                          {shifts.map((s) => <option key={s.id} value={s.id}>{s.code} — {s.name}</option>)}
                        </select>
                      </label>
                      <input placeholder="Observações (opcional)" value={attForm.notes} onChange={(e) => setAttForm({ ...attForm, notes: e.target.value })} className="rounded border border-slate-300 px-2.5 py-2 text-xs col-span-2" />
                      <input placeholder="Justificação (obrigatória ao corrigir registo existente)" value={attForm.correction_reason} onChange={(e) => setAttForm({ ...attForm, correction_reason: e.target.value })} className="rounded border border-slate-300 px-2.5 py-2 text-xs col-span-2" />
                    </div>
                    <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg min-h-[38px]">Gravar presença</button>
                  </form>

                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      try {
                        const res = await apiRequest<{ compliance: { warnings: string[]; explanation: CalculationExplanation } }>('/api/hr/overtime', {
                          method: 'POST',
                          body: JSON.stringify({ ...otForm, hours: Number(otForm.hours) || 1 }),
                        });
                        setCalcModal(res.compliance.explanation);
                        setOtForm({ ...otForm, reason: '' });
                        void loadTab('assiduidade');
                      } catch (err) {
                        setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao registar horas extra.' });
                      }
                    }}
                    className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
                  >
                    <p className="text-sm font-semibold text-slate-900">Pedido de horas extra (limites Lei 13/2023)</p>
                    <div className="grid grid-cols-2 gap-2.5">
                      <select required value={otForm.employee_id} onChange={(e) => setOtForm({ ...otForm, employee_id: e.target.value })} className="rounded border border-slate-300 px-2.5 py-2 text-xs col-span-2">
                        <option value="">Colaborador</option>
                        {employees.map((e) => <option key={e.id} value={e.id}>{e.full_name}</option>)}
                      </select>
                      <input required type="date" value={otForm.work_date} onChange={(e) => setOtForm({ ...otForm, work_date: e.target.value })} className="rounded border border-slate-300 px-2.5 py-2 text-xs font-mono" />
                      <input required type="number" step="0.5" min="0.5" max="12" value={otForm.hours} onChange={(e) => setOtForm({ ...otForm, hours: e.target.value })} className="rounded border border-slate-300 px-2.5 py-2 text-xs font-mono" />
                      <select value={otForm.category} onChange={(e) => setOtForm({ ...otForm, category: e.target.value as typeof otForm.category })} className="rounded border border-slate-300 px-2.5 py-2 text-xs col-span-2">
                        <option value="normal_50">Normal (+50%)</option>
                        <option value="apos_20h_100">Após 20h (+100%)</option>
                        <option value="excepcional_100">Trabalho excepcional (+100%)</option>
                      </select>
                      <input required placeholder="Justificação" value={otForm.reason} onChange={(e) => setOtForm({ ...otForm, reason: e.target.value })} className="rounded border border-slate-300 px-2.5 py-2 text-xs col-span-2" />
                    </div>
                    <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg min-h-[38px]">Submeter pedido</button>
                  </form>
                </div>
              )}

              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                    <Upload className="w-4 h-4 text-brand-700" />
                    Importar Excel (.xlsx), CSV ou ficheiro ZKTeco (.dat/.txt)
                  </div>
                  <button
                    type="button"
                    onClick={() => void downloadProtectedFile('/api/hr/attendance/import-template', 'modelo_assiduidade_ost.xlsx').catch((err) => setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao descarregar modelo.' }))}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-brand-800 bg-brand-50 border border-brand-200 rounded-lg hover:bg-brand-100"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Descarregar modelo Excel
                  </button>
                </div>
                <p className="text-xs text-slate-600">
                  Colunas: Código colaborador, Data, Estado, Entrada, Saída, Horas trabalhadas, Horas nocturnas, Atraso (min), Notas. As horas e o adicional nocturno (20h–06h) são calculados automaticamente se ficarem vazios.
                </p>
                <div className="flex flex-wrap items-center gap-3">
                  <input
                    type="file"
                    accept=".xlsx,.csv,.dat,.txt"
                    disabled={Boolean(attendanceClosed) || !perms?.can_create}
                    onChange={async (e) => {
                      const file = e.target.files?.[0];
                      if (!file) return;
                      const fd = new FormData();
                      fd.append('file', file);
                      try {
                        const prev = await apiRequest<NonNullable<typeof attPreview>>('/api/hr/attendance/import-preview', { method: 'POST', body: fd });
                        setAttPreview(prev);
                        setMessage({
                          tone: prev.errors.length > 0 ? 'warning' : 'success',
                          text: `Ficheiro lido: ${prev.validRows.length} registo(s) válido(s) e ${prev.errors.length} erro(s). Reveja e clique em "Confirmar importação".`,
                        });
                      } catch (err) {
                        setAttPreview(null);
                        setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao ler ficheiro.' });
                      }
                      e.target.value = '';
                    }}
                    className="text-xs text-slate-600 file:mr-3 file:py-2 file:px-3 file:rounded file:border-0 file:bg-slate-100 disabled:opacity-50"
                  />
                  {attPreview && attPreview.validRows.length > 0 && !attendanceClosed && perms?.can_create && (
                    <button
                      type="button"
                      disabled={attCommitting}
                      onClick={async () => {
                        setAttCommitting(true);
                        try {
                          const res = await apiRequest<{ importedCount: number; updatedCount: number; skippedClosedCount: number }>(
                            '/api/hr/attendance/import-commit',
                            {
                              method: 'POST',
                              body: JSON.stringify({
                                source: attPreview.source,
                                rows: attPreview.validRows.map((r) => ({
                                  employee_id: r.employee_id,
                                  work_date: r.work_date,
                                  status: r.status,
                                  check_in: r.check_in,
                                  check_out: r.check_out,
                                  worked_hours: r.worked_hours,
                                  night_hours: r.night_hours,
                                  late_minutes: r.late_minutes,
                                  notes: r.notes,
                                })),
                              }),
                            }
                          );
                          setAttPreview(null);
                          setMessage({
                            tone: 'success',
                            text: `Importação concluída: ${res.importedCount} novo(s), ${res.updatedCount} actualizado(s)${res.skippedClosedCount > 0 ? `, ${res.skippedClosedCount} ignorado(s) por mês fechado` : ''}.`,
                          });
                          void loadTab('assiduidade');
                        } catch (err) {
                          setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao gravar importação.' });
                        } finally {
                          setAttCommitting(false);
                        }
                      }}
                      className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-60"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" />
                      {attCommitting ? 'A gravar...' : `Confirmar importação (${attPreview.validRows.length})`}
                    </button>
                  )}
                  {attPreview && (
                    <button type="button" onClick={() => setAttPreview(null)} className="text-xs text-slate-500 hover:text-slate-800 underline">
                      Limpar pré-visualização
                    </button>
                  )}
                </div>

                {attPreview && (
                  <div className="space-y-2 pt-2">
                    <p className="text-xs font-medium text-slate-700">
                      Pré-visualização: {attPreview.validRows.length} linha(s) válida(s) · {attPreview.errors.length} erro(s).
                    </p>
                    {attPreview.errors.length > 0 && (
                      <div className="rounded-lg border border-rose-200 bg-rose-50 p-3 text-xs text-rose-800 space-y-1 max-h-36 overflow-y-auto">
                        {attPreview.errors.map((err, i) => (
                          <p key={i}>Linha {err.rowNumber}: {err.message}</p>
                        ))}
                      </div>
                    )}
                    {attPreview.validRows.length > 0 && (
                      <div className="overflow-x-auto border border-slate-200 rounded-lg max-h-56 overflow-y-auto">
                        <table className="w-full text-xs text-left">
                          <thead className="bg-slate-50 text-slate-600 sticky top-0">
                            <tr>
                              <th className="px-3 py-1.5">Colaborador</th>
                              <th className="px-3 py-1.5">Data</th>
                              <th className="px-3 py-1.5">Estado</th>
                              <th className="px-3 py-1.5">Entrada / Saída</th>
                              <th className="px-3 py-1.5">Horas / Noct.</th>
                              <th className="px-3 py-1.5">Acção</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {attPreview.validRows.slice(0, 50).map((r) => (
                              <tr key={`${r.employee_id}-${r.work_date}-${r.rowNumber}`}>
                                <td className="px-3 py-1.5">{r.employee_code} — {r.employee_name}</td>
                                <td className="px-3 py-1.5 font-mono">{formatDateMz(r.work_date)}</td>
                                <td className="px-3 py-1.5">{ATTENDANCE_STATUS_LABELS[r.status]}</td>
                                <td className="px-3 py-1.5 font-mono">{r.check_in ?? '—'} / {r.check_out ?? '—'}</td>
                                <td className="px-3 py-1.5 font-mono">{r.worked_hours}h / {r.night_hours}h</td>
                                <td className="px-3 py-1.5">{r.will_update ? 'Actualizar' : 'Inserir'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </div>
                )}
              </div>

              {overtimeRows.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <div className="px-4 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">Pedidos de horas extra</div>
                  <table className="w-full text-xs text-left">
                    <tbody className="divide-y divide-slate-100">
                      {overtimeRows.map((o) => (
                        <tr key={o.id}>
                          <td className="px-4 py-2.5 font-medium">{o.employee_name}</td>
                          <td className="px-4 py-2.5 font-mono">{formatDateMz(o.work_date)}</td>
                          <td className="px-4 py-2.5 font-mono">{o.hours}h · {o.category === 'normal_50' ? '+50%' : '+100%'}</td>
                          <td className="px-4 py-2.5">{o.limit_warning ? <span className="text-amber-700 font-medium">{o.limit_warning}</span> : 'OK'}</td>
                          <td className="px-4 py-2.5">{o.status}</td>
                          <td className="px-4 py-2.5 text-right">
                            {o.status === 'pending' && perms?.can_approve && (
                              <div className="flex justify-end gap-2">
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      await apiRequest(`/api/hr/overtime/${o.id}/decide`, { method: 'POST', body: JSON.stringify({ decision: 'approved' }) });
                                      setMessage({ tone: 'success', text: 'Pedido de horas extra aprovado.' });
                                      void loadTab('assiduidade');
                                    } catch (err) {
                                      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao aprovar horas extra.' });
                                    }
                                  }}
                                  className="text-emerald-700 font-semibold hover:underline"
                                >
                                  Aprovar
                                </button>
                                <button
                                  type="button"
                                  onClick={async () => {
                                    try {
                                      await apiRequest(`/api/hr/overtime/${o.id}/decide`, { method: 'POST', body: JSON.stringify({ decision: 'rejected' }) });
                                      setMessage({ tone: 'success', text: 'Pedido de horas extra recusado.' });
                                      void loadTab('assiduidade');
                                    } catch (err) {
                                      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao recusar horas extra.' });
                                    }
                                  }}
                                  className="text-red-700 font-semibold hover:underline"
                                >
                                  Recusar
                                </button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {perms?.can_create && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    try {
                      await apiRequest('/api/hr/shifts', { method: 'POST', body: JSON.stringify(shiftForm) });
                      setShiftForm({ code: '', name: '', start_time: '08:00', end_time: '17:00', is_night_shift: false });
                      setMessage({ tone: 'success', text: 'Turno criado.' });
                      void loadTab('assiduidade');
                    } catch (err) {
                      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao criar turno.' });
                    }
                  }}
                  className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap gap-2 items-center"
                >
                  <span className="text-xs font-semibold text-slate-800 mr-2">Turnos ({shifts.length}):</span>
                  <input required placeholder="Cód." value={shiftForm.code} onChange={(e) => setShiftForm({ ...shiftForm, code: e.target.value })} className="w-20 rounded border border-slate-300 px-2 py-1 text-xs" />
                  <input required placeholder="Nome" value={shiftForm.name} onChange={(e) => setShiftForm({ ...shiftForm, name: e.target.value })} className="rounded border border-slate-300 px-2 py-1 text-xs" />
                  <input type="time" value={shiftForm.start_time} onChange={(e) => setShiftForm({ ...shiftForm, start_time: e.target.value })} className="rounded border border-slate-300 px-2 py-1 text-xs font-mono" />
                  <input type="time" value={shiftForm.end_time} onChange={(e) => setShiftForm({ ...shiftForm, end_time: e.target.value })} className="rounded border border-slate-300 px-2 py-1 text-xs font-mono" />
                  <label className="text-xs flex items-center gap-1"><input type="checkbox" checked={shiftForm.is_night_shift} onChange={(e) => setShiftForm({ ...shiftForm, is_night_shift: e.target.checked })} /> Nocturno (+25%)</label>
                  <button type="submit" className="px-3 py-1 text-xs font-semibold text-white bg-brand-700 rounded">Criar</button>
                </form>
              )}

              <ZktecoOptionalPanel
                employees={employees}
                canCreate={Boolean(perms?.can_create)}
                canEdit={Boolean(perms?.can_edit)}
                onSynced={() => void loadTab('assiduidade')}
              />

              {attendanceRows.length === 0 ? (
                <EmptyState title={`Sem registos em ${month}`} description="Registe presenças manualmente ou importe um ficheiro Excel/CSV." />
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-2.5">Data</th>
                        <th className="px-4 py-2.5">Colaborador</th>
                        <th className="px-4 py-2.5">Estado</th>
                        <th className="px-4 py-2.5">Entrada / Saída</th>
                        <th className="px-4 py-2.5">Horas / Noct.</th>
                        <th className="px-4 py-2.5">Origem</th>
                        <th className="px-4 py-2.5">Justificação / Notas</th>
                        <th className="px-4 py-2.5 text-right">Acção</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {attendanceRows.map((a) => (
                        <tr key={a.id}>
                          <td className="px-4 py-2.5 font-mono">{formatDateMz(a.work_date)}</td>
                          <td className="px-4 py-2.5 font-medium">{a.employee_name}</td>
                          <td className="px-4 py-2.5">{ATTENDANCE_STATUS_LABELS[a.status]}</td>
                          <td className="px-4 py-2.5 font-mono">{a.check_in ?? '—'} / {a.check_out ?? '—'}</td>
                          <td className="px-4 py-2.5 font-mono">{Number(a.worked_hours ?? 0)}h / {Number(a.night_hours ?? 0)}h</td>
                          <td className="px-4 py-2.5 text-slate-500">
                            {a.source === 'excel_import' ? 'Excel/CSV' : a.source === 'zkteco_file' ? 'ZKTeco Ficheiro' : a.source === 'zkteco_push' ? 'ZKTeco Push' : 'Manual'}
                          </td>
                          <td className="px-4 py-2.5 text-slate-500">{a.correction_reason ?? a.notes ?? '—'}</td>
                          <td className="px-4 py-2.5 text-right">
                            {!attendanceClosed && perms?.can_create && (
                              <button
                                type="button"
                                onClick={() => {
                                  setAttForm({
                                    employee_id: a.employee_id,
                                    work_date: a.work_date.slice(0, 10),
                                    shift_id: a.shift_id ?? '',
                                    status: a.status,
                                    check_in: a.check_in ?? '08:00',
                                    check_out: a.check_out ?? '17:00',
                                    worked_hours: String(a.worked_hours ?? '0'),
                                    night_hours: String(a.night_hours ?? '0'),
                                    late_minutes: String(a.late_minutes ?? 0),
                                    notes: a.notes ?? '',
                                    correction_reason: '',
                                  });
                                  window.scrollTo({ top: 0, behavior: 'smooth' });
                                }}
                                className="text-brand-700 font-semibold hover:underline"
                              >
                                Corrigir
                              </button>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* M4. FERIAS E LICENCAS */}
          {activeTab === 'ferias' && (
            <div className="space-y-6">
              <header className="flex flex-col gap-4 rounded-2xl border border-blue-100 bg-white p-5 shadow-sm lg:flex-row lg:items-center lg:justify-between">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-2xl font-bold tracking-tight text-slate-950">Férias e Licenças</h2>
                    <span className="rounded-full border border-blue-200 bg-blue-50 px-3 py-1 text-xs font-semibold text-blue-900">Lei n.º 13/2023</span>
                  </div>
                  <p className="mt-1 max-w-3xl text-sm text-slate-600">Gestão de solicitações, aprovações, saldos de férias, calendário de ausências e histórico.</p>
                </div>
                {perms?.can_create && (
                  <button type="button" onClick={() => setLeaveFormOpen(true)} className="inline-flex min-h-11 shrink-0 items-center justify-center gap-2 rounded-xl bg-blue-700 px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-blue-800">
                    <Plus className="h-4 w-4" /> Nova Solicitação (Férias / Falta)
                  </button>
                )}
              </header>

              <nav aria-label="Secções de férias e licenças" className="flex w-fit max-w-full gap-1 overflow-x-auto rounded-xl bg-slate-100 p-1">
                {[
                  { id: 'requests', label: 'Solicitações & Aprovações', icon: Clock },
                  { id: 'balances', label: 'Saldos de Férias (Lei 13/2023)', icon: ShieldCheck },
                  { id: 'calendar', label: 'Calendário Mensal', icon: CalendarDays },
                  { id: 'history', label: 'Histórico & Livro de Férias', icon: RefreshCw },
                ].map((tab) => {
                  const Icon = tab.icon;
                  return (
                    <button
                      key={tab.id}
                      type="button"
                      aria-current={leaveSubview === tab.id ? 'page' : undefined}
                      onClick={() => setLeaveSubview(tab.id as typeof leaveSubview)}
                      className={`inline-flex min-h-10 shrink-0 items-center gap-2 rounded-lg px-3 py-2 text-xs font-semibold transition-colors ${leaveSubview === tab.id ? 'bg-white text-slate-950 shadow-sm' : 'text-slate-600 hover:bg-white/70 hover:text-slate-900'}`}
                    >
                      <Icon className="h-4 w-4" /> {tab.label}
                    </button>
                  );
                })}
              </nav>

              <div className="grid grid-cols-1 gap-3 md:grid-cols-3">
                <button type="button" onClick={() => { setLeaveSubview('requests'); setLeaveStatusFilter('pending'); }} className="rounded-2xl border border-blue-100 bg-white p-4 text-left shadow-sm hover:border-amber-200">
                  <span className="flex items-center justify-between text-sm font-medium text-slate-500">Pedidos Pendentes <span className="rounded-xl border border-amber-200 bg-amber-50 p-2 text-amber-700"><Clock className="h-5 w-5" /></span></span>
                  <strong className="mt-1 block text-2xl tabular-nums text-amber-600">{pendingLeaveCount}</strong>
                  <span className="mt-1 block text-sm text-slate-500">Aguardam validação ou parecer</span>
                </button>
                <button type="button" onClick={() => { setLeaveSubview('requests'); setLeaveStatusFilter('approved'); }} className="rounded-2xl border border-blue-100 bg-white p-4 text-left shadow-sm hover:border-blue-200">
                  <span className="flex items-center justify-between text-sm font-medium text-slate-500">Ausências Homologadas <span className="rounded-xl border border-blue-200 bg-blue-50 p-2 text-blue-700"><CheckCircle2 className="h-5 w-5" /></span></span>
                  <strong className="mt-1 block text-2xl tabular-nums text-blue-700">{approvedLeaveCount}</strong>
                  <span className="mt-1 block text-sm text-slate-500">Deferidas com parecer favorável</span>
                </button>
                <button type="button" onClick={() => setLeaveSubview('calendar')} className="rounded-2xl border border-blue-100 bg-white p-4 text-left shadow-sm hover:border-blue-200">
                  <span className="flex items-center justify-between text-sm font-medium text-slate-500">Em Gozo no Mês Corrente <span className="rounded-xl border border-blue-200 bg-blue-50 p-2 text-blue-700"><CalendarDays className="h-5 w-5" /></span></span>
                  <strong className="mt-1 block text-2xl tabular-nums text-blue-700">{approvedLeavesThisMonth}</strong>
                  <span className="mt-1 block text-sm text-slate-500">Ausências aprovadas neste mês</span>
                </button>
              </div>

              {leaveSubview === 'requests' && (
                <section className="space-y-4">
                  <div className="rounded-2xl border border-blue-100 bg-white p-4 shadow-sm">
                    <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                      <label className="relative block w-full lg:max-w-md">
                        <Search className="absolute left-3 top-3 h-4 w-4 text-slate-400" />
                        <input value={leaveSearch} onChange={(event) => setLeaveSearch(event.target.value)} placeholder="Pesquisar por colaborador, tipo ou motivo..." className="min-h-10 w-full rounded-lg border border-blue-100 bg-white py-2 pl-10 pr-3 text-sm text-slate-800 placeholder:text-slate-400" />
                      </label>
                      {perms?.can_create && <button type="button" onClick={() => setLeaveFormOpen(true)} className="inline-flex min-h-10 items-center justify-center gap-2 rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800"><CalendarDays className="h-4 w-4" /> Submeter Nova Solicitação</button>}
                    </div>
                    <div className="mt-3 flex flex-col gap-3 border-t border-blue-100 pt-3 lg:flex-row lg:items-center lg:justify-between">
                      <div className="flex flex-wrap items-center gap-2 text-sm">
                        <span className="mr-1 text-slate-500">Estado:</span>
                        {[
                          { label: 'Todas', value: '' },
                          { label: 'Pendentes', value: 'pending' },
                          { label: 'Aprovadas', value: 'approved' },
                          { label: 'Rejeitadas', value: 'rejected' },
                          { label: 'Canceladas', value: 'cancelled' },
                        ].map((filter) => (
                          <button key={filter.value || 'all'} type="button" onClick={() => setLeaveStatusFilter(filter.value)} className={`rounded-lg px-3 py-1.5 text-xs font-semibold ${leaveStatusFilter === filter.value ? 'bg-slate-900 text-white' : 'bg-blue-50 text-slate-600 hover:bg-blue-100'}`}>{filter.label}</button>
                        ))}
                      </div>
                      <label className="flex items-center gap-2 text-sm text-slate-500">
                        Departamento:
                        <select value={leaveDepartmentFilter} onChange={(event) => setLeaveDepartmentFilter(event.target.value)} className="min-h-9 rounded-lg border border-blue-100 bg-white px-3 text-xs text-slate-700">
                          <option value="">Todos os Departamentos</option>
                          {lookups.departments.map((department) => <option key={department.id} value={department.id}>{department.name}</option>)}
                        </select>
                      </label>
                    </div>
                  </div>

                  {filteredLeaveRequests.length === 0 ? (
                    <EmptyState title="Sem solicitações para mostrar" description="Altere os filtros ou submeta uma nova solicitação." />
                  ) : filteredLeaveRequests.map((request) => {
                    const statusPresentation: Record<string, { label: string; className: string }> = {
                      pending: { label: 'Pendente', className: 'border-amber-200 bg-amber-50 text-amber-800' },
                      approved: { label: 'Aprovada', className: 'border-emerald-200 bg-emerald-50 text-emerald-800' },
                      rejected: { label: 'Rejeitada', className: 'border-rose-200 bg-rose-50 text-rose-800' },
                      cancelled: { label: 'Cancelada', className: 'border-slate-200 bg-slate-100 text-slate-700' },
                    };
                    const status = statusPresentation[request.status] ?? { label: request.status, className: 'border-slate-200 bg-slate-100 text-slate-700' };
                    return (
                      <article key={request.id} className="rounded-2xl border border-blue-100 bg-white p-4 shadow-sm">
                        <div className="flex flex-col gap-4 xl:flex-row xl:items-center xl:justify-between">
                          <div className="min-w-0 flex-1">
                            <div className="flex flex-wrap items-center gap-2">
                              <span className={`rounded-full border px-3 py-1 text-xs font-semibold ${status.className}`}>{status.label}</span>
                              <span className="text-sm font-bold text-slate-900">{LEAVE_TYPE_LABELS[request.leave_type]}</span>
                              {request.leave_type === 'ferias' && <span className="rounded-md border border-blue-200 bg-blue-50 px-2 py-1 text-[11px] font-semibold text-blue-800">Subsídio de férias · Lei 13/2023</span>}
                            </div>
                            <p className="mt-2 text-sm font-semibold text-slate-900">{request.employee_name}{request.department_name ? <span className="font-normal text-slate-500"> · {request.department_name}</span> : null}</p>
                            <p className="mt-1 text-xs text-slate-500">{request.reason || 'Sem motivo indicado'}</p>
                          </div>
                          <div className="grid grid-cols-2 gap-3 text-sm xl:min-w-[370px]">
                            <div><p className="text-xs font-medium uppercase text-slate-500">Período</p><p className="mt-1 font-semibold text-slate-900">{formatDateMz(request.start_date)} até {formatDateMz(request.end_date)}</p></div>
                            <div className="rounded-lg border border-blue-100 px-3 py-2"><p className="text-xs uppercase text-slate-500">Duração</p><p className="font-bold text-slate-900">{request.business_days ?? Number(request.days_requested)} {request.leave_type === 'ferias' ? 'dias úteis' : 'dias'}</p></div>
                          </div>
                          <div className="flex items-center justify-end gap-2">
                            <button type="button" title="Imprimir" aria-label="Imprimir solicitação" onClick={() => window.print()} className="rounded-lg border border-blue-100 p-2 text-slate-600 hover:bg-blue-50"><Printer className="h-4 w-4" /></button>
                            <button type="button" onClick={() => setLeaveDetailTarget(request)} className="inline-flex min-h-10 items-center gap-1 rounded-lg px-3 text-sm font-semibold text-blue-800 hover:bg-blue-50">Detalhes <ChevronRight className="h-4 w-4" /></button>
                          </div>
                        </div>
                        {request.status === 'pending' && perms?.can_approve && (
                          <div className="mt-4 flex justify-end gap-2 border-t border-slate-100 pt-3">
                            <button type="button" onClick={() => void decideLeaveRequest(request.id, 'rejected')} className="rounded-lg border border-rose-200 px-3 py-2 text-xs font-semibold text-rose-700 hover:bg-rose-50">Rejeitar</button>
                            <button type="button" onClick={() => void decideLeaveRequest(request.id, 'approved')} className="rounded-lg bg-emerald-700 px-3 py-2 text-xs font-semibold text-white hover:bg-emerald-800">Aprovar</button>
                          </div>
                        )}
                      </article>
                    );
                  })}
                </section>
              )}

              {leaveSubview === 'balances' && (
                <section className="overflow-x-auto rounded-2xl border border-blue-100 bg-white shadow-sm">
                  <div className="border-b border-blue-100 px-5 py-4">
                    <h3 className="text-sm font-bold text-slate-900">Saldos de Férias</h3>
                    <p className="mt-1 text-xs text-slate-500">Os dias gozados consideram férias aprovadas, dias úteis e feriados registados.</p>
                  </div>
                  {leaveBalances.length === 0 ? <p className="p-5 text-sm text-slate-500">Não há colaboradores activos para apresentar.</p> : (
                    <table className="w-full min-w-[760px] text-left text-sm">
                      <thead className="border-b border-slate-100 bg-slate-50 text-xs font-semibold uppercase text-slate-500">
                        <tr><th className="px-5 py-3">Colaborador</th><th className="px-4 py-3 text-right">Direito</th><th className="px-4 py-3 text-right">Dias gozados</th><th className="px-4 py-3 text-right">Disponível</th><th className="px-4 py-3 text-right">Cálculo</th></tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {leaveBalances.map((balance) => (
                          <tr key={balance.employee_id} className="hover:bg-blue-50/40">
                            <td className="px-5 py-3 font-semibold text-slate-900">{balance.full_name}</td>
                            <td className="px-4 py-3 text-right tabular-nums">{balance.entitledDays} dias</td>
                            <td className="px-4 py-3 text-right tabular-nums">{balance.usedDays} dias</td>
                            <td className="px-4 py-3 text-right font-bold tabular-nums text-blue-800">{balance.availableDays} dias</td>
                            <td className="px-4 py-3 text-right"><button type="button" onClick={() => setCalcModal(balance.explanation)} className="inline-flex items-center gap-1 text-xs font-semibold text-blue-800 hover:underline"><Calculator className="h-3.5 w-3.5" /> Ver cálculo</button></td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </section>
              )}

              {leaveSubview === 'calendar' && (
                <section className="space-y-4">
                  <div className="rounded-2xl border border-blue-100 bg-white p-4 shadow-sm">
                    <div className="mb-4 flex items-center justify-between gap-3">
                      <button type="button" aria-label="Mês anterior" onClick={() => {
                        const [year, month] = leaveMonth.split('-').map(Number);
                        setLeaveMonth(new Date(Date.UTC(year, month - 2, 1)).toISOString().slice(0, 7));
                      }} className="rounded-lg border border-blue-100 p-2 text-blue-800 hover:bg-blue-50"><ChevronLeft className="h-4 w-4" /></button>
                      <h3 className="text-base font-bold capitalize text-slate-900">{leaveCalendarLabel}</h3>
                      <button type="button" aria-label="Mês seguinte" onClick={() => {
                        const [year, month] = leaveMonth.split('-').map(Number);
                        setLeaveMonth(new Date(Date.UTC(year, month, 1)).toISOString().slice(0, 7));
                      }} className="rounded-lg border border-blue-100 p-2 text-blue-800 hover:bg-blue-50"><ChevronRight className="h-4 w-4" /></button>
                    </div>
                    <div className="grid grid-cols-7 border-l border-t border-slate-200">
                      {['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'].map((day) => <div key={day} className="border-b border-r border-slate-200 bg-slate-50 p-2 text-center text-xs font-semibold text-slate-600">{day}</div>)}
                      {leaveCalendarCells.map((date, index) => {
                        if (!date) return <div key={`empty-${index}`} className="min-h-24 border-b border-r border-slate-200 bg-slate-50/50" />;
                        const dayHolidays = holidays.filter((holiday) => holiday.holiday_date.slice(0, 10) === date);
                        const dayRequests = leaveRequests.filter((request) => (
                          request.status === 'approved' && request.start_date <= date && request.end_date >= date
                        ));
                        return (
                          <div key={date} className={`min-h-24 border-b border-r border-slate-200 p-2 ${dayHolidays.length ? 'bg-amber-50/60' : 'bg-white'}`}>
                            <span className="text-xs font-semibold tabular-nums text-slate-700">{Number(date.slice(-2))}</span>
                            {dayHolidays.map((holiday) => <p key={holiday.id} className="mt-1 truncate rounded bg-amber-100 px-1.5 py-1 text-[10px] font-semibold text-amber-900" title={holiday.name}>{holiday.name}</p>)}
                            {dayRequests.slice(0, 2).map((request) => <p key={request.id} className="mt-1 truncate rounded bg-blue-100 px-1.5 py-1 text-[10px] font-medium text-blue-900" title={request.employee_name}>{request.employee_name}</p>)}
                            {dayRequests.length > 2 && <p className="mt-1 text-[10px] text-slate-500">+{dayRequests.length - 2} ausências</p>}
                          </div>
                        );
                      })}
                    </div>
                  </div>
                  <div className="rounded-2xl border border-blue-100 bg-white p-5 shadow-sm">
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                      <h3 className="text-sm font-bold text-slate-900">Feriados e dias não úteis</h3>
                      <span className="text-xs text-slate-500">{holidays.length} registados</span>
                    </div>
                    {perms?.can_create && (
                      <form onSubmit={async (event) => {
                        event.preventDefault();
                        try {
                          await apiRequest('/api/hr/holidays', { method: 'POST', body: JSON.stringify({ ...holidayForm, is_national: true }) });
                          setHolidayForm({ holiday_date: '', name: '' });
                          await loadTab('ferias');
                          setMessage({ tone: 'success', text: 'Feriado adicionado.' });
                        } catch (err) {
                          setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Não foi possível adicionar o feriado.' });
                        }
                      }} className="mb-3 flex flex-wrap gap-2">
                        <input required type="date" value={holidayForm.holiday_date} onChange={(event) => setHolidayForm({ ...holidayForm, holiday_date: event.target.value })} className="min-h-10 rounded-lg border border-slate-200 px-3 text-sm" />
                        <input required placeholder="Nome do feriado" value={holidayForm.name} onChange={(event) => setHolidayForm({ ...holidayForm, name: event.target.value })} className="min-h-10 min-w-48 flex-1 rounded-lg border border-slate-200 px-3 text-sm" />
                        <button type="submit" className="rounded-lg bg-blue-700 px-4 py-2 text-sm font-semibold text-white hover:bg-blue-800">Adicionar feriado</button>
                      </form>
                    )}
                    <ul className="divide-y divide-slate-100 text-sm">
                      {holidays.map((holiday) => <li key={holiday.id} className="flex justify-between gap-3 py-2"><span className="font-medium text-slate-800">{holiday.name}</span><span className="shrink-0 text-slate-500">{formatDateMz(holiday.holiday_date)}</span></li>)}
                    </ul>
                  </div>
                </section>
              )}

              {leaveSubview === 'history' && (
                <section className="overflow-x-auto rounded-2xl border border-blue-100 bg-white shadow-sm">
                  <div className="border-b border-blue-100 px-5 py-4">
                    <h3 className="text-sm font-bold text-slate-900">Histórico e Livro de Férias</h3>
                    <p className="mt-1 text-xs text-slate-500">Registo cronológico das solicitações e decisões.</p>
                  </div>
                  {leaveRequests.length === 0 ? <p className="p-5 text-sm text-slate-500">Ainda não há movimentos registados.</p> : (
                    <table className="w-full min-w-[850px] text-left text-xs">
                      <thead className="border-b border-slate-100 bg-slate-50 font-semibold uppercase text-slate-500">
                        <tr><th className="px-4 py-3">Data do pedido</th><th className="px-4 py-3">Colaborador</th><th className="px-4 py-3">Tipo</th><th className="px-4 py-3">Período</th><th className="px-4 py-3 text-right">Dias úteis</th><th className="px-4 py-3">Estado</th><th className="px-4 py-3">Decisão</th></tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {[...leaveRequests].sort((a, b) => b.start_date.localeCompare(a.start_date)).map((request) => (
                          <tr key={request.id}>
                            <td className="px-4 py-3">{request.created_at ? formatDateMz(request.created_at) : '—'}</td>
                            <td className="px-4 py-3 font-semibold text-slate-900">{request.employee_name}</td>
                            <td className="px-4 py-3">{LEAVE_TYPE_LABELS[request.leave_type]}</td>
                            <td className="px-4 py-3">{formatDateMz(request.start_date)} – {formatDateMz(request.end_date)}</td>
                            <td className="px-4 py-3 text-right tabular-nums">{request.business_days ?? Number(request.days_requested)}</td>
                            <td className="px-4 py-3">{request.status === 'approved' ? 'Aprovada' : request.status === 'pending' ? 'Pendente' : request.status === 'rejected' ? 'Rejeitada' : 'Cancelada'}</td>
                            <td className="px-4 py-3">{request.approved_at ? formatDateMz(request.approved_at) : '—'}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  )}
                </section>
              )}

              {leaveFormOpen && perms?.can_create && (
                <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/40 p-3" onMouseDown={(event) => { if (event.target === event.currentTarget) setLeaveFormOpen(false); }}>
                  <form onSubmit={async (event) => {
                    event.preventDefault();
                    if (leaveForm.leave_type === 'ferias' && leaveBusinessDaysPreview < 1) {
                      setMessage({ tone: 'error', text: 'O período seleccionado não contém dias úteis de férias.' });
                      return;
                    }
                    try {
                      await apiRequest('/api/hr/leaves', {
                        method: 'POST',
                        body: JSON.stringify({
                          ...leaveForm,
                          days_requested: leaveForm.leave_type === 'ferias' ? leaveBusinessDaysPreview : Number(leaveForm.days_requested) || 1,
                        }),
                      });
                      setLeaveFormOpen(false);
                      setLeaveForm({ ...leaveForm, reason: '' });
                      await loadTab('ferias');
                      setMessage({ tone: 'success', text: 'Solicitação submetida para aprovação.' });
                    } catch (err) {
                      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Não foi possível submeter a solicitação.' });
                    }
                  }} className="max-h-[92vh] w-full max-w-2xl overflow-y-auto rounded-2xl bg-white p-5 shadow-2xl">
                    <div className="mb-5 flex items-start justify-between gap-4 border-b border-slate-100 pb-4">
                      <div><h3 className="text-lg font-bold text-slate-900">Nova Solicitação</h3><p className="mt-1 text-sm text-slate-500">Informe o colaborador, o tipo e o período de ausência.</p></div>
                      <button type="button" aria-label="Fechar" onClick={() => setLeaveFormOpen(false)} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"><X className="h-5 w-5" /></button>
                    </div>
                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      <label className="text-xs font-semibold text-slate-600 sm:col-span-2">Colaborador
                        <select required value={leaveForm.employee_id} onChange={(event) => setLeaveForm({ ...leaveForm, employee_id: event.target.value })} className="mt-1 min-h-11 w-full rounded-lg border border-slate-200 px-3 text-sm font-normal text-slate-900">
                          <option value="">Seleccione o colaborador</option>
                          {employees.filter((employee) => employee.status === 'active').map((employee) => <option key={employee.id} value={employee.id}>{employee.full_name} · {employee.employee_code}</option>)}
                        </select>
                      </label>
                      <label className="text-xs font-semibold text-slate-600 sm:col-span-2">Tipo de solicitação
                        <select required value={leaveForm.leave_type} onChange={(event) => setLeaveForm({ ...leaveForm, leave_type: event.target.value as LeaveType })} className="mt-1 min-h-11 w-full rounded-lg border border-slate-200 px-3 text-sm font-normal text-slate-900">
                          {LEAVE_TYPES.map((type) => <option key={type} value={type}>{LEAVE_TYPE_LABELS[type]}</option>)}
                        </select>
                      </label>
                      <label className="text-xs font-semibold text-slate-600">Data de início
                        <input required type="date" value={leaveForm.start_date} onChange={(event) => setLeaveForm({ ...leaveForm, start_date: event.target.value })} className="mt-1 min-h-11 w-full rounded-lg border border-slate-200 px-3 text-sm font-normal text-slate-900" />
                      </label>
                      <label className="text-xs font-semibold text-slate-600">Data de fim
                        <input required type="date" min={leaveForm.start_date} value={leaveForm.end_date} onChange={(event) => setLeaveForm({ ...leaveForm, end_date: event.target.value })} className="mt-1 min-h-11 w-full rounded-lg border border-slate-200 px-3 text-sm font-normal text-slate-900" />
                      </label>
                      {leaveForm.leave_type === 'ferias' ? (
                        <div className="rounded-xl border border-blue-100 bg-blue-50/60 p-4 sm:col-span-2">
                          <p className="text-xs font-semibold uppercase tracking-wide text-blue-900">Duração calculada</p>
                          <p className="mt-1 text-xl font-bold tabular-nums text-blue-900">{leaveBusinessDaysPreview} dias úteis</p>
                          <p className="mt-1 text-xs text-slate-600">Fins-de-semana e feriados registados não são descontados do saldo.</p>
                        </div>
                      ) : (
                        <label className="text-xs font-semibold text-slate-600 sm:col-span-2">Dias solicitados
                          <input required type="number" step="0.5" min="0.5" max="120" value={leaveForm.days_requested} onChange={(event) => setLeaveForm({ ...leaveForm, days_requested: event.target.value })} className="mt-1 min-h-11 w-full rounded-lg border border-slate-200 px-3 text-sm font-normal text-slate-900" />
                        </label>
                      )}
                      <label className="text-xs font-semibold text-slate-600 sm:col-span-2">Motivo / observações
                        <textarea rows={3} value={leaveForm.reason} onChange={(event) => setLeaveForm({ ...leaveForm, reason: event.target.value })} className="mt-1 w-full rounded-lg border border-slate-200 px-3 py-2 text-sm font-normal text-slate-900" />
                      </label>
                    </div>
                    <div className="mt-5 flex justify-end gap-2 border-t border-slate-100 pt-4">
                      <button type="button" onClick={() => setLeaveFormOpen(false)} className="min-h-10 rounded-lg border border-slate-200 px-4 text-sm font-semibold text-slate-700 hover:bg-slate-50">Cancelar</button>
                      <button type="submit" className="min-h-10 rounded-lg bg-blue-700 px-4 text-sm font-semibold text-white hover:bg-blue-800">Submeter solicitação</button>
                    </div>
                  </form>
                </div>
              )}

              {leaveDetailTarget && (
                <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/40 p-3" onMouseDown={(event) => { if (event.target === event.currentTarget) setLeaveDetailTarget(null); }}>
                  <section role="dialog" aria-modal="true" aria-labelledby="leave-detail-title" className="w-full max-w-xl rounded-2xl bg-white p-5 shadow-2xl">
                    <header className="mb-4 flex items-start justify-between gap-3 border-b border-slate-100 pb-4">
                      <div><h3 id="leave-detail-title" className="text-lg font-bold text-slate-900">Detalhes da solicitação</h3><p className="mt-1 text-sm text-slate-500">{leaveDetailTarget.employee_name}</p></div>
                      <button type="button" aria-label="Fechar detalhes" onClick={() => setLeaveDetailTarget(null)} className="rounded-lg p-2 text-slate-500 hover:bg-slate-100"><X className="h-5 w-5" /></button>
                    </header>
                    <dl className="grid grid-cols-2 gap-4 text-sm">
                      <div><dt className="text-xs text-slate-500">Tipo</dt><dd className="mt-1 font-semibold">{LEAVE_TYPE_LABELS[leaveDetailTarget.leave_type]}</dd></div>
                      <div><dt className="text-xs text-slate-500">Estado</dt><dd className="mt-1 font-semibold">{leaveDetailTarget.status === 'approved' ? 'Aprovada' : leaveDetailTarget.status === 'pending' ? 'Pendente' : leaveDetailTarget.status === 'rejected' ? 'Rejeitada' : 'Cancelada'}</dd></div>
                      <div><dt className="text-xs text-slate-500">Início</dt><dd className="mt-1 font-semibold">{formatDateMz(leaveDetailTarget.start_date)}</dd></div>
                      <div><dt className="text-xs text-slate-500">Fim</dt><dd className="mt-1 font-semibold">{formatDateMz(leaveDetailTarget.end_date)}</dd></div>
                      <div><dt className="text-xs text-slate-500">Duração</dt><dd className="mt-1 font-semibold">{leaveDetailTarget.business_days ?? Number(leaveDetailTarget.days_requested)} {leaveDetailTarget.leave_type === 'ferias' ? 'dias úteis' : 'dias'}</dd></div>
                      <div className="col-span-2"><dt className="text-xs text-slate-500">Motivo / observações</dt><dd className="mt-1 whitespace-pre-wrap font-medium">{leaveDetailTarget.reason || 'Sem motivo indicado.'}</dd></div>
                    </dl>
                    {leaveDetailTarget.status === 'pending' && perms?.can_approve && <div className="mt-5 flex justify-end gap-2 border-t border-slate-100 pt-4"><button type="button" onClick={() => { setLeaveDetailTarget(null); void decideLeaveRequest(leaveDetailTarget.id, 'rejected'); }} className="rounded-lg border border-rose-200 px-4 py-2 text-sm font-semibold text-rose-700 hover:bg-rose-50">Rejeitar</button><button type="button" onClick={() => { setLeaveDetailTarget(null); void decideLeaveRequest(leaveDetailTarget.id, 'approved'); }} className="rounded-lg bg-emerald-700 px-4 py-2 text-sm font-semibold text-white hover:bg-emerald-800">Aprovar</button></div>}
                  </section>
                </div>
              )}
            </div>
          )}

          {(activeTab === 'disciplina' ||
            activeTab === 'cessacao' ||
            activeTab === 'recrutamento' ||
            activeTab === 'desempenho' ||
            activeTab === 'portal') && (
            <HrLifecycleView
              session={session}
              mode={activeTab}
              employees={employees}
            />
          )}
        </>
      )}

      <CalculationModal explanation={calcModal} onClose={() => setCalcModal(null)} />
    </div>
  );
}
