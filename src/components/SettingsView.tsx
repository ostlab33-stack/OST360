import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { Calculator, Copy, Download, Shield, Upload } from 'lucide-react';
import {
  ISPC_ACTIVITY_LABELS,
  LEGAL_RULE_LABELS,
  MODULE_KEYS,
  MOZAMBIQUE_PROVINCES,
  ROLE_LABELS,
  USER_ROLES,
  type AccountingStandard,
  type IspcActivityType,
  type LegalRuleCode,
  type ModuleKey,
  type TaxRegime,
  type UserRole,
} from '../../shared/constants.ts';
import type {
  AuditLogEntry,
  CalculationExplanation,
  Company,
  CompanyBankAccount,
  CostCenter,
  DataExportRecord,
  Department,
  Establishment,
  InvitationRecord,
  JobTitle,
  LegalRuleSet,
  MemberProfile,
  RolePermissionRow,
  SessionContext,
  UserSessionRecord,
} from '../../shared/types.ts';
import { formatDateMz, formatMzn } from '../../shared/mozambiqueTaxEngine.ts';
import { apiRequest, downloadProtectedFile } from '../lib/api.ts';
import { CalculationModal, EmptyState, LoadingRows, SectionHeader, StateBanner } from './ui.tsx';

export type SettingsTab =
  | 'empresa'
  | 'estabelecimentos'
  | 'bancos'
  | 'estrutura'
  | 'utilizadores'
  | 'tabelas_legais'
  | 'auditoria'
  | 'exportacoes'
  | 'seguranca';

const TABS: Array<{ key: SettingsTab; label: string }> = [
  { key: 'empresa', label: 'Empresa' },
  { key: 'estabelecimentos', label: 'Estabelecimentos' },
  { key: 'bancos', label: 'Bancos' },
  { key: 'estrutura', label: 'Estrutura' },
  { key: 'utilizadores', label: 'Utilizadores' },
  { key: 'tabelas_legais', label: 'Tabelas Legais' },
  { key: 'auditoria', label: 'Auditoria' },
  { key: 'exportacoes', label: 'Exportações' },
  { key: 'seguranca', label: 'Segurança' },
];

const MODULE_LABELS: Record<ModuleKey, string> = {
  inicio: 'Visão geral',
  pessoas: 'Pessoas',
  salarios: 'Salários',
  pos: 'POS (Balcão)',
  vendas: 'Vendas',
  compras: 'Compras e Stock',
  dinheiro: 'Tesouraria',
  contabilidade: 'Contabilidade',
  impostos: 'Fiscalidade',
  relatorios: 'Relatórios',
  definicoes: 'Definições',
  tabelas_legais: 'Tabelas legais',
  utilizadores: 'Utilizadores',
  auditoria: 'Auditoria',
  exportacoes: 'Exportações',
};

export function SettingsView({
  session,
  activeTab,
  onTabChange,
  onCompanyUpdated,
}: {
  session: SessionContext;
  activeTab: SettingsTab;
  onTabChange: (tab: SettingsTab) => void;
  onCompanyUpdated: () => void;
}) {
  const [message, setMessage] = useState<{ tone: 'success' | 'error' | 'warning'; text: string } | null>(null);
  const [loading, setLoading] = useState(false);

  // Dados carregados por separador
  const [company, setCompany] = useState<Company | null>(session.company);
  const [establishments, setEstablishments] = useState<Establishment[]>([]);
  const [banks, setBanks] = useState<CompanyBankAccount[]>([]);
  const [departments, setDepartments] = useState<Department[]>([]);
  const [jobTitles, setJobTitles] = useState<JobTitle[]>([]);
  const [costCenters, setCostCenters] = useState<CostCenter[]>([]);
  const [members, setMembers] = useState<MemberProfile[]>([]);
  const [invitations, setInvitations] = useState<InvitationRecord[]>([]);
  const [permRows, setPermRows] = useState<RolePermissionRow[]>([]);
  const [legalRules, setLegalRules] = useState<LegalRuleSet[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLogEntry[]>([]);
  const [exportsList, setExportsList] = useState<DataExportRecord[]>([]);
  const [sessions, setSessions] = useState<UserSessionRecord[]>([]);

  // Estados de formularios
  const [estForm, setEstForm] = useState({ code: '', name: '', address: '', province: 'Maputo Cidade' });
  const [editingEstId, setEditingEstId] = useState<string | null>(null);
  const [bankForm, setBankForm] = useState({ bank_name: '', account_type: 'banco', currency: 'MZN', account_number: '', nib: '', iban: '' });
  const [editingBankId, setEditingBankId] = useState<string | null>(null);
  const [selectedPermRole, setSelectedPermRole] = useState<UserRole>('rh');
  const [savingPerms, setSavingPerms] = useState(false);
  const [deptForm, setDeptForm] = useState({ code: '', name: '' });
  const [editingDeptId, setEditingDeptId] = useState<string | null>(null);
  const [titleForm, setTitleForm] = useState({ code: '', name: '', category_level: '' });
  const [editingTitleId, setEditingTitleId] = useState<string | null>(null);
  const [ccForm, setCcForm] = useState({ code: '', name: '' });
  const [editingCcId, setEditingCcId] = useState<string | null>(null);
  const [importTarget, setImportTarget] = useState<'departments' | 'job_titles' | 'cost_centers'>('departments');
  const [importPreview, setImportPreview] = useState<{
    validRows: Array<{ rowNumber: number; code: string; name: string; category_level?: string }>;
    errors: Array<{ rowNumber: number; message: string }>;
  } | null>(null);

  // Utilizadores
  const [inviteForm, setInviteForm] = useState({ email: '', role: 'colaborador' as UserRole });
  const [lastInviteUrl, setLastInviteUrl] = useState<string | null>(null);

  // Tabelas legais & calculadora
  const [refDate, setRefDate] = useState(new Date().toISOString().slice(0, 10));
  const [calcGross, setCalcGross] = useState('45000');
  const [calcDeps, setCalcDeps] = useState('0');
  const [calcExplanation, setCalcExplanation] = useState<CalculationExplanation | null>(null);
  const [draftRule, setDraftRule] = useState({
    rule_code: 'min_wage' as LegalRuleCode,
    name: '',
    legal_source: '',
    effective_from: new Date().toISOString().slice(0, 10),
    sector_code: 'servicos',
    sector_name: 'Serviços',
    subsector_code: '',
    subsector_name: '',
    monthly_amount: '',
  });

  // Auditoria
  const [auditSearch, setAuditSearch] = useState('');
  const [auditDetail, setAuditDetail] = useState<AuditLogEntry | null>(null);

  // MFA
  const [mfaSetup, setMfaSetup] = useState<{ secret: string; otpauthUrl: string } | null>(null);
  const [mfaCode, setMfaCode] = useState('');
  const [mfaDisableCode, setMfaDisableCode] = useState('');
  const [recoveryCodes, setRecoveryCodes] = useState<string[] | null>(null);

  const perms = session.permissions;

  const loadTab = useCallback(async (tab: SettingsTab) => {
    setLoading(true);
    setMessage(null);
    try {
      if (tab === 'empresa') {
        const c = await apiRequest<Company>('/api/company');
        setCompany(c);
      } else if (tab === 'estabelecimentos') {
        setEstablishments(await apiRequest<Establishment[]>('/api/establishments'));
      } else if (tab === 'bancos') {
        setBanks(await apiRequest<CompanyBankAccount[]>('/api/bank-accounts'));
      } else if (tab === 'estrutura') {
        const [d, j, c] = await Promise.all([
          apiRequest<Department[]>('/api/departments'),
          apiRequest<JobTitle[]>('/api/job-titles'),
          apiRequest<CostCenter[]>('/api/cost-centers'),
        ]);
        setDepartments(d);
        setJobTitles(j);
        setCostCenters(c);
      } else if (tab === 'utilizadores' && perms?.utilizadores.can_view) {
        const [u, p] = await Promise.all([
          apiRequest<{ members: MemberProfile[]; invitations: InvitationRecord[] }>('/api/users'),
          apiRequest<RolePermissionRow[]>('/api/permissions'),
        ]);
        setMembers(u.members);
        setInvitations(u.invitations);
        setPermRows(p);
      } else if (tab === 'tabelas_legais') {
        setLegalRules(await apiRequest<LegalRuleSet[]>(`/api/legal-rules?referenceDate=${refDate}`));
      } else if (tab === 'auditoria' && perms?.auditoria.can_view) {
        setAuditLogs(await apiRequest<AuditLogEntry[]>(`/api/audit-logs?search=${encodeURIComponent(auditSearch)}`));
      } else if (tab === 'exportacoes' && perms?.exportacoes.can_view) {
        setExportsList(await apiRequest<DataExportRecord[]>('/api/exports'));
      } else if (tab === 'seguranca') {
        setSessions(await apiRequest<UserSessionRecord[]>('/api/sessions'));
      }
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao carregar dados.' });
    } finally {
      setLoading(false);
    }
  }, [auditSearch, perms, refDate]);

  useEffect(() => {
    void loadTab(activeTab);
  }, [activeTab, loadTab]);

  async function saveCompany(e: FormEvent) {
    e.preventDefault();
    if (!company) return;
    try {
      const updated = await apiRequest<Company>('/api/company', {
        method: 'PATCH',
        body: JSON.stringify({
          name: company.name,
          legal_name: company.legal_name,
          nuit: company.nuit,
          nuel: company.nuel,
          sector_code: company.sector_code,
          address: company.address,
          province: company.province,
          city: company.city,
          phone: company.phone,
          email: company.email ?? '',
          incorporation_date: company.incorporation_date ?? '',
          tax_regime: company.tax_regime,
          ispc_activity_type: company.tax_regime === 'ispc' ? company.ispc_activity_type : null,
          ispc_start_date: company.tax_regime === 'ispc' ? (company.ispc_start_date ?? '') : null,
          accounting_standard: company.accounting_standard,
        }),
      });
      setCompany(updated);
      onCompanyUpdated();
      setMessage({ tone: 'success', text: 'Dados da empresa gravados e auditados.' });
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao gravar.' });
    }
  }

  async function handleLogoUpload(file: File | null) {
    if (!file) return;
    const fd = new FormData();
    fd.append('file', file);
    try {
      await apiRequest('/api/company/logo', { method: 'POST', body: fd });
      onCompanyUpdated();
      setMessage({ tone: 'success', text: 'Logótipo actualizado com armazenamento privado.' });
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro no envio do logótipo.' });
    }
  }

  async function handleImportPreview(file: File | null) {
    if (!file) return;
    const fd = new FormData();
    fd.append('file', file);
    try {
      const preview = await apiRequest<{
        validRows: Array<{ rowNumber: number; code: string; name: string; category_level?: string }>;
        errors: Array<{ rowNumber: number; message: string }>;
      }>('/api/import/preview', { method: 'POST', body: fd });
      setImportPreview(preview);
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Falha ao ler ficheiro.' });
    }
  }

  async function handleImportCommit() {
    if (!importPreview || importPreview.validRows.length === 0) return;
    try {
      const res = await apiRequest<{ inserted: number; skipped: number }>('/api/import/commit', {
        method: 'POST',
        body: JSON.stringify({ target: importTarget, rows: importPreview.validRows }),
      });
      setImportPreview(null);
      setMessage({ tone: 'success', text: `Importação concluída: ${res.inserted} inseridos, ${res.skipped} ignorados (já existentes).` });
      void loadTab('estrutura');
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao importar.' });
    }
  }

  async function handleServerCalculate() {
    try {
      const res = await apiRequest<{ explanation: CalculationExplanation }>('/api/legal-rules/calculate', {
        method: 'POST',
        body: JSON.stringify({
          kind: 'irps_inss',
          grossSalary: Number(calcGross) || 0,
          dependents: Number(calcDeps) || 0,
          referenceDate: refDate,
        }),
      });
      setCalcExplanation(res.explanation);
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro no cálculo.' });
    }
  }

  return (
    <div className="space-y-6">
      <div className="flex items-center gap-1 overflow-x-auto pb-1 border-b border-slate-200">
        {TABS.map((tab) => {
          const disabled =
            (tab.key === 'utilizadores' && !perms?.utilizadores.can_view) ||
            (tab.key === 'auditoria' && !perms?.auditoria.can_view) ||
            (tab.key === 'exportacoes' && !perms?.exportacoes.can_view);
          if (disabled) return null;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => onTabChange(tab.key)}
              className={`px-3.5 py-2.5 text-xs font-semibold whitespace-nowrap shrink-0 border-b-2 transition-colors min-h-[40px] ${
                activeTab === tab.key
                  ? 'border-brand-700 text-brand-800'
                  : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              {tab.label}
            </button>
          );
        })}
      </div>

      <div className="text-right">
        <a
          href="/politica-de-privacidade"
          target="_blank"
          rel="noreferrer"
          className="text-xs font-semibold text-brand-700 hover:underline"
        >
          Consultar Política de Privacidade
        </a>
      </div>

      {message && (
        <StateBanner tone={message.tone} message={message.text} onDismiss={() => setMessage(null)} />
      )}

      {loading ? (
        <LoadingRows rows={5} />
      ) : (
        <>
          {/* EMPRESA */}
          {activeTab === 'empresa' && company && (
            <div className="space-y-6">
              <SectionHeader
                title="Dados da empresa"
                subtitle="Regime fiscal, referencial contabilístico e identificação oficial."
              />
              <form onSubmit={saveCompany} className="bg-white border border-slate-200 rounded-xl p-6 grid grid-cols-1 md:grid-cols-2 gap-4">
                <label className="block text-xs font-medium text-slate-700">
                  Nome comercial
                  <input
                    value={company.name}
                    onChange={(e) => setCompany({ ...company, name: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                  />
                </label>
                <label className="block text-xs font-medium text-slate-700">
                  Denominação social
                  <input
                    value={company.legal_name ?? ''}
                    onChange={(e) => setCompany({ ...company, legal_name: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                  />
                </label>
                <label className="block text-xs font-medium text-slate-700">
                  NUIT (9 dígitos)
                  <input
                    value={company.nuit}
                    maxLength={9}
                    onChange={(e) => setCompany({ ...company, nuit: e.target.value.replace(/\D/g, '') })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono min-h-[42px]"
                  />
                </label>
                <label className="block text-xs font-medium text-slate-700">
                  NUEL
                  <input
                    value={company.nuel ?? ''}
                    onChange={(e) => setCompany({ ...company, nuel: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono min-h-[42px]"
                  />
                </label>
                <label className="block text-xs font-medium text-slate-700">
                  Data legal de constituição
                  <input
                    type="date"
                    value={company.incorporation_date ?? ''}
                    onChange={(e) => setCompany({ ...company, incorporation_date: e.target.value || null })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                  />
                </label>
                <label className="block text-xs font-medium text-slate-700">
                  Regime fiscal
                  <select
                    value={company.tax_regime}
                    onChange={(e) => setCompany({ ...company, tax_regime: e.target.value as TaxRegime })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                  >
                    <option value="geral">Geral (IVA + IRPC)</option>
                    <option value="ispc">ISPC</option>
                  </select>
                </label>
                <label className="block text-xs font-medium text-slate-700">
                  Referencial contabilístico
                  <select
                    value={company.accounting_standard}
                    onChange={(e) => setCompany({ ...company, accounting_standard: e.target.value as AccountingStandard })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                  >
                    <option value="pgc_pe">PGC-PE</option>
                    <option value="pgc_nirf">PGC-NIRF</option>
                  </select>
                </label>
                {company.tax_regime === 'ispc' && (
                  <>
                    <label className="block text-xs font-medium text-slate-700">
                      Tipo de actividade ISPC
                      <select
                        value={company.ispc_activity_type ?? 'comercio_industria_agraria'}
                        onChange={(e) => setCompany({ ...company, ispc_activity_type: e.target.value as IspcActivityType })}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                      >
                        {Object.entries(ISPC_ACTIVITY_LABELS).map(([k, v]) => (
                          <option key={k} value={k}>{v}</option>
                        ))}
                      </select>
                    </label>
                    <label className="block text-xs font-medium text-slate-700">
                      Data de início no regime ISPC
                      <input
                        type="date"
                        value={company.ispc_start_date ? String(company.ispc_start_date).slice(0, 10) : ''}
                        onChange={(e) => setCompany({ ...company, ispc_start_date: e.target.value || null })}
                        className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                      />
                    </label>
                  </>
                )}
                <label className="block text-xs font-medium text-slate-700">
                  Sector de actividade
                  <input
                    required
                    value={company.sector_code}
                    onChange={(e) => setCompany({ ...company, sector_code: e.target.value })}
                    placeholder="Ex.: servicos, comercio, industria"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                  />
                </label>
                <label className="block text-xs font-medium text-slate-700">
                  Telefone da empresa
                  <input
                    type="tel"
                    value={company.phone ?? ''}
                    onChange={(e) => setCompany({ ...company, phone: e.target.value })}
                    placeholder="+258 84 000 0000"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono min-h-[42px]"
                  />
                </label>
                <label className="block text-xs font-medium text-slate-700">
                  E-mail institucional
                  <input
                    type="email"
                    value={company.email ?? ''}
                    onChange={(e) => setCompany({ ...company, email: e.target.value })}
                    placeholder="geral@empresa.co.mz"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                  />
                </label>
                <label className="block text-xs font-medium text-slate-700">
                  Província
                  <select
                    value={company.province ?? 'Maputo Cidade'}
                    onChange={(e) => setCompany({ ...company, province: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                  >
                    {MOZAMBIQUE_PROVINCES.map((p) => <option key={p} value={p}>{p}</option>)}
                  </select>
                </label>
                <label className="block text-xs font-medium text-slate-700">
                  Cidade
                  <input
                    value={company.city ?? ''}
                    onChange={(e) => setCompany({ ...company, city: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                  />
                </label>
                <label className="block text-xs font-medium text-slate-700 md:col-span-2">
                  Endereço fiscal
                  <input
                    value={company.address ?? ''}
                    onChange={(e) => setCompany({ ...company, address: e.target.value })}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                  />
                </label>
                <label className="block text-xs font-medium text-slate-700">
                  Logótipo privado (PNG/JPG/WebP, máx. 2 MB)
                  <input
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    onChange={(e) => void handleLogoUpload(e.target.files?.[0] ?? null)}
                    className="mt-1 block w-full text-xs text-slate-600 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:bg-slate-100 file:text-slate-800 file:font-medium"
                  />
                </label>
                <div className="flex items-end justify-end">
                  {perms?.definicoes.can_edit && (
                    <button
                      type="submit"
                      className="px-5 py-2 text-sm font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[42px]"
                    >
                      Gravar alterações
                    </button>
                  )}
                </div>
              </form>
            </div>
          )}

          {/* ESTABELECIMENTOS */}
          {activeTab === 'estabelecimentos' && (
            <div className="space-y-6">
              <SectionHeader
                title="Estabelecimentos"
                subtitle="Necessário para empresas com vários pontos de venda (declaração IVA por estabelecimento)."
              />
              {(perms?.definicoes.can_create || editingEstId) && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    try {
                      if (editingEstId) {
                        await apiRequest(`/api/establishments/${editingEstId}`, { method: 'PATCH', body: JSON.stringify(estForm) });
                        setMessage({ tone: 'success', text: 'Estabelecimento actualizado.' });
                      } else {
                        await apiRequest('/api/establishments', { method: 'POST', body: JSON.stringify(estForm) });
                        setMessage({ tone: 'success', text: 'Estabelecimento criado.' });
                      }
                      setEditingEstId(null);
                      setEstForm({ code: '', name: '', address: '', province: 'Maputo Cidade' });
                      void loadTab('estabelecimentos');
                    } catch (err) {
                      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao guardar.' });
                    }
                  }}
                  className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 md:grid-cols-5 gap-3 items-end"
                >
                  <label className="text-xs font-medium text-slate-700">
                    Código
                    <input required value={estForm.code} onChange={(e) => setEstForm({ ...estForm, code: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]" placeholder="LOJA-02" />
                  </label>
                  <label className="text-xs font-medium text-slate-700">
                    Nome
                    <input required value={estForm.name} onChange={(e) => setEstForm({ ...estForm, name: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]" />
                  </label>
                  <label className="text-xs font-medium text-slate-700">
                    Província
                    <select value={estForm.province} onChange={(e) => setEstForm({ ...estForm, province: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]">
                      {MOZAMBIQUE_PROVINCES.map((p) => <option key={p} value={p}>{p}</option>)}
                    </select>
                  </label>
                  <label className="text-xs font-medium text-slate-700">
                    Endereço
                    <input value={estForm.address} onChange={(e) => setEstForm({ ...estForm, address: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]" />
                  </label>
                  <div className="flex gap-2">
                    <button type="submit" className="flex-1 px-4 py-2 text-sm font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[40px]">
                      {editingEstId ? 'Guardar' : 'Adicionar'}
                    </button>
                    {editingEstId && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingEstId(null);
                          setEstForm({ code: '', name: '', address: '', province: 'Maputo Cidade' });
                        }}
                        className="px-3 py-2 text-xs border border-slate-300 rounded-lg min-h-[40px]"
                      >
                        Cancelar
                      </button>
                    )}
                  </div>
                </form>
              )}
              {establishments.length === 0 ? (
                <EmptyState title="Sem estabelecimentos" description="Registe o primeiro estabelecimento da sua empresa." />
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-2.5">Código</th>
                        <th className="px-4 py-2.5">Nome</th>
                        <th className="px-4 py-2.5">Província</th>
                        <th className="px-4 py-2.5">Tipo</th>
                        <th className="px-4 py-2.5">Estado</th>
                        {perms?.definicoes.can_edit && <th className="px-4 py-2.5 text-right">Acções</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {establishments.map((est) => (
                        <tr key={est.id} className={!est.is_active ? 'opacity-60' : ''}>
                          <td className="px-4 py-2.5 font-mono text-xs">{est.code}</td>
                          <td className="px-4 py-2.5 font-medium">{est.name}</td>
                          <td className="px-4 py-2.5 text-slate-600">{est.province ?? '—'}</td>
                          <td className="px-4 py-2.5 text-xs text-slate-600">{est.is_headquarters ? 'Sede' : 'Sucursal'}</td>
                          <td className="px-4 py-2.5 text-xs">{est.is_active ? 'Activo' : 'Inactivo'}</td>
                          {perms?.definicoes.can_edit && (
                            <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-2 text-xs">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingEstId(est.id);
                                  setEstForm({
                                    code: est.code,
                                    name: est.name,
                                    address: est.address ?? '',
                                    province: est.province ?? 'Maputo Cidade',
                                  });
                                }}
                                className="font-medium text-brand-700 hover:underline"
                              >
                                Editar
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await apiRequest(`/api/establishments/${est.id}`, {
                                      method: 'PATCH',
                                      body: JSON.stringify({ is_active: !est.is_active }),
                                    });
                                    void loadTab('estabelecimentos');
                                  } catch (err) {
                                    setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao actualizar.' });
                                  }
                                }}
                                className="text-slate-600 hover:underline"
                              >
                                {est.is_active ? 'Desactivar' : 'Reactivar'}
                              </button>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* BANCOS */}
          {activeTab === 'bancos' && (
            <div className="space-y-6">
              <SectionHeader
                title="Contas bancárias e carteiras móveis"
                subtitle="Os números completos, NIB e IBAN são protegidos."
              />
              {(perms?.definicoes.can_create || editingBankId) && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    try {
                      if (editingBankId) {
                        const payload: Record<string, unknown> = {
                          bank_name: bankForm.bank_name,
                          account_type: bankForm.account_type,
                          currency: bankForm.currency,
                        };
                        if (bankForm.account_number.trim()) payload.account_number = bankForm.account_number.trim();
                        if (bankForm.nib.trim()) payload.nib = bankForm.nib.trim();
                        if (bankForm.iban.trim()) payload.iban = bankForm.iban.trim();
                        await apiRequest(`/api/bank-accounts/${editingBankId}`, { method: 'PATCH', body: JSON.stringify(payload) });
                        setMessage({ tone: 'success', text: 'Conta actualizada.' });
                      } else {
                        await apiRequest('/api/bank-accounts', { method: 'POST', body: JSON.stringify(bankForm) });
                        setMessage({ tone: 'success', text: 'Conta cifrada e gravada.' });
                      }
                      setEditingBankId(null);
                      setBankForm({ bank_name: '', account_type: 'banco', currency: 'MZN', account_number: '', nib: '', iban: '' });
                      void loadTab('bancos');
                    } catch (err) {
                      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao gravar conta.' });
                    }
                  }}
                  className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 md:grid-cols-3 gap-3 items-end"
                >
                  <label className="text-xs font-medium text-slate-700">
                    Instituição / Carteira
                    <input required value={bankForm.bank_name} onChange={(e) => setBankForm({ ...bankForm, bank_name: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]" placeholder="Ex.: Millennium BIM, M-Pesa" />
                  </label>
                  <label className="text-xs font-medium text-slate-700">
                    Tipo
                    <select value={bankForm.account_type} onChange={(e) => setBankForm({ ...bankForm, account_type: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]">
                      <option value="banco">Banco</option>
                      <option value="carteira_movel">Carteira móvel</option>
                    </select>
                  </label>
                  <label className="text-xs font-medium text-slate-700">
                    {editingBankId ? 'Novo n.º conta (opcional)' : 'Número de conta / telefone'}
                    <input required={!editingBankId} value={bankForm.account_number} onChange={(e) => setBankForm({ ...bankForm, account_number: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono min-h-[40px]" />
                  </label>
                  <label className="text-xs font-medium text-slate-700">
                    NIB (opcional)
                    <input value={bankForm.nib} onChange={(e) => setBankForm({ ...bankForm, nib: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono min-h-[40px]" />
                  </label>
                  <label className="text-xs font-medium text-slate-700">
                    IBAN (opcional)
                    <input value={bankForm.iban} onChange={(e) => setBankForm({ ...bankForm, iban: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono min-h-[40px]" />
                  </label>
                  <div className="flex gap-2">
                    <button type="submit" className="flex-1 px-4 py-2 text-sm font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[40px]">
                      {editingBankId ? 'Guardar alterações' : 'Registar conta'}
                    </button>
                    {editingBankId && (
                      <button
                        type="button"
                        onClick={() => {
                          setEditingBankId(null);
                          setBankForm({ bank_name: '', account_type: 'banco', currency: 'MZN', account_number: '', nib: '', iban: '' });
                        }}
                        className="px-3 py-2 text-xs border border-slate-300 rounded-lg min-h-[40px]"
                      >
                        Cancelar
                      </button>
                    )}
                  </div>
                </form>
              )}
              {banks.length === 0 ? (
                <EmptyState title="Nenhuma conta bancária registada" description="Adicione uma conta bancária ou carteira móvel (M-Pesa, e-Mola, mKesh)." />
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-sm text-left">
                    <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                      <tr>
                        <th className="px-4 py-2.5">Instituição</th>
                        <th className="px-4 py-2.5">Tipo</th>
                        <th className="px-4 py-2.5">Moeda</th>
                        <th className="px-4 py-2.5 text-right">Conta (mascarada)</th>
                        <th className="px-4 py-2.5">Estado</th>
                        {perms?.definicoes.can_edit && <th className="px-4 py-2.5 text-right">Acções</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {banks.map((b) => (
                        <tr key={b.id} className={!b.is_active ? 'opacity-60' : ''}>
                          <td className="px-4 py-2.5 font-medium">{b.bank_name}</td>
                          <td className="px-4 py-2.5 text-slate-600">{b.account_type === 'banco' ? 'Banco' : 'Carteira móvel'}</td>
                          <td className="px-4 py-2.5 font-mono text-xs">{b.currency}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums">••••{b.account_last4}</td>
                          <td className="px-4 py-2.5 text-xs">{b.is_active ? 'Activa' : 'Inactiva'}</td>
                          {perms?.definicoes.can_edit && (
                            <td className="px-4 py-2.5 text-right whitespace-nowrap space-x-2 text-xs">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingBankId(b.id);
                                  setBankForm({
                                    bank_name: b.bank_name,
                                    account_type: b.account_type,
                                    currency: b.currency,
                                    account_number: '',
                                    nib: '',
                                    iban: '',
                                  });
                                }}
                                className="font-medium text-brand-700 hover:underline"
                              >
                                Editar
                              </button>
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await apiRequest(`/api/bank-accounts/${b.id}`, {
                                      method: 'PATCH',
                                      body: JSON.stringify({ is_active: !b.is_active }),
                                    });
                                    void loadTab('bancos');
                                  } catch (err) {
                                    setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao actualizar.' });
                                  }
                                }}
                                className="text-slate-600 hover:underline"
                              >
                                {b.is_active ? 'Desactivar' : 'Reactivar'}
                              </button>
                            </td>
                          )}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* ESTRUTURA + IMPORTACAO EXCEL */}
          {activeTab === 'estrutura' && (
            <div className="space-y-6">
              <SectionHeader
                title="Departamentos, cargos e centros de custo"
                subtitle="Estrutura organizacional reutilizada por Pessoas, Salários e Contabilidade."
              />

              {perms?.definicoes.can_create && (
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <Upload className="w-4 h-4 text-brand-700" aria-hidden="true" />
                      <p className="text-sm font-semibold text-slate-900">Importação Excel (.xlsx) ou CSV com pré-visualização</p>
                    </div>
                    <select
                      value={importTarget}
                      onChange={(e) => setImportTarget(e.target.value as typeof importTarget)}
                      className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs min-h-[36px]"
                    >
                      <option value="departments">Departamentos</option>
                      <option value="job_titles">Cargos</option>
                      <option value="cost_centers">Centros de custo</option>
                    </select>
                  </div>
                  <p className="text-xs text-slate-600">
                    Coluna A: Código · Coluna B: Nome · Coluna C (opcional, cargos): Nível/Categoria. Primeira linha tratada como cabeçalho.
                  </p>
                  <input
                    type="file"
                    accept=".xlsx,.csv"
                    onChange={(e) => void handleImportPreview(e.target.files?.[0] ?? null)}
                    className="block text-xs text-slate-600 file:mr-3 file:py-2 file:px-3 file:rounded-lg file:border-0 file:bg-slate-100 file:text-slate-800 file:font-medium"
                  />
                  {importPreview && (
                    <div className="space-y-3 pt-3 border-t border-slate-100">
                      <p className="text-xs font-medium text-slate-800">
                        Pré-visualização: {importPreview.validRows.length} linha(s) válida(s) · {importPreview.errors.length} erro(s)
                      </p>
                      {importPreview.errors.length > 0 && (
                        <ul className="text-xs text-red-700 space-y-1 list-disc pl-4">
                          {importPreview.errors.map((err, i) => (
                            <li key={i}>Linha {err.rowNumber}: {err.message}</li>
                          ))}
                        </ul>
                      )}
                      {importPreview.validRows.length > 0 && (
                        <button
                          type="button"
                          onClick={() => void handleImportCommit()}
                          className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[38px]"
                        >
                          Confirmar importação de {importPreview.validRows.length} registo(s)
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}

              <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
                {/* Departamentos */}
                <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <h3 className="text-sm font-semibold text-slate-900">Departamentos ({departments.length})</h3>
                  {(perms?.definicoes.can_create || editingDeptId) && (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        try {
                          if (editingDeptId) {
                            await apiRequest(`/api/departments/${editingDeptId}`, { method: 'PATCH', body: JSON.stringify(deptForm) });
                            setMessage({ tone: 'success', text: 'Departamento actualizado.' });
                          } else {
                            await apiRequest('/api/departments', { method: 'POST', body: JSON.stringify(deptForm) });
                            setMessage({ tone: 'success', text: 'Departamento criado.' });
                          }
                          setEditingDeptId(null);
                          setDeptForm({ code: '', name: '' });
                          void loadTab('estrutura');
                        } catch (err) {
                          setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao guardar departamento.' });
                        }
                      }}
                      className="flex gap-2"
                    >
                      <input required placeholder="Cód." value={deptForm.code} onChange={(e) => setDeptForm({ ...deptForm, code: e.target.value })} className="w-20 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs min-h-[38px]" />
                      <input required placeholder="Nome" value={deptForm.name} onChange={(e) => setDeptForm({ ...deptForm, name: e.target.value })} className="flex-1 min-w-0 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs min-h-[38px]" />
                      <button type="submit" className="px-3 py-1.5 text-xs font-semibold text-white bg-brand-700 rounded-lg min-h-[38px]">
                        {editingDeptId ? '✓' : '+'}
                      </button>
                      {editingDeptId && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingDeptId(null);
                            setDeptForm({ code: '', name: '' });
                          }}
                          className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg min-h-[38px]"
                        >
                          ×
                        </button>
                      )}
                    </form>
                  )}
                  <ul className="divide-y divide-slate-100 text-xs">
                    {departments.length === 0 ? <li className="text-slate-500 py-2">Sem registos.</li> : departments.map((d) => (
                      <li key={d.id} className={`py-2 flex items-center justify-between gap-2 ${!d.is_active ? 'opacity-60' : ''}`}>
                        <div className="min-w-0">
                          <span className="font-medium text-slate-900">{d.name}</span>{' '}
                          <span className="font-mono text-slate-500">({d.code})</span>
                        </div>
                        {perms?.definicoes.can_edit && (
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingDeptId(d.id);
                                setDeptForm({ code: d.code, name: d.name });
                              }}
                              className="text-brand-700 font-medium hover:underline"
                            >
                              Editar
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await apiRequest(`/api/departments/${d.id}`, { method: 'PATCH', body: JSON.stringify({ is_active: !d.is_active }) });
                                  void loadTab('estrutura');
                                } catch (err) {
                                  setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao actualizar departamento.' });
                                }
                              }}
                              className="text-slate-600 hover:underline"
                            >
                              {d.is_active ? 'Desactivar' : 'Reactivar'}
                            </button>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>

                {/* Cargos */}
                <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <h3 className="text-sm font-semibold text-slate-900">Cargos ({jobTitles.length})</h3>
                  {(perms?.definicoes.can_create || editingTitleId) && (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        try {
                          if (editingTitleId) {
                            await apiRequest(`/api/job-titles/${editingTitleId}`, { method: 'PATCH', body: JSON.stringify(titleForm) });
                            setMessage({ tone: 'success', text: 'Cargo actualizado.' });
                          } else {
                            await apiRequest('/api/job-titles', { method: 'POST', body: JSON.stringify(titleForm) });
                            setMessage({ tone: 'success', text: 'Cargo criado.' });
                          }
                          setEditingTitleId(null);
                          setTitleForm({ code: '', name: '', category_level: '' });
                          void loadTab('estrutura');
                        } catch (err) {
                          setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao guardar cargo.' });
                        }
                      }}
                      className="flex gap-2"
                    >
                      <input required placeholder="Cód." value={titleForm.code} onChange={(e) => setTitleForm({ ...titleForm, code: e.target.value })} className="w-20 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs min-h-[38px]" />
                      <input required placeholder="Nome" value={titleForm.name} onChange={(e) => setTitleForm({ ...titleForm, name: e.target.value })} className="flex-1 min-w-0 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs min-h-[38px]" />
                      <button type="submit" className="px-3 py-1.5 text-xs font-semibold text-white bg-brand-700 rounded-lg min-h-[38px]">
                        {editingTitleId ? '✓' : '+'}
                      </button>
                      {editingTitleId && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingTitleId(null);
                            setTitleForm({ code: '', name: '', category_level: '' });
                          }}
                          className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg min-h-[38px]"
                        >
                          ×
                        </button>
                      )}
                    </form>
                  )}
                  <ul className="divide-y divide-slate-100 text-xs">
                    {jobTitles.length === 0 ? <li className="text-slate-500 py-2">Sem registos.</li> : jobTitles.map((d) => (
                      <li key={d.id} className={`py-2 flex items-center justify-between gap-2 ${!d.is_active ? 'opacity-60' : ''}`}>
                        <div className="min-w-0">
                          <span className="font-medium text-slate-900">{d.name}</span>{' '}
                          <span className="font-mono text-slate-500">({d.code})</span>
                        </div>
                        {perms?.definicoes.can_edit && (
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingTitleId(d.id);
                                setTitleForm({ code: d.code, name: d.name, category_level: d.category_level ?? '' });
                              }}
                              className="text-brand-700 font-medium hover:underline"
                            >
                              Editar
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await apiRequest(`/api/job-titles/${d.id}`, { method: 'PATCH', body: JSON.stringify({ is_active: !d.is_active }) });
                                  void loadTab('estrutura');
                                } catch (err) {
                                  setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao actualizar cargo.' });
                                }
                              }}
                              className="text-slate-600 hover:underline"
                            >
                              {d.is_active ? 'Desactivar' : 'Reactivar'}
                            </button>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>

                {/* Centros de custo */}
                <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <h3 className="text-sm font-semibold text-slate-900">Centros de custo ({costCenters.length})</h3>
                  {(perms?.definicoes.can_create || editingCcId) && (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        try {
                          if (editingCcId) {
                            await apiRequest(`/api/cost-centers/${editingCcId}`, { method: 'PATCH', body: JSON.stringify(ccForm) });
                            setMessage({ tone: 'success', text: 'Centro de custo actualizado.' });
                          } else {
                            await apiRequest('/api/cost-centers', { method: 'POST', body: JSON.stringify(ccForm) });
                            setMessage({ tone: 'success', text: 'Centro de custo criado.' });
                          }
                          setEditingCcId(null);
                          setCcForm({ code: '', name: '' });
                          void loadTab('estrutura');
                        } catch (err) {
                          setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao guardar centro de custo.' });
                        }
                      }}
                      className="flex gap-2"
                    >
                      <input required placeholder="Cód." value={ccForm.code} onChange={(e) => setCcForm({ ...ccForm, code: e.target.value })} className="w-20 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs min-h-[38px]" />
                      <input required placeholder="Nome" value={ccForm.name} onChange={(e) => setCcForm({ ...ccForm, name: e.target.value })} className="flex-1 min-w-0 rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs min-h-[38px]" />
                      <button type="submit" className="px-3 py-1.5 text-xs font-semibold text-white bg-brand-700 rounded-lg min-h-[38px]">
                        {editingCcId ? '✓' : '+'}
                      </button>
                      {editingCcId && (
                        <button
                          type="button"
                          onClick={() => {
                            setEditingCcId(null);
                            setCcForm({ code: '', name: '' });
                          }}
                          className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg min-h-[38px]"
                        >
                          ×
                        </button>
                      )}
                    </form>
                  )}
                  <ul className="divide-y divide-slate-100 text-xs">
                    {costCenters.length === 0 ? <li className="text-slate-500 py-2">Sem registos.</li> : costCenters.map((d) => (
                      <li key={d.id} className={`py-2 flex items-center justify-between gap-2 ${!d.is_active ? 'opacity-60' : ''}`}>
                        <div className="min-w-0">
                          <span className="font-medium text-slate-900">{d.name}</span>{' '}
                          <span className="font-mono text-slate-500">({d.code})</span>
                        </div>
                        {perms?.definicoes.can_edit && (
                          <div className="flex items-center gap-2 shrink-0">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingCcId(d.id);
                                setCcForm({ code: d.code, name: d.name });
                              }}
                              className="text-brand-700 font-medium hover:underline"
                            >
                              Editar
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await apiRequest(`/api/cost-centers/${d.id}`, { method: 'PATCH', body: JSON.stringify({ is_active: !d.is_active }) });
                                  void loadTab('estrutura');
                                } catch (err) {
                                  setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao actualizar centro de custo.' });
                                }
                              }}
                              className="text-slate-600 hover:underline"
                            >
                              {d.is_active ? 'Desactivar' : 'Reactivar'}
                            </button>
                          </div>
                        )}
                      </li>
                    ))}
                  </ul>
                </section>
              </div>
            </div>
          )}

          {/* UTILIZADORES */}
          {activeTab === 'utilizadores' && (
            <div className="space-y-6">
              <SectionHeader
                title="Utilizadores, convites e permissões"
                subtitle="Ninguém pode alterar o próprio perfil. Envio automático de e-mail: Não integrado (gera link seguro manual)."
              />
              {perms?.utilizadores.can_create && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    try {
                      const res = await apiRequest<{ inviteUrl: string; emailDeliveryStatus: string }>('/api/users/invite', {
                        method: 'POST',
                        body: JSON.stringify(inviteForm),
                      });
                      setLastInviteUrl(res.inviteUrl);
                      setInviteForm({ email: '', role: 'colaborador' });
                      setMessage({ tone: 'warning', text: `Convite criado. Envio por e-mail: ${res.emailDeliveryStatus}. Copie e partilhe o link seguro abaixo.` });
                      void loadTab('utilizadores');
                    } catch (err) {
                      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao convidar.' });
                    }
                  }}
                  className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
                >
                  <div className="grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
                    <label className="text-xs font-medium text-slate-700">
                      E-mail a convidar
                      <input required type="email" value={inviteForm.email} onChange={(e) => setInviteForm({ ...inviteForm, email: e.target.value })} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]" />
                    </label>
                    <label className="text-xs font-medium text-slate-700">
                      Perfil
                      <select value={inviteForm.role} onChange={(e) => setInviteForm({ ...inviteForm, role: e.target.value as UserRole })} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]">
                        {USER_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                      </select>
                    </label>
                    <button type="submit" className="px-4 py-2 text-sm font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[40px]">Gerar convite seguro</button>
                  </div>
                  {lastInviteUrl && (
                    <div className="flex items-center justify-between gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs">
                      <span className="font-mono truncate text-amber-950">{lastInviteUrl}</span>
                      <button
                        type="button"
                        onClick={() => void navigator.clipboard.writeText(lastInviteUrl)}
                        className="inline-flex items-center gap-1 px-2.5 py-1 bg-white border border-amber-300 rounded font-medium shrink-0"
                      >
                        <Copy className="w-3.5 h-3.5" />
                        Copiar
                      </button>
                    </div>
                  )}
                </form>
              )}

              <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                <table className="w-full text-sm text-left">
                  <thead className="bg-slate-50 text-xs text-slate-600 border-b border-slate-200">
                    <tr><th className="px-4 py-2.5">Nome</th><th className="px-4 py-2.5">E-mail</th><th className="px-4 py-2.5">Perfil</th><th className="px-4 py-2.5">Estado</th><th className="px-4 py-2.5">MFA</th><th className="px-4 py-2.5 text-right">Acção</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {members.map((m) => {
                      const isSelf = m.id === session.membership?.id;
                      return (
                        <tr key={m.id}>
                          <td className="px-4 py-2.5 font-medium text-slate-900">{m.full_name}{isSelf ? ' (você)' : ''}</td>
                          <td className="px-4 py-2.5 text-slate-600">{m.email}</td>
                          <td className="px-4 py-2.5">
                            {isSelf || !perms?.utilizadores.can_edit ? (
                              <span className="text-xs font-medium">{ROLE_LABELS[m.role]}</span>
                            ) : (
                              <select
                                value={m.role}
                                onChange={async (e) => {
                                  try {
                                    await apiRequest(`/api/users/${m.id}`, { method: 'PATCH', body: JSON.stringify({ role: e.target.value }) });
                                    setMessage({ tone: 'success', text: 'Perfil do utilizador actualizado.' });
                                    void loadTab('utilizadores');
                                  } catch (err) {
                                    setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao alterar perfil.' });
                                  }
                                }}
                                className="rounded border border-slate-300 px-2 py-1 text-xs"
                              >
                                {USER_ROLES.map((r) => <option key={r} value={r}>{ROLE_LABELS[r]}</option>)}
                              </select>
                            )}
                          </td>
                          <td className="px-4 py-2.5 text-xs">{m.status === 'active' ? 'Activo' : m.status === 'suspended' ? 'Suspenso' : 'Removido'}</td>
                          <td className="px-4 py-2.5 text-xs">{m.mfa_enabled ? 'Activo' : 'Desactivo'}</td>
                          <td className="px-4 py-2.5 text-right">
                            {!isSelf && perms?.utilizadores.can_edit && (
                              <button
                                type="button"
                                onClick={async () => {
                                  try {
                                    await apiRequest(`/api/users/${m.id}`, {
                                      method: 'PATCH',
                                      body: JSON.stringify({ status: m.status === 'active' ? 'suspended' : 'active' }),
                                    });
                                    setMessage({ tone: 'success', text: m.status === 'active' ? 'Utilizador suspenso.' : 'Utilizador reactivado.' });
                                    void loadTab('utilizadores');
                                  } catch (err) {
                                    setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao actualizar estado.' });
                                  }
                                }}
                                className="text-xs font-medium text-brand-700 hover:underline"
                              >
                                {m.status === 'active' ? 'Suspender' : 'Reactivar'}
                              </button>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              {invitations.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <div className="px-4 py-3 border-b border-slate-200 text-xs font-semibold text-slate-800">Convites pendentes</div>
                  <table className="w-full text-xs text-left">
                    <tbody className="divide-y divide-slate-100">
                      {invitations.map((inv) => (
                        <tr key={inv.id}>
                          <td className="px-4 py-2.5 font-medium">{inv.email}</td>
                          <td className="px-4 py-2.5">{ROLE_LABELS[inv.role]}</td>
                          <td className="px-4 py-2.5 font-mono text-slate-500">Expira: {formatDateMz(inv.expires_at)}</td>
                          <td className="px-4 py-2.5 text-right">
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await apiRequest(`/api/users/invitations/${inv.id}`, { method: 'DELETE' });
                                  setMessage({ tone: 'success', text: 'Convite revogado.' });
                                  void loadTab('utilizadores');
                                } catch (err) {
                                  setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao revogar convite.' });
                                }
                              }}
                              className="text-red-700 hover:underline font-medium"
                            >
                              Revogar
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {permRows.length > 0 && (() => {
                const isAdmin = session.membership?.role === 'admin';
                const roleRows = MODULE_KEYS.map((mk) =>
                  permRows.find((r) => r.role === selectedPermRole && r.module_key === mk) ?? {
                    role: selectedPermRole,
                    module_key: mk,
                    can_view: false,
                    can_create: false,
                    can_edit: false,
                    can_approve: false,
                    can_export: false,
                  }
                );
                const togglePerm = (
                  mk: ModuleKey,
                  field: 'can_view' | 'can_create' | 'can_edit' | 'can_approve' | 'can_export'
                ) => {
                  setPermRows((prev) =>
                    prev.map((row) =>
                      row.role === selectedPermRole && row.module_key === mk
                        ? { ...row, [field]: !row[field] }
                        : row
                    )
                  );
                };
                return (
                  <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                    <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                      <div>
                        <p className="text-sm font-semibold text-slate-900">Matriz de permissões por perfil</p>
                        <p className="mt-0.5 text-xs text-slate-600">
                          {isAdmin
                            ? 'Defina o acesso de cada perfil por módulo. As permissões de Admin sobre Utilizadores e Definições permanecem protegidas.'
                            : 'Apenas o Admin da empresa pode alterar a matriz de permissões.'}
                        </p>
                      </div>
                      {isAdmin && (
                        <button
                          type="button"
                          disabled={savingPerms}
                          onClick={async () => {
                            setSavingPerms(true);
                            setMessage(null);
                            try {
                              const payload = permRows.filter((r) => r.role === selectedPermRole);
                              await apiRequest('/api/permissions', {
                                method: 'PUT',
                                body: JSON.stringify({ permissions: payload }),
                              });
                              setMessage({
                                tone: 'success',
                                text: `Permissões do perfil ${ROLE_LABELS[selectedPermRole]} gravadas e auditadas.`,
                              });
                              void loadTab('utilizadores');
                            } catch (err) {
                              setMessage({
                                tone: 'error',
                                text: err instanceof Error ? err.message : 'Erro ao guardar permissões.',
                              });
                            } finally {
                              setSavingPerms(false);
                            }
                          }}
                          className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 disabled:opacity-60 whitespace-nowrap min-h-[38px]"
                        >
                          {savingPerms ? 'A guardar...' : `Guardar (${ROLE_LABELS[selectedPermRole]})`}
                        </button>
                      )}
                    </div>
                    <div className="px-5 pt-3 flex flex-wrap gap-1 border-b border-slate-200 bg-slate-50/50">
                      {USER_ROLES.map((role) => (
                        <button
                          key={role}
                          type="button"
                          onClick={() => setSelectedPermRole(role)}
                          className={`px-3 py-2 text-xs font-semibold border-b-2 transition-colors ${
                            selectedPermRole === role
                              ? 'border-brand-700 text-brand-800'
                              : 'border-transparent text-slate-600 hover:text-slate-900'
                          }`}
                        >
                          {ROLE_LABELS[role]}
                        </button>
                      ))}
                    </div>
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs text-left">
                        <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                          <tr>
                            <th className="px-4 py-2.5 font-semibold">Módulo</th>
                            <th className="px-3 py-2.5 text-center font-semibold">Ver</th>
                            <th className="px-3 py-2.5 text-center font-semibold">Criar</th>
                            <th className="px-3 py-2.5 text-center font-semibold">Editar</th>
                            <th className="px-3 py-2.5 text-center font-semibold">Aprovar</th>
                            <th className="px-3 py-2.5 text-center font-semibold">Exportar</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {roleRows.map((row) => {
                            const locked =
                              !isAdmin ||
                              (selectedPermRole === 'admin' &&
                                (row.module_key === 'utilizadores' || row.module_key === 'definicoes'));
                            return (
                              <tr key={`${row.role}-${row.module_key}`} className="hover:bg-slate-50">
                                <td className="px-4 py-2.5 font-medium text-slate-900">
                                  {MODULE_LABELS[row.module_key] ?? row.module_key}
                                  {selectedPermRole === 'admin' &&
                                    (row.module_key === 'utilizadores' || row.module_key === 'definicoes') && (
                                      <span className="ml-2 text-[10px] text-slate-500">(protegido)</span>
                                    )}
                                </td>
                                {(['can_view', 'can_create', 'can_edit', 'can_approve', 'can_export'] as const).map((field) => (
                                  <td key={field} className="px-3 py-2.5 text-center">
                                    <input
                                      type="checkbox"
                                      checked={row[field]}
                                      disabled={locked}
                                      onChange={() => togglePerm(row.module_key, field)}
                                      aria-label={`${MODULE_LABELS[row.module_key] ?? row.module_key} - ${field}`}
                                      className="h-4 w-4 accent-brand-700 disabled:opacity-50"
                                    />
                                  </td>
                                ))}
                              </tr>
                            );
                          })}
                        </tbody>
                      </table>
                    </div>
                  </div>
                );
              })()}
            </div>
          )}

          {/* TABELAS LEGAIS */}
          {activeTab === 'tabelas_legais' && (
            <div className="space-y-6">
              <SectionHeader
                title="Tabelas legais e fiscais"
                subtitle="Vigência preservada: aprovar uma nova versão não altera cálculos de períodos anteriores."
                action={
                  <label className="flex items-center gap-2 text-xs text-slate-600">
                    Data de referência
                    <input
                      type="date"
                      value={refDate}
                      onChange={(e) => setRefDate(e.target.value)}
                      className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono min-h-[36px]"
                    />
                  </label>
                }
              />

              <section className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 md:grid-cols-3 gap-3 items-end">
                <label className="text-xs font-medium text-slate-700">
                  Testar IRPS — Salário bruto (MT)
                  <input type="number" min="0" value={calcGross} onChange={(e) => setCalcGross(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums min-h-[40px]" />
                </label>
                <label className="text-xs font-medium text-slate-700">
                  Dependentes
                  <input type="number" min="0" max="10" value={calcDeps} onChange={(e) => setCalcDeps(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums min-h-[40px]" />
                </label>
                <button type="button" onClick={() => void handleServerCalculate()} className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[40px]">
                  <Calculator className="w-4 h-4" />
                  Como foi calculado?
                </button>
              </section>

              {perms?.tabelas_legais.can_create && (
                <form
                  onSubmit={async (e) => {
                    e.preventDefault();
                    try {
                      await apiRequest('/api/legal-rules', {
                        method: 'POST',
                        body: JSON.stringify({
                          rule_code: draftRule.rule_code,
                          name: draftRule.name,
                          legal_source: draftRule.legal_source,
                          effective_from: draftRule.effective_from,
                          verification_status: 'por_confirmar',
                          ...(draftRule.rule_code === 'min_wage' && draftRule.subsector_code && draftRule.monthly_amount
                            ? {
                                min_wages: [
                                  {
                                    sector_code: draftRule.sector_code,
                                    sector_name: draftRule.sector_name,
                                    subsector_code: draftRule.subsector_code,
                                    subsector_name: draftRule.subsector_name,
                                    monthly_amount: draftRule.monthly_amount,
                                    is_custom: true,
                                  },
                                ],
                              }
                            : {}),
                        }),
                      });
                      setDraftRule({ ...draftRule, name: '', legal_source: '', subsector_code: '', subsector_name: '', monthly_amount: '' });
                      setMessage({ tone: 'success', text: 'Nova vigência gravada em rascunho. Aguarda aprovação.' });
                      void loadTab('tabelas_legais');
                    } catch (err) {
                      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao criar rascunho.' });
                    }
                  }}
                  className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
                >
                  <p className="text-sm font-semibold text-slate-900">Criar nova vigência / subsector (rascunho)</p>
                  <div className="grid grid-cols-1 md:grid-cols-4 gap-3">
                    <select value={draftRule.rule_code} onChange={(e) => setDraftRule({ ...draftRule, rule_code: e.target.value as LegalRuleCode })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs min-h-[38px]">
                      {Object.entries(LEGAL_RULE_LABELS).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                    </select>
                    <input required placeholder="Nome da tabela" value={draftRule.name} onChange={(e) => setDraftRule({ ...draftRule, name: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs min-h-[38px]" />
                    <input required placeholder="Fonte legal / despacho" value={draftRule.legal_source} onChange={(e) => setDraftRule({ ...draftRule, legal_source: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs min-h-[38px]" />
                    <input required type="date" value={draftRule.effective_from} onChange={(e) => setDraftRule({ ...draftRule, effective_from: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono min-h-[38px]" />
                  </div>
                  {draftRule.rule_code === 'min_wage' && (
                    <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                      <input placeholder="Código subsector" value={draftRule.subsector_code} onChange={(e) => setDraftRule({ ...draftRule, subsector_code: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs min-h-[38px]" />
                      <input placeholder="Nome do subsector" value={draftRule.subsector_name} onChange={(e) => setDraftRule({ ...draftRule, subsector_name: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs min-h-[38px]" />
                      <input type="number" step="0.01" placeholder="Valor mensal (MT)" value={draftRule.monthly_amount} onChange={(e) => setDraftRule({ ...draftRule, monthly_amount: e.target.value })} className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono min-h-[38px]" />
                    </div>
                  )}
                  <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[38px]">Guardar rascunho</button>
                </form>
              )}

              <div className="space-y-4">
                {legalRules.map((rs) => (
                  <article key={rs.id} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                    <div className="flex flex-col sm:flex-row sm:items-start sm:justify-between gap-3">
                      <div>
                        <h3 className="text-sm font-semibold text-slate-900">{rs.name}</h3>
                        <p className="mt-0.5 text-xs text-slate-600">
                          {rs.legal_source} · Vigência: <span className="font-mono">{formatDateMz(rs.effective_from)}</span>
                          {rs.effective_to ? ` até ${formatDateMz(rs.effective_to)}` : ' em diante'} ·{' '}
                          <span className={rs.verification_status === 'confirmado' ? 'text-emerald-700 font-semibold' : 'text-amber-700 font-semibold'}>
                            {rs.verification_status === 'confirmado' ? 'Confirmado' : 'Por confirmar'}
                          </span>
                        </p>
                      </div>
                      <div className="flex items-center gap-3 shrink-0">
                        <span className="text-xs font-medium text-slate-500">
                          {rs.company_id ? 'Empresa' : 'Nacional'} · {rs.status === 'active' ? 'Activa' : rs.status === 'draft' ? 'Rascunho' : 'Substituída'}
                        </span>
                        {rs.company_id && rs.status === 'draft' && perms?.tabelas_legais.can_approve && (
                          <button
                            type="button"
                            onClick={async () => {
                              try {
                                const res = await apiRequest<{ singleUserOverride: boolean }>(`/api/legal-rules/${rs.id}/approve`, { method: 'POST' });
                                setMessage({
                                  tone: res.singleUserOverride ? 'warning' : 'success',
                                  text: res.singleUserOverride
                                    ? 'Tabela aprovada com excepção auditada (apenas 1 utilizador activo na empresa).'
                                    : 'Tabela legal aprovada e activada.',
                                });
                                void loadTab('tabelas_legais');
                              } catch (err) {
                                setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Aprovação recusada.' });
                              }
                            }}
                            className="px-3 py-1.5 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800"
                          >
                            Aprovar
                          </button>
                        )}
                      </div>
                    </div>
                    {rs.tax_rates && rs.tax_rates.length > 0 && (
                      <div className="overflow-x-auto border-t border-slate-100 pt-2">
                        <table className="w-full text-xs text-left">
                          <tbody className="divide-y divide-slate-100">
                            {rs.tax_rates.map((r) => (
                              <tr key={r.id ?? r.rate_code}>
                                <td className="py-1.5 text-slate-800">{r.label}</td>
                                <td className="py-1.5 text-right font-mono tabular-nums text-slate-900">{Number(r.rate_percent).toFixed(2)}%</td>
                                <td className="py-1.5 text-right pl-4 text-slate-500">{r.verification_status === 'confirmado' ? 'Confirmado' : 'Por confirmar'}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                    {rs.min_wages && rs.min_wages.length > 0 && (
                      <div className="overflow-x-auto border-t border-slate-100 pt-2">
                        <table className="w-full text-xs text-left">
                          <tbody className="divide-y divide-slate-100">
                            {rs.min_wages.map((w, idx) => (
                              <tr key={w.id ?? idx}>
                                <td className="py-1.5 text-slate-800">{w.sector_name} — {w.subsector_name}</td>
                                <td className="py-1.5 text-right font-mono tabular-nums text-slate-900">{formatMzn(w.monthly_amount)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </article>
                ))}
              </div>
            </div>
          )}

          {/* AUDITORIA */}
          {activeTab === 'auditoria' && (
            <div className="space-y-4">
              <SectionHeader
                title="Auditoria inalterável"
                subtitle="Registos append-only: nenhum utilizador pode editar ou apagar o histórico."
                action={
                  <input
                    placeholder="Filtrar por acção ou e-mail..."
                    value={auditSearch}
                    onChange={(e) => setAuditSearch(e.target.value)}
                    className="rounded-lg border border-slate-300 px-3 py-1.5 text-xs min-h-[36px] w-56"
                  />
                }
              />
              {auditLogs.length === 0 ? (
                <EmptyState title="Sem registos encontrados" description="As acções efectuadas nesta empresa aparecem aqui automaticamente." />
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr><th className="px-4 py-2.5">Data/Hora</th><th className="px-4 py-2.5">Utilizador</th><th className="px-4 py-2.5">Acção</th><th className="px-4 py-2.5">Entidade</th><th className="px-4 py-2.5 text-right">Detalhes</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {auditLogs.map((log) => (
                        <tr key={log.id} className="hover:bg-slate-50">
                          <td className="px-4 py-2.5 font-mono whitespace-nowrap">{formatDateMz(log.created_at)}</td>
                          <td className="px-4 py-2.5">{log.actor_email}</td>
                          <td className="px-4 py-2.5 font-mono">{log.action}</td>
                          <td className="px-4 py-2.5 text-slate-600">{log.entity_type}</td>
                          <td className="px-4 py-2.5 text-right">
                            <button type="button" onClick={() => setAuditDetail(log)} className="text-brand-700 font-medium hover:underline">Ver antes/depois</button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {auditDetail && (
                <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/40 p-4">
                  <div className="w-full max-w-2xl bg-white rounded-xl border border-slate-200 p-6 space-y-4">
                    <div className="flex justify-between items-center">
                      <h3 className="font-semibold text-slate-900">Detalhe de auditoria · {auditDetail.action}</h3>
                      <button type="button" onClick={() => setAuditDetail(null)} className="text-sm text-slate-600 hover:underline">Fechar</button>
                    </div>
                    <div className="grid grid-cols-1 md:grid-cols-2 gap-4 text-xs">
                      <div>
                        <p className="font-semibold text-slate-700 mb-1">Antes</p>
                        <pre className="bg-slate-50 border border-slate-200 rounded p-3 overflow-auto max-h-64 font-mono">{JSON.stringify(auditDetail.before_json, null, 2)}</pre>
                      </div>
                      <div>
                        <p className="font-semibold text-slate-700 mb-1">Depois</p>
                        <pre className="bg-slate-50 border border-slate-200 rounded p-3 overflow-auto max-h-64 font-mono">{JSON.stringify(auditDetail.after_json, null, 2)}</pre>
                      </div>
                    </div>
                  </div>
                </div>
              )}
            </div>
          )}

          {/* EXPORTACOES */}
          {activeTab === 'exportacoes' && (
            <div className="space-y-6">
              <SectionHeader
                title="Exportações e cópias de segurança"
                subtitle="Cada exportação é isolada por empresa e inclui uma identificação de integridade."
              />
              {perms?.exportacoes.can_export && (
                <div className="flex flex-wrap gap-3">
                  {([
                    ['full_json', 'Cópia completa (JSON)'],
                    ['legal_tables', 'Tabelas legais (JSON)'],
                    ['audit_csv', 'Auditoria (CSV)'],
                  ] as const).map(([type, label]) => (
                    <button
                      key={type}
                      type="button"
                      onClick={async () => {
                        try {
                          await apiRequest('/api/exports', { method: 'POST', body: JSON.stringify({ export_type: type }) });
                          setMessage({ tone: 'success', text: 'Exportação gerada e guardada com identificação de integridade.' });
                          void loadTab('exportacoes');
                        } catch (err) {
                          setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao exportar.' });
                        }
                      }}
                      className="inline-flex items-center gap-2 px-4 py-2 text-sm font-medium text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[40px]"
                    >
                      <Download className="w-4 h-4" />
                      {label}
                    </button>
                  ))}
                </div>
              )}
              {exportsList.length === 0 ? (
                <EmptyState title="Sem exportações geradas" description="Gere uma cópia de segurança ou exportação CSV para descarregar." />
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-xs text-left">
                    <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                      <tr><th className="px-4 py-2.5">Data</th><th className="px-4 py-2.5">Tipo</th><th className="px-4 py-2.5">Identificação</th><th className="px-4 py-2.5 text-right">Ficheiro</th></tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {exportsList.map((ex) => (
                        <tr key={ex.id}>
                          <td className="px-4 py-2.5 font-mono">{formatDateMz(ex.created_at)}</td>
                          <td className="px-4 py-2.5">{ex.export_type}</td>
                          <td className="px-4 py-2.5 font-mono text-slate-500">{ex.checksum_sha256?.slice(0, 16)}…</td>
                          <td className="px-4 py-2.5 text-right">
                            <button
                              type="button"
                              onClick={() => void downloadProtectedFile(`/api/exports/${ex.id}/download`, `export-${ex.export_type}.${ex.export_type === 'audit_csv' ? 'csv' : 'json'}`)}
                              className="text-brand-700 font-medium hover:underline"
                            >
                              Descarregar
                            </button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {/* SEGURANCA (MFA + SESSOES) */}
          {activeTab === 'seguranca' && (
            <div className="space-y-6">
              <SectionHeader title="Segurança, MFA e sessões" subtitle="Autenticação em dois factores (TOTP) e revogação de sessões activas." />

              <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex items-center justify-between gap-3">
                  <div className="flex items-center gap-2">
                    <Shield className="w-4 h-4 text-brand-700" aria-hidden="true" />
                    <h3 className="text-sm font-semibold text-slate-900">MFA (TOTP de 6 dígitos)</h3>
                  </div>
                  <span className="text-xs font-semibold text-slate-700">
                    {session.membership?.mfa_enabled ? 'Activo' : 'Desactivo'}
                  </span>
                </div>

                {!session.membership?.mfa_enabled && !mfaSetup && (
                  <button
                    type="button"
                    onClick={async () => {
                      try {
                        const res = await apiRequest<{ secret: string; otpauthUrl: string }>('/api/mfa/setup', { method: 'POST' });
                        setMfaSetup(res);
                      } catch (err) {
                        setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao iniciar configuração de MFA.' });
                      }
                    }}
                    className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[38px]"
                  >
                    Configurar MFA
                  </button>
                )}

                {session.membership?.mfa_enabled && (
                  <form
                    onSubmit={async (e) => {
                      e.preventDefault();
                      try {
                        await apiRequest('/api/mfa/disable', { method: 'POST', body: JSON.stringify({ code: mfaDisableCode }) });
                        setMfaDisableCode('');
                        setRecoveryCodes(null);
                        onCompanyUpdated();
                        setMessage({ tone: 'success', text: 'MFA desactivado na sua conta.' });
                      } catch (err) {
                        setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Código inválido.' });
                      }
                    }}
                    className="flex flex-wrap items-center gap-2 border-t border-slate-100 pt-3 text-xs"
                  >
                    <input
                      required
                      placeholder="Código TOTP actual (6 dígitos)"
                      maxLength={6}
                      value={mfaDisableCode}
                      onChange={(e) => setMfaDisableCode(e.target.value.replace(/\D/g, ''))}
                      className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono min-h-[40px]"
                    />
                    <button
                      type="submit"
                      className="px-4 py-2 text-xs font-semibold text-red-700 border border-red-200 rounded-lg hover:bg-red-50 min-h-[40px]"
                    >
                      Desactivar MFA
                    </button>
                  </form>
                )}

                {mfaSetup && (
                  <div className="space-y-3 text-xs border-t border-slate-100 pt-3">
                    <p className="text-slate-700">Adicione esta chave manual à sua app autenticadora (Google Authenticator, Authy, 1Password):</p>
                    <p className="font-mono bg-slate-100 px-3 py-2 rounded border border-slate-200 select-all">{mfaSetup.secret}</p>
                    <div className="flex gap-2 items-center">
                      <input
                        placeholder="Código de 6 dígitos"
                        maxLength={6}
                        value={mfaCode}
                        onChange={(e) => setMfaCode(e.target.value.replace(/\D/g, ''))}
                        className="rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono min-h-[40px]"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          try {
                            const res = await apiRequest<{ recoveryCodes: string[] }>('/api/mfa/enable', { method: 'POST', body: JSON.stringify({ code: mfaCode }) });
                            setRecoveryCodes(res.recoveryCodes);
                            setMfaSetup(null);
                            setMfaCode('');
                            onCompanyUpdated();
                            setMessage({ tone: 'success', text: 'MFA activado. Guarde os códigos de recuperação em local seguro.' });
                          } catch (err) {
                            setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Código inválido.' });
                          }
                        }}
                        className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg min-h-[40px]"
                      >
                        Confirmar e activar
                      </button>
                    </div>
                  </div>
                )}

                {recoveryCodes && (
                  <div className="rounded-lg border border-amber-200 bg-amber-50 p-4 space-y-2 text-xs">
                    <p className="font-semibold text-amber-950">Códigos de recuperação (exibidos apenas uma vez)</p>
                    <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 font-mono text-amber-900">
                      {recoveryCodes.map((c) => <span key={c}>{c}</span>)}
                    </div>
                  </div>
                )}
              </section>

              <section className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                <div className="px-4 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">Sessões registadas</div>
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr><th className="px-4 py-2.5">Dispositivo</th><th className="px-4 py-2.5">IP (prefixo)</th><th className="px-4 py-2.5">Último acesso</th><th className="px-4 py-2.5">Estado</th><th className="px-4 py-2.5 text-right">Acção</th></tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {sessions.map((s) => (
                      <tr key={s.id}>
                        <td className="px-4 py-2.5 truncate max-w-[220px]">{s.user_agent || 'Navegador web'}</td>
                        <td className="px-4 py-2.5 font-mono">{s.ip_prefix ?? '—'}</td>
                        <td className="px-4 py-2.5 font-mono">{formatDateMz(s.last_seen_at)}</td>
                        <td className="px-4 py-2.5">{s.revoked_at ? 'Encerrada' : 'Activa'}</td>
                        <td className="px-4 py-2.5 text-right">
                          {!s.revoked_at && (
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  await apiRequest(`/api/sessions/${s.id}/revoke`, { method: 'POST' });
                                  setMessage({ tone: 'success', text: 'Sessão encerrada.' });
                                  void loadTab('seguranca');
                                } catch (err) {
                                  setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao encerrar sessão.' });
                                }
                              }}
                              className="text-red-700 font-medium hover:underline"
                            >
                              Encerrar
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </section>
            </div>
          )}
        </>
      )}

      <CalculationModal explanation={calcExplanation} onClose={() => setCalcExplanation(null)} />
    </div>
  );
}
