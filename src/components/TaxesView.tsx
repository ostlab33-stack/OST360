import { useCallback, useEffect, useState } from 'react';
import {
  Calculator,
  CheckCircle2,
  Download,
  FileSpreadsheet,
  FileText,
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
  unconfirmedLegalCount: number;
  integrations: {
    atSubmission: string;
    inssSubmission: string;
    saftExport: string;
  };
}

export function TaxesView({
  session,
}: {
  session: SessionContext;
}) {
  const [overview, setOverview] = useState<TaxesOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  const [taxType, setTaxType] = useState<TaxObligationType>('IVA');
  const [periodKey, setPeriodKey] = useState('');
  const [prepNotes, setPrepNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [atExportMonth, setAtExportMonth] = useState(new Date().toISOString().slice(0, 7));
  const [summaryYear, setSummaryYear] = useState(String(new Date().getFullYear()));
  const [summaryTaxType, setSummaryTaxType] = useState('');
  const [summaryStatus, setSummaryStatus] = useState('');
  const [exportingFormat, setExportingFormat] = useState<string | null>(null);

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [traceItems, setTraceItems] = useState<TraceItem[]>([]);
  const [traceLoading, setTraceLoading] = useState(false);
  const [explanation, setExplanation] = useState<CalculationExplanation | null>(null);

  const [externalRef, setExternalRef] = useState('');
  const [statusLoading, setStatusLoading] = useState(false);

  const canCreate = session.permissions?.impostos?.can_create ?? false;
  const canEdit = session.permissions?.impostos?.can_edit ?? false;
  const canApprove = session.permissions?.impostos?.can_approve ?? false;
  const canExport = session.permissions?.impostos?.can_export ?? false;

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

      <StateBanner
        tone="info"
        title="Submissão directa à AT e INSS: Actualização futura"
        message="A submissão automática por API não está disponível nos portais públicos da AT nem do INSS (SISSMO). Exporte abaixo os ficheiros oficiais para carregamento manual em edeclaracao.at.gov.mz / www3.inss.gov.mz e anexe a guia e o comprovativo."
      />

      {(session.permissions?.vendas?.can_export ?? false) && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <p className="text-sm font-semibold text-slate-900">Exportação mensal e-Declaração AT (Aviso n.º 40/AT/DGI/2025)</p>
            <p className="text-xs text-slate-600">
              Para carregamento no portal <span className="font-mono">edeclaracao.at.gov.mz</span> até ao fim do mês seguinte (limite típico 2 MB).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="month"
              value={atExportMonth}
              onChange={(e) => setAtExportMonth(e.target.value)}
              className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono min-h-[36px]"
            />
            {(['xml', 'xlsx', 'csv'] as const).map((fmt) => (
              <button
                key={fmt}
                type="button"
                onClick={() =>
                  void downloadProtectedFile(
                    `/api/sales/export-at-monthly?month=${atExportMonth}&format=${fmt}`,
                    `eDeclaracao_AT_${atExportMonth}.${fmt}`
                  )
                    .then(() => setSuccess(`Ficheiro e-Declaração (${fmt.toUpperCase()}) de ${atExportMonth} descarregado.`))
                    .catch((err) => setError(err instanceof Error ? err.message : 'Erro ao exportar e-Declaração AT.'))
                }
                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-800 bg-slate-50 border border-slate-200 rounded-lg hover:bg-slate-100 min-h-[36px]"
              >
                <Download className="w-3.5 h-3.5" />
                {fmt.toUpperCase()}
              </button>
            ))}
          </div>
        </div>
      )}

      {canExport && overview && (
        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
          <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
            <div>
              <p className="text-sm font-semibold text-slate-900">Exportação avançada do resumo de impostos e obrigações AT</p>
              <p className="text-xs text-slate-600">
                Excel multi-folha (Resumo Executivo, Obrigações, Rastreio e e-Declaração AT com fórmulas) ou relatório PDF A4 pronto para arquivo e revisão.
              </p>
            </div>
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={exportingFormat !== null}
                onClick={async () => {
                  setExportingFormat('xlsx');
                  setError(null);
                  try {
                    const qs = new URLSearchParams({ format: 'xlsx' });
                    if (summaryYear) qs.set('year', summaryYear);
                    if (summaryTaxType) qs.set('taxType', summaryTaxType);
                    if (summaryStatus) qs.set('status', summaryStatus);
                    await downloadProtectedFile(
                      `/api/taxes/summary/export?${qs.toString()}`,
                      `resumo-fiscal-at-${summaryYear || 'todos'}.xlsx`
                    );
                    setSuccess('Resumo fiscal e obrigações AT exportado em Excel (.xlsx).');
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Erro ao exportar resumo em Excel.');
                  } finally {
                    setExportingFormat(null);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 disabled:opacity-50 min-h-[38px]"
              >
                <FileSpreadsheet className="w-3.5 h-3.5" aria-hidden="true" />
                {exportingFormat === 'xlsx' ? 'A gerar Excel...' : 'Exportar Resumo Excel (.xlsx)'}
              </button>
              <button
                type="button"
                disabled={exportingFormat !== null}
                onClick={async () => {
                  setExportingFormat('pdf');
                  setError(null);
                  try {
                    const qs = new URLSearchParams({ format: 'pdf' });
                    if (summaryYear) qs.set('year', summaryYear);
                    if (summaryTaxType) qs.set('taxType', summaryTaxType);
                    if (summaryStatus) qs.set('status', summaryStatus);
                    await downloadProtectedFile(
                      `/api/taxes/summary/export?${qs.toString()}`,
                      `resumo-fiscal-at-${summaryYear || 'todos'}.pdf`
                    );
                    setSuccess('Resumo fiscal e obrigações AT exportado em PDF (.pdf).');
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Erro ao exportar resumo em PDF.');
                  } finally {
                    setExportingFormat(null);
                  }
                }}
                className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 disabled:opacity-50 min-h-[38px]"
              >
                <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                {exportingFormat === 'pdf' ? 'A gerar PDF...' : 'Exportar Resumo PDF (.pdf)'}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2.5 pt-2 border-t border-slate-100">
            <label className="text-xs font-medium text-slate-600">
              Ano fiscal
              <select
                value={summaryYear}
                onChange={(e) => setSummaryYear(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs min-h-[36px]"
              >
                <option value="">Todos os anos</option>
                {[2027, 2026, 2025].map((y) => (
                  <option key={y} value={String(y)}>{y}</option>
                ))}
              </select>
            </label>
            <label className="text-xs font-medium text-slate-600">
              Imposto
              <select
                value={summaryTaxType}
                onChange={(e) => setSummaryTaxType(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs min-h-[36px]"
              >
                <option value="">Todos os impostos</option>
                {overview.applicableTaxTypes.map((k) => (
                  <option key={k} value={k}>{TAX_TYPE_LABELS[k]}</option>
                ))}
              </select>
            </label>
            <label className="text-xs font-medium text-slate-600">
              Estado
              <select
                value={summaryStatus}
                onChange={(e) => setSummaryStatus(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs min-h-[36px]"
              >
                <option value="">Todos os estados</option>
                <option value="por_preparar">Por preparar</option>
                <option value="preparado">Preparado</option>
                <option value="submetido">Submetido</option>
                <option value="pago">Pago</option>
              </select>
            </label>
          </div>
        </div>
      )}

      {error && <StateBanner tone="error" message={error} onDismiss={() => setError(null)} />}
      {success && <StateBanner tone="success" message={success} onDismiss={() => setSuccess(null)} />}

      {loading ? (
        <LoadingRows rows={5} />
      ) : !overview ? (
        <EmptyState title="Sem dados fiscais" description="Não foi possível carregar as obrigações fiscais." />
      ) : (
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
                    placeholder={taxType === 'ISPC' ? '2027-Q1' : taxType === 'IRPC' ? '2027' : '2027-01'}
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
                    <>
                      <button
                        type="button"
                        onClick={() =>
                          void downloadProtectedFile(
                            `/api/taxes/obligations/${selected.id}/export-pdf`,
                            `dossier-${selected.tax_type}-${selected.period_key}.pdf`
                          )
                            .then(() => setSuccess(`Dossier PDF de ${selected.tax_type} (${selected.period_key}) descarregado.`))
                            .catch((err) => setError(err instanceof Error ? err.message : 'Erro ao exportar dossier PDF.'))
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 min-h-[38px]"
                      >
                        <FileText className="w-3.5 h-3.5" aria-hidden="true" />
                        PDF
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          void downloadProtectedFile(
                            `/api/taxes/obligations/${selected.id}/export-xlsx`,
                            `dossier-${selected.tax_type}-${selected.period_key}.xlsx`
                          )
                            .then(() => setSuccess(`Dossier Excel de ${selected.tax_type} (${selected.period_key}) descarregado.`))
                            .catch((err) => setError(err instanceof Error ? err.message : 'Erro ao exportar dossier Excel.'))
                        }
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg hover:bg-emerald-100 min-h-[38px]"
                      >
                        <FileSpreadsheet className="w-3.5 h-3.5" aria-hidden="true" />
                        Excel
                      </button>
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
                        CSV
                      </button>
                    </>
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
                  <div className="flex items-center gap-2 shrink-0">
                    {selected.guide_file_id && (
                      <button
                        type="button"
                        onClick={() =>
                          void downloadProtectedFile(
                            `/api/files/${selected.guide_file_id}`,
                            selected.guide_file_name ?? `guia-${selected.tax_type}-${selected.period_key}.pdf`
                          )
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-2 font-medium text-brand-700 border border-brand-200 rounded-lg hover:bg-brand-50"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Descarregar
                      </button>
                    )}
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
                  <div className="flex items-center gap-2 shrink-0">
                    {selected.receipt_file_id && (
                      <button
                        type="button"
                        onClick={() =>
                          void downloadProtectedFile(
                            `/api/files/${selected.receipt_file_id}`,
                            selected.receipt_file_name ?? `comprovativo-${selected.tax_type}-${selected.period_key}.pdf`
                          )
                        }
                        className="inline-flex items-center gap-1 px-2.5 py-2 font-medium text-brand-700 border border-brand-200 rounded-lg hover:bg-brand-50"
                      >
                        <Download className="w-3.5 h-3.5" />
                        Descarregar
                      </button>
                    )}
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
      )}

      <CalculationModal explanation={explanation} onClose={() => setExplanation(null)} />
    </div>
  );
}
