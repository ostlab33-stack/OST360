import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  AlertTriangle,
  Calculator,
  CheckCircle2,
  Download,
  FileText,
  ListChecks,
  Lock,
  Plus,
  Printer,
  RefreshCw,
  Trash2,
  UserCheck,
  X,
} from 'lucide-react';
import {
  PAYROLL_ITEM_TYPES,
  PAYROLL_ITEM_TYPE_LABELS,
  PAYROLL_RUN_STATUS_LABELS,
  type PayrollItemRecord,
  type PayrollItemType,
  type PayrollLineRecord,
  type PayrollRunRecord,
} from '../../shared/payrollSchemas.ts';
import type { CalculationExplanation, SessionContext } from '../../shared/types.ts';
import { formatDateMz, formatMzn } from '../../shared/mozambiqueTaxEngine.ts';
import { apiRequest, downloadProtectedFile } from '../lib/api.ts';
import { CalculationModal, EmptyState, LoadingRows, SectionHeader, StateBanner } from './ui.tsx';

export type PayrollTab = 'folhas' | 'rubricas' | 'mapas' | 'portal';

interface AdjustmentRow {
  id: string;
  employee_id: string;
  employee_name: string;
  employee_code: string;
  payroll_item_id: string;
  item_code: string;
  item_name: string;
  kind: 'earning' | 'deduction';
  subject_to_irps: boolean;
  subject_to_inss: boolean;
  amount: string;
  notes: string | null;
}

interface RunDetailResponse {
  run: PayrollRunRecord;
  lines: PayrollLineRecord[];
  adjustments: AdjustmentRow[];
  attendanceClosure: { id: string; period_month: string; closed_at: string } | null;
  activeEmployees: Array<{ id: string; employee_code: string; full_name: string; base_salary: string }>;
}

interface PrintablePayslip extends PayrollLineRecord {
  period_month: string;
  run_type: 'regular' | 'rectification';
  run_status: string;
  closed_at: string | null;
  paid_at: string | null;
  company_name: string;
  company_nuit: string;
  company_address: string | null;
  company_province: string | null;
}

interface AnnualStatementResponse {
  year: number;
  employee: {
    id: string;
    employee_code: string;
    full_name: string;
    nuit: string | null;
    inss_number: string | null;
    department_name: string | null;
    company_name: string;
    company_nuit: string;
    company_address: string | null;
    company_province: string | null;
  };
  months: Array<{
    period_month: string;
    run_type: string;
    gross_total: string;
    irps_taxable_base: string;
    irps_amount: string;
    inss_employee: string;
    inss_employer: string;
    other_deductions: string;
    net_total: string;
  }>;
  totals: {
    gross: number;
    irpsTaxable: number;
    irps: number;
    inssEmployee: number;
    inssEmployer: number;
    otherDeductions: number;
    net: number;
  };
  generatedAt: string;
}

interface MyPayslipsResponse {
  linkedEmployee: {
    id: string;
    employee_code: string;
    full_name: string;
    nuit: string | null;
    inss_number: string | null;
  } | null;
  payslips: Array<
    PayrollLineRecord & {
      period_month: string;
      run_type: 'regular' | 'rectification';
      run_status: string;
      closed_at: string | null;
      paid_at: string | null;
    }
  >;
  emailDeliveryStatus: string;
}

export function PayrollView({
  session,
  activeTab,
  onTabChange,
}: {
  session: SessionContext;
  activeTab: PayrollTab;
  onTabChange: (tab: PayrollTab) => void;
}) {
  const isEmployeeOnly = session.membership?.role === 'colaborador';
  const perms = session.permissions?.salarios;

  const effectiveTab: PayrollTab = isEmployeeOnly ? 'portal' : activeTab;

  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error' | 'warning' | 'info'; text: string } | null>(null);
  const [calcModal, setCalcModal] = useState<CalculationExplanation | null>(null);
  const [printablePayslip, setPrintablePayslip] = useState<PrintablePayslip | null>(null);

  // Dados de gestao
  const [runs, setRuns] = useState<PayrollRunRecord[]>([]);
  const [selectedRunId, setSelectedRunId] = useState<string | null>(null);
  const [runDetail, setRunDetail] = useState<RunDetailResponse | null>(null);
  const [items, setItems] = useState<PayrollItemRecord[]>([]);
  const [employeesForMap, setEmployeesForMap] = useState<Array<{ id: string; employee_code: string; full_name: string }>>([]);

  // Formularios
  const [newRunForm, setNewRunForm] = useState({
    period_month: new Date().toISOString().slice(0, 7),
    notes: '',
  });
  const [adjForm, setAdjForm] = useState({
    employee_id: '',
    payroll_item_id: '',
    amount: '',
    notes: '',
  });
  const [itemForm, setItemForm] = useState({
    code: '',
    name: '',
    item_type: 'subsidio' as PayrollItemType,
    kind: 'earning' as 'earning' | 'deduction',
    subject_to_irps: true,
    subject_to_inss: false,
    is_regular: true,
  });

  // Mapas e declaracao anual
  const [mapRunId, setMapRunId] = useState<string>('');
  const [statementEmpId, setStatementEmpId] = useState<string>('');
  const [statementYear, setStatementYear] = useState<string>(String(new Date().getFullYear()));
  const [annualStatement, setAnnualStatement] = useState<AnnualStatementResponse | null>(null);

  // Portal do colaborador
  const [portalData, setPortalData] = useState<MyPayslipsResponse | null>(null);

  const tabs: Array<{ key: PayrollTab; label: string; icon: typeof Calculator }> = isEmployeeOnly
    ? [{ key: 'portal', label: 'Os meus recibos', icon: UserCheck }]
    : [
        { key: 'folhas', label: 'Processamento mensal', icon: Calculator },
        { key: 'rubricas', label: 'Rubricas', icon: ListChecks },
        { key: 'mapas', label: 'Mapas e declarações', icon: Download },
        { key: 'portal', label: 'Portal do colaborador', icon: UserCheck },
      ];

  const loadRunsAndItems = useCallback(async () => {
    if (isEmployeeOnly) return;
    setLoading(true);
    try {
      const [runsData, itemsData] = await Promise.all([
        apiRequest<PayrollRunRecord[]>('/api/payroll/runs'),
        apiRequest<PayrollItemRecord[]>('/api/payroll/items'),
      ]);
      setRuns(runsData);
      setItems(itemsData);
      if (runsData.length > 0) {
        setSelectedRunId((prev) => prev ?? runsData[0].id);
        setMapRunId((prev) => prev || runsData[0].id);
      }
      if (itemsData.length > 0) {
        setAdjForm((prev) => (prev.payroll_item_id ? prev : { ...prev, payroll_item_id: itemsData[0].id }));
      }
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao carregar dados salariais.' });
    } finally {
      setLoading(false);
    }
  }, [isEmployeeOnly]);

  const loadRunDetail = useCallback(async (runId: string) => {
    try {
      const detail = await apiRequest<RunDetailResponse>(`/api/payroll/runs/${runId}`);
      setRunDetail(detail);
      setEmployeesForMap(detail.activeEmployees.map((e) => ({ id: e.id, employee_code: e.employee_code, full_name: e.full_name })));
      if (detail.activeEmployees.length > 0) {
        setAdjForm((prev) => (prev.employee_id ? prev : { ...prev, employee_id: detail.activeEmployees[0].id }));
        setStatementEmpId((prev) => prev || detail.activeEmployees[0].id);
      }
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao carregar detalhe da folha.' });
    }
  }, []);

  const loadPortal = useCallback(async () => {
    setLoading(true);
    try {
      const data = await apiRequest<MyPayslipsResponse>('/api/payroll/my-payslips');
      setPortalData(data);
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao carregar recibos.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (effectiveTab === 'portal') {
      void loadPortal();
    } else {
      void loadRunsAndItems();
    }
  }, [effectiveTab, loadPortal, loadRunsAndItems]);

  useEffect(() => {
    if (!isEmployeeOnly && selectedRunId && (effectiveTab === 'folhas' || effectiveTab === 'mapas')) {
      void loadRunDetail(selectedRunId);
    }
  }, [effectiveTab, isEmployeeOnly, loadRunDetail, selectedRunId]);

  // Se entrar directo em Mapas sem folha seleccionada, tenta carregar lista de colaboradores via RH
  useEffect(() => {
    if (!isEmployeeOnly && effectiveTab === 'mapas' && employeesForMap.length === 0) {
      void apiRequest<{ employees: Array<{ id: string; employee_code: string; full_name: string }> }>('/api/hr/employees')
        .then((res) => {
          setEmployeesForMap(res.employees);
          if (res.employees.length > 0) {
            setStatementEmpId((prev) => prev || res.employees[0].id);
          }
        })
        .catch(() => undefined);
    }
  }, [effectiveTab, employeesForMap.length, isEmployeeOnly]);

  async function handleCreateRun(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      const created = await apiRequest<PayrollRunRecord>('/api/payroll/runs', {
        method: 'POST',
        body: JSON.stringify({
          period_month: newRunForm.period_month,
          run_type: 'regular',
          notes: newRunForm.notes || null,
        }),
      });
      setMessage({ tone: 'success', text: `Folha ${created.period_month} criada em rascunho.` });
      setNewRunForm({ ...newRunForm, notes: '' });
      setSelectedRunId(created.id);
      await loadRunsAndItems();
      await loadRunDetail(created.id);
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao criar folha.' });
    }
  }

  async function handleRectify(sourceRun: PayrollRunRecord) {
    setMessage(null);
    try {
      const created = await apiRequest<PayrollRunRecord>('/api/payroll/runs', {
        method: 'POST',
        body: JSON.stringify({
          period_month: sourceRun.period_month,
          run_type: 'rectification',
          rectifies_run_id: sourceRun.id,
          notes: `Rectificação da folha ${sourceRun.period_month}`,
        }),
      });
      setMessage({ tone: 'success', text: `Folha de rectificação criada para ${created.period_month}.` });
      setSelectedRunId(created.id);
      await loadRunsAndItems();
      await loadRunDetail(created.id);
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao criar rectificação.' });
    }
  }

  async function handleRunAction(runId: string, action: 'calculate' | 'submit-review' | 'approve' | 'close' | 'mark-paid') {
    setMessage(null);
    try {
      const res = await apiRequest<{ singleUserOverride?: boolean }>(`/api/payroll/runs/${runId}/${action}`, {
        method: 'POST',
      });
      const labels: Record<typeof action, string> = {
        calculate: 'Folha calculada com sucesso.',
        'submit-review': 'Folha submetida para revisão.',
        approve: res.singleUserOverride
          ? 'Folha aprovada (excepção de utilizador único registada em auditoria).'
          : 'Folha aprovada com sucesso.',
        close: 'Folha fechada e tornada imutável. Recibos disponíveis no Portal do Colaborador.',
        'mark-paid': 'Folha marcada como paga.',
      };
      setMessage({ tone: 'success', text: labels[action] });
      await loadRunsAndItems();
      await loadRunDetail(runId);
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Não foi possível concluir a operação.' });
    }
  }

  async function handleAddAdjustment(e: FormEvent) {
    e.preventDefault();
    if (!selectedRunId) return;
    setMessage(null);
    try {
      await apiRequest(`/api/payroll/runs/${selectedRunId}/adjustments`, {
        method: 'POST',
        body: JSON.stringify({
          employee_id: adjForm.employee_id,
          payroll_item_id: adjForm.payroll_item_id,
          amount: Number(adjForm.amount),
          notes: adjForm.notes || null,
        }),
      });
      setAdjForm({ ...adjForm, amount: '', notes: '' });
      setMessage({ tone: 'success', text: 'Lançamento variável adicionado. Recalcule a folha para actualizar totais.' });
      await loadRunDetail(selectedRunId);
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao registar lançamento.' });
    }
  }

  async function handleDeleteAdjustment(adjId: string) {
    if (!selectedRunId) return;
    setMessage(null);
    try {
      await apiRequest(`/api/payroll/runs/${selectedRunId}/adjustments/${adjId}`, { method: 'DELETE' });
      await loadRunDetail(selectedRunId);
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao remover lançamento.' });
    }
  }

  async function handleCreateItem(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      await apiRequest('/api/payroll/items', {
        method: 'POST',
        body: JSON.stringify(itemForm),
      });
      setItemForm({
        code: '',
        name: '',
        item_type: 'subsidio',
        kind: 'earning',
        subject_to_irps: true,
        subject_to_inss: false,
        is_regular: true,
      });
      setMessage({ tone: 'success', text: 'Rubrica criada.' });
      await loadRunsAndItems();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao criar rubrica.' });
    }
  }

  async function handleSeedDefaultItems() {
    setMessage(null);
    try {
      const r = await apiRequest<{ createdCount: number }>('/api/payroll/items/seed-defaults', { method: 'POST' });
      setMessage({
        tone: 'success',
        text: r.createdCount > 0 ? `${r.createdCount} rubricas padrão adicionadas.` : 'As rubricas padrão já existem.',
      });
      await loadRunsAndItems();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao carregar rubricas padrão.' });
    }
  }

  async function handleOpenPayslip(lineId: string) {
    setMessage(null);
    try {
      const line = await apiRequest<PrintablePayslip>(`/api/payroll/lines/${lineId}`);
      setPrintablePayslip(line);
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao abrir recibo.' });
    }
  }

  async function handleDownloadMap(type: 'bank_csv' | 'mobile_money_csv' | 'inss_csv' | 'irps_csv') {
    if (!mapRunId) return;
    setMessage(null);
    const run = runs.find((r) => r.id === mapRunId);
    const names = {
      bank_csv: `ost-mapa-bancario-${run?.period_month ?? 'mes'}.csv`,
      mobile_money_csv: `ost-mapa-carteiras-moveis-${run?.period_month ?? 'mes'}.csv`,
      inss_csv: `ost-mapa-inss-${run?.period_month ?? 'mes'}.csv`,
      irps_csv: `ost-mapa-irps-${run?.period_month ?? 'mes'}.csv`,
    };
    try {
      await downloadProtectedFile(`/api/payroll/runs/${mapRunId}/export/${type}`, names[type]);
      setMessage({ tone: 'success', text: `Ficheiro ${names[type]} descarregado.` });
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao exportar mapa.' });
    }
  }

  async function handleLoadAnnualStatement(empId: string, year: string) {
    if (!empId) return;
    setMessage(null);
    try {
      const data = await apiRequest<AnnualStatementResponse>(
        `/api/payroll/annual-statement/${empId}?year=${encodeURIComponent(year)}`
      );
      setAnnualStatement(data);
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao gerar declaração anual.' });
    }
  }

  const runEditable = runDetail ? ['draft', 'calculated', 'in_review'].includes(runDetail.run.status) : false;

  return (
    <div className="space-y-6">
      <div className="print:hidden space-y-6">
        <SectionHeader
          title="Salários"
          subtitle="Processamento mensal, IRPS (Lei 11/2025), INSS (3% + 4%), recibos PDF, mapas e portal do colaborador."
        />

        {/* Navegacao de separadores */}
        <div className="flex flex-wrap gap-1 border-b border-slate-200">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = effectiveTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => onTabChange(tab.key)}
                className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors min-h-[44px] ${
                  active
                    ? 'border-brand-700 text-brand-800'
                    : 'border-transparent text-slate-600 hover:text-slate-900 hover:border-slate-300'
                }`}
              >
                <Icon className="w-4 h-4" aria-hidden="true" />
                {tab.label}
              </button>
            );
          })}
        </div>

        {message && (
          <StateBanner tone={message.tone} message={message.text} onDismiss={() => setMessage(null)} />
        )}

        {/* TAB 1: PROCESSAMENTO MENSAL */}
        {effectiveTab === 'folhas' && (
          <div className="space-y-6">
            <StateBanner
              tone="info"
              message="A ligação automática à Tesouraria e à Contabilidade está activa (requer contas configuradas em Tesouraria e Contabilidade → Ligação ERP). As folhas fechadas e pagas ficam protegidas; correcções fazem-se por folha de rectificação."
            />

            {perms?.can_create && (
              <form
                onSubmit={(e) => void handleCreateRun(e)}
                className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-end gap-4"
              >
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1" htmlFor="new-run-month">
                    Período (AAAA-MM)
                  </label>
                  <input
                    id="new-run-month"
                    type="month"
                    required
                    value={newRunForm.period_month}
                    onChange={(e) => setNewRunForm({ ...newRunForm, period_month: e.target.value })}
                    className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[42px]"
                  />
                </div>
                <div className="flex-1 min-w-0">
                  <label className="block text-xs font-medium text-slate-700 mb-1" htmlFor="new-run-notes">
                    Observações (opcional)
                  </label>
                  <input
                    id="new-run-notes"
                    type="text"
                    value={newRunForm.notes}
                    onChange={(e) => setNewRunForm({ ...newRunForm, notes: e.target.value })}
                    placeholder="Ex.: Processamento regular de salários"
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[42px]"
                  />
                </div>
                <button
                  type="submit"
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[42px] shrink-0"
                >
                  <Plus className="w-4 h-4" />
                  Nova folha mensal
                </button>
              </form>
            )}

            {loading ? (
              <LoadingRows rows={4} />
            ) : runs.length === 0 ? (
              <EmptyState
                title="Ainda não existem folhas de salários"
                description="Crie a primeira folha mensal acima. Certifique-se de que existem colaboradores activos na área Pessoas."
              />
            ) : (
              <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="text-left px-4 py-3 font-semibold">Período</th>
                      <th className="text-left px-4 py-3 font-semibold">Tipo</th>
                      <th className="text-left px-4 py-3 font-semibold">Estado</th>
                      <th className="text-right px-4 py-3 font-semibold">Colab.</th>
                      <th className="text-right px-4 py-3 font-semibold">Alertas</th>
                      <th className="text-right px-4 py-3 font-semibold">Bruto</th>
                      <th className="text-right px-4 py-3 font-semibold">IRPS</th>
                      <th className="text-right px-4 py-3 font-semibold">Líquido</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {runs.map((run) => {
                      const isSelected = run.id === selectedRunId;
                      return (
                        <tr
                          key={run.id}
                          onClick={() => setSelectedRunId(run.id)}
                          className={`cursor-pointer transition-colors ${isSelected ? 'bg-brand-50/60' : 'hover:bg-slate-50'}`}
                        >
                          <td className="px-4 py-3 font-mono font-medium text-slate-900 whitespace-nowrap">{run.period_month}</td>
                          <td className="px-4 py-3 text-slate-700 whitespace-nowrap">
                            {run.run_type === 'regular' ? 'Regular' : 'Rectificação'}
                          </td>
                          <td className="px-4 py-3 whitespace-nowrap">
                            <span
                              className={
                                run.status === 'closed' || run.status === 'paid'
                                  ? 'text-emerald-700 font-semibold'
                                  : run.status === 'approved'
                                  ? 'text-brand-800 font-semibold'
                                  : 'text-slate-700'
                              }
                            >
                              {PAYROLL_RUN_STATUS_LABELS[run.status]}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">{run.employee_count}</td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums">
                            <span className={run.alerts_count > 0 ? 'text-amber-700 font-semibold' : 'text-slate-400'}>
                              {run.alerts_count}
                            </span>
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-900 whitespace-nowrap">{formatMzn(Number(run.total_gross))}</td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700 whitespace-nowrap">{formatMzn(Number(run.total_irps))}</td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-slate-900 whitespace-nowrap">{formatMzn(Number(run.total_net))}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}

            {/* DETALHE DA FOLHA SELECCIONADA */}
            {runDetail && (
              <div className="space-y-5 pt-2">
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                  <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                    <div>
                      <h3 className="text-lg font-semibold text-slate-900">
                        Folha {runDetail.run.period_month} · {runDetail.run.run_type === 'regular' ? 'Regular' : 'Rectificação'}
                      </h3>
                      <p className="text-xs text-slate-600 mt-0.5">
                        Estado: <strong className="text-slate-900">{PAYROLL_RUN_STATUS_LABELS[runDetail.run.status]}</strong>
                        {' · '}Assiduidade:{' '}
                        {runDetail.attendanceClosure ? (
                          <span className="text-emerald-700 font-semibold">Fechada</span>
                        ) : (
                          <span className="text-amber-700 font-medium">Ainda aberta (recomenda-se fechar em Pessoas)</span>
                        )}
                      </p>
                    </div>

                    <div className="flex flex-wrap gap-2">
                      {perms?.can_edit && ['draft', 'calculated', 'in_review'].includes(runDetail.run.status) && (
                        <button
                          type="button"
                          onClick={() => void handleRunAction(runDetail.run.id, 'calculate')}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[40px]"
                        >
                          <RefreshCw className="w-3.5 h-3.5" />
                          {runDetail.run.status === 'draft' ? 'Calcular folha' : 'Recalcular'}
                        </button>
                      )}
                      {perms?.can_edit && runDetail.run.status === 'calculated' && (
                        <button
                          type="button"
                          onClick={() => void handleRunAction(runDetail.run.id, 'submit-review')}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-slate-800 border border-slate-300 rounded-lg hover:bg-slate-50 min-h-[40px]"
                        >
                          <AlertTriangle className="w-3.5 h-3.5" />
                          Submeter revisão
                        </button>
                      )}
                      {perms?.can_approve && runDetail.run.status === 'in_review' && (
                        <button
                          type="button"
                          onClick={() => void handleRunAction(runDetail.run.id, 'approve')}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 min-h-[40px]"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Aprovar folha
                        </button>
                      )}
                      {perms?.can_approve && runDetail.run.status === 'approved' && (
                        <button
                          type="button"
                          onClick={() => void handleRunAction(runDetail.run.id, 'close')}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 min-h-[40px]"
                        >
                          <Lock className="w-3.5 h-3.5" />
                          Fechar (imutável)
                        </button>
                      )}
                      {perms?.can_approve && runDetail.run.status === 'closed' && (
                        <button
                          type="button"
                          onClick={() => void handleRunAction(runDetail.run.id, 'mark-paid')}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800 min-h-[40px]"
                        >
                          <CheckCircle2 className="w-3.5 h-3.5" />
                          Marcar como paga
                        </button>
                      )}
                      {perms?.can_create && ['closed', 'paid'].includes(runDetail.run.status) && (
                        <button
                          type="button"
                          onClick={() => void handleRectify(runDetail.run)}
                          className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-brand-800 border border-brand-300 rounded-lg hover:bg-brand-50 min-h-[40px]"
                        >
                          <FileText className="w-3.5 h-3.5" />
                          Rectificar folha
                        </button>
                      )}
                    </div>
                  </div>

                  {/* Totais reais da folha */}
                  <div className="grid grid-cols-2 lg:grid-cols-5 gap-4 pt-3 border-t border-slate-100 text-xs">
                    <div>
                      <p className="text-slate-500">Total bruto</p>
                      <p className="mt-1 font-mono tabular-nums text-base font-semibold text-slate-900">{formatMzn(Number(runDetail.run.total_gross))}</p>
                    </div>
                    <div>
                      <p className="text-slate-500">IRPS retido (dia 20)</p>
                      <p className="mt-1 font-mono tabular-nums text-base font-semibold text-slate-900">{formatMzn(Number(runDetail.run.total_irps))}</p>
                    </div>
                    <div>
                      <p className="text-slate-500">INSS trabalhador 3%</p>
                      <p className="mt-1 font-mono tabular-nums text-base font-semibold text-slate-900">{formatMzn(Number(runDetail.run.total_inss_employee))}</p>
                    </div>
                    <div>
                      <p className="text-slate-500">INSS empresa 4% (dia 10)</p>
                      <p className="mt-1 font-mono tabular-nums text-base font-semibold text-slate-900">{formatMzn(Number(runDetail.run.total_inss_employer))}</p>
                    </div>
                    <div>
                      <p className="text-slate-500">Total líquido</p>
                      <p className="mt-1 font-mono tabular-nums text-base font-bold text-brand-800">{formatMzn(Number(runDetail.run.total_net))}</p>
                    </div>
                  </div>
                </div>

                {/* Lancamentos variaveis (antes da aprovacao/fecho) */}
                {runEditable && perms?.can_edit && (
                  <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                    <h4 className="text-sm font-semibold text-slate-900">Lançamentos variáveis desta folha</h4>
                    {items.length === 0 || runDetail.activeEmployees.length === 0 ? (
                      <p className="text-xs text-slate-600">
                        Para adicionar abonos ou descontos variáveis, certifique-se de que existem colaboradores activos e rubricas configuradas no separador Rubricas.
                      </p>
                    ) : (
                      <form onSubmit={(e) => void handleAddAdjustment(e)} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">Colaborador</label>
                          <select
                            value={adjForm.employee_id}
                            onChange={(e) => setAdjForm({ ...adjForm, employee_id: e.target.value })}
                            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]"
                          >
                            {runDetail.activeEmployees.map((emp) => (
                              <option key={emp.id} value={emp.id}>{emp.full_name}</option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">Rubrica</label>
                          <select
                            value={adjForm.payroll_item_id}
                            onChange={(e) => setAdjForm({ ...adjForm, payroll_item_id: e.target.value })}
                            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]"
                          >
                            {items.map((item) => (
                              <option key={item.id} value={item.id}>
                                {item.name} ({item.kind === 'earning' ? '+' : '−'})
                              </option>
                            ))}
                          </select>
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">Valor (MZN)</label>
                          <input
                            type="number"
                            step="0.01"
                            min="0.01"
                            required
                            value={adjForm.amount}
                            onChange={(e) => setAdjForm({ ...adjForm, amount: e.target.value })}
                            className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]"
                          />
                        </div>
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">Nota</label>
                          <input
                            type="text"
                            value={adjForm.notes}
                            onChange={(e) => setAdjForm({ ...adjForm, notes: e.target.value })}
                            placeholder="Opcional"
                            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]"
                          />
                        </div>
                        <button
                          type="submit"
                          className="px-3.5 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[40px]"
                        >
                          Adicionar
                        </button>
                      </form>
                    )}

                    {runDetail.adjustments.length > 0 && (
                      <ul className="divide-y divide-slate-100 border border-slate-200 rounded-lg text-xs">
                        {runDetail.adjustments.map((adj) => (
                          <li key={adj.id} className="px-3.5 py-2.5 flex items-center justify-between gap-3">
                            <div>
                              <span className="font-medium text-slate-900">{adj.employee_name}</span>
                              {' · '}
                              <span className="text-slate-700">{adj.item_name}</span>
                              {adj.notes ? <span className="text-slate-500"> ({adj.notes})</span> : null}
                            </div>
                            <div className="flex items-center gap-3 shrink-0">
                              <span className="font-mono tabular-nums text-slate-900">
                                {adj.kind === 'earning' ? '+' : '−'}{formatMzn(Number(adj.amount))}
                              </span>
                              <button
                                type="button"
                                onClick={() => void handleDeleteAdjustment(adj.id)}
                                className="p-1.5 text-slate-500 hover:text-red-700"
                                aria-label="Remover lançamento"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            </div>
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>
                )}

                {/* Tabela de recibos calculados */}
                {runDetail.lines.length === 0 ? (
                  <EmptyState
                    title="Folha ainda sem linhas calculadas"
                    description="Clique em «Calcular folha» para apurar salários proporcionais, faltas, horas extra, IRPS e INSS."
                  />
                ) : (
                  <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                        <tr>
                          <th className="text-left px-4 py-3 font-semibold">Colaborador</th>
                          <th className="text-right px-4 py-3 font-semibold">Bruto</th>
                          <th className="text-right px-4 py-3 font-semibold">IRPS</th>
                          <th className="text-right px-4 py-3 font-semibold">INSS 3%</th>
                          <th className="text-right px-4 py-3 font-semibold">Outros desc.</th>
                          <th className="text-right px-4 py-3 font-semibold">Líquido</th>
                          <th className="text-left px-4 py-3 font-semibold">Alertas</th>
                          <th className="text-right px-4 py-3 font-semibold">Acções</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {runDetail.lines.map((line) => {
                          const alerts = Array.isArray(line.alerts_json) ? line.alerts_json : [];
                          return (
                            <tr key={line.id} className="hover:bg-slate-50/70">
                              <td className="px-4 py-3">
                                <p className="font-medium text-slate-900">{line.employee_name}</p>
                                <p className="text-xs text-slate-500">
                                  {line.employee_code} · {line.dependents_count} dep. · {Number(line.worked_days)} d
                                </p>
                              </td>
                              <td className="px-4 py-3 text-right font-mono tabular-nums whitespace-nowrap">{formatMzn(Number(line.gross_total))}</td>
                              <td className="px-4 py-3 text-right font-mono tabular-nums whitespace-nowrap text-slate-700">{formatMzn(Number(line.irps_amount))}</td>
                              <td className="px-4 py-3 text-right font-mono tabular-nums whitespace-nowrap text-slate-700">{formatMzn(Number(line.inss_employee))}</td>
                              <td className="px-4 py-3 text-right font-mono tabular-nums whitespace-nowrap text-slate-700">{formatMzn(Number(line.other_deductions))}</td>
                              <td className="px-4 py-3 text-right font-mono tabular-nums whitespace-nowrap font-semibold text-slate-900">{formatMzn(Number(line.net_total))}</td>
                              <td className="px-4 py-3 text-xs max-w-[220px]">
                                {alerts.length === 0 ? (
                                  <span className="text-slate-400">Sem alertas</span>
                                ) : (
                                  <span className="text-amber-800">{alerts.length} alerta(s)</span>
                                )}
                              </td>
                              <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                                <button
                                  type="button"
                                  onClick={() => setCalcModal(line.explanation_json as unknown as CalculationExplanation)}
                                  className="text-xs font-medium text-brand-700 hover:underline"
                                >
                                  Cálculo
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleOpenPayslip(line.id)}
                                  className="text-xs font-medium text-slate-700 hover:underline"
                                >
                                  Recibo PDF
                                </button>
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
          </div>
        )}

        {/* TAB 2: RUBRICAS */}
        {effectiveTab === 'rubricas' && (
          <div className="space-y-6">
            {perms?.can_create && (
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <h3 className="text-sm font-semibold text-slate-900">Nova rubrica salarial</h3>
                  <button
                    type="button"
                    onClick={() => void handleSeedDefaultItems()}
                    className="text-xs font-semibold text-brand-700 border border-brand-200 px-3 py-2 rounded-lg hover:bg-brand-50 min-h-[38px]"
                  >
                    Carregar rubricas padrão
                  </button>
                </div>

                <form onSubmit={(e) => void handleCreateItem(e)} className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Código</label>
                    <input
                      type="text"
                      required
                      value={itemForm.code}
                      onChange={(e) => setItemForm({ ...itemForm, code: e.target.value })}
                      placeholder="Ex.: SUB_ALIM"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Nome</label>
                    <input
                      type="text"
                      required
                      value={itemForm.name}
                      onChange={(e) => setItemForm({ ...itemForm, name: e.target.value })}
                      placeholder="Subsídio de alimentação"
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]"
                    />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Categoria</label>
                    <select
                      value={itemForm.item_type}
                      onChange={(e) => setItemForm({ ...itemForm, item_type: e.target.value as PayrollItemType })}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]"
                    >
                      {PAYROLL_ITEM_TYPES.map((t) => (
                        <option key={t} value={t}>{PAYROLL_ITEM_TYPE_LABELS[t]}</option>
                      ))}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Natureza</label>
                    <select
                      value={itemForm.kind}
                      onChange={(e) => setItemForm({ ...itemForm, kind: e.target.value as 'earning' | 'deduction' })}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]"
                    >
                      <option value="earning">Abono (+)</option>
                      <option value="deduction">Desconto (−)</option>
                    </select>
                  </div>
                  <label className="flex items-center gap-2 text-xs text-slate-700 min-h-[38px]">
                    <input
                      type="checkbox"
                      checked={itemForm.subject_to_irps}
                      onChange={(e) => setItemForm({ ...itemForm, subject_to_irps: e.target.checked })}
                    />
                    Sujeito a IRPS
                  </label>
                  <label className="flex items-center gap-2 text-xs text-slate-700 min-h-[38px]">
                    <input
                      type="checkbox"
                      checked={itemForm.subject_to_inss}
                      onChange={(e) => setItemForm({ ...itemForm, subject_to_inss: e.target.checked })}
                    />
                    Sujeito a INSS
                  </label>
                  <label className="flex items-center gap-2 text-xs text-slate-700 min-h-[38px]">
                    <input
                      type="checkbox"
                      checked={itemForm.is_regular}
                      onChange={(e) => setItemForm({ ...itemForm, is_regular: e.target.checked })}
                    />
                    Carácter regular
                  </label>
                  <button
                    type="submit"
                    className="px-4 py-2 text-sm font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[40px]"
                  >
                    Criar rubrica
                  </button>
                </form>
              </div>
            )}

            {items.length === 0 ? (
              <EmptyState
                title="Sem rubricas salariais configuradas"
                description="Adicione rubricas personalizadas ou carregue as rubricas padrão para subsídios, bónus, adiantamentos e descontos."
              />
            ) : (
              <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="text-left px-4 py-3 font-semibold">Código</th>
                      <th className="text-left px-4 py-3 font-semibold">Nome</th>
                      <th className="text-left px-4 py-3 font-semibold">Natureza</th>
                      <th className="text-left px-4 py-3 font-semibold">IRPS</th>
                      <th className="text-left px-4 py-3 font-semibold">INSS</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {items.map((item) => (
                      <tr key={item.id}>
                        <td className="px-4 py-3 font-mono text-xs text-slate-800">{item.code}</td>
                        <td className="px-4 py-3 text-slate-900 font-medium">{item.name}</td>
                        <td className="px-4 py-3 text-slate-700">{item.kind === 'earning' ? 'Abono (+)' : 'Desconto (−)'}</td>
                        <td className="px-4 py-3 text-xs text-slate-700">{item.subject_to_irps ? 'Sujeito' : 'Isento'}</td>
                        <td className="px-4 py-3 text-xs text-slate-700">{item.subject_to_inss ? 'Sujeito' : 'Isento'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* TAB 3: MAPAS E DECLARACAO ANUAL */}
        {effectiveTab === 'mapas' && (
          <div className="space-y-6">
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <h3 className="text-sm font-semibold text-slate-900">Exportar mapas da folha mensal (CSV)</h3>
              <p className="text-xs text-slate-600">
                Prazo legal INSS (3% + 4%): até ao dia 10 do mês seguinte. Prazo legal IRPS: até ao dia 20 do mês seguinte.
              </p>
              <div className="flex flex-col sm:flex-row sm:items-end gap-3">
                <div className="w-full sm:w-64">
                  <label className="block text-xs font-medium text-slate-700 mb-1">Folha salarial</label>
                  <select
                    value={mapRunId}
                    onChange={(e) => setMapRunId(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[42px]"
                  >
                    {runs.length === 0 && <option value="">Sem folhas</option>}
                    {runs.map((r) => (
                      <option key={r.id} value={r.id}>
                        {r.period_month} · {r.run_type === 'regular' ? 'Regular' : 'Rectificação'} ({PAYROLL_RUN_STATUS_LABELS[r.status]})
                      </option>
                    ))}
                  </select>
                </div>
                <button
                  type="button"
                  disabled={!mapRunId}
                  onClick={() => void handleDownloadMap('bank_csv')}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-800 border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50 min-h-[42px]"
                >
                  <Download className="w-3.5 h-3.5" />
                  Mapa bancário CSV
                </button>
                <button
                  type="button"
                  disabled={!mapRunId}
                  onClick={() => void handleDownloadMap('mobile_money_csv')}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-800 border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50 min-h-[42px]"
                >
                  <Download className="w-3.5 h-3.5" />
                  Carteiras móveis CSV
                </button>
                <button
                  type="button"
                  disabled={!mapRunId}
                  onClick={() => void handleDownloadMap('inss_csv')}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-slate-800 border border-slate-300 rounded-lg hover:bg-slate-50 disabled:opacity-50 min-h-[42px]"
                >
                  <Download className="w-3.5 h-3.5" />
                  Mapa INSS (dia 10)
                </button>
                <button
                  type="button"
                  disabled={!mapRunId}
                  onClick={() => void handleDownloadMap('irps_csv')}
                  className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 disabled:opacity-50 min-h-[42px]"
                >
                  <Download className="w-3.5 h-3.5" />
                  Mapa IRPS (dia 20)
                </button>
              </div>
            </div>

            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <h3 className="text-sm font-semibold text-slate-900">Declaração anual de rendimentos por colaborador</h3>
              <div className="flex flex-col sm:flex-row sm:items-end gap-3">
                <div className="flex-1">
                  <label className="block text-xs font-medium text-slate-700 mb-1">Colaborador</label>
                  <select
                    value={statementEmpId}
                    onChange={(e) => setStatementEmpId(e.target.value)}
                    className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[42px]"
                  >
                    {employeesForMap.length === 0 && <option value="">Sem colaboradores activos</option>}
                    {employeesForMap.map((emp) => (
                      <option key={emp.id} value={emp.id}>{emp.employee_code} · {emp.full_name}</option>
                    ))}
                  </select>
                </div>
                <div className="w-32">
                  <label className="block text-xs font-medium text-slate-700 mb-1">Ano</label>
                  <input
                    type="number"
                    min="2020"
                    max="2100"
                    value={statementYear}
                    onChange={(e) => setStatementYear(e.target.value)}
                    className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[42px]"
                  />
                </div>
                <button
                  type="button"
                  disabled={!statementEmpId}
                  onClick={() => void handleLoadAnnualStatement(statementEmpId, statementYear)}
                  className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 disabled:opacity-50 min-h-[42px]"
                >
                  Gerar declaração
                </button>
              </div>
            </div>
          </div>
        )}

        {/* TAB 4: PORTAL DO COLABORADOR */}
        {effectiveTab === 'portal' && (
          <div className="space-y-5">
            <StateBanner
              tone="info"
              message="Envio automático de recibos por e-mail: Não integrado. Os seus recibos fechados ou pagos ficam disponíveis abaixo para consulta e impressão em PDF."
            />

            {loading ? (
              <LoadingRows rows={3} />
            ) : !portalData?.linkedEmployee ? (
              <EmptyState
                title="Conta sem ficha de colaborador associada"
                description="Peça ao administrador ou RH para associar o seu utilizador à ficha de colaborador na área Pessoas."
              />
            ) : portalData.payslips.length === 0 ? (
              <EmptyState
                title={`Olá, ${portalData.linkedEmployee.full_name}`}
                description="Ainda não existem recibos salariais fechados ou pagos associados ao seu registo."
              />
            ) : (
              <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                <div className="px-5 py-4 border-b border-slate-200 flex flex-wrap items-center justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">{portalData.linkedEmployee.full_name}</p>
                    <p className="text-xs text-slate-500">
                      {portalData.linkedEmployee.employee_code} · NUIT: {portalData.linkedEmployee.nuit ?? 'Não registado'} · INSS: {portalData.linkedEmployee.inss_number ?? 'Não registado'}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={() => void handleLoadAnnualStatement(portalData.linkedEmployee!.id, String(new Date().getFullYear()))}
                    className="text-xs font-semibold text-brand-700 border border-brand-200 px-3 py-2 rounded-lg hover:bg-brand-50 min-h-[38px]"
                  >
                    Declaração anual {new Date().getFullYear()}
                  </button>
                </div>
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="text-left px-4 py-3 font-semibold">Período</th>
                      <th className="text-left px-4 py-3 font-semibold">Estado</th>
                      <th className="text-right px-4 py-3 font-semibold">Bruto</th>
                      <th className="text-right px-4 py-3 font-semibold">IRPS</th>
                      <th className="text-right px-4 py-3 font-semibold">INSS 3%</th>
                      <th className="text-right px-4 py-3 font-semibold">Líquido</th>
                      <th className="text-right px-4 py-3 font-semibold">Acções</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {portalData.payslips.map((p) => (
                      <tr key={p.id}>
                        <td className="px-4 py-3 font-mono font-medium text-slate-900">
                          {p.period_month}
                          {p.run_type === 'rectification' ? ' (rect.)' : ''}
                        </td>
                        <td className="px-4 py-3 text-xs text-emerald-700 font-semibold">
                          {p.run_status === 'paid' ? 'Pago' : 'Fechado'}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums">{formatMzn(Number(p.gross_total))}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">{formatMzn(Number(p.irps_amount))}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">{formatMzn(Number(p.inss_employee))}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-slate-900">{formatMzn(Number(p.net_total))}</td>
                        <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                          <button
                            type="button"
                            onClick={() => setCalcModal(p.explanation_json as unknown as CalculationExplanation)}
                            className="text-xs font-medium text-brand-700 hover:underline"
                          >
                            Cálculo
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleOpenPayslip(p.id)}
                            className="text-xs font-medium text-slate-700 hover:underline"
                          >
                            Imprimir PDF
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
      </div>

      {/* Modal de explicacao "Como foi calculado?" */}
      <CalculationModal explanation={calcModal} onClose={() => setCalcModal(null)} />

      {/* Modal / vista imprimivel de Recibo PDF */}
      {printablePayslip && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 p-4 flex items-center justify-center print:static print:bg-white print:p-0">
          <div className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-2xl overflow-hidden print:border-0 print:shadow-none print:max-w-none">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between print:hidden">
              <h3 className="text-base font-semibold text-slate-900">Recibo de Vencimento</h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Imprimir / Guardar PDF
                </button>
                <button type="button" onClick={() => setPrintablePayslip(null)} className="p-1.5 text-slate-500 hover:bg-slate-100 rounded-lg">
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-6 space-y-5 text-sm">
              <div className="flex items-start justify-between border-b border-slate-200 pb-4">
                <div>
                  <p className="font-display text-lg font-bold text-slate-900">{printablePayslip.company_name}</p>
                  <p className="text-xs text-slate-600">
                    NUIT: {printablePayslip.company_nuit}
                    {printablePayslip.company_address ? ` · ${printablePayslip.company_address}` : ''}
                    {printablePayslip.company_province ? ` · ${printablePayslip.company_province}` : ''}
                  </p>
                </div>
                <div className="text-right">
                  <p className="text-xs text-slate-500">Recibo salarial</p>
                  <p className="font-mono font-semibold text-slate-900">{printablePayslip.period_month}</p>
                </div>
              </div>

              <div className="grid grid-cols-2 gap-4 text-xs">
                <div>
                  <p className="text-slate-500">Colaborador</p>
                  <p className="font-semibold text-slate-900">{printablePayslip.employee_name}</p>
                  <p className="text-slate-600">{printablePayslip.employee_code} · {printablePayslip.department_name ?? 'Sem departamento'}</p>
                </div>
                <div className="text-right">
                  <p className="text-slate-600">NUIT: {printablePayslip.nuit ?? '—'} · INSS: {printablePayslip.inss_number ?? '—'}</p>
                  <p className="text-slate-600">Dependentes: {printablePayslip.dependents_count} · Dias: {Number(printablePayslip.worked_days)}</p>
                  <p className="text-slate-600">Banco: {printablePayslip.bank_name ?? '—'} {printablePayslip.bank_account_last4 ? `(****${printablePayslip.bank_account_last4})` : ''}</p>
                </div>
              </div>

              <table className="w-full text-xs border border-slate-200">
                <thead className="bg-slate-50 border-b border-slate-200">
                  <tr>
                    <th className="text-left px-3 py-2 font-semibold">Descrição</th>
                    <th className="text-right px-3 py-2 font-semibold">Valor (MZN)</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  <tr>
                    <td className="px-3 py-2">Salário base mensal</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">{formatMzn(Number(printablePayslip.base_salary))}</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2 font-medium">Total bruto (inc. horas extra / abonos)</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums font-medium">{formatMzn(Number(printablePayslip.gross_total))}</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2">Retenção IRPS (base: {formatMzn(Number(printablePayslip.irps_taxable_base))})</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">−{formatMzn(Number(printablePayslip.irps_amount))}</td>
                  </tr>
                  <tr>
                    <td className="px-3 py-2">INSS trabalhador 3% (base: {formatMzn(Number(printablePayslip.inss_taxable_base))})</td>
                    <td className="px-3 py-2 text-right font-mono tabular-nums">−{formatMzn(Number(printablePayslip.inss_employee))}</td>
                  </tr>
                  {Number(printablePayslip.other_deductions) > 0 && (
                    <tr>
                      <td className="px-3 py-2">Outros descontos / adiantamentos</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">−{formatMzn(Number(printablePayslip.other_deductions))}</td>
                    </tr>
                  )}
                </tbody>
                <tfoot className="bg-brand-50 border-t border-brand-200">
                  <tr>
                    <td className="px-3 py-2.5 font-bold text-slate-900">TOTAL LÍQUIDO A RECEBER</td>
                    <td className="px-3 py-2.5 text-right font-mono tabular-nums font-bold text-brand-800">{formatMzn(Number(printablePayslip.net_total))}</td>
                  </tr>
                </tfoot>
              </table>

              <p className="text-[11px] text-slate-500">
                Encargo patronal INSS (4%): {formatMzn(Number(printablePayslip.inss_employer))}.
                {printablePayslip.closed_at ? ` · Fechado em ${formatDateMz(printablePayslip.closed_at.slice(0, 10))}.` : ' · Folha ainda aberta (sujeita a revisão).'}
              </p>
            </div>
          </div>
        </div>
      )}

      {/* Modal / vista imprimivel de Declaracao Anual */}
      {annualStatement && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 p-4 flex items-center justify-center print:static print:bg-white print:p-0">
          <div className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-3xl overflow-hidden print:border-0 print:shadow-none print:max-w-none">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between print:hidden">
              <h3 className="text-base font-semibold text-slate-900">Declaração Anual de Rendimentos — {annualStatement.year}</h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800"
                >
                  <Printer className="w-3.5 h-3.5" />
                  Imprimir / Guardar PDF
                </button>
                <button type="button" onClick={() => setAnnualStatement(null)} className="p-1.5 text-slate-500 hover:bg-slate-100 rounded-lg">
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>

            <div className="p-6 space-y-4 text-xs">
              <div className="border-b border-slate-200 pb-3">
                <p className="font-display text-base font-bold text-slate-900">{annualStatement.employee.company_name}</p>
                <p className="text-slate-600">
                  NUIT: {annualStatement.employee.company_nuit} · Declaração anual de rendimentos pagos e retenções — {annualStatement.year}
                </p>
                <p className="mt-2 font-semibold text-slate-900">
                  {annualStatement.employee.full_name} ({annualStatement.employee.employee_code}) · NUIT: {annualStatement.employee.nuit ?? '—'} · INSS: {annualStatement.employee.inss_number ?? '—'}
                </p>
              </div>

              {annualStatement.months.length === 0 ? (
                <p className="text-slate-600 py-4">Sem folhas fechadas ou pagas registadas para este colaborador em {annualStatement.year}.</p>
              ) : (
                <table className="w-full border border-slate-200">
                  <thead className="bg-slate-50 border-b border-slate-200">
                    <tr>
                      <th className="text-left px-3 py-2 font-semibold">Período</th>
                      <th className="text-right px-3 py-2 font-semibold">Bruto</th>
                      <th className="text-right px-3 py-2 font-semibold">IRPS</th>
                      <th className="text-right px-3 py-2 font-semibold">INSS 3%</th>
                      <th className="text-right px-3 py-2 font-semibold">INSS 4%</th>
                      <th className="text-right px-3 py-2 font-semibold">Líquido</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {annualStatement.months.map((m, i) => (
                      <tr key={i}>
                        <td className="px-3 py-2 font-mono">{m.period_month}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{formatMzn(Number(m.gross_total))}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{formatMzn(Number(m.irps_amount))}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{formatMzn(Number(m.inss_employee))}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums">{formatMzn(Number(m.inss_employer))}</td>
                        <td className="px-3 py-2 text-right font-mono tabular-nums font-medium">{formatMzn(Number(m.net_total))}</td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot className="bg-brand-50 border-t border-brand-200 font-semibold">
                    <tr>
                      <td className="px-3 py-2">TOTAL ANUAL</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{formatMzn(annualStatement.totals.gross)}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{formatMzn(annualStatement.totals.irps)}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{formatMzn(annualStatement.totals.inssEmployee)}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums">{formatMzn(annualStatement.totals.inssEmployer)}</td>
                      <td className="px-3 py-2 text-right font-mono tabular-nums text-brand-800">{formatMzn(annualStatement.totals.net)}</td>
                    </tr>
                  </tfoot>
                </table>
              )}
              <p className="text-[11px] text-slate-500">
                Emitido em {formatDateMz(annualStatement.generatedAt.slice(0, 10))} com base exclusivamente em folhas fechadas ou pagas.
              </p>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
