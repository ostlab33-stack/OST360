import { useCallback, useEffect, useState, type FormEvent, type ReactNode } from 'react';
import { Briefcase, Calculator, CalendarDays, Clock, FileText, Lock, Target, Upload, UserCheck, Users, UserX } from 'lucide-react';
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
import type { CalculationExplanation, SessionContext } from '../../shared/types.ts';
import { formatDateMz, formatMzn } from '../../shared/mozambiqueTaxEngine.ts';
import { apiRequest, downloadProtectedFile } from '../lib/api.ts';
import { HrLifecycleView } from './HrLifecycleView.tsx';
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
}: {
  form: EmployeeFormState;
  onChange: (next: EmployeeFormState) => void;
  lookups: EmployeeLookups;
  errors: Record<string, string>;
  editing: boolean;
  onSubmit: (event: FormEvent) => void;
  onCancel: () => void;
}) {
  const inputClass = 'w-full rounded-lg border border-slate-300 px-3 py-2 text-xs min-h-[40px]';
  const set = <K extends keyof EmployeeFormState>(key: K, value: EmployeeFormState[K]) =>
    onChange({ ...form, [key]: value });

  return (
    <form onSubmit={onSubmit} className="bg-white border border-slate-200 rounded-xl p-5 space-y-6">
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
          <FormField label="Departamento">
            <select value={form.department_id} onChange={(e) => set('department_id', e.target.value)} className={inputClass}>
              <option value="">Não atribuído</option>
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
        {editing && <button type="button" onClick={onCancel} className="px-4 py-2 text-xs font-semibold border border-slate-300 rounded-lg">Cancelar</button>}
        <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[40px]">
          {editing ? 'Guardar alterações' : 'Registar colaborador'}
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

  // Contratos
  const [contracts, setContracts] = useState<ContractRecord[]>([]);
  const [contractForm, setContractForm] = useState({
    employee_id: '',
    contract_type: 'prazo_certo' as ContractType,
    start_date: new Date().toISOString().slice(0, 10),
    end_date: '',
    probation_end_date: '',
    probation_in_writing: true,
    weekly_hours: '48',
    base_salary: '',
    notes: '',
  });
  const [amendContractId, setAmendContractId] = useState<string | null>(null);
  const [amendForm, setAmendForm] = useState({
    amendment_type: 'renovacao' as 'renovacao' | 'adenda' | 'ajuste_salarial' | 'alteracao_cargo',
    effective_date: new Date().toISOString().slice(0, 10),
    new_end_date: '',
    new_base_salary: '',
    summary: '',
  });

  // M3
  const [month, setMonth] = useState(new Date().toISOString().slice(0, 7));
  const [attendanceClosed, setAttendanceClosed] = useState<{ closed_at: string; total_records: number; total_absences: number } | null>(null);
  const [attendanceRows, setAttendanceRows] = useState<Array<{ id: string; employee_name: string; work_date: string; status: AttendanceStatus; check_in: string | null; check_out: string | null; worked_hours: string; correction_reason: string | null }>>([]);
  const [overtimeRows, setOvertimeRows] = useState<Array<{ id: string; employee_name: string; work_date: string; hours: string; category: string; status: string; limit_warning: string | null }>>([]);
  const [shifts, setShifts] = useState<Array<{ id: string; code: string; name: string; start_time: string; end_time: string; is_night_shift: boolean }>>([]);
  const [shiftForm, setShiftForm] = useState({ code: '', name: '', start_time: '08:00', end_time: '17:00', is_night_shift: false });
  const [attForm, setAttForm] = useState({
    employee_id: '',
    work_date: new Date().toISOString().slice(0, 10),
    status: 'presente' as AttendanceStatus,
    check_in: '08:00',
    check_out: '17:00',
    worked_hours: '8',
    correction_reason: '',
  });
  const [otForm, setOtForm] = useState({
    employee_id: '',
    work_date: new Date().toISOString().slice(0, 10),
    hours: '2',
    category: 'normal_50' as 'normal_50' | 'apos_20h_100' | 'excepcional_100',
    reason: '',
  });
  const [attPreview, setAttPreview] = useState<{ validCount: number; errors: Array<{ rowNumber: number; message: string }> } | null>(null);

  // M4
  const [leaveRequests, setLeaveRequests] = useState<Array<{ id: string; employee_name: string; leave_type: LeaveType; start_date: string; end_date: string; days_requested: string; status: string; reason: string | null }>>([]);
  const [leaveBalances, setLeaveBalances] = useState<Array<{ employee_id: string; full_name: string; entitledDays: number; usedDays: number; availableDays: number; explanation: CalculationExplanation }>>([]);
  const [holidays, setHolidays] = useState<Array<{ id: string; holiday_date: string; name: string; is_national: boolean }>>([]);
  const [leaveForm, setLeaveForm] = useState({
    employee_id: '',
    leave_type: 'ferias' as LeaveType,
    start_date: new Date().toISOString().slice(0, 10),
    end_date: new Date().toISOString().slice(0, 10),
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

  const loadTab = useCallback(async (tab: PeopleTab) => {
    setLoading(true);
    setMessage(null);
    try {
      await loadEmployees();
      if (tab === 'colaboradores') {
        await loadLookups();
      }
      if (tab === 'contratos') {
        setContracts(await apiRequest<ContractRecord[]>('/api/hr/contracts'));
      } else if (tab === 'assiduidade') {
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
  }, [loadEmployees, loadLookups, month]);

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

  async function openEmployeeDetail(id: string) {
    setSelectedEmpId(id);
    const data = await apiRequest<NonNullable<typeof empDetail>>(`/api/hr/employees/${id}/history`);
    setEmpDetail(data);
  }

  function validateEmployeeForm(): Record<string, string> {
    const errors: Record<string, string> = {};
    if (!empForm.employee_code.trim()) errors.employee_code = 'Código obrigatório.';
    if (empForm.full_name.trim().length < 2) errors.full_name = 'Nome completo obrigatório.';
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
    if (!editingEmployeeId && !empForm.id_doc_number.trim()) errors.id_doc_number = 'Número do documento obrigatório.';
    if (!editingEmployeeId && !empForm.base_salary) errors.base_salary = 'Salário base obrigatório.';
    return errors;
  }

  async function handleSaveEmployee(e: FormEvent) {
    e.preventDefault();
    const errors = validateEmployeeForm();
    setEmployeeFieldErrors(errors);
    if (Object.keys(errors).length > 0) {
      setMessage({ tone: 'error', text: 'Corrija os campos assinalados.' });
      return;
    }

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
      setMessage({ tone: 'success', text: editingEmployeeId ? 'Colaborador actualizado.' : 'Colaborador registado com dados cifrados.' });
      void loadTab('colaboradores');
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao guardar colaborador.' });
    }
  }

  async function startEditingEmployee(employee: EmployeeRecord) {
    const detail = await apiRequest<NonNullable<typeof empDetail>>(`/api/hr/employees/${employee.id}/history`);
    setEmpDetail(detail);
    setEditingEmployeeId(employee.id);
    setSelectedEmpId(null);
    setEmployeeFieldErrors({});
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
              <SectionHeader
                title="Colaboradores"
                subtitle="Base única usada por assiduidade e salários. Documentos e contas bancárias protegidos."
              />

              {quota && (
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                  <div className="bg-white border border-slate-200 rounded-xl p-4">
                    <p className="text-xs text-slate-500">Activos</p>
                    <p className="mt-1 font-mono tabular-nums text-2xl font-semibold text-slate-900">{quota.totalEmployees}</p>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-xl p-4">
                    <p className="text-xs text-slate-500">Estrangeiros</p>
                    <p className="mt-1 font-mono tabular-nums text-2xl font-semibold text-slate-900">{quota.foreignEmployees}</p>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-xl p-4">
                    <p className="text-xs text-slate-500">Quota máxima (Dec. 88/2024)</p>
                    <p className="mt-1 font-mono tabular-nums text-xl font-semibold text-slate-900">
                      {quota.maxAllowedPercent}% ({quota.maxAllowedCount})
                    </p>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-xl p-4">
                    <p className="text-xs text-slate-500">Situação da quota</p>
                    <p className={`mt-1 text-sm font-semibold ${quota.withinQuota ? 'text-emerald-700' : 'text-red-700'}`}>
                      {quota.withinQuota ? 'Dentro da quota' : 'Acima da quota'} · Por confirmar
                    </p>
                  </div>
                </div>
              )}

              {expiringDocs.length > 0 && (
                <StateBanner
                  tone="warning"
                  title={`${expiringDocs.length} documento(s) / autorização(ões) a expirar ou expirados`}
                  message={expiringDocs.map((d) => `${d.full_name} (${d.label}: ${formatDateMz(d.expiry_date)})`).join(' · ')}
                />
              )}

              {perms?.can_create && (
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <div>
                    <h3 className="text-sm font-semibold text-slate-900">Importar colaboradores</h3>
                    <p className="text-xs text-slate-600 mt-1">
                      Descarregue o modelo, preencha a aba Colaboradores e carregue o ficheiro para rever antes de confirmar.
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button
                      type="button"
                      onClick={() => void downloadProtectedFile(
                        '/api/hr/employees/import-template',
                        'modelo-importacao-colaboradores.xlsx'
                      ).catch((err) => setMessage({
                        tone: 'error',
                        text: err instanceof Error ? err.message : 'Erro ao descarregar o modelo.',
                      }))}
                      className="px-4 py-2 text-sm font-semibold text-brand-700 border border-brand-300 rounded-lg hover:bg-brand-50 min-h-[40px]"
                    >
                      Descarregar modelo Excel
                    </button>
                    <label className="px-4 py-2 text-sm font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 cursor-pointer min-h-[40px] inline-flex items-center">
                      {employeeImportLoading ? 'A processar...' : 'Selecionar Excel ou CSV'}
                      <input
                        type="file"
                        accept=".xlsx,.csv"
                        disabled={employeeImportLoading}
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) void previewEmployeeImport(file);
                          e.target.value = '';
                        }}
                        className="sr-only"
                      />
                    </label>
                  </div>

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
                    <div className="space-y-3 border-t border-slate-100 pt-4">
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
                </div>
              )}

              {(perms?.can_create || perms?.can_edit) && (
                <EmployeeFormFields
                  form={empForm}
                  onChange={setEmpForm}
                  lookups={lookups}
                  errors={employeeFieldErrors}
                  editing={Boolean(editingEmployeeId)}
                  onSubmit={handleSaveEmployee}
                  onCancel={() => {
                    setEditingEmployeeId(null);
                    setEmpForm({ ...EMPTY_EMPLOYEE_FORM });
                    setEmployeeFieldErrors({});
                  }}
                />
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
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {employees.map((e) => (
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
                        </tr>
                      ))}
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

          {/* M2. CONTRATOS */}
          {activeTab === 'contratos' && (
            <div className="space-y-6">
              <SectionHeader
                title="Contratos, adendas e renovações"
                subtitle="Período probatório presume-se excluído se não estiver por escrito (Lei 13/2023 · Por confirmar)."
              />
              {perms?.can_create && employees.length > 0 && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    try {
                      await apiRequest('/api/hr/contracts', {
                        method: 'POST',
                        body: JSON.stringify({
                          ...contractForm,
                          weekly_hours: Number(contractForm.weekly_hours) || 48,
                          base_salary: Number(contractForm.base_salary) || 0,
                          end_date: contractForm.end_date || null,
                          probation_end_date: contractForm.probation_end_date || null,
                        }),
                      });
                      setMessage({ tone: 'success', text: 'Contrato criado com sucesso.' });
                      void loadTab('contratos');
                    } catch (err) {
                      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao criar contrato.' });
                    }
                  }}
                  className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 md:grid-cols-4 gap-3 items-end"
                >
                  <select required value={contractForm.employee_id} onChange={(e) => setContractForm({ ...contractForm, employee_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs min-h-[40px]">
                    <option value="">Seleccione o colaborador</option>
                    {employees.map((e) => <option key={e.id} value={e.id}>{e.full_name}</option>)}
                  </select>
                  <select value={contractForm.contract_type} onChange={(e) => setContractForm({ ...contractForm, contract_type: e.target.value as ContractType })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs min-h-[40px]">
                    {CONTRACT_TYPES.map((t) => <option key={t} value={t}>{CONTRACT_TYPE_LABELS[t]}</option>)}
                  </select>
                  <input required type="date" title="Início" value={contractForm.start_date} onChange={(e) => setContractForm({ ...contractForm, start_date: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono min-h-[40px]" />
                  <input type="date" title="Fim (se aplicável)" value={contractForm.end_date} onChange={(e) => setContractForm({ ...contractForm, end_date: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono min-h-[40px]" />
                  <input type="date" title="Fim do probatório" value={contractForm.probation_end_date} onChange={(e) => setContractForm({ ...contractForm, probation_end_date: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono min-h-[40px]" />
                  <input required type="number" step="0.01" placeholder="Salário base (MT)" value={contractForm.base_salary} onChange={(e) => setContractForm({ ...contractForm, base_salary: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono min-h-[40px]" />
                  <input required type="number" min="1" max="60" step="0.5" placeholder="Horas semanais" value={contractForm.weekly_hours} onChange={(e) => setContractForm({ ...contractForm, weekly_hours: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono min-h-[40px]" />
                  <input placeholder="Observações" value={contractForm.notes} onChange={(e) => setContractForm({ ...contractForm, notes: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs min-h-[40px] md:col-span-2" />
                  <label className="flex items-center gap-2 text-xs text-slate-700 min-h-[40px] md:col-span-2">
                    <input type="checkbox" checked={contractForm.probation_in_writing} onChange={(e) => setContractForm({ ...contractForm, probation_in_writing: e.target.checked })} />
                    Período probatório reduzido a escrito
                  </label>
                  <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[40px]">Criar contrato</button>
                </form>
              )}

              {contracts.length === 0 ? (
                <EmptyState title="Sem contratos registados" description="Registe os contratos dos seus colaboradores para acompanhar probatório e renovações." />
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr><th className="px-4 py-2.5">Colaborador</th><th className="px-4 py-2.5">Tipo</th><th className="px-4 py-2.5">Início</th><th className="px-4 py-2.5">Termo</th><th className="px-4 py-2.5">Probatório</th><th className="px-4 py-2.5 text-right">Salário</th><th className="px-4 py-2.5 text-right">Acção</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {contracts.map((c) => (
                        <tr key={c.id}>
                          <td className="px-4 py-2.5 font-medium text-slate-900">{c.employee_name}</td>
                          <td className="px-4 py-2.5">{CONTRACT_TYPE_LABELS[c.contract_type]} (R{c.renewal_number})</td>
                          <td className="px-4 py-2.5 font-mono">{formatDateMz(c.start_date)}</td>
                          <td className="px-4 py-2.5 font-mono">{formatDateMz(c.end_date)}</td>
                          <td className="px-4 py-2.5 font-mono">{c.probation_end_date ? formatDateMz(c.probation_end_date) : 'Excluído'}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{formatMzn(c.base_salary)}</td>
                          <td className="px-4 py-2.5 text-right">
                            <button type="button" onClick={() => setAmendContractId(c.id)} className="text-brand-700 font-medium hover:underline mr-3">Adenda / Renovar</button>
                            <button type="button" onClick={() => window.print()} className="text-slate-600 hover:underline">PDF</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {amendContractId && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    await apiRequest(`/api/hr/contracts/${amendContractId}/amendments`, {
                      method: 'POST',
                      body: JSON.stringify({
                        ...amendForm,
                        new_end_date: amendForm.new_end_date || null,
                        new_base_salary: amendForm.new_base_salary ? Number(amendForm.new_base_salary) : null,
                      }),
                    });
                    setAmendContractId(null);
                    setMessage({ tone: 'success', text: 'Adenda/renovação registada e auditada.' });
                    void loadTab('contratos');
                  }}
                  className="bg-white border border-brand-200 rounded-xl p-5 grid grid-cols-1 md:grid-cols-4 gap-3 items-end"
                >
                  <select value={amendForm.amendment_type} onChange={(e) => setAmendForm({ ...amendForm, amendment_type: e.target.value as typeof amendForm.amendment_type })} className="rounded border border-slate-300 px-3 py-2 text-xs min-h-[38px]">
                    <option value="renovacao">Renovação</option>
                    <option value="adenda">Adenda</option>
                    <option value="ajuste_salarial">Ajuste salarial</option>
                  </select>
                  <input required type="date" value={amendForm.effective_date} onChange={(e) => setAmendForm({ ...amendForm, effective_date: e.target.value })} className="rounded border border-slate-300 px-3 py-2 text-xs font-mono min-h-[38px]" />
                  <input type="date" title="Nova data termo" value={amendForm.new_end_date} onChange={(e) => setAmendForm({ ...amendForm, new_end_date: e.target.value })} className="rounded border border-slate-300 px-3 py-2 text-xs font-mono min-h-[38px]" />
                  <input type="number" step="0.01" placeholder="Novo salário (opc.)" value={amendForm.new_base_salary} onChange={(e) => setAmendForm({ ...amendForm, new_base_salary: e.target.value })} className="rounded border border-slate-300 px-3 py-2 text-xs font-mono min-h-[38px]" />
                  <input required placeholder="Resumo da alteração" value={amendForm.summary} onChange={(e) => setAmendForm({ ...amendForm, summary: e.target.value })} className="rounded border border-slate-300 px-3 py-2 text-xs md:col-span-3 min-h-[38px]" />
                  <div className="flex gap-2">
                    <button type="submit" className="px-3 py-2 text-xs font-semibold text-white bg-brand-700 rounded min-h-[38px]">Gravar</button>
                    <button type="button" onClick={() => setAmendContractId(null)} className="px-3 py-2 text-xs border border-slate-300 rounded min-h-[38px]">Cancelar</button>
                  </div>
                </form>
              )}
            </div>
          )}

          {/* M3. ASSIDUIDADE */}
          {activeTab === 'assiduidade' && (
            <div className="space-y-6">
              <SectionHeader
                title="Assiduidade e horas extra"
                subtitle="Terminais ZKTeco: Não integrado (use importação manual Excel/CSV)."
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
                        await apiRequest('/api/hr/attendance', {
                          method: 'POST',
                          body: JSON.stringify({ ...attForm, worked_hours: Number(attForm.worked_hours) || 8, correction_reason: attForm.correction_reason || null }),
                        });
                        setMessage({ tone: 'success', text: 'Registo de assiduidade gravado.' });
                        void loadTab('assiduidade');
                      } catch (err) {
                        setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao gravar presença.' });
                      }
                    }}
                    className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
                  >
                    <p className="text-sm font-semibold text-slate-900">Registo manual / correcção</p>
                    <div className="grid grid-cols-2 gap-2.5">
                      <select required value={attForm.employee_id} onChange={(e) => setAttForm({ ...attForm, employee_id: e.target.value })} className="rounded border border-slate-300 px-2.5 py-2 text-xs col-span-2">
                        <option value="">Colaborador</option>
                        {employees.map((e) => <option key={e.id} value={e.id}>{e.full_name}</option>)}
                      </select>
                      <input required type="date" value={attForm.work_date} onChange={(e) => setAttForm({ ...attForm, work_date: e.target.value })} className="rounded border border-slate-300 px-2.5 py-2 text-xs font-mono" />
                      <select value={attForm.status} onChange={(e) => setAttForm({ ...attForm, status: e.target.value as AttendanceStatus })} className="rounded border border-slate-300 px-2.5 py-2 text-xs">
                        {ATTENDANCE_STATUSES.map((s) => <option key={s} value={s}>{ATTENDANCE_STATUS_LABELS[s]}</option>)}
                      </select>
                      <input type="time" value={attForm.check_in} onChange={(e) => setAttForm({ ...attForm, check_in: e.target.value })} className="rounded border border-slate-300 px-2.5 py-2 text-xs font-mono" />
                      <input type="time" value={attForm.check_out} onChange={(e) => setAttForm({ ...attForm, check_out: e.target.value })} className="rounded border border-slate-300 px-2.5 py-2 text-xs font-mono" />
                      <input placeholder="Justificação (obrigatória em correcção)" value={attForm.correction_reason} onChange={(e) => setAttForm({ ...attForm, correction_reason: e.target.value })} className="rounded border border-slate-300 px-2.5 py-2 text-xs col-span-2" />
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
                <div className="flex items-center gap-2 text-sm font-semibold text-slate-900">
                  <Upload className="w-4 h-4 text-brand-700" />
                  Importar Excel/CSV (incl. exportação manual de ZKTeco)
                </div>
                <input
                  type="file"
                  accept=".xlsx,.csv"
                  onChange={async (e) => {
                    const file = e.target.files?.[0];
                    if (!file) return;
                    const fd = new FormData();
                    fd.append('file', file);
                    try {
                      const prev = await apiRequest<{ validRows: unknown[]; errors: Array<{ rowNumber: number; message: string }> }>('/api/hr/attendance/import-preview', { method: 'POST', body: fd });
                      setAttPreview({ validCount: prev.validRows.length, errors: prev.errors });
                    } catch (err) {
                      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao ler ficheiro.' });
                    }
                  }}
                  className="text-xs text-slate-600 file:mr-3 file:py-2 file:px-3 file:rounded file:border-0 file:bg-slate-100"
                />
                {attPreview && (
                  <p className="text-xs text-slate-700">
                    Pré-visualização: {attPreview.validCount} linha(s) válida(s) · {attPreview.errors.length} erro(s).
                  </p>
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
                                <button type="button" onClick={async () => { await apiRequest(`/api/hr/overtime/${o.id}/decide`, { method: 'POST', body: JSON.stringify({ decision: 'approved' }) }); void loadTab('assiduidade'); }} className="text-emerald-700 font-semibold hover:underline">Aprovar</button>
                                <button type="button" onClick={async () => { await apiRequest(`/api/hr/overtime/${o.id}/decide`, { method: 'POST', body: JSON.stringify({ decision: 'rejected' }) }); void loadTab('assiduidade'); }} className="text-red-700 font-semibold hover:underline">Recusar</button>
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
                    await apiRequest('/api/hr/shifts', { method: 'POST', body: JSON.stringify(shiftForm) });
                    setShiftForm({ code: '', name: '', start_time: '08:00', end_time: '17:00', is_night_shift: false });
                    void loadTab('assiduidade');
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

              {attendanceRows.length === 0 ? (
                <EmptyState title={`Sem registos em ${month}`} description="Registe presenças manualmente ou importe um ficheiro Excel/CSV." />
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr><th className="px-4 py-2.5">Data</th><th className="px-4 py-2.5">Colaborador</th><th className="px-4 py-2.5">Estado</th><th className="px-4 py-2.5">Entrada / Saída</th><th className="px-4 py-2.5">Justificação</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {attendanceRows.map((a) => (
                        <tr key={a.id}>
                          <td className="px-4 py-2.5 font-mono">{formatDateMz(a.work_date)}</td>
                          <td className="px-4 py-2.5 font-medium">{a.employee_name}</td>
                          <td className="px-4 py-2.5">{ATTENDANCE_STATUS_LABELS[a.status]}</td>
                          <td className="px-4 py-2.5 font-mono">{a.check_in ?? '—'} / {a.check_out ?? '—'}</td>
                          <td className="px-4 py-2.5 text-slate-500">{a.correction_reason ?? '—'}</td>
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
              <SectionHeader
                title="Férias, licenças e feriados"
                subtitle="Saldos automáticos: 12 dias (1.º ano), depois 30 dias/ano, acumulação máx. 60 (Lei 13/2023 · Por confirmar)."
              />

              {perms?.can_create && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    try {
                      await apiRequest('/api/hr/leaves', {
                        method: 'POST',
                        body: JSON.stringify({ ...leaveForm, days_requested: Number(leaveForm.days_requested) || 1 }),
                      });
                      setLeaveForm({ ...leaveForm, reason: '' });
                      setMessage({ tone: 'success', text: 'Pedido de férias/licença submetido.' });
                      void loadTab('ferias');
                    } catch (err) {
                      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao submeter pedido.' });
                    }
                  }}
                  className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 md:grid-cols-6 gap-3 items-end"
                >
                  <select required value={leaveForm.employee_id} onChange={(e) => setLeaveForm({ ...leaveForm, employee_id: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs min-h-[40px] md:col-span-2">
                    <option value="">Colaborador</option>
                    {employees.map((e) => <option key={e.id} value={e.id}>{e.full_name}</option>)}
                  </select>
                  <select value={leaveForm.leave_type} onChange={(e) => setLeaveForm({ ...leaveForm, leave_type: e.target.value as LeaveType })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs min-h-[40px] md:col-span-2">
                    {LEAVE_TYPES.map((l) => <option key={l} value={l}>{LEAVE_TYPE_LABELS[l]}</option>)}
                  </select>
                  <input required type="date" value={leaveForm.start_date} onChange={(e) => setLeaveForm({ ...leaveForm, start_date: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono min-h-[40px]" />
                  <input required type="date" value={leaveForm.end_date} onChange={(e) => setLeaveForm({ ...leaveForm, end_date: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono min-h-[40px]" />
                  <input required type="number" step="0.5" min="0.5" placeholder="Dias" value={leaveForm.days_requested} onChange={(e) => setLeaveForm({ ...leaveForm, days_requested: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono min-h-[40px]" />
                  <input placeholder="Motivo / observações" value={leaveForm.reason} onChange={(e) => setLeaveForm({ ...leaveForm, reason: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs min-h-[40px] md:col-span-4" />
                  <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[40px]">Pedir</button>
                </form>
              )}

              {leaveBalances.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <div className="px-4 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">Saldos automáticos de férias</div>
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr><th className="px-4 py-2.5">Colaborador</th><th className="px-4 py-2.5 text-right">Direito</th><th className="px-4 py-2.5 text-right">Gozados</th><th className="px-4 py-2.5 text-right">Disponível</th><th className="px-4 py-2.5 text-right">Fórmula</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {leaveBalances.map((b) => (
                        <tr key={b.employee_id}>
                          <td className="px-4 py-2.5 font-medium">{b.full_name}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{b.entitledDays} d</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">{b.usedDays} d</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold text-brand-800">{b.availableDays} d</td>
                          <td className="px-4 py-2.5 text-right">
                            <button type="button" onClick={() => setCalcModal(b.explanation)} className="inline-flex items-center gap-1 text-brand-700 hover:underline">
                              <Calculator className="w-3.5 h-3.5" /> Como foi calculado?
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                <div className="px-4 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">Pedidos ({leaveRequests.length})</div>
                {leaveRequests.length === 0 ? (
                  <p className="p-5 text-xs text-slate-500">Sem pedidos registados.</p>
                ) : (
                  <table className="w-full text-xs text-left">
                    <tbody className="divide-y divide-slate-100">
                      {leaveRequests.map((r) => (
                        <tr key={r.id}>
                          <td className="px-4 py-2.5 font-medium">{r.employee_name}</td>
                          <td className="px-4 py-2.5">{LEAVE_TYPE_LABELS[r.leave_type]}</td>
                          <td className="px-4 py-2.5 font-mono">{formatDateMz(r.start_date)} → {formatDateMz(r.end_date)} ({r.days_requested}d)</td>
                          <td className="px-4 py-2.5">{r.status}</td>
                          <td className="px-4 py-2.5 text-right">
                            {r.status === 'pending' && perms?.can_approve && (
                              <div className="flex justify-end gap-2">
                                <button type="button" onClick={async () => { await apiRequest(`/api/hr/leaves/${r.id}/decide`, { method: 'POST', body: JSON.stringify({ decision: 'approved' }) }); void loadTab('ferias'); }} className="text-emerald-700 font-semibold hover:underline">Aprovar</button>
                                <button type="button" onClick={async () => { await apiRequest(`/api/hr/leaves/${r.id}/decide`, { method: 'POST', body: JSON.stringify({ decision: 'rejected' }) }); void loadTab('ferias'); }} className="text-red-700 font-semibold hover:underline">Recusar</button>
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                )}
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <p className="text-sm font-semibold text-slate-900">Calendário de feriados ({holidays.length})</p>
                {perms?.can_create && (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      await apiRequest('/api/hr/holidays', { method: 'POST', body: JSON.stringify({ ...holidayForm, is_national: true }) });
                      setHolidayForm({ holiday_date: '', name: '' });
                      void loadTab('ferias');
                    }}
                    className="flex flex-wrap gap-2"
                  >
                    <input required type="date" value={holidayForm.holiday_date} onChange={(e) => setHolidayForm({ ...holidayForm, holiday_date: e.target.value })} className="rounded border border-slate-300 px-2.5 py-1.5 text-xs font-mono" />
                    <input required placeholder="Nome do feriado" value={holidayForm.name} onChange={(e) => setHolidayForm({ ...holidayForm, name: e.target.value })} className="rounded border border-slate-300 px-2.5 py-1.5 text-xs flex-1 min-w-[180px]" />
                    <button type="submit" className="px-3 py-1.5 text-xs font-semibold text-white bg-brand-700 rounded">Adicionar</button>
                  </form>
                )}
                <ul className="divide-y divide-slate-100 text-xs">
                  {holidays.map((h) => (
                    <li key={h.id} className="py-2 flex justify-between">
                      <span className="font-medium text-slate-900">{h.name}</span>
                      <span className="font-mono text-slate-500">{formatDateMz(h.holiday_date)}</span>
                    </li>
                  ))}
                </ul>
              </div>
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
