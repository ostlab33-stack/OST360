import { useCallback, useEffect, useState } from 'react';
import {
  Calculator,
  CheckCircle2,
  Lock,
  UserCheck,
  UserPlus,
} from 'lucide-react';
import {
  APPLICATION_STAGES,
  APPLICATION_STAGE_LABELS,
  DISCIPLINARY_SANCTIONS,
  DISCIPLINARY_SANCTION_LABELS,
  DISCIPLINARY_STATUS_LABELS,
  TERMINATION_REASONS,
  TERMINATION_REASON_LABELS,
  type ApplicationStage,
  type DisciplinarySanction,
  type DisciplinaryStatus,
  type TerminationReason,
} from '../../shared/hrLifecycleSchemas.ts';
import type { EmployeeRecord } from '../../shared/hrSchemas.ts';
import { formatDateMz, formatMzn } from '../../shared/mozambiqueTaxEngine.ts';
import type { CalculationExplanation, SessionContext } from '../../shared/types.ts';
import { apiRequest } from '../lib/api.ts';
import { CalculationModal, EmptyState, LoadingRows, StateBanner } from './ui.tsx';

export type HrLifecycleTab = 'disciplina' | 'cessacao' | 'recrutamento' | 'desempenho' | 'portal';

interface DisciplinaryRow {
  id: string;
  case_number: string;
  employee_name: string;
  employee_code: string;
  infraction_date: string;
  summary: string;
  status: DisciplinaryStatus;
  sanction_type: DisciplinarySanction;
  suspension_days: number;
  fine_days: number;
  decision_text: string | null;
  warnings_json: string[];
}

interface TerminationRow {
  id: string;
  employee_name: string;
  employee_code: string;
  reason: TerminationReason;
  termination_date: string;
  notice_required_days: number;
  notice_given_days: number;
  unused_leave_days: string;
  unused_leave_amount: string;
  severance_amount: string;
  total_final_settlement: string;
  access_revoked: boolean;
  status: 'rascunho' | 'concluida';
  explanation_json: CalculationExplanation;
}

interface RecruitmentData {
  openings: Array<{ id: string; public_slug: string; title: string; location: string; status: string; applications_count: number }>;
  applications: Array<{
    id: string;
    opening_title: string;
    candidate_name: string;
    candidate_email: string;
    stage: ApplicationStage;
    consent_accepted: boolean;
    converted_employee_id: string | null;
  }>;
  publicPortalStatus: string;
}

interface PerformanceData {
  goals: Array<{ id: string; employee_name: string; title: string; target_date: string | null; weight_percent: string; status: string }>;
  reviews: Array<{ id: string; employee_name: string; period_label: string; score: string; strengths: string | null }>;
  trainings: Array<{ id: string; employee_name: string; title: string; provider: string | null; training_date: string; hours: string; cost_mzn: string }>;
  tasks: Array<{ id: string; employee_name: string | null; title: string; due_date: string | null; status: string }>;
}

interface PortalData {
  linkedEmployee: { id: string; employee_code: string; full_name: string; phone: string | null; address: string | null; email: string | null; bank_name: string | null; dependents_count: number } | null;
  leaves: Array<{ id: string; leave_type: string; start_date: string; end_date: string; business_days: string; status: string }>;
  absences: Array<{ id: string; work_date: string; status: string; notes: string | null }>;
  myRequests: Array<{ id: string; field_name: string; requested_value: string; status: string; created_at: string }>;
  pendingApprovals: Array<{ id: string; employee_name: string; field_name: string; requested_value: string; status: string }>;
}

export function HrLifecycleView({
  session,
  mode,
  employees,
}: {
  session: SessionContext;
  mode: HrLifecycleTab;
  employees: EmployeeRecord[];
}) {
  const isAdminOrRh = session.membership?.role === 'admin' || session.membership?.role === 'rh';
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);
  const [explanation, setExplanation] = useState<CalculationExplanation | null>(null);

  // M6 Disciplina
  const [cases, setCases] = useState<DisciplinaryRow[]>([]);
  const [discEmp, setDiscEmp] = useState('');
  const [discDate, setDiscDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [discSummary, setDiscSummary] = useState('');
  const [discCharge, setDiscCharge] = useState('');
  const [decideCaseId, setDecideCaseId] = useState<string | null>(null);
  const [decideSanction, setDecideSanction] = useState<DisciplinarySanction>('repreensao_registada');
  const [decideDays, setDecideDays] = useState('0');
  const [decideText, setDecideText] = useState('');

  // M6 Cessacao
  const [terminations, setTerminations] = useState<TerminationRow[]>([]);
  const [termEmp, setTermEmp] = useState('');
  const [termReason, setTermReason] = useState<TerminationReason>('mutuo_acordo');
  const [termDate, setTermDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [termNotice, setTermNotice] = useState('0');
  const [termLeaveDays, setTermLeaveDays] = useState('0');
  const [termMinWage, setTermMinWage] = useState('10845');
  const [termAssets, setTermAssets] = useState('');

  // M7 Recrutamento
  const [recruitment, setRecruitment] = useState<RecruitmentData | null>(null);
  const [jobTitle, setJobTitle] = useState('');
  const [jobLocation, setJobLocation] = useState('Maputo');
  const [jobDesc, setJobDesc] = useState('');
  const [appOpeningId, setAppOpeningId] = useState('');
  const [appName, setAppName] = useState('');
  const [appEmail, setAppEmail] = useState('');
  const [appConsent, setAppConsent] = useState(false);

  // M7 Desempenho
  const [perf, setPerf] = useState<PerformanceData | null>(null);
  const [perfEmp, setPerfEmp] = useState('');
  const [goalTitle, setGoalTitle] = useState('');
  const [revPeriod, setRevPeriod] = useState(`${new Date().getFullYear()}-S1`);
  const [revScore, setRevScore] = useState('4');
  const [trainTitle, setTrainTitle] = useState('');
  const [trainHours, setTrainHours] = useState('8');
  const [taskTitle, setTaskTitle] = useState('');

  // M7 Portal
  const [portal, setPortal] = useState<PortalData | null>(null);
  const [updField, setUpdField] = useState<'phone' | 'address' | 'email' | 'bank_name' | 'dependents_count'>('phone');
  const [updValue, setUpdValue] = useState('');
  const [updReason, setUpdReason] = useState('');

  const loadData = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      if (mode === 'disciplina' && isAdminOrRh) {
        setCases(await apiRequest<DisciplinaryRow[]>('/api/hr/discipline'));
      } else if (mode === 'cessacao' && isAdminOrRh) {
        setTerminations(await apiRequest<TerminationRow[]>('/api/hr/terminations'));
      } else if (mode === 'recrutamento') {
        const data = await apiRequest<RecruitmentData>('/api/hr/recruitment');
        setRecruitment(data);
        if (!appOpeningId && data.openings[0]) setAppOpeningId(data.openings[0].id);
      } else if (mode === 'desempenho') {
        setPerf(await apiRequest<PerformanceData>('/api/hr/performance'));
      } else if (mode === 'portal') {
        setPortal(await apiRequest<PortalData>('/api/hr/portal/me'));
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar dados.');
    } finally {
      setLoading(false);
    }
  }, [appOpeningId, isAdminOrRh, mode]);

  useEffect(() => {
    void loadData();
  }, [mode]); // eslint-disable-line react-hooks/exhaustive-deps

  if ((mode === 'disciplina' || mode === 'cessacao') && !isAdminOrRh) {
    return (
      <StateBanner
        tone="warning"
        title="Acesso restrito"
        message="Apenas utilizadores com perfil Admin ou RH podem aceder a processos disciplinares e cessações."
      />
    );
  }

  return (
    <div className="space-y-5">
      {error && <StateBanner tone="error" message={error} onDismiss={() => setError(null)} />}
      {success && <StateBanner tone="success" message={success} onDismiss={() => setSuccess(null)} />}

      {loading ? (
        <LoadingRows rows={4} />
      ) : mode === 'disciplina' ? (
        <div className="space-y-6">
          <StateBanner
            tone="info"
            title="Acesso restrito · Decisão humana obrigatória"
            message="O sistema verifica limites da Lei 13/2023 (suspensão até 10d/infracção e 30d/ano; multa até 20d; prescrição 6 meses — Por confirmar). A decisão final é sempre de uma pessoa."
          />

          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setError(null);
              try {
                await apiRequest('/api/hr/discipline', {
                  method: 'POST',
                  body: JSON.stringify({
                    employeeId: discEmp,
                    infractionDate: discDate,
                    summary: discSummary,
                    chargeSheetText: discCharge || undefined,
                  }),
                });
                setDiscSummary('');
                setDiscCharge('');
                setSuccess('Processo disciplinar registado com acesso restrito.');
                await loadData();
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Erro ao abrir processo.');
              }
            }}
            className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
          >
            <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
              <Lock className="w-4 h-4 text-slate-500" /> Novo processo disciplinar
            </h3>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <label className="text-xs font-medium text-slate-700">
                Colaborador
                <select required value={discEmp} onChange={(e) => setDiscEmp(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm min-h-[40px]">
                  <option value="">Seleccionar...</option>
                  {employees.map((emp) => <option key={emp.id} value={emp.id}>{emp.full_name}</option>)}
                </select>
              </label>
              <label className="text-xs font-medium text-slate-700">
                Data da infracção
                <input type="date" required value={discDate} onChange={(e) => setDiscDate(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]" />
              </label>
            </div>
            <label className="block text-xs font-medium text-slate-700">
              Resumo dos factos
              <input required value={discSummary} onChange={(e) => setDiscSummary(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]" />
            </label>
            <label className="block text-xs font-medium text-slate-700">
              Nota de culpa (opcional nesta fase)
              <textarea rows={2} value={discCharge} onChange={(e) => setDiscCharge(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
            </label>
            <button type="submit" className="px-4 py-2 text-sm font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[40px]">
              Abrir processo
            </button>
          </form>

          {cases.length === 0 ? (
            <EmptyState title="Sem processos disciplinares" description="Nenhum processo disciplinar registado na empresa." />
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
              {cases.map((c) => (
                <div key={c.id} className="p-4 space-y-2">
                  <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
                    <div>
                      <p className="text-sm font-semibold text-slate-900">{c.case_number} · {c.employee_name}</p>
                      <p className="text-xs text-slate-600">{formatDateMz(c.infraction_date)} · {c.summary}</p>
                    </div>
                    <div className="text-xs text-right">
                      <p className="font-semibold text-slate-800">{DISCIPLINARY_STATUS_LABELS[c.status]}</p>
                      <p className="text-slate-500">{DISCIPLINARY_SANCTION_LABELS[c.sanction_type]}</p>
                    </div>
                  </div>
                  {Array.isArray(c.warnings_json) && c.warnings_json.map((w, i) => (
                    <p key={i} className="text-xs text-amber-700">{w}</p>
                  ))}
                  {c.status !== 'decidido' && (
                    <button type="button" onClick={() => setDecideCaseId(c.id)} className="text-xs font-semibold text-brand-700 hover:underline">
                      Registar decisão humana
                    </button>
                  )}
                  {decideCaseId === c.id && (
                    <form
                      onSubmit={async (e) => {
                        e.preventDefault();
                        setError(null);
                        try {
                          await apiRequest(`/api/hr/discipline/${c.id}`, {
                            method: 'PATCH',
                            body: JSON.stringify({
                              status: 'decidido',
                              sanctionType: decideSanction,
                              suspensionDays: decideSanction === 'suspensao' ? Number(decideDays) : 0,
                              fineDays: decideSanction === 'multa' ? Number(decideDays) : 0,
                              decisionText: decideText,
                            }),
                          });
                          setDecideCaseId(null);
                          setDecideText('');
                          setSuccess('Decisão humana registada e selada no histórico.');
                          await loadData();
                        } catch (err) {
                          setError(err instanceof Error ? err.message : 'Erro ao registar decisão.');
                        }
                      }}
                      className="mt-2 bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-2"
                    >
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        <select value={decideSanction} onChange={(e) => setDecideSanction(e.target.value as DisciplinarySanction)} className="rounded-lg border border-slate-300 bg-white px-2 py-2 text-xs">
                          {DISCIPLINARY_SANCTIONS.map((s) => <option key={s} value={s}>{DISCIPLINARY_SANCTION_LABELS[s]}</option>)}
                        </select>
                        {(decideSanction === 'suspensao' || decideSanction === 'multa') && (
                          <input type="number" min="0" max="60" value={decideDays} onChange={(e) => setDecideDays(e.target.value)} placeholder="Dias" className="rounded-lg border border-slate-300 px-2 py-2 text-xs" />
                        )}
                      </div>
                      <input required value={decideText} onChange={(e) => setDecideText(e.target.value)} placeholder="Fundamentação obrigatória da decisão humana" className="w-full rounded-lg border border-slate-300 px-2 py-2 text-xs" />
                      <div className="flex gap-2">
                        <button type="submit" className="px-3 py-1.5 text-xs font-semibold text-white bg-brand-700 rounded-lg">Confirmar decisão</button>
                        <button type="button" onClick={() => setDecideCaseId(null)} className="px-3 py-1.5 text-xs text-slate-600">Cancelar</button>
                      </div>
                    </form>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      ) : mode === 'cessacao' ? (
        <div className="space-y-6">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              setError(null);
              try {
                await apiRequest('/api/hr/terminations', {
                  method: 'POST',
                  body: JSON.stringify({
                    employeeId: termEmp,
                    reason: termReason,
                    terminationDate: termDate,
                    noticeGivenDays: Number(termNotice),
                    unusedLeaveDays: Number(termLeaveDays),
                    sectorMinWage: Number(termMinWage),
                    assetReturnNotes: termAssets || undefined,
                  }),
                });
                setTermAssets('');
                setSuccess('Rascunho de cessação e acerto final calculado. Confirme manualmente após revisão.');
                await loadData();
              } catch (err) {
                setError(err instanceof Error ? err.message : 'Erro ao calcular cessação.');
              }
            }}
            className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
          >
            <h3 className="text-sm font-semibold text-slate-900">Calcular acerto final de cessação (Lei 13/2023 — Por confirmar)</h3>
            <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
              <label className="text-xs font-medium text-slate-700">
                Colaborador
                <select required value={termEmp} onChange={(e) => setTermEmp(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm min-h-[40px]">
                  <option value="">Seleccionar...</option>
                  {employees.filter((e) => e.status === 'active').map((emp) => <option key={emp.id} value={emp.id}>{emp.full_name}</option>)}
                </select>
              </label>
              <label className="text-xs font-medium text-slate-700">
                Motivo
                <select value={termReason} onChange={(e) => setTermReason(e.target.value as TerminationReason)} className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm min-h-[40px]">
                  {TERMINATION_REASONS.map((r) => <option key={r} value={r}>{TERMINATION_REASON_LABELS[r]}</option>)}
                </select>
              </label>
              <label className="text-xs font-medium text-slate-700">
                Data de cessação
                <input type="date" required value={termDate} onChange={(e) => setTermDate(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]" />
              </label>
              <label className="text-xs font-medium text-slate-700">
                Aviso cumprido (dias)
                <input type="number" min="0" value={termNotice} onChange={(e) => setTermNotice(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]" />
              </label>
              <label className="text-xs font-medium text-slate-700">
                Férias não gozadas (dias)
                <input type="number" min="0" step="0.5" value={termLeaveDays} onChange={(e) => setTermLeaveDays(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]" />
              </label>
              <label className="text-xs font-medium text-slate-700">
                Salário mínimo sector (MT)
                <input type="number" min="1" step="0.01" value={termMinWage} onChange={(e) => setTermMinWage(e.target.value)} className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]" />
              </label>
            </div>
            <label className="block text-xs font-medium text-slate-700">
              Checklist de devolução de bens
              <input value={termAssets} onChange={(e) => setTermAssets(e.target.value)} placeholder="Ex.: portátil, cartão de acesso, uniforme" className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]" />
            </label>
            <button type="submit" className="px-4 py-2 text-sm font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[40px]">
              Calcular estimativa
            </button>
          </form>

          {terminations.length === 0 ? (
            <EmptyState title="Sem cessações registadas" description="Nenhuma cessação em rascunho ou concluída." />
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
              {terminations.map((tm) => (
                <div key={tm.id} className="p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div>
                    <p className="text-sm font-semibold text-slate-900">{tm.employee_name} · {TERMINATION_REASON_LABELS[tm.reason]}</p>
                    <p className="text-xs text-slate-600">
                      Data: {formatDateMz(tm.termination_date)} · Acerto: <strong className="font-mono">{formatMzn(tm.total_final_settlement)}</strong> · Estado: {tm.status}
                      {tm.access_revoked ? ' · Acesso bloqueado' : ''}
                    </p>
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <button type="button" onClick={() => setExplanation(tm.explanation_json)} className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-medium text-brand-700 border border-brand-200 rounded-lg">
                      <Calculator className="w-3.5 h-3.5" /> Como foi calculado?
                    </button>
                    {tm.status === 'rascunho' && (
                      <button
                        type="button"
                        onClick={async () => {
                          setError(null);
                          try {
                            await apiRequest(`/api/hr/terminations/${tm.id}/confirm`, { method: 'POST' });
                            setSuccess('Cessação confirmada, colaborador cessado e acesso bloqueado (se ligado).');
                            await loadData();
                          } catch (err) {
                            setError(err instanceof Error ? err.message : 'Erro ao confirmar cessação.');
                          }
                        }}
                        className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-red-700 rounded-lg hover:bg-red-800"
                      >
                        <CheckCircle2 className="w-3.5 h-3.5" /> Confirmar e bloquear acesso
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      ) : mode === 'recrutamento' ? (
        <div className="space-y-6">
          {recruitment && (
            <StateBanner tone="info" title="Portal externo de candidaturas" message={recruitment.publicPortalStatus} />
          )}
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setError(null);
                try {
                  await apiRequest('/api/hr/recruitment/openings', {
                    method: 'POST',
                    body: JSON.stringify({ title: jobTitle, location: jobLocation, description: jobDesc, isPublic: true }),
                  });
                  setJobTitle('');
                  setJobDesc('');
                  setSuccess('Vaga criada com sucesso.');
                  await loadData();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Erro ao criar vaga.');
                }
              }}
              className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
            >
              <h3 className="text-sm font-semibold text-slate-900">Nova vaga</h3>
              <input required value={jobTitle} onChange={(e) => setJobTitle(e.target.value)} placeholder="Título da vaga" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]" />
              <input value={jobLocation} onChange={(e) => setJobLocation(e.target.value)} placeholder="Local" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]" />
              <textarea required rows={3} value={jobDesc} onChange={(e) => setJobDesc(e.target.value)} placeholder="Descrição e requisitos" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm" />
              <button type="submit" className="px-4 py-2 text-sm font-semibold text-white bg-brand-700 rounded-lg min-h-[40px]">Publicar vaga interna</button>
            </form>

            <form
              onSubmit={async (e) => {
                e.preventDefault();
                setError(null);
                try {
                  await apiRequest(`/api/hr/recruitment/openings/${appOpeningId}/applications`, {
                    method: 'POST',
                    body: JSON.stringify({ candidateName: appName, candidateEmail: appEmail, consentAccepted: appConsent }),
                  });
                  setAppName('');
                  setAppEmail('');
                  setAppConsent(false);
                  setSuccess('Candidatura registada com consentimento.');
                  await loadData();
                } catch (err) {
                  setError(err instanceof Error ? err.message : 'Erro ao registar candidatura.');
                }
              }}
              className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
            >
              <h3 className="text-sm font-semibold text-slate-900">Registar candidatura (com consentimento)</h3>
              <select required value={appOpeningId} onChange={(e) => setAppOpeningId(e.target.value)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm min-h-[40px]">
                <option value="">Seleccionar vaga...</option>
                {recruitment?.openings.map((o) => <option key={o.id} value={o.id}>{o.title}</option>)}
              </select>
              <input required value={appName} onChange={(e) => setAppName(e.target.value)} placeholder="Nome completo do candidato" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]" />
              <input type="email" required value={appEmail} onChange={(e) => setAppEmail(e.target.value)} placeholder="E-mail do candidato" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]" />
              <label className="flex items-start gap-2 text-xs text-slate-700">
                <input type="checkbox" required checked={appConsent} onChange={(e) => setAppConsent(e.target.checked)} className="mt-0.5" />
                <span>
                  O candidato deu consentimento explícito para tratamento de dados neste processo de recrutamento e
                  leu a{' '}
                  <a
                    href="/politica-de-privacidade"
                    target="_blank"
                    rel="noreferrer"
                    className="font-semibold text-brand-700 hover:underline"
                  >
                    Política de Privacidade
                  </a>
                  .
                </span>
              </label>
              <button type="submit" className="inline-flex items-center gap-1.5 px-4 py-2 text-sm font-semibold text-white bg-brand-700 rounded-lg min-h-[40px]">
                <UserPlus className="w-4 h-4" /> Registar candidatura
              </button>
            </form>
          </div>

          {recruitment && recruitment.applications.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
              <table className="w-full text-xs min-w-[640px]">
                <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 text-left">
                  <tr>
                    <th className="px-4 py-2.5">Candidato</th>
                    <th className="px-4 py-2.5">Vaga</th>
                    <th className="px-4 py-2.5">Consentimento</th>
                    <th className="px-4 py-2.5">Etapa</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {recruitment.applications.map((a) => (
                    <tr key={a.id}>
                      <td className="px-4 py-2.5 font-medium text-slate-900">{a.candidate_name}<p className="font-normal text-slate-500">{a.candidate_email}</p></td>
                      <td className="px-4 py-2.5 text-slate-700">{a.opening_title}</td>
                      <td className="px-4 py-2.5 text-emerald-700 font-semibold">{a.consent_accepted ? 'Registado' : 'Em falta'}</td>
                      <td className="px-4 py-2.5">
                        <select
                          value={a.stage}
                          onChange={async (e) => {
                            setError(null);
                            try {
                              await apiRequest(`/api/hr/recruitment/applications/${a.id}`, {
                                method: 'PATCH',
                                body: JSON.stringify({ stage: e.target.value }),
                              });
                              await loadData();
                            } catch (err) {
                              setError(err instanceof Error ? err.message : 'Erro ao actualizar etapa.');
                            }
                          }}
                          className="rounded border border-slate-300 bg-white px-2 py-1 text-xs"
                        >
                          {APPLICATION_STAGES.map((st) => <option key={st} value={st}>{APPLICATION_STAGE_LABELS[st]}</option>)}
                        </select>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : mode === 'desempenho' ? (
        <div className="space-y-6">
          <div className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
            <label className="text-xs font-medium text-slate-700 sm:col-span-2 lg:col-span-4">
              Colaborador (para objectivo, avaliação ou formação)
              <select value={perfEmp} onChange={(e) => setPerfEmp(e.target.value)} className="mt-1 w-full max-w-sm rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm min-h-[40px]">
                <option value="">Seleccionar colaborador...</option>
                {employees.map((e) => <option key={e.id} value={e.id}>{e.full_name}</option>)}
              </select>
            </label>
            <div className="space-y-2">
              <input value={goalTitle} onChange={(e) => setGoalTitle(e.target.value)} placeholder="Novo objectivo" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs min-h-[38px]" />
              <button
                type="button"
                disabled={!perfEmp || !goalTitle}
                onClick={async () => {
                  setError(null);
                  try {
                    await apiRequest('/api/hr/performance/goals', { method: 'POST', body: JSON.stringify({ employeeId: perfEmp, title: goalTitle }) });
                    setGoalTitle('');
                    setSuccess('Objectivo registado.');
                    await loadData();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Erro ao registar objectivo.');
                  }
                }}
                className="w-full px-3 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg disabled:opacity-40"
              >
                Adicionar objectivo
              </button>
            </div>
            <div className="space-y-2">
              <div className="flex gap-2">
                <input value={revPeriod} onChange={(e) => setRevPeriod(e.target.value)} placeholder="Período" className="w-1/2 rounded-lg border border-slate-300 px-2 py-2 text-xs min-h-[38px]" />
                <input type="number" min="1" max="5" step="0.5" value={revScore} onChange={(e) => setRevScore(e.target.value)} className="w-1/2 rounded-lg border border-slate-300 px-2 py-2 text-xs min-h-[38px]" />
              </div>
              <button
                type="button"
                disabled={!perfEmp}
                onClick={async () => {
                  setError(null);
                  try {
                    await apiRequest('/api/hr/performance/reviews', { method: 'POST', body: JSON.stringify({ employeeId: perfEmp, periodLabel: revPeriod, score: Number(revScore) }) });
                    setSuccess('Avaliação registada.');
                    await loadData();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Erro ao registar avaliação.');
                  }
                }}
                className="w-full px-3 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg disabled:opacity-40"
              >
                Registar avaliação
              </button>
            </div>
            <div className="space-y-2">
              <div className="flex gap-2">
                <input value={trainTitle} onChange={(e) => setTrainTitle(e.target.value)} placeholder="Formação" className="w-2/3 rounded-lg border border-slate-300 px-2 py-2 text-xs min-h-[38px]" />
                <input type="number" min="1" value={trainHours} onChange={(e) => setTrainHours(e.target.value)} placeholder="h" className="w-1/3 rounded-lg border border-slate-300 px-2 py-2 text-xs min-h-[38px]" />
              </div>
              <button
                type="button"
                disabled={!perfEmp || !trainTitle}
                onClick={async () => {
                  setError(null);
                  try {
                    await apiRequest('/api/hr/performance/trainings', {
                      method: 'POST',
                      body: JSON.stringify({ employeeId: perfEmp, title: trainTitle, trainingDate: new Date().toISOString().slice(0, 10), hours: Number(trainHours), costMzn: 0 }),
                    });
                    setTrainTitle('');
                    setSuccess('Formação registada.');
                    await loadData();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Erro ao registar formação.');
                  }
                }}
                className="w-full px-3 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg disabled:opacity-40"
              >
                Registar formação
              </button>
            </div>
            <div className="space-y-2">
              <input value={taskTitle} onChange={(e) => setTaskTitle(e.target.value)} placeholder="Nova tarefa de RH" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs min-h-[38px]" />
              <button
                type="button"
                disabled={!taskTitle}
                onClick={async () => {
                  setError(null);
                  try {
                    await apiRequest('/api/hr/performance/tasks', { method: 'POST', body: JSON.stringify({ employeeId: perfEmp || undefined, title: taskTitle }) });
                    setTaskTitle('');
                    setSuccess('Tarefa criada.');
                    await loadData();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Erro ao criar tarefa.');
                  }
                }}
                className="w-full px-3 py-2 text-xs font-semibold text-slate-800 border border-slate-300 bg-white rounded-lg disabled:opacity-40"
              >
                Criar tarefa
              </button>
            </div>
          </div>

          {perf && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-5 text-xs">
              <section className="bg-white border border-slate-200 rounded-xl p-4">
                <h4 className="font-semibold text-slate-900 mb-2">Objectivos ({perf.goals.length})</h4>
                {perf.goals.map((g) => (
                  <p key={g.id} className="py-1.5 border-b border-slate-100 last:border-b-0">{g.employee_name} — {g.title}</p>
                ))}
              </section>
              <section className="bg-white border border-slate-200 rounded-xl p-4">
                <h4 className="font-semibold text-slate-900 mb-2">Avaliações ({perf.reviews.length})</h4>
                {perf.reviews.map((r) => (
                  <p key={r.id} className="py-1.5 border-b border-slate-100 last:border-b-0">{r.employee_name} · {r.period_label} · <strong className="font-mono">{r.score}/5</strong></p>
                ))}
              </section>
              <section className="bg-white border border-slate-200 rounded-xl p-4">
                <h4 className="font-semibold text-slate-900 mb-2">Formações ({perf.trainings.length})</h4>
                {perf.trainings.map((tr) => (
                  <p key={tr.id} className="py-1.5 border-b border-slate-100 last:border-b-0">{tr.employee_name} · {tr.title} ({tr.hours}h)</p>
                ))}
              </section>
              <section className="bg-white border border-slate-200 rounded-xl p-4">
                <h4 className="font-semibold text-slate-900 mb-2">Tarefas ({perf.tasks.length})</h4>
                {perf.tasks.map((tk) => (
                  <div key={tk.id} className="py-1.5 border-b border-slate-100 last:border-b-0 flex justify-between gap-2">
                    <span className={tk.status === 'done' ? 'line-through text-slate-400' : ''}>{tk.title}</span>
                    {tk.status === 'open' && (
                      <button
                        type="button"
                        onClick={async () => {
                          setError(null);
                          try {
                            await apiRequest(`/api/hr/performance/tasks/${tk.id}/done`, { method: 'PATCH' });
                            await loadData();
                          } catch (err) {
                            setError(err instanceof Error ? err.message : 'Erro ao concluir tarefa.');
                          }
                        }}
                        className="text-brand-700 font-semibold"
                      >
                        Concluir
                      </button>
                    )}
                  </div>
                ))}
              </section>
            </div>
          )}
        </div>
      ) : (
        <div className="space-y-6">
          {!portal?.linkedEmployee ? (
            <EmptyState
              title="Sem ficha de colaborador associada"
              description="Associe o e-mail ou utilizador a uma ficha no separador Colaboradores para consultar os seus próprios dados e pedir actualizações."
            />
          ) : (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
              <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-2 text-xs">
                <h3 className="text-sm font-semibold text-slate-900 flex items-center gap-2">
                  <UserCheck className="w-4 h-4 text-brand-700" /> Os meus dados
                </h3>
                <p><strong>{portal.linkedEmployee.full_name}</strong> ({portal.linkedEmployee.employee_code})</p>
                <p>Telefone: {portal.linkedEmployee.phone ?? '—'} · Banco: {portal.linkedEmployee.bank_name ?? '—'}</p>
                <p>Dependentes: {portal.linkedEmployee.dependents_count} · Férias registadas: {portal.leaves.length} · Faltas: {portal.absences.length}</p>
              </section>
              <form
                onSubmit={async (e) => {
                  e.preventDefault();
                  setError(null);
                  try {
                    await apiRequest('/api/hr/portal/update-requests', {
                      method: 'POST',
                      body: JSON.stringify({ fieldName: updField, requestedValue: updValue, reason: updReason || undefined }),
                    });
                    setUpdValue('');
                    setUpdReason('');
                    setSuccess('Pedido enviado para aprovação de RH/Admin.');
                    await loadData();
                  } catch (err) {
                    setError(err instanceof Error ? err.message : 'Erro ao enviar pedido.');
                  }
                }}
                className="bg-white border border-slate-200 rounded-xl p-5 space-y-3"
              >
                <h3 className="text-sm font-semibold text-slate-900">Pedir actualização de dados</h3>
                <select value={updField} onChange={(e) => setUpdField(e.target.value as typeof updField)} className="w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm min-h-[40px]">
                  <option value="phone">Telefone</option>
                  <option value="address">Endereço</option>
                  <option value="email">E-mail</option>
                  <option value="bank_name">Banco</option>
                  <option value="dependents_count">N.º de dependentes</option>
                </select>
                <input required value={updValue} onChange={(e) => setUpdValue(e.target.value)} placeholder="Novo valor" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]" />
                <input value={updReason} onChange={(e) => setUpdReason(e.target.value)} placeholder="Justificação (opcional)" className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]" />
                <button type="submit" className="px-4 py-2 text-sm font-semibold text-white bg-brand-700 rounded-lg min-h-[40px]">Enviar pedido</button>
              </form>
            </div>
          )}

          {isAdminOrRh && portal && portal.pendingApprovals.length > 0 && (
            <section className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
              <div className="px-5 py-3 border-b border-slate-200 text-sm font-semibold text-slate-900">
                Pedidos de actualização para aprovação (RH / Admin)
              </div>
              {portal.pendingApprovals.map((req) => (
                <div key={req.id} className="px-5 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 text-xs">
                  <div>
                    <p className="font-medium text-slate-900">{req.employee_name} · {req.field_name} → <strong>{req.requested_value}</strong></p>
                    <p className="text-slate-500">Estado: {req.status}</p>
                  </div>
                  {req.status === 'pending' && (
                    <div className="flex gap-2">
                      <button
                        type="button"
                        onClick={async () => {
                          setError(null);
                          try {
                            await apiRequest(`/api/hr/portal/update-requests/${req.id}/approve`, { method: 'POST' });
                            setSuccess('Pedido aprovado e ficha actualizada.');
                            await loadData();
                          } catch (err) {
                            setError(err instanceof Error ? err.message : 'Erro ao aprovar.');
                          }
                        }}
                        className="px-3 py-1.5 font-semibold text-white bg-emerald-700 rounded-lg"
                      >
                        Aprovar
                      </button>
                      <button
                        type="button"
                        onClick={async () => {
                          setError(null);
                          try {
                            await apiRequest(`/api/hr/portal/update-requests/${req.id}/reject`, { method: 'POST' });
                            setSuccess('Pedido recusado.');
                            await loadData();
                          } catch (err) {
                            setError(err instanceof Error ? err.message : 'Erro ao recusar.');
                          }
                        }}
                        className="px-3 py-1.5 font-medium text-red-700 border border-red-200 rounded-lg"
                      >
                        Recusar
                      </button>
                    </div>
                  )}
                </div>
              ))}
            </section>
          )}
        </div>
      )}

      <CalculationModal explanation={explanation} onClose={() => setExplanation(null)} />
    </div>
  );
}
