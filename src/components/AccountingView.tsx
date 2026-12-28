import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { BookOpen, Building2, FileSpreadsheet, Link2, Lock, RotateCcw, Save, Upload } from 'lucide-react';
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

export type AccountingTab = 'plano' | 'lancamentos' | 'demonstracoes' | 'activos' | 'mapeamento' | 'fecho';

interface AccountingOverview {
  chartOfAccounts: Array<{
    id: string;
    code: string;
    name: string;
    account_class: AccountClass;
    is_postable: boolean;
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
    accumulated_depreciation: string;
    useful_life_months: number;
    status: 'active' | 'sold' | 'disposed';
    disposal_gain_loss: string | null;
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
  const [entryForm, setEntryForm] = useState({
    entry_date: new Date().toISOString().slice(0, 10),
    description: '',
    debit_account_id: '',
    credit_account_id: '',
    amount: '',
  });
  const [assetForm, setAssetForm] = useState({
    code: '', name: '', category: 'Equipamento informático', acquisition_date: new Date().toISOString().slice(0, 10),
    acquisition_cost: '', residual_value: '0', useful_life_months: '48',
  });
  const [closeMonth, setCloseMonth] = useState(new Date().toISOString().slice(0, 7));
  const [mappingDraft, setMappingDraft] = useState<Record<string, string>>({});
  const [savingMappings, setSavingMappings] = useState(false);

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
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao carregar contabilidade.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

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

  async function handlePostEntry(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    const amt = Number(entryForm.amount);
    try {
      await apiRequest('/api/accounting/entries', {
        method: 'POST',
        body: JSON.stringify({
          entry_date: entryForm.entry_date,
          description: entryForm.description,
          lines: [
            { account_id: entryForm.debit_account_id, debit: amt, credit: 0 },
            { account_id: entryForm.credit_account_id, debit: 0, credit: amt },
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

  const tabs: Array<{ key: AccountingTab; label: string; icon: typeof BookOpen }> = [
    { key: 'plano', label: 'Plano de contas', icon: BookOpen },
    { key: 'lancamentos', label: 'Diários e razão', icon: FileSpreadsheet },
    { key: 'demonstracoes', label: 'Balancete e demonstrações', icon: Building2 },
    { key: 'activos', label: 'Activos fixos', icon: Building2 },
    { key: 'mapeamento', label: 'Ligação ERP', icon: Link2 },
    { key: 'fecho', label: 'Fecho de período', icon: Lock },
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
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.chartOfAccounts.map((a) => (
                        <tr key={a.id}>
                          <td className="px-4 py-2.5 font-mono text-xs">{a.code}</td>
                          <td className="px-4 py-2.5 font-medium text-slate-900">{a.name}</td>
                          <td className="px-4 py-2.5 text-xs text-slate-600">{ACCOUNT_CLASS_LABELS[a.account_class]}</td>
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
                  <input type="date" value={entryForm.entry_date} onChange={(e) => setEntryForm({ ...entryForm, entry_date: e.target.value })} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                  <select value={entryForm.debit_account_id} onChange={(e) => setEntryForm({ ...entryForm, debit_account_id: e.target.value })} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                    {data.chartOfAccounts.filter((a) => a.is_postable).map((a) => <option key={a.id} value={a.id}>D: {a.code} · {a.name}</option>)}
                  </select>
                  <select value={entryForm.credit_account_id} onChange={(e) => setEntryForm({ ...entryForm, credit_account_id: e.target.value })} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                    {data.chartOfAccounts.filter((a) => a.is_postable).map((a) => <option key={a.id} value={a.id}>C: {a.code} · {a.name}</option>)}
                  </select>
                  <input type="number" step="0.01" min="0.01" required value={entryForm.amount} onChange={(e) => setEntryForm({ ...entryForm, amount: e.target.value })} placeholder="Valor (MZN)" className="px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                  <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg min-h-[40px]">Lançar</button>
                  <input type="text" required value={entryForm.description} onChange={(e) => setEntryForm({ ...entryForm, description: e.target.value })} placeholder="Histórico / descrição do lançamento" className="sm:col-span-2 lg:col-span-5 px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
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
                        <th className="text-right px-4 py-3 font-semibold">Acção</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.assets.map((a) => (
                        <tr key={a.id}>
                          <td className="px-4 py-3"><p className="font-medium text-slate-900">{a.name}</p><p className="text-xs text-slate-500">{a.code} · {a.useful_life_months} meses</p></td>
                          <td className="px-4 py-3 text-right font-mono">{formatMzn(Number(a.acquisition_cost))}</td>
                          <td className="px-4 py-3 text-right font-mono">{formatMzn(Number(a.accumulated_depreciation))}</td>
                          <td className="px-4 py-3 text-right font-mono font-semibold">{formatMzn(Number(a.acquisition_cost) - Number(a.accumulated_depreciation))}</td>
                          <td className="px-4 py-3 text-right text-xs">
                            {a.status === 'active' && perms?.can_approve && (
                              <button type="button" onClick={() => void handleDepreciateAsset(a.id)} className="font-semibold text-brand-700 hover:underline">Amortizar 1 mês</button>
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
                <form onSubmit={(e) => void handleClosePeriod(e)} className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-end gap-3">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Período a fechar</label>
                    <input type="month" value={closeMonth} onChange={(e) => setCloseMonth(e.target.value)} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                  </div>
                  <button type="submit" className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg min-h-[40px]">
                    <Lock className="w-3.5 h-3.5" /> Fechar e bloquear período
                  </button>
                </form>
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
    </div>
  );
}
