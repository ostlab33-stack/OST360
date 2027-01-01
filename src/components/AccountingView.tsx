import { useCallback, useEffect, useRef, useState, type FormEvent } from 'react';
import { BookOpen, Building2, FileSpreadsheet, Layers, Link2, Lock, Pencil, Printer, RotateCcw, Save, Upload, X } from 'lucide-react';
import { ACCOUNTING_MAPPING_DEFINITIONS } from '../../shared/accountingMappings.ts';
import {
  ACCOUNT_CLASSES,
  ACCOUNT_CLASS_LABELS,
  type AccountClass,
} from '../../shared/financeSchemas.ts';
import type { SessionContext } from '../../shared/types.ts';
import { formatDateMz, formatMzn } from '../../shared/mozambiqueTaxEngine.ts';
import { apiRequest } from '../lib/api.ts';
import { EmptyState, LoadingRows, SectionHeader, StateBanner } from './ui.tsx';

export type AccountingTab = 'plano' | 'lancamentos' | 'razao' | 'demonstracoes' | 'activos' | 'mapeamento' | 'fecho';

interface AccountingOverview {
  chartOfAccounts: Array<{
    id: string;
    code: string;
    name: string;
    account_class: AccountClass;
    parent_code?: string | null;
    is_postable: boolean;
    is_active?: boolean;
    standard: string;
  }>;
  entries: Array<{
    id: string;
    entry_number: number;
    journal_code: string;
    entry_date: string;
    description: string;
    status: 'posted' | 'reversed';
    total_debit: string;
    total_credit: string;
  }>;
  closures: Array<{ id: string; period_month: string; is_annual_close: boolean; closed_at: string }>;
  assets: Array<{
    id: string;
    code: string;
    name: string;
    category: string;
    acquisition_cost: string;
    residual_value?: string;
    accumulated_depreciation: string;
    useful_life_months: number;
    status: 'active' | 'sold' | 'disposed';
    disposal_date?: string | null;
    sale_proceeds?: string | null;
    disposal_gain_loss: string | null;
    notes?: string | null;
  }>;
  trialBalance: Array<{
    id: string;
    code: string;
    name: string;
    accountClass: AccountClass;
    totalDebit: number;
    totalCredit: number;
  }>;
  mappings?: Array<{
    mapping_key: string;
    account_id: string;
    account_code: string;
    account_name: string;
  }>;
  costCenters?: Array<{ id: string; code: string; name: string }>;
  statements: {
    assets: number;
    liabilities: number;
    equity: number;
    revenues: number;
    expenses: number;
    netIncome: number;
    balanceSheetCheck: number;
  };
}

interface LedgerResponse {
  account: { id: string; code: string; name: string; account_class: AccountClass };
  fromDate: string;
  toDate: string;
  openingBalance: number;
  totalDebit: number;
  totalCredit: number;
  closingBalance: number;
  lines: Array<{
    id: string;
    entry_number: number;
    journal_code: string;
    entry_date: string;
    reference: string | null;
    description: string;
    debit: number;
    credit: number;
    runningBalance: number;
    cost_center_name: string | null;
  }>;
}

interface CostCenterReportRow {
  id: string;
  code: string;
  name: string;
  revenues: number;
  expenses: number;
  result: number;
}

export function AccountingView({
  session,
  activeTab,
  onTabChange,
}: {
  session: SessionContext;
  activeTab: AccountingTab;
  onTabChange: (tab: AccountingTab) => void;
}) {
  const perms = session.permissions?.contabilidade;
  const standard = session.company?.accounting_standard === 'pgc_nirf' ? 'pgc_nirf' : 'pgc_pe';

  const [data, setData] = useState<AccountingOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error' | 'warning' | 'info'; text: string } | null>(null);

  const [accForm, setAccForm] = useState({ code: '', name: '', account_class: 'ativo' as AccountClass, is_postable: true });
  const [editingAccount, setEditingAccount] = useState<AccountingOverview['chartOfAccounts'][number] | null>(null);
  const [editAccForm, setEditAccForm] = useState({ name: '', account_class: 'ativo' as AccountClass, parent_code: '', is_postable: true, is_active: true });
  const [entryForm, setEntryForm] = useState({
    journal_code: 'DIARIO_GERAL',
    entry_date: new Date().toISOString().slice(0, 10),
    description: '',
    debit_account_id: '',
    credit_account_id: '',
    amount: '',
    cost_center_id: '',
  });
  const [assetForm, setAssetForm] = useState({
    code: '', name: '', category: 'Equipamento informático', acquisition_date: new Date().toISOString().slice(0, 10),
    acquisition_cost: '', residual_value: '0', useful_life_months: '48',
  });
  const [editingAsset, setEditingAsset] = useState<AccountingOverview['assets'][number] | null>(null);
  const [editAssetForm, setEditAssetForm] = useState({ name: '', category: '', residual_value: '0', useful_life_months: '48', notes: '' });
  const [disposingAsset, setDisposingAsset] = useState<AccountingOverview['assets'][number] | null>(null);
  const [disposeForm, setDisposeForm] = useState({
    disposal_date: new Date().toISOString().slice(0, 10),
    disposal_type: 'venda' as 'venda' | 'abate',
    sale_proceeds: '0',
    notes: '',
  });
  const [closeMonth, setCloseMonth] = useState(new Date().toISOString().slice(0, 7));
  const [vatMonth, setVatMonth] = useState(new Date().toISOString().slice(0, 7));
  const [closeYear, setCloseYear] = useState(String(new Date().getFullYear()));
  const [mappingDraft, setMappingDraft] = useState<Record<string, string>>({});
  const [savingMappings, setSavingMappings] = useState(false);

  const [ledgerFilters, setLedgerFilters] = useState({
    accountId: '',
    from: `${new Date().getFullYear()}-01-01`,
    to: new Date().toISOString().slice(0, 10),
    costCenterId: '',
  });
  const [ledgerData, setLedgerData] = useState<LedgerResponse | null>(null);
  const [ccReport, setCcReport] = useState<CostCenterReportRow[]>([]);
  const ledgerAutoLoadedRef = useRef(false);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const ov = await apiRequest<AccountingOverview>('/api/accounting/overview');
      setData(ov);
      const nextMap: Record<string, string> = {};
      for (const m of ov.mappings ?? []) {
        nextMap[m.mapping_key] = m.account_id;
      }
      setMappingDraft(nextMap);
      const postable = ov.chartOfAccounts.filter((a) => a.is_postable);
      if (postable.length >= 2) {
        setEntryForm((p) => ({
          ...p,
          debit_account_id: p.debit_account_id || postable[0].id,
          credit_account_id: p.credit_account_id || postable[1].id,
        }));
      }
      if (postable.length > 0) {
        setLedgerFilters((p) => (p.accountId ? p : { ...p, accountId: postable[0].id }));
      }
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao carregar contabilidade.' });
    } finally {
      setLoading(false);
    }
  }, []);

  const loadCostCenterReport = useCallback(async () => {
    try {
      const rows = await apiRequest<CostCenterReportRow[]>('/api/accounting/cost-center-report');
      setCcReport(rows);
    } catch {
      setCcReport([]);
    }
  }, []);

  const loadLedger = useCallback(async (override?: typeof ledgerFilters) => {
    const f = override ?? ledgerFilters;
    if (!f.accountId) return;
    setMessage(null);
    try {
      const qs = new URLSearchParams({
        accountId: f.accountId,
        from: f.from,
        to: f.to,
      });
      if (f.costCenterId) qs.set('costCenterId', f.costCenterId);
      const res = await apiRequest<LedgerResponse>(`/api/accounting/ledger?${qs.toString()}`);
      setLedgerData(res);
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao carregar extracto da conta.' });
    }
  }, [ledgerFilters]);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (activeTab === 'demonstracoes') {
      void loadCostCenterReport();
    } else if (activeTab === 'razao' && ledgerFilters.accountId && !ledgerData && !ledgerAutoLoadedRef.current) {
      ledgerAutoLoadedRef.current = true;
      void loadLedger(ledgerFilters);
    }
  }, [activeTab, loadCostCenterReport, loadLedger, ledgerFilters, ledgerData]);

  async function handleCreateAccount(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      await apiRequest('/api/accounting/accounts', {
        method: 'POST',
        body: JSON.stringify({ ...accForm, standard }),
      });
      setAccForm({ code: '', name: '', account_class: 'ativo', is_postable: true });
      setMessage({ tone: 'success', text: 'Conta adicionada ao plano.' });
      await loadOverview();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao criar conta.' });
    }
  }

  async function handleImportPgc(file: File | null) {
    if (!file) return;
    setMessage(null);
    const fd = new FormData();
    fd.append('standard', standard);
    fd.append('file', file);
    try {
      const r = await apiRequest<{ importedCount: number }>('/api/accounting/accounts/import', { method: 'POST', body: fd });
      setMessage({ tone: 'success', text: `${r.importedCount} contas importadas do ficheiro oficial.` });
      await loadOverview();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao importar plano de contas.' });
    }
  }

  async function handleUpdateAccount(e: FormEvent) {
    e.preventDefault();
    if (!editingAccount) return;
    setMessage(null);
    try {
      await apiRequest(`/api/accounting/accounts/${editingAccount.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editAccForm.name,
          account_class: editAccForm.account_class,
          parent_code: editAccForm.parent_code.trim() || null,
          is_postable: editAccForm.is_postable,
          is_active: editAccForm.is_active,
        }),
      });
      setEditingAccount(null);
      setMessage({ tone: 'success', text: 'Conta actualizada com sucesso.' });
      await loadOverview();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao actualizar conta.' });
    }
  }

  async function handleToggleAccountActive(acc: AccountingOverview['chartOfAccounts'][number]) {
    setMessage(null);
    const nextActive = acc.is_active === false;
    try {
      await apiRequest(`/api/accounting/accounts/${acc.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: nextActive }),
      });
      setMessage({ tone: 'success', text: nextActive ? 'Conta reactivada.' : 'Conta desactivada.' });
      await loadOverview();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao alterar estado da conta.' });
    }
  }

  async function handlePostEntry(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const amt = Number(entryForm.amount);
    try {
      await apiRequest('/api/accounting/entries', {
        method: 'POST',
        body: JSON.stringify({
          journal_code: entryForm.journal_code,
          entry_date: entryForm.entry_date,
          description: entryForm.description,
          lines: [
            { account_id: entryForm.debit_account_id, debit: amt, credit: 0, cost_center_id: entryForm.cost_center_id || null },
            { account_id: entryForm.credit_account_id, debit: 0, credit: amt, cost_center_id: entryForm.cost_center_id || null },
          ],
        }),
      });
      setEntryForm({ ...entryForm, description: '', amount: '' });
      setMessage({ tone: 'success', text: 'Lançamento equilibrado registado.' });
      await loadOverview();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao gravar lançamento.' });
    }
  }

  async function handleReverseEntry(id: string) {
    setMessage(null);
    try {
      await apiRequest(`/api/accounting/entries/${id}/reverse`, { method: 'POST' });
      setMessage({ tone: 'success', text: 'Estorno contabilístico criado com sucesso.' });
      await loadOverview();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao estornar lançamento.' });
    }
  }

  async function handleCreateAsset(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      await apiRequest('/api/accounting/assets', {
        method: 'POST',
        body: JSON.stringify({
          ...assetForm,
          acquisition_cost: Number(assetForm.acquisition_cost),
          residual_value: Number(assetForm.residual_value) || 0,
          useful_life_months: Number(assetForm.useful_life_months),
        }),
      });
      setAssetForm({ ...assetForm, code: '', name: '', acquisition_cost: '' });
      setMessage({ tone: 'success', text: 'Activo fixo registado.' });
      await loadOverview();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao registar activo.' });
    }
  }

  async function handleDepreciateAsset(id: string) {
    setMessage(null);
    try {
      const r = await apiRequest<{ monthlyAmount: number }>(`/api/accounting/assets/${id}/depreciate`, { method: 'POST' });
      setMessage({ tone: 'success', text: `Amortização mensal registada: ${formatMzn(r.monthlyAmount)}.` });
      await loadOverview();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao amortizar activo.' });
    }
  }

  async function handleUpdateAsset(e: FormEvent) {
    e.preventDefault();
    if (!editingAsset) return;
    setMessage(null);
    try {
      await apiRequest(`/api/accounting/assets/${editingAsset.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          name: editAssetForm.name,
          category: editAssetForm.category,
          residual_value: Number(editAssetForm.residual_value) || 0,
          useful_life_months: Number(editAssetForm.useful_life_months),
          notes: editAssetForm.notes.trim() || null,
        }),
      });
      setEditingAsset(null);
      setMessage({ tone: 'success', text: 'Activo fixo actualizado.' });
      await loadOverview();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao actualizar activo.' });
    }
  }

  async function handleDisposeAsset(e: FormEvent) {
    e.preventDefault();
    if (!disposingAsset) return;
    setMessage(null);
    try {
      const r = await apiRequest<{ gainOrLoss: number }>(`/api/accounting/assets/${disposingAsset.id}/dispose`, {
        method: 'POST',
        body: JSON.stringify({
          disposal_date: disposeForm.disposal_date,
          disposal_type: disposeForm.disposal_type,
          sale_proceeds: disposeForm.disposal_type === 'venda' ? Number(disposeForm.sale_proceeds) || 0 : 0,
          notes: disposeForm.notes.trim() || null,
        }),
      });
      setDisposingAsset(null);
      const glLabel = r.gainOrLoss >= 0 ? `Mais-valia: ${formatMzn(r.gainOrLoss)}` : `Menos-valia: ${formatMzn(Math.abs(r.gainOrLoss))}`;
      setMessage({
        tone: 'success',
        text: `${disposeForm.disposal_type === 'venda' ? 'Venda' : 'Abate'} registado com sucesso. ${glLabel}.`,
      });
      await loadOverview();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao baixar/vender activo.' });
    }
  }

  async function handleDepreciateAll() {
    setMessage(null);
    try {
      const r = await apiRequest<{ count: number; totalAmount: number }>('/api/accounting/assets/depreciate-all', { method: 'POST' });
      setMessage({
        tone: r.count > 0 ? 'success' : 'info',
        text:
          r.count > 0
            ? `${r.count} activo(s) amortizado(s) neste lote — total ${formatMzn(r.totalAmount)}.`
            : 'Nenhum activo activo pendente de amortização.',
      });
      await loadOverview();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao processar amortizações em lote.' });
    }
  }

  async function handleSaveMappings() {
    setMessage(null);
    setSavingMappings(true);
    try {
      await apiRequest('/api/accounting/mappings', {
        method: 'PUT',
        body: JSON.stringify({
          mappings: ACCOUNTING_MAPPING_DEFINITIONS.map((def) => ({
            mapping_key: def.key,
            account_id: mappingDraft[def.key] || null,
          })),
        }),
      });
      setMessage({ tone: 'success', text: 'Mapeamento contabilístico ERP guardado com sucesso.' });
      await loadOverview();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao guardar mapeamento.' });
    } finally {
      setSavingMappings(false);
    }
  }

  async function handleClosePeriod(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      await apiRequest('/api/accounting/periods/close', {
        method: 'POST',
        body: JSON.stringify({ period_month: closeMonth, is_annual_close: closeMonth.endsWith('-12') }),
      });
      setMessage({ tone: 'success', text: `Período ${closeMonth} fechado e bloqueado.` });
      await loadOverview();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao fechar período.' });
    }
  }

  async function handleVatSettlement(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      const r = await apiRequest<{ ivaLiquidado: number; ivaDedutivel: number; saldoNet: number }>('/api/accounting/vat-settlement', {
        method: 'POST',
        body: JSON.stringify({ period_month: vatMonth }),
      });
      setMessage({
        tone: 'success',
        text: `Apuramento IVA ${vatMonth} lançado — Liquidado: ${formatMzn(r.ivaLiquidado)} | Dedutível: ${formatMzn(r.ivaDedutivel)} | Saldo: ${formatMzn(r.saldoNet)}.`,
      });
      await loadOverview();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao apurar IVA.' });
    }
  }

  async function handleCloseYear(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      const fy = Number(closeYear);
      const r = await apiRequest<{ fiscalYear: number; netResult: number }>('/api/accounting/periods/close-year', {
        method: 'POST',
        body: JSON.stringify({ fiscal_year: fy }),
      });
      setMessage({
        tone: 'success',
        text: `Ano fiscal ${r.fiscalYear} encerrado. Resultado líquido transferido: ${formatMzn(r.netResult)}.`,
      });
      await loadOverview();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao encerrar ano fiscal.' });
    }
  }

  const tabs: Array<{ key: AccountingTab; label: string; icon: typeof BookOpen }> = [
    { key: 'plano', label: 'Plano de contas', icon: BookOpen },
    { key: 'lancamentos', label: 'Diários', icon: FileSpreadsheet },
    { key: 'razao', label: 'Razão / Extracto', icon: Layers },
    { key: 'demonstracoes', label: 'Balancete e demonstrações', icon: Building2 },
    { key: 'activos', label: 'Activos fixos', icon: Building2 },
    { key: 'mapeamento', label: 'Ligação ERP', icon: Link2 },
    { key: 'fecho', label: 'Fecho e apuramentos', icon: Lock },
  ];

  return (
    <div className="space-y-6">
      <SectionHeader
        title={`Contabilidade (${standard.toUpperCase()})`}
        subtitle="Partidas dobradas (débito = crédito), plano de contas oficial importado, estornos, activos fixos e fecho imutável."
      />

      <div className="flex flex-wrap gap-1 border-b border-slate-200">
        {tabs.map((tab) => {
          const Icon = tab.icon;
          const active = activeTab === tab.key;
          return (
            <button
              key={tab.key}
              type="button"
              onClick={() => onTabChange(tab.key)}
              className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 min-h-[44px] ${
                active ? 'border-brand-700 text-brand-800' : 'border-transparent text-slate-600 hover:text-slate-900'
              }`}
            >
              <Icon className="w-4 h-4" />
              {tab.label}
            </button>
          );
        })}
      </div>

      {message && <StateBanner tone={message.tone} message={message.text} onDismiss={() => setMessage(null)} />}

      {loading && !data ? (
        <LoadingRows rows={4} />
      ) : data ? (
        <>
          {activeTab === 'plano' && (
            <div className="space-y-6">
              <StateBanner
                tone="warning"
                message={`Por confirmar / ficheiro oficial em falta: o sistema não inventa códigos de contas ${standard.toUpperCase()}. Importe o ficheiro oficial (Excel/CSV: Código; Designação; Classe; Movimento) ou adicione manualmente.`}
              />

              {perms?.can_create && (
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <h3 className="text-sm font-semibold text-slate-900">Adicionar conta ou importar ficheiro oficial</h3>
                    <label className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-brand-700 border border-brand-200 rounded-lg cursor-pointer hover:bg-brand-50 min-h-[38px]">
                      <Upload className="w-3.5 h-3.5" /> Importar PGC (.xlsx / .csv)
                      <input type="file" accept=".xlsx,.csv" className="hidden" onChange={(e) => void handleImportPgc(e.target.files?.[0] ?? null)} />
                    </label>
                  </div>
                  <form onSubmit={(e) => void handleCreateAccount(e)} className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
                    <input type="text" required value={accForm.code} onChange={(e) => setAccForm({ ...accForm, code: e.target.value })} placeholder="Código oficial" className="px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                    <input type="text" required value={accForm.name} onChange={(e) => setAccForm({ ...accForm, name: e.target.value })} placeholder="Designação" className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                    <select value={accForm.account_class} onChange={(e) => setAccForm({ ...accForm, account_class: e.target.value as AccountClass })} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                      {ACCOUNT_CLASSES.map((c) => <option key={c} value={c}>{ACCOUNT_CLASS_LABELS[c]}</option>)}
                    </select>
                    <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg min-h-[40px]">Adicionar conta</button>
                  </form>
                </div>
              )}

              {data.chartOfAccounts.length === 0 ? (
                <EmptyState
                  title="Plano de contas oficial ainda não carregado"
                  description="Importe o seu ficheiro PGC-NIRF ou PGC-PE oficial para iniciar os lançamentos contabilísticos."
                />
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                      <tr>
                        <th className="text-left px-4 py-3 font-semibold">Código</th>
                        <th className="text-left px-4 py-3 font-semibold">Designação</th>
                        <th className="text-left px-4 py-3 font-semibold">Classe</th>
                        <th className="text-left px-4 py-3 font-semibold">Tipo</th>
                        <th className="text-left px-4 py-3 font-semibold">Estado</th>
                        {perms?.can_edit && <th className="text-right px-4 py-3 font-semibold">Acções</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.chartOfAccounts.map((a) => (
                        <tr key={a.id} className={a.is_active === false ? 'opacity-60' : ''}>
                          <td className="px-4 py-2.5 font-mono text-xs">{a.code}</td>
                          <td className="px-4 py-2.5 font-medium text-slate-900">{a.name}</td>
                          <td className="px-4 py-2.5 text-xs text-slate-600">{ACCOUNT_CLASS_LABELS[a.account_class]}</td>
                          <td className="px-4 py-2.5 text-xs text-slate-600">{a.is_postable ? 'Movimento' : 'Agregadora'}</td>
                          <td className="px-4 py-2.5 text-xs">{a.is_active === false ? <span className="text-slate-500">Inactiva</span> : <span className="text-emerald-700 font-medium">Activa</span>}</td>
                          {perms?.can_edit && (
                            <td className="px-4 py-2.5 text-right text-xs space-x-3 whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingAccount(a);
                                  setEditAccForm({
                                    name: a.name,
                                    account_class: a.account_class,
                                    parent_code: a.parent_code ?? '',
                                    is_postable: a.is_postable,
                                    is_active: a.is_active !== false,
                                  });
                                }}
                                className="inline-flex items-center gap-1 font-medium text-brand-700 hover:underline"
                              >
                                <Pencil className="w-3 h-3" /> Editar
                              </button>
                              <button
                                type="button"
                                onClick={() => void handleToggleAccountActive(a)}
                                className="font-medium text-slate-600 hover:underline"
                              >
                                {a.is_active === false ? 'Activar' : 'Desactivar'}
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

          {activeTab === 'lancamentos' && (
            <div className="space-y-6">
              {perms?.can_create && data.chartOfAccounts.length >= 2 && (
                <form onSubmit={(e) => void handlePostEntry(e)} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
                  <select value={entryForm.journal_code} onChange={(e) => setEntryForm({ ...entryForm, journal_code: e.target.value })} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                    <option value="DIARIO_GERAL">Diário Geral</option>
                    <option value="VENDAS">Vendas</option>
                    <option value="COMPRAS">Compras</option>
                    <option value="CAIXA">Caixa</option>
                    <option value="BANCO">Banco</option>
                    <option value="SALARIOS">Salários</option>
                    <option value="AMORTIZACOES">Amortizações</option>
                  </select>
                  <input type="date" value={entryForm.entry_date} onChange={(e) => setEntryForm({ ...entryForm, entry_date: e.target.value })} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                  <select value={entryForm.debit_account_id} onChange={(e) => setEntryForm({ ...entryForm, debit_account_id: e.target.value })} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                    {data.chartOfAccounts.filter((a) => a.is_postable && a.is_active !== false).map((a) => <option key={a.id} value={a.id}>D: {a.code} · {a.name}</option>)}
                  </select>
                  <select value={entryForm.credit_account_id} onChange={(e) => setEntryForm({ ...entryForm, credit_account_id: e.target.value })} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                    {data.chartOfAccounts.filter((a) => a.is_postable && a.is_active !== false).map((a) => <option key={a.id} value={a.id}>C: {a.code} · {a.name}</option>)}
                  </select>
                  <input type="number" step="0.01" min="0.01" required value={entryForm.amount} onChange={(e) => setEntryForm({ ...entryForm, amount: e.target.value })} placeholder="Valor (MZN)" className="px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                  <input type="text" required value={entryForm.description} onChange={(e) => setEntryForm({ ...entryForm, description: e.target.value })} placeholder="Histórico / descrição do lançamento" className="sm:col-span-2 lg:col-span-2 px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                  <select value={entryForm.cost_center_id} onChange={(e) => setEntryForm({ ...entryForm, cost_center_id: e.target.value })} className="sm:col-span-2 lg:col-span-2 px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                    <option value="">Centro de custo (opcional)</option>
                    {(data.costCenters ?? []).map((cc) => (
                      <option key={cc.id} value={cc.id}>{cc.code} · {cc.name}</option>
                    ))}
                  </select>
                  <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg min-h-[40px]">Lançar</button>
                </form>
              )}

              {data.entries.length === 0 ? (
                <EmptyState title="Sem lançamentos registados" description="Importe pelo menos duas contas no separador Plano de contas para efectuar lançamentos equilibrados." />
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                      <tr>
                        <th className="text-left px-4 py-3 font-semibold"># / Data</th>
                        <th className="text-left px-4 py-3 font-semibold">Descrição</th>
                        <th className="text-right px-4 py-3 font-semibold">Débito = Crédito</th>
                        <th className="text-left px-4 py-3 font-semibold">Estado</th>
                        <th className="text-right px-4 py-3 font-semibold">Acção</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.entries.map((en) => (
                        <tr key={en.id}>
                          <td className="px-4 py-3 text-xs font-mono">#{en.entry_number} · {formatDateMz(String(en.entry_date).slice(0, 10))}</td>
                          <td className="px-4 py-3 text-slate-900">{en.description}</td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums">{formatMzn(Number(en.total_debit))}</td>
                          <td className="px-4 py-3 text-xs">{en.status === 'reversed' ? 'Estornado' : 'Lançado'}</td>
                          <td className="px-4 py-3 text-right text-xs">
                            {en.status === 'posted' && perms?.can_approve && (
                              <button type="button" onClick={() => void handleReverseEntry(en.id)} className="inline-flex items-center gap-1 font-medium text-amber-800 hover:underline">
                                <RotateCcw className="w-3.5 h-3.5" /> Estornar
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

          {activeTab === 'razao' && (
            <div className="space-y-6">
              <form
                onSubmit={(e) => {
                  e.preventDefault();
                  void loadLedger();
                }}
                className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end print:hidden"
              >
                <div className="lg:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1">Conta PGC</label>
                  <select
                    value={ledgerFilters.accountId}
                    onChange={(e) => setLedgerFilters({ ...ledgerFilters, accountId: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]"
                  >
                    <option value="">Seleccione uma conta...</option>
                    {data.chartOfAccounts.filter((a) => a.is_postable).map((a) => (
                      <option key={a.id} value={a.id}>{a.code} · {a.name}</option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">De</label>
                  <input type="date" value={ledgerFilters.from} onChange={(e) => setLedgerFilters({ ...ledgerFilters, from: e.target.value })} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Até</label>
                  <input type="date" value={ledgerFilters.to} onChange={(e) => setLedgerFilters({ ...ledgerFilters, to: e.target.value })} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Centro de custo</label>
                  <select
                    value={ledgerFilters.costCenterId}
                    onChange={(e) => setLedgerFilters({ ...ledgerFilters, costCenterId: e.target.value })}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]"
                  >
                    <option value="">Todos</option>
                    {(data.costCenters ?? []).map((cc) => (
                      <option key={cc.id} value={cc.id}>{cc.code} · {cc.name}</option>
                    ))}
                  </select>
                </div>
                <div className="flex gap-2">
                  <button type="submit" className="flex-1 px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg min-h-[40px]">Consultar</button>
                  {ledgerData && (
                    <button type="button" onClick={() => window.print()} className="px-3 py-2 text-xs font-semibold text-slate-700 border border-slate-300 rounded-lg min-h-[40px]" title="Imprimir extracto">
                      <Printer className="w-4 h-4" />
                    </button>
                  )}
                </div>
              </form>

              {!ledgerData ? (
                <EmptyState title="Seleccione uma conta para ver o Razão" description="Visualize o saldo inicial, todos os movimentos em ordem cronológica e o saldo corrente acumulado." />
              ) : (
                <div className="space-y-4">
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    <div className="bg-white border border-slate-200 rounded-xl p-4">
                      <p className="text-xs text-slate-500">Saldo inicial</p>
                      <p className="mt-1 font-mono tabular-nums text-lg font-semibold">{formatMzn(ledgerData.openingBalance)}</p>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-xl p-4">
                      <p className="text-xs text-slate-500">Total débitos</p>
                      <p className="mt-1 font-mono tabular-nums text-lg font-semibold">{formatMzn(ledgerData.totalDebit)}</p>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-xl p-4">
                      <p className="text-xs text-slate-500">Total créditos</p>
                      <p className="mt-1 font-mono tabular-nums text-lg font-semibold">{formatMzn(ledgerData.totalCredit)}</p>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-xl p-4">
                      <p className="text-xs text-slate-500">Saldo final</p>
                      <p className="mt-1 font-mono tabular-nums text-lg font-bold text-brand-800">{formatMzn(ledgerData.closingBalance)}</p>
                    </div>
                  </div>
                  <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                    <div className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex items-center justify-between text-xs">
                      <span className="font-semibold text-slate-900">
                        {ledgerData.account.code} · {ledgerData.account.name}
                      </span>
                      <span className="text-slate-600">{formatDateMz(ledgerData.fromDate)} a {formatDateMz(ledgerData.toDate)}</span>
                    </div>
                    <table className="w-full text-sm">
                      <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                        <tr>
                          <th className="text-left px-4 py-2.5 font-semibold">Data / Diário</th>
                          <th className="text-left px-4 py-2.5 font-semibold">Ref.</th>
                          <th className="text-left px-4 py-2.5 font-semibold">Descrição</th>
                          <th className="text-left px-4 py-2.5 font-semibold">C. Custo</th>
                          <th className="text-right px-4 py-2.5 font-semibold">Débito</th>
                          <th className="text-right px-4 py-2.5 font-semibold">Crédito</th>
                          <th className="text-right px-4 py-2.5 font-semibold">Saldo</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {ledgerData.lines.length === 0 ? (
                          <tr><td colSpan={7} className="px-4 py-6 text-center text-xs text-slate-500">Sem movimentos neste período.</td></tr>
                        ) : ledgerData.lines.map((l) => (
                          <tr key={l.id}>
                            <td className="px-4 py-2.5 text-xs font-mono">{formatDateMz(String(l.entry_date).slice(0, 10))} · {l.journal_code} #{l.entry_number}</td>
                            <td className="px-4 py-2.5 text-xs font-mono text-slate-600">{l.reference ?? '—'}</td>
                            <td className="px-4 py-2.5 text-slate-900">{l.description}</td>
                            <td className="px-4 py-2.5 text-xs text-slate-500">{l.cost_center_name ?? '—'}</td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums">{l.debit > 0 ? formatMzn(l.debit) : '—'}</td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums">{l.credit > 0 ? formatMzn(l.credit) : '—'}</td>
                            <td className="px-4 py-2.5 text-right font-mono tabular-nums font-semibold">{formatMzn(l.runningBalance)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </div>
              )}
            </div>
          )}

          {activeTab === 'demonstracoes' && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <p className="text-xs text-slate-500">Activo</p>
                  <p className="mt-1 font-mono tabular-nums text-lg font-semibold">{formatMzn(data.statements.assets)}</p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <p className="text-xs text-slate-500">Passivo + Capital próprio</p>
                  <p className="mt-1 font-mono tabular-nums text-lg font-semibold">{formatMzn(data.statements.liabilities + data.statements.equity)}</p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <p className="text-xs text-slate-500">Resultado líquido (DR)</p>
                  <p className="mt-1 font-mono tabular-nums text-lg font-bold text-brand-800">{formatMzn(data.statements.netIncome)}</p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <p className="text-xs text-slate-500">Verificação balanço</p>
                  <p className={`mt-1 font-mono tabular-nums text-lg font-semibold ${data.statements.balanceSheetCheck === 0 ? 'text-emerald-700' : 'text-red-700'}`}>
                    {data.statements.balanceSheetCheck === 0 ? 'Equilibrado' : formatMzn(data.statements.balanceSheetCheck)}
                  </p>
                </div>
              </div>

              {data.trialBalance.length === 0 ? (
                <EmptyState title="Balancete sem movimentos" description="Os saldos aparecem automaticamente após registar lançamentos." />
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                      <tr>
                        <th className="text-left px-4 py-3 font-semibold">Conta</th>
                        <th className="text-left px-4 py-3 font-semibold">Classe</th>
                        <th className="text-right px-4 py-3 font-semibold">Débito</th>
                        <th className="text-right px-4 py-3 font-semibold">Crédito</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.trialBalance.map((t) => (
                        <tr key={t.id}>
                          <td className="px-4 py-2.5"><span className="font-mono text-xs mr-2">{t.code}</span>{t.name}</td>
                          <td className="px-4 py-2.5 text-xs text-slate-600">{ACCOUNT_CLASS_LABELS[t.accountClass]}</td>
                          <td className="px-4 py-2.5 text-right font-mono">{formatMzn(t.totalDebit)}</td>
                          <td className="px-4 py-2.5 text-right font-mono">{formatMzn(t.totalCredit)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}

              {ccReport.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <div className="px-4 py-3 bg-slate-50 border-b border-slate-200">
                    <h3 className="text-sm font-semibold text-slate-900">Resultados por centro de custo (Analítica)</h3>
                  </div>
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                      <tr>
                        <th className="text-left px-4 py-2.5 font-semibold">Código</th>
                        <th className="text-left px-4 py-2.5 font-semibold">Centro de custo</th>
                        <th className="text-right px-4 py-2.5 font-semibold">Rendimentos</th>
                        <th className="text-right px-4 py-2.5 font-semibold">Gastos</th>
                        <th className="text-right px-4 py-2.5 font-semibold">Resultado</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {ccReport.map((cc) => (
                        <tr key={cc.id}>
                          <td className="px-4 py-2.5 font-mono text-xs">{cc.code}</td>
                          <td className="px-4 py-2.5 font-medium text-slate-900">{cc.name}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums text-emerald-700">{formatMzn(cc.revenues)}</td>
                          <td className="px-4 py-2.5 text-right font-mono tabular-nums text-amber-700">{formatMzn(cc.expenses)}</td>
                          <td className={`px-4 py-2.5 text-right font-mono tabular-nums font-semibold ${cc.result >= 0 ? 'text-brand-800' : 'text-red-700'}`}>{formatMzn(cc.result)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {activeTab === 'activos' && (
            <div className="space-y-6">
              {perms?.can_create && (
                <form onSubmit={(e) => void handleCreateAsset(e)} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
                  <input type="text" required value={assetForm.code} onChange={(e) => setAssetForm({ ...assetForm, code: e.target.value })} placeholder="AF01" className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                  <input type="text" required value={assetForm.name} onChange={(e) => setAssetForm({ ...assetForm, name: e.target.value })} placeholder="Designação do activo" className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                  <input type="number" step="0.01" min="0.01" required value={assetForm.acquisition_cost} onChange={(e) => setAssetForm({ ...assetForm, acquisition_cost: e.target.value })} placeholder="Custo aquisição" className="px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                  <input type="number" min="1" required value={assetForm.useful_life_months} onChange={(e) => setAssetForm({ ...assetForm, useful_life_months: e.target.value })} placeholder="Vida útil (meses)" className="px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                  <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg min-h-[40px]">Registar activo</button>
                </form>
              )}
              {data.assets.length > 0 && perms?.can_approve && (
                <div className="flex justify-end">
                  <button
                    type="button"
                    onClick={() => void handleDepreciateAll()}
                    className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 min-h-[40px]"
                  >
                    Processar amortizações do mês
                  </button>
                </div>
              )}
              {data.assets.length === 0 ? (
                <EmptyState title="Sem activos fixos" description="Registe viaturas, equipamentos ou edifícios para controlar amortizações e mais-valias." />
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                      <tr>
                        <th className="text-left px-4 py-3 font-semibold">Activo</th>
                        <th className="text-right px-4 py-3 font-semibold">Custo</th>
                        <th className="text-right px-4 py-3 font-semibold">Amort. acum.</th>
                        <th className="text-right px-4 py-3 font-semibold">Valor líquido</th>
                        <th className="text-left px-4 py-3 font-semibold">Estado</th>
                        <th className="text-right px-4 py-3 font-semibold">Acções</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.assets.map((a) => {
                        const nbv = Number(a.acquisition_cost) - Number(a.accumulated_depreciation);
                        return (
                          <tr key={a.id} className={a.status !== 'active' ? 'opacity-70' : ''}>
                            <td className="px-4 py-3">
                              <p className="font-medium text-slate-900">{a.name}</p>
                              <p className="text-xs text-slate-500">{a.code} · {a.category} · {a.useful_life_months} meses</p>
                            </td>
                            <td className="px-4 py-3 text-right font-mono">{formatMzn(Number(a.acquisition_cost))}</td>
                            <td className="px-4 py-3 text-right font-mono">{formatMzn(Number(a.accumulated_depreciation))}</td>
                            <td className="px-4 py-3 text-right font-mono font-semibold">{formatMzn(nbv)}</td>
                            <td className="px-4 py-3 text-xs">
                              {a.status === 'active' ? (
                                <span className="text-emerald-700 font-medium">Activo</span>
                              ) : (
                                <div>
                                  <span className="text-slate-600 font-medium">{a.status === 'sold' ? 'Vendido' : 'Abatido'}</span>
                                  {a.disposal_gain_loss !== null && (
                                    <p className={`text-[11px] font-mono ${Number(a.disposal_gain_loss) >= 0 ? 'text-emerald-700' : 'text-red-700'}`}>
                                      {Number(a.disposal_gain_loss) >= 0 ? '+' : ''}{formatMzn(Number(a.disposal_gain_loss))}
                                    </p>
                                  )}
                                </div>
                              )}
                            </td>
                            <td className="px-4 py-3 text-right text-xs space-x-3 whitespace-nowrap">
                              {a.status === 'active' && perms?.can_edit && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingAsset(a);
                                    setEditAssetForm({
                                      name: a.name,
                                      category: a.category,
                                      residual_value: String(a.residual_value ?? '0'),
                                      useful_life_months: String(a.useful_life_months),
                                      notes: a.notes ?? '',
                                    });
                                  }}
                                  className="inline-flex items-center gap-1 font-medium text-slate-700 hover:underline"
                                >
                                  <Pencil className="w-3 h-3" /> Editar
                                </button>
                              )}
                              {a.status === 'active' && perms?.can_approve && (
                                <>
                                  <button type="button" onClick={() => void handleDepreciateAsset(a.id)} className="font-semibold text-brand-700 hover:underline">Amortizar 1 mês</button>
                                  <button
                                    type="button"
                                    onClick={() => {
                                      setDisposingAsset(a);
                                      setDisposeForm({
                                        disposal_date: new Date().toISOString().slice(0, 10),
                                        disposal_type: 'venda',
                                        sale_proceeds: Math.max(0, nbv).toFixed(2),
                                        notes: '',
                                      });
                                    }}
                                    className="font-semibold text-amber-800 hover:underline"
                                  >
                                    Baixa / Venda
                                  </button>
                                </>
                              )}
                            </td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {activeTab === 'mapeamento' && (
            <div className="space-y-6">
              <StateBanner
                tone="info"
                message="Configure a ligação automática entre os módulos operacionais (Vendas, POS, Compras, Tesouraria, Salários e Activos Fixos) e as contas reais do seu plano PGC importado. O sistema não inventa códigos de contas."
              />

              {data.chartOfAccounts.filter((a) => a.is_postable).length === 0 ? (
                <EmptyState
                  title="Importe primeiro o plano de contas"
                  description="Carregue o ficheiro PGC-NIRF ou PGC-PE no separador Plano de contas para poder associar as contas de integração automática."
                />
              ) : (
                <div className="space-y-5">
                  {Array.from(new Set(ACCOUNTING_MAPPING_DEFINITIONS.map((d) => d.group))).map((group) => (
                    <div key={group} className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                      <div className="px-5 py-3 bg-slate-50 border-b border-slate-200">
                        <h3 className="text-sm font-semibold text-slate-900">{group}</h3>
                      </div>
                      <div className="divide-y divide-slate-100">
                        {ACCOUNTING_MAPPING_DEFINITIONS.filter((d) => d.group === group).map((def) => (
                          <div key={def.key} className="px-5 py-3.5 grid grid-cols-1 md:grid-cols-12 gap-3 items-center">
                            <div className="md:col-span-6">
                              <p className="text-sm font-medium text-slate-900">{def.label}</p>
                              <p className="text-xs text-slate-500">{def.description}</p>
                            </div>
                            <div className="md:col-span-6">
                              <select
                                disabled={!perms?.can_approve}
                                value={mappingDraft[def.key] ?? ''}
                                onChange={(e) => setMappingDraft((prev) => ({ ...prev, [def.key]: e.target.value }))}
                                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px] disabled:bg-slate-50"
                              >
                                <option value="">— Não associada —</option>
                                {data.chartOfAccounts
                                  .filter((a) => a.is_postable)
                                  .map((a) => (
                                    <option key={a.id} value={a.id}>
                                      {a.code} · {a.name} ({ACCOUNT_CLASS_LABELS[a.account_class]})
                                    </option>
                                  ))}
                              </select>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  ))}

                  {perms?.can_approve && (
                    <div className="flex justify-end">
                      <button
                        type="button"
                        disabled={savingMappings}
                        onClick={() => void handleSaveMappings()}
                        className="inline-flex items-center gap-1.5 px-5 py-2.5 text-sm font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 disabled:opacity-60 min-h-[42px]"
                      >
                        <Save className="w-4 h-4" />
                        {savingMappings ? 'A guardar...' : 'Guardar mapeamento'}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
          )}

          {activeTab === 'fecho' && (
            <div className="space-y-6">
              {perms?.can_approve && (
                <div className="grid grid-cols-1 lg:grid-cols-3 gap-4">
                  <form onSubmit={(e) => void handleVatSettlement(e)} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">Apuramento contabilístico de IVA</h3>
                      <p className="text-xs text-slate-500 mt-0.5">Salda as contas de IVA liquidado e dedutível para IVA apuramento.</p>
                    </div>
                    <input type="month" value={vatMonth} onChange={(e) => setVatMonth(e.target.value)} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                    <button type="submit" className="w-full px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg min-h-[40px]">Apurar IVA do mês</button>
                  </form>

                  <form onSubmit={(e) => void handleClosePeriod(e)} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">Fecho mensal de período</h3>
                      <p className="text-xs text-slate-500 mt-0.5">Bloqueia novos lançamentos contabilísticos no mês seleccionado.</p>
                    </div>
                    <input type="month" value={closeMonth} onChange={(e) => setCloseMonth(e.target.value)} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                    <button type="submit" className="w-full inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg min-h-[40px]">
                      <Lock className="w-3.5 h-3.5" /> Fechar e bloquear mês
                    </button>
                  </form>

                  <form onSubmit={(e) => void handleCloseYear(e)} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">Encerramento anual de resultados</h3>
                      <p className="text-xs text-slate-500 mt-0.5">Salda rendimentos e gastos para resultados transitados e fecha os 12 meses.</p>
                    </div>
                    <input type="number" min="2020" max="2100" value={closeYear} onChange={(e) => setCloseYear(e.target.value)} className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                    <button type="submit" className="w-full px-4 py-2 text-xs font-semibold text-white bg-amber-700 rounded-lg min-h-[40px]">Encerrar ano fiscal</button>
                  </form>
                </div>
              )}
              {data.closures.length === 0 ? (
                <EmptyState title="Sem períodos fechados" description="O fecho mensal/anual bloqueia novos lançamentos nesse período." />
              ) : (
                <ul className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100 text-sm">
                  {data.closures.map((c) => (
                    <li key={c.id} className="px-5 py-3 flex items-center justify-between">
                      <span className="font-mono font-semibold text-slate-900">{c.period_month} {c.is_annual_close ? '(Fecho anual)' : ''}</span>
                      <span className="text-xs text-emerald-700 font-semibold">Bloqueado em {formatDateMz(c.closed_at.slice(0, 10))}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          )}
        </>
      ) : null}

      {/* Modal Editar Conta PGC */}
      {editingAccount && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4 print:hidden">
          <form onSubmit={(e) => void handleUpdateAccount(e)} className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Editar conta {editingAccount.code}</h3>
              <button type="button" onClick={() => setEditingAccount(null)}><X className="w-4 h-4 text-slate-500" /></button>
            </div>
            <label className="block text-xs font-medium text-slate-700">
              Designação
              <input required value={editAccForm.name} onChange={(e) => setEditAccForm({ ...editAccForm, name: e.target.value })} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-xs font-medium text-slate-700">
                Classe
                <select value={editAccForm.account_class} onChange={(e) => setEditAccForm({ ...editAccForm, account_class: e.target.value as AccountClass })} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                  {ACCOUNT_CLASSES.map((c) => <option key={c} value={c}>{ACCOUNT_CLASS_LABELS[c]}</option>)}
                </select>
              </label>
              <label className="block text-xs font-medium text-slate-700">
                Conta mãe (opcional)
                <input value={editAccForm.parent_code} onChange={(e) => setEditAccForm({ ...editAccForm, parent_code: e.target.value })} className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
              </label>
            </div>
            <div className="flex gap-6 text-xs text-slate-700">
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={editAccForm.is_postable} onChange={(e) => setEditAccForm({ ...editAccForm, is_postable: e.target.checked })} />
                Conta de movimento
              </label>
              <label className="flex items-center gap-2">
                <input type="checkbox" checked={editAccForm.is_active} onChange={(e) => setEditAccForm({ ...editAccForm, is_active: e.target.checked })} />
                Activa
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditingAccount(null)} className="px-4 py-2 text-xs border border-slate-300 rounded-lg">Cancelar</button>
              <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg">Guardar alterações</button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Editar Activo Fixo */}
      {editingAsset && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4 print:hidden">
          <form onSubmit={(e) => void handleUpdateAsset(e)} className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Editar activo {editingAsset.code}</h3>
              <button type="button" onClick={() => setEditingAsset(null)}><X className="w-4 h-4 text-slate-500" /></button>
            </div>
            <label className="block text-xs font-medium text-slate-700">
              Designação
              <input required value={editAssetForm.name} onChange={(e) => setEditAssetForm({ ...editAssetForm, name: e.target.value })} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Categoria
              <input required value={editAssetForm.category} onChange={(e) => setEditAssetForm({ ...editAssetForm, category: e.target.value })} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
            </label>
            <div className="grid grid-cols-2 gap-3">
              <label className="block text-xs font-medium text-slate-700">
                Valor residual (MZN)
                <input type="number" step="0.01" min="0" value={editAssetForm.residual_value} onChange={(e) => setEditAssetForm({ ...editAssetForm, residual_value: e.target.value })} className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
              </label>
              <label className="block text-xs font-medium text-slate-700">
                Vida útil (meses)
                <input type="number" min="1" required value={editAssetForm.useful_life_months} onChange={(e) => setEditAssetForm({ ...editAssetForm, useful_life_months: e.target.value })} className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
              </label>
            </div>
            <label className="block text-xs font-medium text-slate-700">
              Notas (opcional)
              <input value={editAssetForm.notes} onChange={(e) => setEditAssetForm({ ...editAssetForm, notes: e.target.value })} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditingAsset(null)} className="px-4 py-2 text-xs border border-slate-300 rounded-lg">Cancelar</button>
              <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg">Guardar alterações</button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Baixa / Venda de Activo Fixo */}
      {disposingAsset && (() => {
        const nbv = Number(disposingAsset.acquisition_cost) - Number(disposingAsset.accumulated_depreciation);
        const proceeds = disposeForm.disposal_type === 'venda' ? Number(disposeForm.sale_proceeds) || 0 : 0;
        const gainLoss = proceeds - nbv;
        return (
          <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4 print:hidden">
            <form onSubmit={(e) => void handleDisposeAsset(e)} className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-md p-6 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-base font-semibold text-slate-900">Baixa / Venda — {disposingAsset.code}</h3>
                <button type="button" onClick={() => setDisposingAsset(null)}><X className="w-4 h-4 text-slate-500" /></button>
              </div>
              <p className="text-xs text-slate-600">
                {disposingAsset.name} · Valor líquido contabilístico: <strong className="font-mono">{formatMzn(nbv)}</strong>
              </p>
              <div className="grid grid-cols-2 gap-3">
                <label className="block text-xs font-medium text-slate-700">
                  Operação
                  <select value={disposeForm.disposal_type} onChange={(e) => setDisposeForm({ ...disposeForm, disposal_type: e.target.value as 'venda' | 'abate' })} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                    <option value="venda">Venda</option>
                    <option value="abate">Abate / Baixa</option>
                  </select>
                </label>
                <label className="block text-xs font-medium text-slate-700">
                  Data
                  <input type="date" required value={disposeForm.disposal_date} onChange={(e) => setDisposeForm({ ...disposeForm, disposal_date: e.target.value })} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                </label>
              </div>
              {disposeForm.disposal_type === 'venda' && (
                <label className="block text-xs font-medium text-slate-700">
                  Valor de venda (MZN)
                  <input type="number" step="0.01" min="0" required value={disposeForm.sale_proceeds} onChange={(e) => setDisposeForm({ ...disposeForm, sale_proceeds: e.target.value })} className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                </label>
              )}
              <div className="bg-slate-50 border border-slate-200 rounded-lg px-3 py-2 text-xs">
                {gainLoss >= 0 ? 'Mais-valia estimada: ' : 'Menos-valia estimada: '}
                <strong className={`font-mono ${gainLoss >= 0 ? 'text-emerald-700' : 'text-red-700'}`}>{formatMzn(Math.abs(gainLoss))}</strong>
              </div>
              <label className="block text-xs font-medium text-slate-700">
                Observações (opcional)
                <input value={disposeForm.notes} onChange={(e) => setDisposeForm({ ...disposeForm, notes: e.target.value })} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
              </label>
              <div className="flex justify-end gap-2">
                <button type="button" onClick={() => setDisposingAsset(null)} className="px-4 py-2 text-xs border border-slate-300 rounded-lg">Cancelar</button>
                <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-amber-700 rounded-lg hover:bg-amber-800">Confirmar {disposeForm.disposal_type}</button>
              </div>
            </form>
          </div>
        );
      })()}
    </div>
  );
}
