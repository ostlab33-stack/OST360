import { useCallback, useEffect, useState } from 'react';
import { ChevronDown, ChevronUp, Cpu, RefreshCw, ShieldCheck } from 'lucide-react';
import type { EmployeeRecord } from '../../shared/hrSchemas.ts';
import { formatDateMz } from '../../shared/mozambiqueTaxEngine.ts';
import { apiRequest } from '../lib/api.ts';
import { StateBanner } from './ui.tsx';

interface BiometricDeviceRow {
  id: string;
  serial_number: string;
  name: string;
  location: string | null;
  require_token: boolean;
  is_active: boolean;
  last_seen_at: string | null;
  last_ip: string | null;
}

interface BiometricPunchRow {
  id: string;
  device_pin: string;
  punch_time_local: string;
  work_date: string;
  punch_hhmm: string;
  processed: boolean;
  process_note: string | null;
  device_name: string;
  employee_name: string | null;
}

export function ZktecoOptionalPanel({
  employees,
  canCreate,
  canEdit,
  onSynced,
}: {
  employees: EmployeeRecord[];
  canCreate: boolean;
  canEdit: boolean;
  onSynced: () => void;
}) {
  const [open, setOpen] = useState(false);
  const [devices, setDevices] = useState<BiometricDeviceRow[]>([]);
  const [pendingCount, setPendingCount] = useState(0);
  const [punches, setPunches] = useState<BiometricPunchRow[]>([]);
  const [loading, setLoading] = useState(false);
  const [feedback, setFeedback] = useState<{ tone: 'success' | 'error' | 'info'; text: string } | null>(null);
  const [oneTimeTokenInfo, setOneTimeTokenInfo] = useState<{ serial: string; token: string } | null>(null);

  const [devForm, setDevForm] = useState({ serial_number: '', name: '', location: '', require_token: true });
  const [pinForm, setPinForm] = useState({ employee_id: '', biometric_pin: '' });

  const loadData = useCallback(async () => {
    setLoading(true);
    try {
      const [devRes, punchRes] = await Promise.all([
        apiRequest<{ devices: BiometricDeviceRow[]; pendingPunchesCount: number }>('/api/zkteco/devices'),
        apiRequest<{ punches: BiometricPunchRow[] }>('/api/zkteco/punches'),
      ]);
      setDevices(devRes.devices);
      setPendingCount(devRes.pendingPunchesCount);
      setPunches(punchRes.punches);
    } catch (err) {
      setFeedback({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao carregar terminais ZKTeco.' });
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    if (open) void loadData();
  }, [open, loadData]);

  async function handleCreateDevice(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    try {
      const res = await apiRequest<{ device: BiometricDeviceRow; oneTimeToken: string }>('/api/zkteco/devices', {
        method: 'POST',
        body: JSON.stringify({
          serial_number: devForm.serial_number.trim(),
          name: devForm.name.trim(),
          location: devForm.location.trim() || null,
          require_token: devForm.require_token,
        }),
      });
      setOneTimeTokenInfo({ serial: res.device.serial_number, token: res.oneTimeToken });
      setDevForm({ serial_number: '', name: '', location: '', require_token: true });
      setFeedback({ tone: 'success', text: 'Terminal ZKTeco registado. Guarde o token abaixo (mostrado apenas uma vez).' });
      await loadData();
    } catch (err) {
      setFeedback({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao registar terminal.' });
    }
  }

  async function handleToggleDevice(dev: BiometricDeviceRow) {
    try {
      await apiRequest(`/api/zkteco/devices/${dev.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: !dev.is_active }),
      });
      await loadData();
    } catch (err) {
      setFeedback({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao actualizar terminal.' });
    }
  }

  async function handleMapPin(e: React.FormEvent) {
    e.preventDefault();
    if (!pinForm.employee_id) return;
    try {
      await apiRequest('/api/zkteco/map-pin', {
        method: 'POST',
        body: JSON.stringify({
          employee_id: pinForm.employee_id,
          biometric_pin: pinForm.biometric_pin.trim() || null,
        }),
      });
      setPinForm({ employee_id: '', biometric_pin: '' });
      setFeedback({ tone: 'success', text: 'PIN biométrico associado ao colaborador.' });
      await loadData();
    } catch (err) {
      setFeedback({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao associar PIN.' });
    }
  }

  async function handleReprocess() {
    try {
      const res = await apiRequest<{ processed: number; pending: number }>('/api/zkteco/reprocess', {
        method: 'POST',
      });
      setFeedback({
        tone: 'success',
        text: `Reprocessamento concluído: ${res.processed} picagem(ns) integrada(s), ${res.pending} pendente(s).`,
      });
      await loadData();
      onSynced();
    } catch (err) {
      setFeedback({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao reprocessar picagens.' });
    }
  }

  return (
    <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full px-5 py-3.5 flex items-center justify-between text-left hover:bg-slate-50 transition-colors"
      >
        <div className="flex items-center gap-2.5">
          <Cpu className="w-4 h-4 text-slate-600" />
          <div>
            <p className="text-sm font-semibold text-slate-900">Relógios biométricos ZKTeco — Canal opcional (ADMS / iClock)</p>
            <p className="text-xs text-slate-500">Opcional. Pode continuar a usar apenas o registo manual ou a importação Excel/CSV acima.</p>
          </div>
        </div>
        {open ? <ChevronUp className="w-4 h-4 text-slate-500" /> : <ChevronDown className="w-4 h-4 text-slate-500" />}
      </button>

      {open && (
        <div className="border-t border-slate-200 p-5 space-y-4">
          {feedback && <StateBanner tone={feedback.tone} message={feedback.text} onDismiss={() => setFeedback(null)} />}

          {oneTimeTokenInfo && (
            <div className="rounded-lg border border-amber-200 bg-amber-50 p-3.5 text-xs text-amber-950 space-y-1">
              <p className="font-semibold">Credencial única do terminal {oneTimeTokenInfo.serial} (copie agora):</p>
              <p className="font-mono break-all bg-white border border-amber-200 rounded px-2 py-1">{oneTimeTokenInfo.token}</p>
              <p className="text-amber-800">
                Configure no relógio o servidor push para <span className="font-mono">/iclock/cdata</span> com o parâmetro <span className="font-mono">?SN={oneTimeTokenInfo.serial}&amp;token=...</span> (ou cabeçalho <span className="font-mono">X-Device-Token</span>).
              </p>
            </div>
          )}

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            {canCreate && (
              <form onSubmit={(e) => void handleCreateDevice(e)} className="rounded-lg border border-slate-200 p-4 space-y-2.5">
                <p className="text-xs font-semibold text-slate-900">Registar terminal ZKTeco</p>
                <div className="grid grid-cols-2 gap-2">
                  <input required placeholder="Nº Série (SN)" value={devForm.serial_number} onChange={(e) => setDevForm({ ...devForm, serial_number: e.target.value })} className="rounded border border-slate-300 px-2.5 py-1.5 text-xs font-mono" />
                  <input required placeholder="Nome (ex.: Recepção Maputo)" value={devForm.name} onChange={(e) => setDevForm({ ...devForm, name: e.target.value })} className="rounded border border-slate-300 px-2.5 py-1.5 text-xs" />
                  <input placeholder="Localização (opcional)" value={devForm.location} onChange={(e) => setDevForm({ ...devForm, location: e.target.value })} className="rounded border border-slate-300 px-2.5 py-1.5 text-xs col-span-2" />
                  <label className="text-xs text-slate-700 flex items-center gap-1.5 col-span-2">
                    <input type="checkbox" checked={devForm.require_token} onChange={(e) => setDevForm({ ...devForm, require_token: e.target.checked })} />
                    Exigir token de segurança (recomendado)
                  </label>
                </div>
                <button type="submit" className="px-3 py-1.5 text-xs font-semibold text-white bg-slate-900 rounded-lg">Registar terminal</button>
              </form>
            )}

            {canEdit && (
              <form onSubmit={(e) => void handleMapPin(e)} className="rounded-lg border border-slate-200 p-4 space-y-2.5">
                <p className="text-xs font-semibold text-slate-900">Associar PIN biométrico a colaborador</p>
                <div className="grid grid-cols-2 gap-2">
                  <select required value={pinForm.employee_id} onChange={(e) => setPinForm({ ...pinForm, employee_id: e.target.value })} className="rounded border border-slate-300 px-2.5 py-1.5 text-xs col-span-2">
                    <option value="">Seleccione colaborador</option>
                    {employees.map((e) => (
                      <option key={e.id} value={e.id}>{e.employee_code} — {e.full_name}</option>
                    ))}
                  </select>
                  <input required placeholder="PIN no relógio (ex.: 104)" value={pinForm.biometric_pin} onChange={(e) => setPinForm({ ...pinForm, biometric_pin: e.target.value })} className="rounded border border-slate-300 px-2.5 py-1.5 text-xs font-mono col-span-2" />
                </div>
                <button type="submit" className="px-3 py-1.5 text-xs font-semibold text-white bg-brand-700 rounded-lg">Guardar PIN</button>
              </form>
            )}
          </div>

          <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
            <span className="text-slate-600 inline-flex items-center gap-1.5">
              <ShieldCheck className="w-3.5 h-3.5 text-emerald-700" />
              {devices.length} terminal(is) · {pendingCount} picagem(ns) pendente(s)
            </span>
            <div className="flex items-center gap-2">
              {canCreate && pendingCount > 0 && (
                <button type="button" onClick={() => void handleReprocess()} className="px-3 py-1.5 text-xs font-semibold text-white bg-emerald-700 rounded-lg">
                  Reprocessar pendentes ({pendingCount})
                </button>
              )}
              <button type="button" onClick={() => void loadData()} disabled={loading} className="inline-flex items-center gap-1 px-2.5 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50">
                <RefreshCw className="w-3 h-3" /> Actualizar
              </button>
            </div>
          </div>

          {devices.length > 0 && (
            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                  <tr>
                    <th className="px-3 py-2">Série (SN)</th>
                    <th className="px-3 py-2">Nome</th>
                    <th className="px-3 py-2">Último contacto</th>
                    <th className="px-3 py-2">Estado</th>
                    <th className="px-3 py-2 text-right">Acção</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {devices.map((d) => (
                    <tr key={d.id}>
                      <td className="px-3 py-2 font-mono">{d.serial_number}</td>
                      <td className="px-3 py-2">{d.name} {d.location ? <span className="text-slate-400">· {d.location}</span> : null}</td>
                      <td className="px-3 py-2 text-slate-500">{d.last_seen_at ? formatDateMz(d.last_seen_at) : 'Nunca'}</td>
                      <td className="px-3 py-2">{d.is_active ? <span className="text-emerald-700 font-medium">Activo</span> : <span className="text-slate-500">Inactivo</span>}</td>
                      <td className="px-3 py-2 text-right">
                        {canEdit && (
                          <button type="button" onClick={() => void handleToggleDevice(d)} className="text-brand-700 font-semibold hover:underline">
                            {d.is_active ? 'Desactivar' : 'Activar'}
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {punches.length > 0 && (
            <div className="overflow-x-auto border border-slate-200 rounded-lg">
              <div className="px-3 py-2 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-700">Últimas picagens recebidas</div>
              <table className="w-full text-xs text-left">
                <thead className="bg-slate-50/50 text-slate-500 border-b border-slate-100">
                  <tr>
                    <th className="px-3 py-1.5">Data / Hora</th>
                    <th className="px-3 py-1.5">PIN</th>
                    <th className="px-3 py-1.5">Colaborador</th>
                    <th className="px-3 py-1.5">Estado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {punches.slice(0, 12).map((p) => (
                    <tr key={p.id}>
                      <td className="px-3 py-1.5 font-mono">{formatDateMz(p.work_date)} {p.punch_hhmm}</td>
                      <td className="px-3 py-1.5 font-mono">{p.device_pin}</td>
                      <td className="px-3 py-1.5">{p.employee_name ?? <span className="text-amber-700">Não associado</span>}</td>
                      <td className="px-3 py-1.5 text-slate-600">{p.processed ? 'Integrada' : (p.process_note ?? 'Pendente')}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
