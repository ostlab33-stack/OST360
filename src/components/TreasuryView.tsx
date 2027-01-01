import { useCallback, useEffect, useState, type FormEvent } from 'react';
import { ArrowLeftRight, BarChart3, Landmark, Lock, Pencil, RefreshCw, Repeat, ScrollText, Upload, Wallet, X } from 'lucide-react';
import { CHEQUE_STATUSES, CHEQUE_STATUS_LABELS, type CashFlowBucket } from '../../shared/erpCoreEngine.ts';
import {
  TREASURY_ACCOUNT_LABELS,
  TREASURY_ACCOUNT_TYPES,
  type TreasuryAccountType,
} from '../../shared/financeSchemas.ts';
import type { SessionContext } from '../../shared/types.ts';
import { formatDateMz, formatMzn } from '../../shared/mozambiqueTaxEngine.ts';
import { apiRequest } from '../lib/api.ts';
import { EmptyState, LoadingRows, SectionHeader, StateBanner } from './ui.tsx';

export type TreasuryTab = 'saldos' | 'movimentos' | 'transferencias' | 'cheques' | 'fluxo' | 'fecho' | 'reconciliacao' | 'cambios';

interface TreasuryOverview {
  accounts: Array<{
    id: string;
    code: string;
    name: string;
    account_type: TreasuryAccountType;
    currency: string;
    current_balance: string;
    is_active?: boolean;
  }>;
  movements: Array<{
    id: string;
    account_id: string;
    account_name: string;
    movement_type: 'entrada' | 'saida' | 'transferencia';
    movement_date: string;
    amount_mzn: string;
    description: string;
    reference: string | null;
    reconciled: boolean;
  }>;
  closures: Array<{
    id: string;
    account_name: string;
    closure_date: string;
    expected_balance: string;
    counted_balance: string;
    variance: string;
  }>;
  exchangeRates: Array<{
    id: string;
    currency: string;
    rate_to_mzn: string;
    effective_date: string;
    source_note: string;
  }>;
  statementLines: Array<{
    id: string;
    account_name: string;
    line_date: string;
    description: string;
    amount: string;
    matched_movement_id: string | null;
  }>;
  forecast: {
    currentBalance: number;
    openReceivables: number;
    openPayables: number;
    projectedBalance: number;
  };
  fxApiStatus: string;
}

interface ChequeRow {
  id: string;
  account_id: string;
  account_name: string;
  direction: 'recebido' | 'emitido';
  cheque_number: string;
  bank_name: string;
  counterparty_name: string;
  issue_date: string;
  due_date: string;
  amount_mzn: string;
  status: typeof CHEQUE_STATUSES[number];
  settled_movement_id: string | null;
}

interface CashFlowForecastResponse {
  openingBalance: number;
  totalInflows: number;
  totalOutflows: number;
  closingBalance: number;
  buckets: CashFlowBucket[];
}

export function TreasuryView({
  session,
  activeTab,
  onTabChange,
}: {
  session: SessionContext;
  activeTab: TreasuryTab;
  onTabChange: (tab: TreasuryTab) => void;
}) {
  const perms = session.permissions?.dinheiro;
  const [data, setData] = useState<TreasuryOverview | null>(null);
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error' | 'warning' | 'info'; text: string } | null>(null);

  const [accForm, setAccForm] = useState({ code: '', name: '', account_type: 'banco' as TreasuryAccountType, currency: 'MZN', opening_balance: '0' });
  const [editingAccount, setEditingAccount] = useState<TreasuryOverview['accounts'][number] | null>(null);
  const [editAccForm, setEditAccForm] = useState({ code: '', name: '', account_type: 'banco' as TreasuryAccountType, is_active: true });
  const [movForm, setMovForm] = useState({
    account_id: '', target_account_id: '', movement_type: 'entrada' as 'entrada' | 'saida' | 'transferencia',
    movement_date: new Date().toISOString().slice(0, 10), amount: '', currency: 'MZN', fx_rate: '1', description: '', reference: '',
  });
  const [closureForm, setClosureForm] = useState({ account_id: '', closure_date: new Date().toISOString().slice(0, 10), counted_balance: '', notes: '' });
  const [fxForm, setFxForm] = useState({ currency: 'USD', rate_to_mzn: '', effective_date: new Date().toISOString().slice(0, 10), source_note: 'Banco de Moçambique (manual)' });
  const [importAccountId, setImportAccountId] = useState('');
  const [transferForm, setTransferForm] = useState({
    source_account_id: '', target_account_id: '', transfer_date: new Date().toISOString().slice(0, 10),
    amount: '', description: '', reference: '',
  });
  const [chequeForm, setChequeForm] = useState({
    account_id: '', direction: 'recebido' as 'recebido' | 'emitido', cheque_number: '', bank_name: '',
    counterparty_name: '', issue_date: new Date().toISOString().slice(0, 10), due_date: new Date().toISOString().slice(0, 10),
    amount: '', notes: '',
  });
  const [cheques, setCheques] = useState<ChequeRow[]>([]);
  const [cashFlow, setCashFlow] = useState<CashFlowForecastResponse | null>(null);

  const loadOverview = useCallback(async () => {
    setLoading(true);
    try {
      const ov = await apiRequest<TreasuryOverview>('/api/treasury/overview');
      setData(ov);
      if (ov.accounts.length > 0) {
        const firstId = ov.accounts[0].id;
        const secondId = ov.accounts[1]?.id ?? '';
        setMovForm((p) => (p.account_id ? p : { ...p, account_id: firstId }));
        setClosureForm((p) => (p.account_id ? p : { ...p, account_id: firstId }));
        setImportAccountId((p) => p || firstId);
        setTransferForm((p) => (p.source_account_id ? p : { ...p, source_account_id: firstId, target_account_id: secondId }));
        setChequeForm((p) => (p.account_id ? p : { ...p, account_id: firstId }));
      }
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao carregar tesouraria.' });
    } finally {
      setLoading(false);
    }
  }, []);

  const loadCheques = useCallback(async () => {
    try {
      setCheques(await apiRequest<ChequeRow[]>('/api/treasury/cheques'));
    } catch (err) {
      setCheques([]);
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao carregar cheques.' });
    }
  }, []);

  const loadCashFlow = useCallback(async () => {
    try {
      setCashFlow(await apiRequest<CashFlowForecastResponse>('/api/treasury/cash-flow-forecast'));
    } catch (err) {
      setCashFlow(null);
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao carregar fluxo de caixa previsto.' });
    }
  }, []);

  useEffect(() => {
    void loadOverview();
  }, [loadOverview]);

  useEffect(() => {
    if (activeTab === 'cheques') void loadCheques();
    if (activeTab === 'fluxo') void loadCashFlow();
  }, [activeTab, loadCheques, loadCashFlow]);

  async function handleCreateAccount(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      await apiRequest('/api/treasury/accounts', {
        method: 'POST',
        body: JSON.stringify({ ...accForm, opening_balance: Number(accForm.opening_balance) || 0 }),
      });
      setAccForm({ code: '', name: '', account_type: 'banco', currency: 'MZN', opening_balance: '0' });
      setMessage({ tone: 'success', text: 'Conta de tesouraria criada.' });
      await loadOverview();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao criar conta.' });
    }
  }

  async function handleUpdateAccount(e: FormEvent) {
    e.preventDefault();
    if (!editingAccount) return;
    setMessage(null);
    try {
      await apiRequest(`/api/treasury/accounts/${editingAccount.id}`, {
        method: 'PATCH',
        body: JSON.stringify(editAccForm),
      });
      setEditingAccount(null);
      setMessage({ tone: 'success', text: 'Conta de tesouraria actualizada.' });
      await loadOverview();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao actualizar conta.' });
    }
  }

  async function handleToggleAccountActive(acc: TreasuryOverview['accounts'][number]) {
    setMessage(null);
    const nextActive = acc.is_active === false;
    try {
      await apiRequest(`/api/treasury/accounts/${acc.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: nextActive }),
      });
      setMessage({ tone: 'success', text: nextActive ? 'Conta reactivada.' : 'Conta desactivada.' });
      await loadOverview();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao alterar estado da conta.' });
    }
  }

  async function handleCreateMovement(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      await apiRequest('/api/treasury/movements', {
        method: 'POST',
        body: JSON.stringify({
          ...movForm,
          target_account_id: movForm.movement_type === 'transferencia' ? movForm.target_account_id : null,
          amount: Number(movForm.amount),
          fx_rate: Number(movForm.fx_rate) || 1,
        }),
      });
      setMovForm({ ...movForm, amount: '', description: '', reference: '' });
      setMessage({ tone: 'success', text: 'Movimento registado.' });
      await loadOverview();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao registar movimento.' });
    }
  }

  async function handleCashClosure(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      await apiRequest('/api/treasury/cash-closures', {
        method: 'POST',
        body: JSON.stringify({ ...closureForm, counted_balance: Number(closureForm.counted_balance) }),
      });
      setClosureForm({ ...closureForm, counted_balance: '', notes: '' });
      setMessage({ tone: 'success', text: 'Fecho de caixa registado.' });
      await loadOverview();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao fechar caixa.' });
    }
  }

  async function handleSaveFx(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      await apiRequest('/api/treasury/exchange-rates', {
        method: 'POST',
        body: JSON.stringify({ ...fxForm, rate_to_mzn: Number(fxForm.rate_to_mzn) }),
      });
      setFxForm({ ...fxForm, rate_to_mzn: '' });
      setMessage({ tone: 'success', text: 'Taxa de câmbio gravada.' });
      await loadOverview();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao gravar câmbio.' });
    }
  }

  async function handleImportStatement(file: File | null) {
    if (!file || !importAccountId) return;
    setMessage(null);
    const fd = new FormData();
    fd.append('account_id', importAccountId);
    fd.append('file', file);
    try {
      const r = await apiRequest<{ importedCount: number }>('/api/treasury/statements/import', { method: 'POST', body: fd });
      setMessage({ tone: 'success', text: `${r.importedCount} linhas de extracto importadas.` });
      await loadOverview();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao importar extracto.' });
    }
  }

  async function handleReconcile(lineId: string, movementId: string) {
    if (!movementId) return;
    setMessage(null);
    try {
      await apiRequest(`/api/treasury/statements/${lineId}/reconcile`, {
        method: 'POST',
        body: JSON.stringify({ movement_id: movementId }),
      });
      setMessage({ tone: 'success', text: 'Movimento reconciliado.' });
      await loadOverview();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao reconciliar.' });
    }
  }

  async function handleTransfer(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      await apiRequest('/api/treasury/transfers', {
        method: 'POST',
        body: JSON.stringify({
          source_account_id: transferForm.source_account_id,
          target_account_id: transferForm.target_account_id,
          transfer_date: transferForm.transfer_date,
          amount: Number(transferForm.amount),
          description: transferForm.description,
          reference: transferForm.reference || null,
        }),
      });
      setTransferForm({ ...transferForm, amount: '', description: '', reference: '' });
      setMessage({ tone: 'success', text: 'Transferência atómica executada entre contas.' });
      await loadOverview();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao transferir entre contas.' });
    }
  }

  async function handleCreateCheque(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      await apiRequest('/api/treasury/cheques', {
        method: 'POST',
        body: JSON.stringify({
          ...chequeForm,
          amount: Number(chequeForm.amount),
          notes: chequeForm.notes || null,
        }),
      });
      setChequeForm({ ...chequeForm, cheque_number: '', bank_name: '', counterparty_name: '', amount: '', notes: '' });
      setMessage({ tone: 'success', text: 'Cheque registado em carteira.' });
      await loadCheques();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao registar cheque.' });
    }
  }

  async function handleUpdateChequeStatus(id: string, status: typeof CHEQUE_STATUSES[number]) {
    setMessage(null);
    try {
      await apiRequest(`/api/treasury/cheques/${id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({ status }),
      });
      setMessage({
        tone: 'success',
        text: status === 'compensado'
          ? 'Cheque marcado como compensado e movimento liquidado automaticamente na tesouraria.'
          : `Estado do cheque actualizado para ${CHEQUE_STATUS_LABELS[status]}.`,
      });
      await Promise.all([loadCheques(), loadOverview()]);
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao actualizar cheque.' });
    }
  }

  const tabs: Array<{ key: TreasuryTab; label: string; icon: typeof Wallet }> = [
    { key: 'saldos', label: 'Contas e previsão', icon: Wallet },
    { key: 'movimentos', label: 'Movimentos', icon: ArrowLeftRight },
    { key: 'transferencias', label: 'Transferências', icon: Repeat },
    { key: 'cheques', label: 'Cheques', icon: ScrollText },
    { key: 'fluxo', label: 'Fluxo de caixa', icon: BarChart3 },
    { key: 'fecho', label: 'Fecho de caixa', icon: Lock },
    { key: 'reconciliacao', label: 'Reconciliação', icon: Landmark },
    { key: 'cambios', label: 'Câmbios', icon: RefreshCw },
  ];

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Dinheiro e tesouraria"
        subtitle="Caixa, bancos, carteiras móveis (M-Pesa / e-Mola / mKesh), reconciliação de extractos, previsão e câmbios."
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
          {activeTab === 'saldos' && (
            <div className="space-y-6">
              <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <p className="text-xs text-slate-500">Saldo disponível</p>
                  <p className="mt-1 font-mono tabular-nums text-xl font-semibold text-slate-900">{formatMzn(data.forecast.currentBalance)}</p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <p className="text-xs text-slate-500">A receber</p>
                  <p className="mt-1 font-mono tabular-nums text-xl font-semibold text-emerald-700">+{formatMzn(data.forecast.openReceivables)}</p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <p className="text-xs text-slate-500">A pagar</p>
                  <p className="mt-1 font-mono tabular-nums text-xl font-semibold text-amber-700">−{formatMzn(data.forecast.openPayables)}</p>
                </div>
                <div className="bg-white border border-slate-200 rounded-xl p-4">
                  <p className="text-xs text-slate-500">Previsão líquida</p>
                  <p className="mt-1 font-mono tabular-nums text-xl font-bold text-brand-800">{formatMzn(data.forecast.projectedBalance)}</p>
                </div>
              </div>

              {perms?.can_create && (
                <form onSubmit={(e) => void handleCreateAccount(e)} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-5 gap-3 items-end">
                  <input type="text" required value={accForm.code} onChange={(e) => setAccForm({ ...accForm, code: e.target.value })} placeholder="Código (CX01)" className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                  <input type="text" required value={accForm.name} onChange={(e) => setAccForm({ ...accForm, name: e.target.value })} placeholder="Nome da conta / carteira" className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                  <select value={accForm.account_type} onChange={(e) => setAccForm({ ...accForm, account_type: e.target.value as TreasuryAccountType })} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                    {TREASURY_ACCOUNT_TYPES.map((t) => <option key={t} value={t}>{TREASURY_ACCOUNT_LABELS[t]}</option>)}
                  </select>
                  <input type="number" step="0.01" value={accForm.opening_balance} onChange={(e) => setAccForm({ ...accForm, opening_balance: e.target.value })} placeholder="Saldo inicial" className="px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                  <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg min-h-[40px]">Criar conta</button>
                </form>
              )}

              {data.accounts.length === 0 ? (
                <EmptyState title="Sem contas de tesouraria" description="Adicione caixas, contas bancárias ou carteiras M-Pesa, e-Mola e mKesh." />
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                      <tr>
                        <th className="text-left px-4 py-3 font-semibold">Código</th>
                        <th className="text-left px-4 py-3 font-semibold">Conta</th>
                        <th className="text-left px-4 py-3 font-semibold">Tipo</th>
                        <th className="text-left px-4 py-3 font-semibold">Estado</th>
                        <th className="text-right px-4 py-3 font-semibold">Saldo actual (MZN)</th>
                        {perms?.can_edit && <th className="text-right px-4 py-3 font-semibold">Acções</th>}
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.accounts.map((a) => (
                        <tr key={a.id} className={a.is_active === false ? 'opacity-60' : ''}>
                          <td className="px-4 py-3 font-mono text-xs">{a.code}</td>
                          <td className="px-4 py-3 font-medium text-slate-900">{a.name}</td>
                          <td className="px-4 py-3 text-xs text-slate-600">{TREASURY_ACCOUNT_LABELS[a.account_type]}</td>
                          <td className="px-4 py-3 text-xs">{a.is_active === false ? <span className="text-slate-500">Inactiva</span> : <span className="text-emerald-700 font-medium">Activa</span>}</td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold">{formatMzn(Number(a.current_balance))}</td>
                          {perms?.can_edit && (
                            <td className="px-4 py-3 text-right text-xs space-x-3 whitespace-nowrap">
                              <button
                                type="button"
                                onClick={() => {
                                  setEditingAccount(a);
                                  setEditAccForm({
                                    code: a.code,
                                    name: a.name,
                                    account_type: a.account_type,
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

          {activeTab === 'movimentos' && (
            <div className="space-y-6">
              {perms?.can_create && data.accounts.length > 0 && (
                <form onSubmit={(e) => void handleCreateMovement(e)} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
                  <select value={movForm.movement_type} onChange={(e) => setMovForm({ ...movForm, movement_type: e.target.value as typeof movForm.movement_type })} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                    <option value="entrada">Entrada</option>
                    <option value="saida">Saída</option>
                    <option value="transferencia">Transferência</option>
                  </select>
                  <select value={movForm.account_id} onChange={(e) => setMovForm({ ...movForm, account_id: e.target.value })} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                    {data.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                  {movForm.movement_type === 'transferencia' && (
                    <select value={movForm.target_account_id} onChange={(e) => setMovForm({ ...movForm, target_account_id: e.target.value })} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                      <option value="">Conta destino...</option>
                      {data.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                    </select>
                  )}
                  <input type="date" value={movForm.movement_date} onChange={(e) => setMovForm({ ...movForm, movement_date: e.target.value })} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                  <input type="number" step="0.01" min="0.01" required value={movForm.amount} onChange={(e) => setMovForm({ ...movForm, amount: e.target.value })} placeholder="Valor" className="px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                  <input type="text" required value={movForm.description} onChange={(e) => setMovForm({ ...movForm, description: e.target.value })} placeholder="Descrição" className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px] lg:col-span-2" />
                  <input type="number" step="0.0001" value={movForm.fx_rate} onChange={(e) => setMovForm({ ...movForm, fx_rate: e.target.value })} placeholder="Câmbio p/ MZN" className="px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                  <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg min-h-[40px]">Registar movimento</button>
                </form>
              )}

              {data.movements.length === 0 ? (
                <EmptyState title="Sem movimentos" description="Registe entradas, saídas ou transferências entre contas." />
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                      <tr>
                        <th className="text-left px-4 py-3 font-semibold">Data</th>
                        <th className="text-left px-4 py-3 font-semibold">Conta</th>
                        <th className="text-left px-4 py-3 font-semibold">Descrição</th>
                        <th className="text-right px-4 py-3 font-semibold">Valor (MZN)</th>
                        <th className="text-left px-4 py-3 font-semibold">Estado</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.movements.map((m) => (
                        <tr key={m.id}>
                          <td className="px-4 py-3 text-xs">{formatDateMz(String(m.movement_date).slice(0, 10))}</td>
                          <td className="px-4 py-3 text-xs text-slate-700">{m.account_name}</td>
                          <td className="px-4 py-3 text-slate-900">{m.description}</td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums">
                            {m.movement_type === 'saida' ? '−' : m.movement_type === 'transferencia' ? '⇄ ' : '+'}
                            {formatMzn(Number(m.amount_mzn))}
                          </td>
                          <td className="px-4 py-3 text-xs">{m.reconciled ? 'Reconciliado' : 'Por reconciliar'}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {activeTab === 'transferencias' && (
            <div className="space-y-6">
              {data.accounts.length < 2 ? (
                <EmptyState title="Crie pelo menos duas contas" description="As transferências atómicas debitam a conta de origem e creditam simultaneamente a conta de destino." />
              ) : (
                <>
                  {perms?.can_create && (
                    <form onSubmit={(e) => void handleTransfer(e)} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-3 items-end">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Conta de origem</label>
                        <select value={transferForm.source_account_id} onChange={(e) => setTransferForm({ ...transferForm, source_account_id: e.target.value })} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                          {data.accounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({formatMzn(Number(a.current_balance))})</option>)}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Conta de destino</label>
                        <select value={transferForm.target_account_id} onChange={(e) => setTransferForm({ ...transferForm, target_account_id: e.target.value })} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                          {data.accounts.map((a) => <option key={a.id} value={a.id}>{a.name} ({formatMzn(Number(a.current_balance))})</option>)}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Data</label>
                        <input type="date" required value={transferForm.transfer_date} onChange={(e) => setTransferForm({ ...transferForm, transfer_date: e.target.value })} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Valor (MZN)</label>
                        <input type="number" step="0.01" min="0.01" required value={transferForm.amount} onChange={(e) => setTransferForm({ ...transferForm, amount: e.target.value })} placeholder="0,00" className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Referência (opcional)</label>
                        <input type="text" value={transferForm.reference} onChange={(e) => setTransferForm({ ...transferForm, reference: e.target.value })} placeholder="Ex.: Depósito #12" className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Descrição</label>
                        <input type="text" required value={transferForm.description} onChange={(e) => setTransferForm({ ...transferForm, description: e.target.value })} placeholder="Reforço de caixa / depósito" className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                      </div>
                      <div className="sm:col-span-2 lg:col-span-3 flex justify-end">
                        <button type="submit" className="px-5 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg min-h-[40px]">Executar transferência</button>
                      </div>
                    </form>
                  )}
                  <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                        <tr>
                          <th className="text-left px-4 py-3 font-semibold">Data</th>
                          <th className="text-left px-4 py-3 font-semibold">Conta</th>
                          <th className="text-left px-4 py-3 font-semibold">Descrição</th>
                          <th className="text-right px-4 py-3 font-semibold">Valor (MZN)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {data.movements.filter((m) => m.movement_type === 'transferencia' || m.description.startsWith('Transferência ')).length === 0 ? (
                          <tr><td colSpan={4} className="px-4 py-6 text-center text-xs text-slate-500">Ainda sem transferências registadas.</td></tr>
                        ) : data.movements.filter((m) => m.movement_type === 'transferencia' || m.description.startsWith('Transferência ')).map((m) => (
                          <tr key={m.id}>
                            <td className="px-4 py-3 text-xs">{formatDateMz(String(m.movement_date).slice(0, 10))}</td>
                            <td className="px-4 py-3 text-xs">{m.account_name}</td>
                            <td className="px-4 py-3 text-slate-900">{m.description}</td>
                            <td className="px-4 py-3 text-right font-mono tabular-nums">{m.movement_type === 'saida' ? '−' : m.movement_type === 'transferencia' ? '⇄ ' : '+'}{formatMzn(Number(m.amount_mzn))}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}

          {activeTab === 'cheques' && (
            <div className="space-y-6">
              {perms?.can_create && data.accounts.length > 0 && (
                <form onSubmit={(e) => void handleCreateCheque(e)} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
                  <select value={chequeForm.account_id} onChange={(e) => setChequeForm({ ...chequeForm, account_id: e.target.value })} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                    {data.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                  <select value={chequeForm.direction} onChange={(e) => setChequeForm({ ...chequeForm, direction: e.target.value as 'recebido' | 'emitido' })} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                    <option value="recebido">Cheque recebido</option>
                    <option value="emitido">Cheque emitido</option>
                  </select>
                  <input type="text" required value={chequeForm.cheque_number} onChange={(e) => setChequeForm({ ...chequeForm, cheque_number: e.target.value })} placeholder="N.º do cheque" className="px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                  <input type="text" required value={chequeForm.bank_name} onChange={(e) => setChequeForm({ ...chequeForm, bank_name: e.target.value })} placeholder="Banco emissor" className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                  <input type="text" required value={chequeForm.counterparty_name} onChange={(e) => setChequeForm({ ...chequeForm, counterparty_name: e.target.value })} placeholder="Cliente / Fornecedor" className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                  <input type="date" required value={chequeForm.due_date} onChange={(e) => setChequeForm({ ...chequeForm, due_date: e.target.value })} title="Data de vencimento" className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                  <input type="number" step="0.01" min="0.01" required value={chequeForm.amount} onChange={(e) => setChequeForm({ ...chequeForm, amount: e.target.value })} placeholder="Valor (MZN)" className="px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                  <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg min-h-[40px]">Registar cheque</button>
                </form>
              )}
              {cheques.length === 0 ? (
                <EmptyState title="Sem cheques registados" description="Controle cheques recebidos e emitidos (incluindo pré-datados). Ao marcar como compensado, o movimento é lançado automaticamente." />
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                      <tr>
                        <th className="text-left px-4 py-3 font-semibold">Vencimento</th>
                        <th className="text-left px-4 py-3 font-semibold">N.º / Banco</th>
                        <th className="text-left px-4 py-3 font-semibold">Contraparte</th>
                        <th className="text-left px-4 py-3 font-semibold">Tipo</th>
                        <th className="text-right px-4 py-3 font-semibold">Valor (MZN)</th>
                        <th className="text-left px-4 py-3 font-semibold">Estado</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {cheques.map((ch) => (
                        <tr key={ch.id}>
                          <td className="px-4 py-3 text-xs font-mono">{formatDateMz(String(ch.due_date).slice(0, 10))}</td>
                          <td className="px-4 py-3"><p className="font-mono text-xs font-semibold">{ch.cheque_number}</p><p className="text-xs text-slate-500">{ch.bank_name}</p></td>
                          <td className="px-4 py-3">{ch.counterparty_name}</td>
                          <td className="px-4 py-3 text-xs">{ch.direction === 'recebido' ? 'Recebido' : 'Emitido'}</td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold">{formatMzn(Number(ch.amount_mzn))}</td>
                          <td className="px-4 py-3 text-xs">
                            {perms?.can_approve ? (
                              <select
                                value={ch.status}
                                onChange={(e) => void handleUpdateChequeStatus(ch.id, e.target.value as typeof CHEQUE_STATUSES[number])}
                                className="px-2 py-1 border border-slate-300 rounded text-xs"
                              >
                                {CHEQUE_STATUSES.map((st) => <option key={st} value={st}>{CHEQUE_STATUS_LABELS[st]}</option>)}
                              </select>
                            ) : (
                              CHEQUE_STATUS_LABELS[ch.status]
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

          {activeTab === 'fluxo' && (
            <div className="space-y-6">
              {!cashFlow ? (
                <LoadingRows rows={3} />
              ) : (
                <>
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    <div className="bg-white border border-slate-200 rounded-xl p-4">
                      <p className="text-xs text-slate-500">Saldo inicial actual</p>
                      <p className="mt-1 font-mono tabular-nums text-xl font-semibold text-slate-900">{formatMzn(cashFlow.openingBalance)}</p>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-xl p-4">
                      <p className="text-xs text-slate-500">Entradas previstas</p>
                      <p className="mt-1 font-mono tabular-nums text-xl font-semibold text-emerald-700">+{formatMzn(cashFlow.totalInflows)}</p>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-xl p-4">
                      <p className="text-xs text-slate-500">Saídas previstas</p>
                      <p className="mt-1 font-mono tabular-nums text-xl font-semibold text-amber-700">−{formatMzn(cashFlow.totalOutflows)}</p>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-xl p-4">
                      <p className="text-xs text-slate-500">Saldo projectado final</p>
                      <p className={`mt-1 font-mono tabular-nums text-xl font-bold ${cashFlow.closingBalance >= 0 ? 'text-brand-800' : 'text-red-700'}`}>{formatMzn(cashFlow.closingBalance)}</p>
                    </div>
                  </div>
                  <StateBanner tone="info" message="Projecção calculada em tempo real com base no saldo das contas, facturas de venda/compra abertas, cheques em carteira, salários aprovados e obrigações fiscais pendentes." />
                  <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                        <tr>
                          <th className="text-left px-4 py-3 font-semibold">Horizonte</th>
                          <th className="text-right px-4 py-3 font-semibold">Entradas</th>
                          <th className="text-right px-4 py-3 font-semibold">Saídas</th>
                          <th className="text-right px-4 py-3 font-semibold">Líquido</th>
                          <th className="text-right px-4 py-3 font-semibold">Saldo acumulado</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {cashFlow.buckets.map((b) => (
                          <tr key={b.periodKey}>
                            <td className="px-4 py-3 font-medium text-slate-900">{b.label}</td>
                            <td className="px-4 py-3 text-right font-mono tabular-nums text-emerald-700">+{formatMzn(b.inflows)}</td>
                            <td className="px-4 py-3 text-right font-mono tabular-nums text-amber-700">−{formatMzn(b.outflows)}</td>
                            <td className={`px-4 py-3 text-right font-mono tabular-nums font-semibold ${b.net >= 0 ? 'text-emerald-700' : 'text-red-700'}`}>{formatMzn(b.net)}</td>
                            <td className={`px-4 py-3 text-right font-mono tabular-nums font-bold ${b.projectedEndBalance >= 0 ? 'text-slate-900' : 'text-red-700'}`}>{formatMzn(b.projectedEndBalance)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                </>
              )}
            </div>
          )}

          {activeTab === 'fecho' && (
            <div className="space-y-6">
              {perms?.can_approve && data.accounts.length > 0 && (
                <form onSubmit={(e) => void handleCashClosure(e)} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
                  <select value={closureForm.account_id} onChange={(e) => setClosureForm({ ...closureForm, account_id: e.target.value })} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                    {data.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                  <input type="date" value={closureForm.closure_date} onChange={(e) => setClosureForm({ ...closureForm, closure_date: e.target.value })} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                  <input type="number" step="0.01" min="0" required value={closureForm.counted_balance} onChange={(e) => setClosureForm({ ...closureForm, counted_balance: e.target.value })} placeholder="Saldo contado" className="px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                  <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg min-h-[40px]">Fechar caixa</button>
                </form>
              )}
              {data.closures.length === 0 ? (
                <EmptyState title="Sem fechos de caixa" description="Compare o saldo esperado pelo sistema com a contagem física diária." />
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                      <tr>
                        <th className="text-left px-4 py-3 font-semibold">Data</th>
                        <th className="text-left px-4 py-3 font-semibold">Conta</th>
                        <th className="text-right px-4 py-3 font-semibold">Esperado</th>
                        <th className="text-right px-4 py-3 font-semibold">Contado</th>
                        <th className="text-right px-4 py-3 font-semibold">Diferença</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.closures.map((c) => (
                        <tr key={c.id}>
                          <td className="px-4 py-3 text-xs">{formatDateMz(String(c.closure_date).slice(0, 10))}</td>
                          <td className="px-4 py-3">{c.account_name}</td>
                          <td className="px-4 py-3 text-right font-mono">{formatMzn(Number(c.expected_balance))}</td>
                          <td className="px-4 py-3 text-right font-mono">{formatMzn(Number(c.counted_balance))}</td>
                          <td className={`px-4 py-3 text-right font-mono font-semibold ${Number(c.variance) !== 0 ? 'text-amber-700' : 'text-emerald-700'}`}>{formatMzn(Number(c.variance))}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}

          {activeTab === 'reconciliacao' && (
            <div className="space-y-6">
              <StateBanner tone="info" message="Importe extractos em Excel (.xlsx) ou CSV com as colunas: Data (AAAA-MM-DD); Descrição; Valor; Referência." />
              {perms?.can_create && data.accounts.length > 0 && (
                <div className="bg-white border border-slate-200 rounded-xl p-5 flex flex-wrap items-center gap-3">
                  <select value={importAccountId} onChange={(e) => setImportAccountId(e.target.value)} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                    {data.accounts.map((a) => <option key={a.id} value={a.id}>{a.name}</option>)}
                  </select>
                  <label className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg cursor-pointer min-h-[40px]">
                    <Upload className="w-3.5 h-3.5" /> Importar extracto
                    <input type="file" accept=".xlsx,.csv" className="hidden" onChange={(e) => void handleImportStatement(e.target.files?.[0] ?? null)} />
                  </label>
                </div>
              )}
              {data.statementLines.length === 0 ? (
                <EmptyState title="Sem linhas de extracto importadas" description="Carregue um ficheiro do seu banco para conciliar com os movimentos registados." />
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-sm">
                    <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                      <tr>
                        <th className="text-left px-4 py-3 font-semibold">Data</th>
                        <th className="text-left px-4 py-3 font-semibold">Descrição</th>
                        <th className="text-right px-4 py-3 font-semibold">Valor</th>
                        <th className="text-right px-4 py-3 font-semibold">Conciliação</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100">
                      {data.statementLines.map((l) => (
                        <tr key={l.id}>
                          <td className="px-4 py-3 text-xs">{formatDateMz(String(l.line_date).slice(0, 10))}</td>
                          <td className="px-4 py-3">{l.description}</td>
                          <td className="px-4 py-3 text-right font-mono">{formatMzn(Number(l.amount))}</td>
                          <td className="px-4 py-3 text-right text-xs">
                            {l.matched_movement_id ? (
                              <span className="text-emerald-700 font-semibold">Conciliado</span>
                            ) : perms?.can_approve ? (
                              <select
                                defaultValue=""
                                onChange={(e) => void handleReconcile(l.id, e.target.value)}
                                className="px-2 py-1 border border-slate-300 rounded text-xs"
                              >
                                <option value="">Associar movimento...</option>
                                {data.movements.filter((m) => !m.reconciled).map((m) => (
                                  <option key={m.id} value={m.id}>{m.description} ({formatMzn(Number(m.amount_mzn))})</option>
                                ))}
                              </select>
                            ) : (
                              <span className="text-slate-500">Pendente</span>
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

          {activeTab === 'cambios' && (
            <div className="space-y-6">
              <StateBanner tone="info" message={`Taxas de câmbio externas: ${data.fxApiStatus}. Registe manualmente as taxas oficiais (ex.: USD, ZAR, EUR para MZN).`} />
              {perms?.can_create && (
                <form onSubmit={(e) => void handleSaveFx(e)} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
                  <input type="text" maxLength={3} required value={fxForm.currency} onChange={(e) => setFxForm({ ...fxForm, currency: e.target.value.toUpperCase() })} placeholder="USD" className="px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                  <input type="number" step="0.0001" min="0.0001" required value={fxForm.rate_to_mzn} onChange={(e) => setFxForm({ ...fxForm, rate_to_mzn: e.target.value })} placeholder="Taxa p/ 1 unidade em MZN" className="px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                  <input type="date" required value={fxForm.effective_date} onChange={(e) => setFxForm({ ...fxForm, effective_date: e.target.value })} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                  <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg min-h-[40px]">Gravar taxa</button>
                </form>
              )}
              {data.exchangeRates.length === 0 ? (
                <EmptyState title="Sem taxas de câmbio registadas" description="A moeda base é o Metical (MZN). Adicione taxas quando operar em moeda estrangeira." />
              ) : (
                <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                  <table className="w-full text-sm">
                    <tbody className="divide-y divide-slate-100">
                      {data.exchangeRates.map((r) => (
                        <tr key={r.id}>
                          <td className="px-4 py-3 font-mono font-semibold">{r.currency} / MZN</td>
                          <td className="px-4 py-3 font-mono">{Number(r.rate_to_mzn).toFixed(4)}</td>
                          <td className="px-4 py-3 text-xs text-slate-600">{formatDateMz(String(r.effective_date).slice(0, 10))}</td>
                          <td className="px-4 py-3 text-xs text-slate-500">{r.source_note}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          )}
        </>
      ) : null}

      {/* Modal Editar Conta de Tesouraria */}
      {editingAccount && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4">
          <form onSubmit={(e) => void handleUpdateAccount(e)} className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Editar conta {editingAccount.code}</h3>
              <button type="button" onClick={() => setEditingAccount(null)}><X className="w-4 h-4 text-slate-500" /></button>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <label className="block text-xs font-medium text-slate-700">
                Código
                <input required value={editAccForm.code} onChange={(e) => setEditAccForm({ ...editAccForm, code: e.target.value })} className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
              </label>
              <label className="col-span-2 block text-xs font-medium text-slate-700">
                Tipo
                <select value={editAccForm.account_type} onChange={(e) => setEditAccForm({ ...editAccForm, account_type: e.target.value as TreasuryAccountType })} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                  {TREASURY_ACCOUNT_TYPES.map((t) => <option key={t} value={t}>{TREASURY_ACCOUNT_LABELS[t]}</option>)}
                </select>
              </label>
            </div>
            <label className="block text-xs font-medium text-slate-700">
              Nome da conta / carteira
              <input required value={editAccForm.name} onChange={(e) => setEditAccForm({ ...editAccForm, name: e.target.value })} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input type="checkbox" checked={editAccForm.is_active} onChange={(e) => setEditAccForm({ ...editAccForm, is_active: e.target.checked })} />
              Conta activa
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditingAccount(null)} className="px-4 py-2 text-xs border border-slate-300 rounded-lg">Cancelar</button>
              <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg">Guardar alterações</button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
