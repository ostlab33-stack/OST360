import { useCallback, useEffect, useState } from 'react';
import {
  Calculator,
  CalendarDays,
  CheckCircle2,
  Download,
  FileUp,
  ListChecks,
  Paperclip,
  RefreshCw,
} from 'lucide-react';
import {
  TAX_STATUS_LABELS,
  TAX_TYPE_LABELS,
  type TaxObligationStatus,
  type TaxObligationType,
} from '../../shared/taxReportSchemas.ts';
import { formatDateMz, formatMzn } from '../../shared/mozambiqueTaxEngine.ts';
import type { CalculationExplanation, SessionContext } from '../../shared/types.ts';
import { apiRequest, downloadProtectedFile, getAuthToken } from '../lib/api.ts';
import { CalculationModal, EmptyState, LoadingRows, SectionHeader, StateBanner } from './ui.tsx';

export type TaxesTab = 'obrigacoes' | 'calendario';

interface TaxObligationRow {
  id: string;
  tax_type: TaxObligationType;
  frequency: 'monthly' | 'quarterly' | 'annual';
  period_key: string;
  status: TaxObligationStatus;
  tax_base_amount: string;
  computed_amount: string;
  credit_amount: string;
  payable_amount: string;
  due_date: string | null;
  verification_status: 'confirmado' | 'por_confirmar';
  external_reference: string | null;
  submitted_date: string | null;
  paid_date: string | null;
  guide_file_id: string | null;
  guide_file_name: string | null;
  receipt_file_id: string | null;
  receipt_file_name: string | null;
  notes: string | null;
  source_summary_json: Record<string, unknown>;
  explanation_json: CalculationExplanation;
  items_count: number;
}

interface TraceItem {
  id: string;
  source_type: string;
  source_ref: string;
  source_date: string | null;
  description: string;
  base_amount: string;
  tax_amount: string;
}

interface TaxesOverview {
  taxRegime: 'geral' | 'ispc';
  ispcActivityType: string | null;
  ispcStartDate: string | null;
  applicableTaxTypes: TaxObligationType[];
  defaultPeriods: Record<TaxObligationType, string>;
  obligations: TaxObligationRow[];
  calendarRules: Array<{
    id: string;
    tax_type: string;
    obligation_name: string;
    frequency: string;
    due_rule: Record<string, unknown>;
    verification_status: 'confirmado' | 'por_confirmar';
    legal_reference: string | null;
    confirmed_by_name: string | null;
    confirmed_at: string | null;
  }>;
  unconfirmedLegalCount: number;
  integrations: {
    atSubmission: string;
    inssSubmission: string;
    saftExport: string;
  };
}

interface CalendarInstallment {
  dateLabel: string;
  fiscalLabel?: string;
  status: 'A vencer' | 'Vencida' | 'Paga';
}

function calendarInstallments(
  rule: TaxesOverview['calendarRules'][number],
  paidIrpc: boolean
): CalendarInstallment[] {
  const today = new Date();
  today.setHours(0, 0, 0, 0);
  const year = today.getFullYear();
  const fiscalMonths = Array.isArray(rule.due_rule.fiscal_period)
    ? []
    : Array.isArray((rule.due_rule.fiscal_period as { months?: unknown[] } | undefined)?.months)
      ? ((rule.due_rule.fiscal_period as { months: number[] }).months)
      : [];

  const statusFor = (date: Date): CalendarInstallment['status'] =>
    paidIrpc ? 'Paga' : date < today ? 'Vencida' : 'A vencer';

  if (Array.isArray(rule.due_rule.dates)) {
    return (rule.due_rule.dates as string[]).map((value, index) => {
      const [day, month] = value.split('/').map(Number);
      const date = new Date(year, month - 1, day);
      return {
        dateLabel: `${value}/${year}`,
        fiscalLabel: fiscalMonths[index] ? `Mês ${fiscalMonths[index]} do período fiscal` : undefined,
        status: statusFor(date),
      };
    });
  }

  const month = Number(rule.due_rule.month);
  const day = Number(rule.due_rule.day);
  if (month && day) {
    const date = new Date(year, month - 1, day);
    const fiscalPeriod = rule.due_rule.fiscal_period as { month_after_close?: number } | undefined;
    return [{
      dateLabel: `${String(day).padStart(2, '0')}/${String(month).padStart(2, '0')}/${year}`,
      fiscalLabel: fiscalPeriod?.month_after_close
        ? `Fim do ${fiscalPeriod.month_after_close}.º mês após o fecho do período fiscal`
        : undefined,
      status: statusFor(date),
    }];
  }

  return [];
}

export function TaxesView({
  session,
  activeTab,
  onTabChange,
}: {
  session: SessionContext;
  activeTab: TaxesTab;
  onTabChange: (tab: TaxesTab) => void;
}) {
  const [overview, setOverview] = useState<TaxesOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [taxType, setTaxType] = useState<TaxObligationType>('IVA');
  const [periodKey, setPeriodKey] = useState('');
  const [prepNotes, setPrepNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [traceItems, setTraceItems] = useState<TraceItem[]>([]);
  const [traceLoading, setTraceLoading] = useState(false);
  const [explanation, setExplanation] = useState<CalculationExplanation | null>(null);

  const [externalRef, setExternalRef] = useState('');
  const [statusLoading, setStatusLoading] = useState(false);
  const [confirmingRuleId, setConfirmingRuleId] = useState<string | null>(null);
  const [legalReference, setLegalReference] = useState('');
  const [confirmingRule, setConfirmingRule] = useState(false);

  const canCreate = session.permissions?.impostos?.can_create ?? false;
  const canEdit = session.permissions?.impostos?.can_edit ?? false;
  const canApprove = session.permissions?.impostos?.can_approve ?? false;
  const canExport = session.permissions?.impostos?.can_export ?? false;
  const canConfirmCalendar =
    session.membership?.role === 'admin' || session.membership?.role === 'contabilista';

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<TaxesOverview>('/api/taxes/overview');
      setOverview(data);
      if (data.applicableTaxTypes.length > 0 && !data.applicableTaxTypes.includes(taxType)) {
        const first = data.applicableTaxTypes[0];
        setTaxType(first);
        setPeriodKey(data.defaultPeriods[first] ?? '');
      } else if (!periodKey && data.defaultPeriods[taxType]) {
        setPeriodKey(data.defaultPeriods[taxType]);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar dados fiscais.');
    } finally {
      setLoading(false);
    }
  }, [periodKey, taxType]);

  async function confirmCalendarRule(ruleId: string) {
    const reference = legalReference.trim();
    if (reference.length < 3) {
      setError('Informe a referência legal.');
      return;
    }
    setConfirmingRule(true);
    setError(null);
    setSuccess(null);
    try {
      await apiRequest(`/api/taxes/calendar-rules/${ruleId}/confirm`, {
        method: 'POST',
        body: JSON.stringify({ legalReference: reference }),
      });
      setConfirmingRuleId(null);
      setLegalReference('');
      setSuccess('Prazo fiscal confirmado.');
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível confirmar o prazo fiscal.');
    } finally {
      setConfirmingRule(false);
    }
  }

  useEffect(() => {
    void loadOverview();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  const loadTraceItems = useCallback(async (id: string) => {
    setTraceLoading(true);
    try {
      const rows = await apiRequest<TraceItem[]>(`/api/taxes/obligations/${id}/items`);
      setTraceItems(rows);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar documentos de origem.');
    } finally {
      setTraceLoading(false);
    }
  }, []);

  async function handlePrepare(e: React.FormEvent) {
    e.preventDefault();
    setSubmitting(true);
    setError(null);
    setSuccess(null);
    try {
      const res = await apiRequest<{ obligation: TaxObligationRow; itemsCount: number }>(
        '/api/taxes/obligations/prepare',
        {
          method: 'POST',
          body: JSON.stringify({ taxType, periodKey: periodKey.trim(), notes: prepNotes.trim() || undefined }),
        }
      );
      setSuccess(
        `Mapa ${res.obligation.tax_type} (${res.obligation.period_key}) apurado com ${res.itemsCount} documento(s) de origem.`
      );
      setPrepNotes('');
      await loadOverview();
      setSelectedId(res.obligation.id);
      void loadTraceItems(res.obligation.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Não foi possível preparar a obrigação fiscal.');
    } finally {
      setSubmitting(false);
    }
  }

  async function handleStatusChange(obl: TaxObligationRow, nextStatus: TaxObligationStatus) {
    setStatusLoading(true);
    setError(null);
    setSuccess(null);
    try {
      await apiRequest(`/api/taxes/obligations/${obl.id}/status`, {
        method: 'PATCH',
        body: JSON.stringify({
          status: nextStatus,
          externalReference: externalRef.trim() || undefined,
        }),
      });
      setExternalRef('');
      setSuccess(`Estado de ${obl.tax_type} (${obl.period_key}) actualizado para ${TAX_STATUS_LABELS[nextStatus]}.`);
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao actualizar estado.');
    } finally {
      setStatusLoading(false);
    }
  }

  async function handleUploadAttachment(oblId: string, kind: 'guide' | 'receipt', file: File) {
    setError(null);
    setSuccess(null);
    try {
      const fd = new FormData();
      fd.append('file', file);
      const token = getAuthToken();
      const res = await fetch(`/api/taxes/obligations/${oblId}/attachment/${kind}`, {
        method: 'POST',
        headers: token ? { Authorization: `Bearer ${token}` } : {},
        body: fd,
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? 'Erro ao anexar ficheiro.');
      }
      setSuccess(kind === 'guide' ? 'Guia anexada com sucesso.' : 'Comprovativo anexado com sucesso.');
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao anexar ficheiro.');
    }
  }

  const selected = overview?.obligations.find((o) => o.id === selectedId) ?? null;

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Impostos"
        subtitle={
          overview
            ? `Regime ${overview.taxRegime === 'ispc' ? 'ISPC (Lei 9/2025)' : 'Geral — IVA e IRPC (Leis 10/2025 e 12/2025)'} · Apenas impostos aplicáveis à empresa`
            : 'Obrigações fiscais rastreáveis até aos documentos de origem'
        }
        action={
          <button
            type="button"
            onClick={() => void loadOverview()}
            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-200 rounded-lg hover:bg-slate-50 min-h-[40px]"
          >
            <RefreshCw className="w-3.5 h-3.5" aria-hidden="true" />
            Actualizar
          </button>
        }
      />

      <div className="flex flex-wrap gap-2 border-b border-slate-200">
        <button
          type="button"
          onClick={() => onTabChange('obrigacoes')}
          className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors min-h-[44px] ${
            activeTab === 'obrigacoes'
              ? 'border-brand-700 text-brand-800'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <ListChecks className="w-4 h-4" aria-hidden="true" />
          Obrigações e guias
        </button>
        <button
          type="button"
          onClick={() => onTabChange('calendario')}
          className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors min-h-[44px] ${
            activeTab === 'calendario'
              ? 'border-brand-700 text-brand-800'
              : 'border-transparent text-slate-600 hover:text-slate-900'
          }`}
        >
          <CalendarDays className="w-4 h-4" aria-hidden="true" />
          Calendário do regime
        </button>
      </div>

      <StateBanner
        tone="info"
        title="Integração externa: Não integrado"
        message="A submissão electrónica directa à Autoridade Tributária (AT) e ao INSS não está integrada. Exporte o mapa fiscal em CSV/PDF para submissão manual e anexe aqui a guia e o comprovativo."
      />

      {error && <StateBanner tone="error" message={error} onDismiss={() => setError(null)} />}
      {success && <StateBanner tone="success" message={success} onDismiss={() => setSuccess(null)} />}

      {loading ? (
        <LoadingRows rows={5} />
      ) : !overview ? (
        <EmptyState title="Sem dados fiscais" description="Não foi possível carregar as obrigações fiscais." />
      ) : activeTab === 'obrigacoes' ? (
        <div className="space-y-6">
          {canCreate && (
            <form
              onSubmit={(e) => void handlePrepare(e)}
              className="bg-white border border-slate-200 rounded-xl p-5 space-y-4"
            >
              <div>
                <h3 className="text-sm font-semibold text-slate-900">Apurar / preparar obrigação a partir de dados reais</h3>
                <p className="mt-0.5 text-xs text-slate-600">
                  Recalcula os valores directamente a partir de vendas emitidas, compras aprovadas, folhas fechadas e lançamentos contabilísticos.
                </p>
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
                <label className="block text-xs font-medium text-slate-700">
                  Imposto
                  <select
                    value={taxType}
                    onChange={(e) => {
                      const next = e.target.value as TaxObligationType;
                      setTaxType(next);
                      setPeriodKey(overview.defaultPeriods[next] ?? '');
                    }}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm min-h-[42px]"
                  >
                    {overview.applicableTaxTypes.map((k) => (
                      <option key={k} value={k}>
                        {TAX_TYPE_LABELS[k]}
                      </option>
                    ))}
                  </select>
                </label>

                <label className="block text-xs font-medium text-slate-700">
                  Período {taxType === 'ISPC' ? '(AAAA-Q1..Q4)' : taxType === 'IRPC' ? '(AAAA)' : '(AAAA-MM)'}
                  <input
                    type="text"
                    required
                    value={periodKey}
                    onChange={(e) => setPeriodKey(e.target.value)}
                    placeholder={taxType === 'ISPC' ? '2026-Q1' : taxType === 'IRPC' ? '2026' : '2026-04'}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono min-h-[42px]"
                  />
                </label>

                <label className="block text-xs font-medium text-slate-700">
                  Notas (opcional)
                  <input
                    type="text"
                    value={prepNotes}
                    onChange={(e) => setPrepNotes(e.target.value)}
                    placeholder="Ex.: conferido com balancete"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                  />
                </label>

                <button
                  type="submit"
                  disabled={submitting}
                  className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 disabled:opacity-50 min-h-[42px]"
                >
                  <Calculator className="w-4 h-4" aria-hidden="true" />
                  {submitting ? 'A apurar...' : 'Apurar mapa'}
                </button>
              </div>
            </form>
          )}

          {overview.obligations.length === 0 ? (
            <EmptyState
              title="Ainda sem mapas fiscais preparados"
              description="Seleccione um imposto do seu regime e o período acima para gerar o primeiro apuramento rastreável."
            />
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
              <table className="w-full text-sm min-w-[780px]">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600 text-left">
                  <tr>
                    <th className="px-4 py-3 font-medium">Imposto</th>
                    <th className="px-4 py-3 font-medium">Período</th>
                    <th className="px-4 py-3 font-medium">Estado</th>
                    <th className="px-4 py-3 font-medium text-right">Base (MT)</th>
                    <th className="px-4 py-3 font-medium text-right">A pagar (MT)</th>
                    <th className="px-4 py-3 font-medium">Prazo</th>
                    <th className="px-4 py-3 font-medium">Validação</th>
                    <th className="px-4 py-3 font-medium text-right">Acções</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {overview.obligations.map((o) => {
                    const isSelected = o.id === selectedId;
                    return (
                      <tr key={o.id} className={isSelected ? 'bg-brand-50/50' : 'hover:bg-slate-50'}>
                        <td className="px-4 py-3 font-medium text-slate-900">
                          {o.tax_type}
                          <p className="text-xs font-normal text-slate-500">{o.items_count} doc(s)</p>
                        </td>
                        <td className="px-4 py-3 font-mono text-slate-800">{o.period_key}</td>
                        <td className="px-4 py-3 text-slate-700">{TAX_STATUS_LABELS[o.status]}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">
                          {formatMzn(o.tax_base_amount)}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-slate-900">
                          {Number(o.credit_amount) > 0
                            ? `Créd. ${formatMzn(o.credit_amount)}`
                            : formatMzn(o.payable_amount)}
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600">
                          {o.due_date ? formatDateMz(o.due_date) : 'Por confirmar'}
                        </td>
                        <td className="px-4 py-3 text-xs">
                          <span
                            className={
                              o.verification_status === 'confirmado'
                                ? 'text-emerald-700 font-semibold'
                                : 'text-amber-700 font-semibold'
                            }
                          >
                            {o.verification_status === 'confirmado' ? 'Confirmado' : 'Por confirmar'}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            onClick={() => {
                              setSelectedId(o.id);
                              void loadTraceItems(o.id);
                            }}
                            className="text-xs font-semibold text-brand-700 hover:underline"
                          >
                            Rastrear
                          </button>
                          <button
                            type="button"
                            onClick={() => setExplanation(o.explanation_json)}
                            className="text-xs font-medium text-slate-600 hover:text-slate-900"
                          >
                            Como foi calculado?
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {selected && (
            <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-slate-200 pb-4">
                <div>
                  <h3 className="text-base font-semibold text-slate-900">
                    Detalhe e rastreabilidade: {selected.tax_type} ({selected.period_key})
                  </h3>
                  <p className="text-xs text-slate-600 mt-0.5">
                    Estado: <strong>{TAX_STATUS_LABELS[selected.status]}</strong>
                    {selected.external_reference ? ` · Ref. manual: ${selected.external_reference}` : ''}
                    {selected.submitted_date ? ` · Submetido em ${formatDateMz(selected.submitted_date)}` : ''}
                    {selected.paid_date ? ` · Pago em ${formatDateMz(selected.paid_date)}` : ''}
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  {canExport && (
                    <button
                      type="button"
                      onClick={() =>
                        void downloadProtectedFile(
                          `/api/taxes/obligations/${selected.id}/export-csv`,
                          `mapa-${selected.tax_type}-${selected.period_key}.csv`
                        )
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 min-h-[38px]"
                    >
                      <Download className="w-3.5 h-3.5" aria-hidden="true" />
                      Exportar CSV
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => setExplanation(selected.explanation_json)}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-brand-700 border border-brand-200 rounded-lg hover:bg-brand-50 min-h-[38px]"
                  >
                    <Calculator className="w-3.5 h-3.5" aria-hidden="true" />
                    Como foi calculado?
                  </button>
                </div>
              </div>

              {/* Fluxo de estado + referencia manual */}
              {canApprove && selected.status !== 'pago' && (
                <div className="flex flex-col sm:flex-row sm:items-end gap-3 bg-slate-50 border border-slate-200 rounded-lg p-4">
                  <label className="flex-1 text-xs font-medium text-slate-700">
                    Referência de submissão/pagamento manual (ex.: n.º guia AT / DUC / recibo INSS)
                    <input
                      type="text"
                      value={externalRef}
                      onChange={(e) => setExternalRef(e.target.value)}
                      placeholder={selected.external_reference ?? 'Opcional'}
                      className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm min-h-[40px]"
                    />
                  </label>
                  {selected.status === 'preparado' && (
                    <button
                      type="button"
                      disabled={statusLoading}
                      onClick={() => void handleStatusChange(selected, 'submetido')}
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 disabled:opacity-50 min-h-[40px]"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                      Marcar submetido
                    </button>
                  )}
                  {selected.status === 'submetido' && (
                    <button
                      type="button"
                      disabled={statusLoading}
                      onClick={() => void handleStatusChange(selected, 'pago')}
                      className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 disabled:opacity-50 min-h-[40px]"
                    >
                      <CheckCircle2 className="w-3.5 h-3.5" aria-hidden="true" />
                      Marcar pago
                    </button>
                  )}
                </div>
              )}

              {/* Anexos: Guia e Comprovativo */}
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-4 text-xs">
                <div className="border border-slate-200 rounded-lg p-3.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900 flex items-center gap-1.5">
                      <Paperclip className="w-3.5 h-3.5 text-slate-500" /> Guia de pagamento
                    </p>
                    <p className="text-slate-600 truncate mt-0.5">
                      {selected.guide_file_name ?? 'Nenhum ficheiro anexado'}
                    </p>
                  </div>
                  {canEdit && (
                    <label className="inline-flex items-center gap-1.5 px-3 py-2 font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer shrink-0">
                      <FileUp className="w-3.5 h-3.5" />
                      Anexar
                      <input
                        type="file"
                        accept=".pdf,.png,.jpg,.jpeg,.webp"
                        className="sr-only"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) void handleUploadAttachment(selected.id, 'guide', file);
                          e.target.value = '';
                        }}
                      />
                    </label>
                  )}
                </div>

                <div className="border border-slate-200 rounded-lg p-3.5 flex items-center justify-between gap-3">
                  <div className="min-w-0">
                    <p className="font-semibold text-slate-900 flex items-center gap-1.5">
                      <Paperclip className="w-3.5 h-3.5 text-slate-500" /> Comprovativo de entrega / pagamento
                    </p>
                    <p className="text-slate-600 truncate mt-0.5">
                      {selected.receipt_file_name ?? 'Nenhum ficheiro anexado'}
                    </p>
                  </div>
                  {canEdit && (
                    <label className="inline-flex items-center gap-1.5 px-3 py-2 font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 cursor-pointer shrink-0">
                      <FileUp className="w-3.5 h-3.5" />
                      Anexar
                      <input
                        type="file"
                        accept=".pdf,.png,.jpg,.jpeg,.webp"
                        className="sr-only"
                        onChange={(e) => {
                          const file = e.target.files?.[0];
                          if (file) void handleUploadAttachment(selected.id, 'receipt', file);
                          e.target.value = '';
                        }}
                      />
                    </label>
                  )}
                </div>
              </div>

              {/* Documentos de origem */}
              <div>
                <h4 className="text-xs font-semibold text-slate-700 mb-2">
                  Documentos de origem rastreados ({traceItems.length})
                </h4>
                {traceLoading ? (
                  <LoadingRows rows={3} />
                ) : traceItems.length === 0 ? (
                  <p className="text-xs text-slate-500 border border-dashed border-slate-200 rounded-lg p-4">
                    Nenhum documento de origem encontrado neste período.
                  </p>
                ) : (
                  <div className="border border-slate-200 rounded-lg overflow-x-auto">
                    <table className="w-full text-xs min-w-[600px]">
                      <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 text-left">
                        <tr>
                          <th className="px-3 py-2 font-medium">Origem</th>
                          <th className="px-3 py-2 font-medium">Referência</th>
                          <th className="px-3 py-2 font-medium">Data</th>
                          <th className="px-3 py-2 font-medium">Descrição</th>
                          <th className="px-3 py-2 font-medium text-right">Base (MT)</th>
                          <th className="px-3 py-2 font-medium text-right">Imposto (MT)</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {traceItems.map((it) => (
                          <tr key={it.id}>
                            <td className="px-3 py-2 text-slate-500">{it.source_type}</td>
                            <td className="px-3 py-2 font-mono text-slate-900">{it.source_ref}</td>
                            <td className="px-3 py-2 text-slate-600">{formatDateMz(it.source_date)}</td>
                            <td className="px-3 py-2 text-slate-700">{it.description}</td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums">{formatMzn(it.base_amount)}</td>
                            <td className="px-3 py-2 text-right font-mono tabular-nums font-medium">{formatMzn(it.tax_amount)}</td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            </section>
          )}
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
          <div className="px-5 py-4 border-b border-slate-200">
            <h3 className="text-sm font-semibold text-slate-900">
              Calendário legal aplicável ao regime {overview.taxRegime.toUpperCase()}
            </h3>
            <p className="text-xs text-slate-600 mt-0.5">
              Prazos provenientes da tabela legal activa. Regras pendentes de confirmação regulamentar aparecem marcadas &ldquo;Por confirmar&rdquo;.
            </p>
          </div>
          <ul className="divide-y divide-slate-100 text-sm">
            {overview.calendarRules.map((rule) => {
              const paidIrpc = overview.obligations.some(
                (obligation) => obligation.tax_type === 'IRPC' && obligation.status === 'pago'
              );
              const installments = rule.tax_type === 'IRPC'
                ? calendarInstallments(rule, paidIrpc)
                : [];
              return (
              <li key={rule.id} className="px-5 py-4 flex flex-col gap-3">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                  <div>
                  <p className="font-medium text-slate-900">
                    {rule.tax_type} · {rule.obligation_name}
                  </p>
                  <p className="text-xs text-slate-500 mt-0.5">
                    Periodicidade: {rule.frequency === 'monthly' ? 'Mensal' : rule.frequency === 'quarterly' ? 'Trimestral' : 'Anual'}
                    {' · '}
                    {rule.due_rule.description
                      ? String(rule.due_rule.description)
                      : rule.due_rule.last_day
                      ? 'Último dia do mês seguinte'
                      : rule.due_rule.day && rule.due_rule.offset_months
                      ? `Dia ${String(rule.due_rule.day)} do mês seguinte`
                      : rule.due_rule.month && rule.due_rule.day
                      ? `${String(rule.due_rule.day).padStart(2, '0')}/${String(rule.due_rule.month).padStart(2, '0')}`
                      : Array.isArray(rule.due_rule.dates)
                      ? `Datas: ${(rule.due_rule.dates as string[]).join(', ')}`
                      : 'Ver regulamento'}
                  </p>
                  </div>
                  <span
                    className={
                      rule.verification_status === 'confirmado'
                        ? 'text-xs font-semibold text-emerald-700 shrink-0'
                        : 'text-xs font-semibold text-amber-700 shrink-0'
                    }
                  >
                    {rule.verification_status === 'confirmado' ? 'Confirmado' : 'Por confirmar'}
                  </span>
                </div>

                {installments.length > 0 && (
                  <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {installments.map((installment, index) => (
                      <div key={`${installment.dateLabel}-${index}`} className="rounded-lg border border-slate-200 px-3 py-2">
                        <p className="text-xs font-semibold text-slate-900">{installment.dateLabel}</p>
                        {installment.fiscalLabel && (
                          <p className="text-[11px] text-slate-500 mt-0.5">{installment.fiscalLabel}</p>
                        )}
                        <span className={
                          installment.status === 'Paga'
                            ? 'text-xs font-semibold text-emerald-700'
                            : installment.status === 'Vencida'
                              ? 'text-xs font-semibold text-red-700'
                              : 'text-xs font-semibold text-amber-700'
                        }>
                          {installment.status}
                        </span>
                      </div>
                    ))}
                  </div>
                )}

                {rule.verification_status === 'confirmado' && rule.confirmed_by_name && (
                  <p className="text-xs text-slate-500">
                    Confirmado por {rule.confirmed_by_name}
                    {rule.confirmed_at ? ` em ${formatDateMz(rule.confirmed_at)}` : ''}
                    {rule.legal_reference ? ` · Referência: ${rule.legal_reference}` : ''}
                  </p>
                )}

                {rule.tax_type === 'IRPC' && rule.verification_status === 'por_confirmar' && canConfirmCalendar && (
                  confirmingRuleId === rule.id ? (
                    <div className="flex flex-col sm:flex-row gap-2">
                      <input
                        type="text"
                        required
                        value={legalReference}
                        onChange={(e) => setLegalReference(e.target.value)}
                        placeholder="Referência legal (texto)"
                        className="flex-1 rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]"
                      />
                      <button
                        type="button"
                        disabled={confirmingRule}
                        onClick={() => void confirmCalendarRule(rule.id)}
                        className="px-4 py-2 text-sm font-semibold text-white bg-brand-700 rounded-lg disabled:opacity-60 min-h-[40px]"
                      >
                        Guardar confirmação
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setConfirmingRuleId(null);
                          setLegalReference('');
                        }}
                        className="px-4 py-2 text-sm font-semibold text-slate-700 border border-slate-300 rounded-lg min-h-[40px]"
                      >
                        Cancelar
                      </button>
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setConfirmingRuleId(rule.id)}
                      className="self-start px-4 py-2 text-sm font-semibold text-brand-700 border border-brand-300 rounded-lg hover:bg-brand-50 min-h-[40px]"
                    >
                      Confirmar
                    </button>
                  )
                )}
              </li>
              );
            })}
          </ul>
        </div>
      )}

      <CalculationModal explanation={explanation} onClose={() => setExplanation(null)} />
    </div>
  );
}
