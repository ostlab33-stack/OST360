import { useState } from 'react';
import { RefreshCw, Calculator, Database, ShieldCheck, AlertTriangle, CheckCircle2 } from 'lucide-react';
import type { EnvironmentStatus, CalculationExplanation } from '../../shared/types.ts';
import {
  STATUTORY_IRPS_2026_BRACKETS,
  STATUTORY_MIN_WAGES_2026,
  calculateIrpsAndInss,
  calculateIspc,
  calculateVat,
  formatMzn,
} from '../../shared/mozambiqueTaxEngine.ts';
import { ISPC_ACTIVITY_LABELS, type IspcActivityType } from '../../shared/constants.ts';
import { CalculationModal, StateBanner } from './ui.tsx';

export function SetupChecklistView({
  status,
  loading,
  onRecheck,
}: {
  status: EnvironmentStatus | null;
  loading: boolean;
  onRecheck: () => void;
}) {
  const [activeTab, setActiveTab] = useState<'setup' | 'legal'>('setup');
  const [calcKind, setCalcKind] = useState<'irps' | 'vat' | 'ispc'>('irps');
  const [gross, setGross] = useState('45000');
  const [deps, setDeps] = useState('0');
  const [vatAmount, setVatAmount] = useState('10000');
  const [vatIncluded, setVatIncluded] = useState(false);
  const [vatRate, setVatRate] = useState('16');
  const [ispcQuarter, setIspcQuarter] = useState('200000');
  const [ispcActivity, setIspcActivity] = useState<IspcActivityType>('comercio_industria_agraria');
  const [ispcAnnual, setIspcAnnual] = useState('800000');
  const [explanation, setExplanation] = useState<CalculationExplanation | null>(null);

  const checks = [
    {
      label: 'DATABASE_URL (papel app_user, sem BYPASSRLS)',
      ok: Boolean(status?.databaseConfigured),
      detail: 'Ligação de runtime à base de dados Neon PostgreSQL.',
    },
    {
      label: 'MIGRATION_DATABASE_URL (papel owner)',
      ok: Boolean(status?.migrationDatabaseConfigured),
      detail: 'Usada apenas pelo script npm run db:migrate.',
    },
    {
      label: 'NEON_AUTH_BASE_URL',
      ok: Boolean(status?.neonAuthConfigured),
      detail: 'Endpoint base do Neon Auth (e-mail/senha e Google) mantido só no servidor.',
    },
    {
      label: 'ENCRYPTION_KEY (32 bytes em base64)',
      ok: Boolean(status?.encryptionKeyConfigured),
      detail: 'Cifra AES-256-GCM de contas bancárias, NIB, IBAN e segredos MFA.',
    },
    {
      label: 'Ligação PostgreSQL & esquema M1',
      ok: Boolean(status?.databaseReachable && status?.schemaReady),
      detail: status?.schemaReady
        ? 'Tabelas da Fase 1 encontradas.'
        : 'Execute npm run db:migrate após configurar as variáveis Neon.',
    },
    {
      label: 'Isolamento FORCE RLS & papel restrito',
      ok: Boolean(status?.rlsVerified),
      detail: status?.appRoleInfo
        ? `Papel actual: ${status.appRoleInfo.roleName} · BYPASSRLS: ${status.appRoleInfo.bypassRls ? 'SIM (corrigir)' : 'Não'}`
        : 'Será verificado assim que a ligação PostgreSQL estiver activa.',
    },
  ];

  const irpsResult = calculateIrpsAndInss(Number(gross) || 0, Number(deps) || 0);
  const vatResult = calculateVat(Number(vatAmount) || 0, Number(vatRate) || 16, vatIncluded);
  const ispcResult = calculateIspc(
    Number(ispcQuarter) || 0,
    ispcActivity,
    Number(ispcAnnual) || 0
  );

  return (
    <div className="min-h-screen bg-slate-50">
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-6xl mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <span className="font-display text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap">
              OST Business360
            </span>
            <span className="text-slate-300 hidden sm:inline" aria-hidden="true">·</span>
            <span className="text-xs text-slate-500 hidden sm:inline truncate">
              Fase 1 (M1) · Gestão para PMEs de Moçambique
            </span>
          </div>
          <button
            type="button"
            onClick={onRecheck}
            disabled={loading}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 min-h-[40px]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Verificar ligação
          </button>
        </div>
      </header>

      <main className="max-w-6xl mx-auto px-4 sm:px-6 py-8 space-y-6">
        <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
              Configuração real do ambiente Neon
            </h1>
            <p className="mt-2 text-sm text-slate-600 max-w-2xl">
              Para garantir zero simulações e isolamento real entre empresas, o início de sessão e o registo de dados permanecem bloqueados até que o Neon PostgreSQL, o Neon Auth e o esquema com <span className="font-mono">FORCE ROW LEVEL SECURITY</span> estejam activos.
            </p>
          </div>
          <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg self-start">
            <button
              type="button"
              onClick={() => setActiveTab('setup')}
              className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap min-h-[36px] ${
                activeTab === 'setup' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Estado da ligação
            </button>
            <button
              type="button"
              onClick={() => setActiveTab('legal')}
              className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap min-h-[36px] ${
                activeTab === 'legal' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              Regras legais 2026
            </button>
          </div>
        </div>

        {status?.errorMessage && (
          <StateBanner tone="error" title="Erro ao contactar a base de dados" message={status.errorMessage} />
        )}

        {activeTab === 'setup' ? (
          <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
            <section className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
                <div className="flex items-center gap-2">
                  <Database className="w-4 h-4 text-brand-700" aria-hidden="true" />
                  <h2 className="text-sm font-semibold text-slate-900">Verificações obrigatórias da Fase 1</h2>
                </div>
                <span className="text-xs font-mono text-slate-500">
                  {checks.filter((c) => c.ok).length}/{checks.length} prontas
                </span>
              </div>
              <ul className="divide-y divide-slate-100">
                {checks.map((item) => (
                  <li key={item.label} className="px-5 py-4 flex items-start justify-between gap-4">
                    <div>
                      <p className="text-sm font-medium text-slate-900">{item.label}</p>
                      <p className="mt-0.5 text-xs text-slate-600">{item.detail}</p>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1.5 text-xs font-semibold whitespace-nowrap shrink-0 ${
                        item.ok ? 'text-emerald-700' : 'text-amber-700'
                      }`}
                    >
                      {item.ok ? (
                        <>
                          <CheckCircle2 className="w-4 h-4" aria-hidden="true" />
                          OK
                        </>
                      ) : (
                        <>
                          <AlertTriangle className="w-4 h-4" aria-hidden="true" />
                          Em falta
                        </>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </section>

            <aside className="space-y-4">
              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <div className="flex items-center gap-2">
                  <ShieldCheck className="w-4 h-4 text-brand-700" aria-hidden="true" />
                  <h2 className="text-sm font-semibold text-slate-900">Passos para activar</h2>
                </div>
                <ol className="text-xs text-slate-700 space-y-2.5 list-decimal pl-4 leading-relaxed">
                  <li>
                    No <strong>Neon Console</strong>, crie o papel <code className="font-mono bg-slate-100 px-1 rounded">app_user</code> sem <code className="font-mono bg-slate-100 px-1 rounded">BYPASSRLS</code> e active o <strong>Neon Auth</strong> (e-mail/senha e Google).
                  </li>
                  <li>
                    Adicione as variáveis <code className="font-mono bg-slate-100 px-1 rounded">DATABASE_URL</code>, <code className="font-mono bg-slate-100 px-1 rounded">MIGRATION_DATABASE_URL</code>, <code className="font-mono bg-slate-100 px-1 rounded">NEON_AUTH_BASE_URL</code> e <code className="font-mono bg-slate-100 px-1 rounded">ENCRYPTION_KEY</code> no painel <strong>Secrets</strong>.
                  </li>
                  <li>
                    Execute <code className="font-mono bg-slate-100 px-1 rounded">npm run db:migrate</code> para criar as tabelas com <code className="font-mono bg-slate-100 px-1 rounded">FORCE RLS</code> e carregar as tabelas legais oficiais de 2026.
                  </li>
                  <li>
                    Registe o domínio desta aplicação em <strong>Trusted Domains</strong> no Neon Auth e clique em <strong>Verificar ligação</strong>.
                  </li>
                </ol>
              </div>

              <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-2">
                <p className="text-xs font-semibold text-slate-900">Estado de integrações externas</p>
                <div className="text-xs text-slate-600 space-y-1.5">
                  <p>Envio de e-mails (convites): <span className="font-semibold text-amber-700">Não integrado</span></p>
                  <p>Portal da AT / SAF-T: <span className="font-semibold text-amber-700">Não integrado</span></p>
                  <p>Armazenamento de ficheiros: <span className="font-medium text-slate-900">PostgreSQL privado (RLS)</span></p>
                  <p>Fuso e moeda: <span className="font-mono text-slate-900">Africa/Maputo · MZN</span></p>
                </div>
              </div>
            </aside>
          </div>
        ) : (
          <div className="space-y-6">
            <StateBanner
              tone="info"
              message="Consulta de referência às fórmulas estatutárias carregadas no motor de cálculo (Leis de 29/12/2025, BR I Série n.º 248). A gravação de novas vigências e aprovação auditada ficam disponíveis após ligar o Neon PostgreSQL."
            />

            <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                <div>
                  <h2 className="text-base font-semibold text-slate-900">
                    Verificador de cálculos estatutários (2026)
                  </h2>
                  <p className="text-xs text-slate-600">
                    Use o botão &ldquo;Como foi calculado?&rdquo; para inspeccionar a fórmula, valores e base legal.
                  </p>
                </div>
                <div className="inline-flex items-center gap-1 p-1 bg-slate-100 rounded-lg self-start">
                  <button
                    type="button"
                    onClick={() => setCalcKind('irps')}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md ${calcKind === 'irps' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'}`}
                  >
                    IRPS + INSS
                  </button>
                  <button
                    type="button"
                    onClick={() => setCalcKind('vat')}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md ${calcKind === 'vat' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'}`}
                  >
                    IVA
                  </button>
                  <button
                    type="button"
                    onClick={() => setCalcKind('ispc')}
                    className={`px-3 py-1.5 text-xs font-medium rounded-md ${calcKind === 'ispc' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600'}`}
                  >
                    ISPC
                  </button>
                </div>
              </div>

              {calcKind === 'irps' && (
                <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-end">
                  <label className="block text-xs font-medium text-slate-700">
                    Salário bruto (MT)
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={gross}
                      onChange={(e) => setGross(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums min-h-[42px]"
                    />
                  </label>
                  <label className="block text-xs font-medium text-slate-700">
                    Dependentes
                    <input
                      type="number"
                      min="0"
                      max="10"
                      value={deps}
                      onChange={(e) => setDeps(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums min-h-[42px]"
                    />
                  </label>
                  <button
                    type="button"
                    onClick={() => setExplanation(irpsResult.explanation)}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[42px]"
                  >
                    <Calculator className="w-4 h-4" />
                    Como foi calculado?
                  </button>

                  <div className="md:col-span-3 grid grid-cols-2 sm:grid-cols-4 gap-4 pt-4 border-t border-slate-100">
                    <div>
                      <p className="text-xs text-slate-500">IRPS a reter</p>
                      <p className="mt-0.5 font-mono tabular-nums text-base font-semibold text-slate-900">{formatMzn(irpsResult.irps)}</p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500">INSS trabalhador (3%)</p>
                      <p className="mt-0.5 font-mono tabular-nums text-base font-semibold text-slate-900">{formatMzn(irpsResult.inssEmployee)}</p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500">INSS empresa (4%)</p>
                      <p className="mt-0.5 font-mono tabular-nums text-base font-semibold text-slate-900">{formatMzn(irpsResult.inssEmployer)}</p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500">Salário líquido</p>
                      <p className="mt-0.5 font-mono tabular-nums text-base font-semibold text-brand-800">{formatMzn(irpsResult.netSalary)}</p>
                    </div>
                  </div>
                </div>
              )}

              {calcKind === 'vat' && (
                <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-end">
                  <label className="block text-xs font-medium text-slate-700">
                    Valor (MT)
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={vatAmount}
                      onChange={(e) => setVatAmount(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums min-h-[42px]"
                    />
                  </label>
                  <label className="block text-xs font-medium text-slate-700">
                    Taxa (%)
                    <select
                      value={vatRate}
                      onChange={(e) => setVatRate(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                    >
                      <option value="16">16% — Taxa normal</option>
                      <option value="5">5% — Reduzida (saúde, ensino, formação)</option>
                      <option value="0">0% — Isento</option>
                    </select>
                  </label>
                  <label className="flex items-center gap-2 text-xs font-medium text-slate-700 min-h-[42px]">
                    <input
                      type="checkbox"
                      checked={vatIncluded}
                      onChange={(e) => setVatIncluded(e.target.checked)}
                      className="rounded border-slate-300"
                    />
                    Preço já inclui IVA
                  </label>
                  <button
                    type="button"
                    onClick={() => setExplanation(vatResult.explanation)}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[42px]"
                  >
                    <Calculator className="w-4 h-4" />
                    Como foi calculado?
                  </button>
                  <div className="md:col-span-4 grid grid-cols-3 gap-4 pt-4 border-t border-slate-100">
                    <div>
                      <p className="text-xs text-slate-500">Base tributável</p>
                      <p className="mt-0.5 font-mono tabular-nums text-base font-semibold text-slate-900">{formatMzn(vatResult.baseAmount)}</p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500">IVA</p>
                      <p className="mt-0.5 font-mono tabular-nums text-base font-semibold text-slate-900">{formatMzn(vatResult.vatAmount)}</p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500">Total</p>
                      <p className="mt-0.5 font-mono tabular-nums text-base font-semibold text-brand-800">{formatMzn(vatResult.totalAmount)}</p>
                    </div>
                  </div>
                </div>
              )}

              {calcKind === 'ispc' && (
                <div className="grid grid-cols-1 md:grid-cols-4 gap-4 items-end">
                  <label className="block text-xs font-medium text-slate-700">
                    Volume trimestral (MT)
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={ispcQuarter}
                      onChange={(e) => setIspcQuarter(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums min-h-[42px]"
                    />
                  </label>
                  <label className="block text-xs font-medium text-slate-700">
                    Volume anual de referência (MT)
                    <input
                      type="number"
                      min="0"
                      step="0.01"
                      value={ispcAnnual}
                      onChange={(e) => setIspcAnnual(e.target.value)}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono tabular-nums min-h-[42px]"
                    />
                  </label>
                  <label className="block text-xs font-medium text-slate-700">
                    Actividade ISPC
                    <select
                      value={ispcActivity}
                      onChange={(e) => setIspcActivity(e.target.value as IspcActivityType)}
                      className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                    >
                      {Object.entries(ISPC_ACTIVITY_LABELS).map(([k, v]) => (
                        <option key={k} value={k}>{v}</option>
                      ))}
                    </select>
                  </label>
                  <button
                    type="button"
                    onClick={() => setExplanation(ispcResult.explanation)}
                    className="inline-flex items-center justify-center gap-2 px-4 py-2 text-sm font-medium text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[42px]"
                  >
                    <Calculator className="w-4 h-4" />
                    Como foi calculado?
                  </button>
                  <div className="md:col-span-4 grid grid-cols-2 sm:grid-cols-4 gap-4 pt-4 border-t border-slate-100">
                    <div>
                      <p className="text-xs text-slate-500">Taxa aplicada</p>
                      <p className="mt-0.5 font-mono tabular-nums text-base font-semibold text-slate-900">{ispcResult.ratePercent}%</p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500">Imposto calculado</p>
                      <p className="mt-0.5 font-mono tabular-nums text-base font-semibold text-slate-900">{formatMzn(ispcResult.taxCalculated + ispcResult.excessTax)}</p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500">Pagamento exigido?</p>
                      <p className="mt-0.5 text-sm font-semibold text-slate-900">{ispcResult.paymentRequired ? 'Sim' : 'Não (< 500 MT)'}</p>
                    </div>
                    <div>
                      <p className="text-xs text-slate-500">Total a pagar</p>
                      <p className="mt-0.5 font-mono tabular-nums text-base font-semibold text-brand-800">{formatMzn(ispcResult.totalTaxDue)}</p>
                    </div>
                  </div>
                </div>
              )}
            </section>

            <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200">
                <h2 className="text-sm font-semibold text-slate-900">Tabela IRPS 2026 (Lei 11/2025, art. 65-A)</h2>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-2.5 text-right font-semibold">Limite inferior</th>
                      <th className="px-4 py-2.5 text-right font-semibold">0 dep.</th>
                      <th className="px-4 py-2.5 text-right font-semibold">1 dep.</th>
                      <th className="px-4 py-2.5 text-right font-semibold">2 dep.</th>
                      <th className="px-4 py-2.5 text-right font-semibold">3 dep.</th>
                      <th className="px-4 py-2.5 text-right font-semibold">4+ dep.</th>
                      <th className="px-4 py-2.5 text-right font-semibold">Coef.</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 font-mono tabular-nums">
                    {STATUTORY_IRPS_2026_BRACKETS.map((b) => (
                      <tr key={b.sort_order} className="hover:bg-slate-50">
                        <td className="px-4 py-2.5 text-right text-slate-900">
                          {Number(b.lower_limit) === 0 ? 'até 20.249,99' : Number(b.lower_limit).toLocaleString('pt-MZ')}
                        </td>
                        <td className="px-4 py-2.5 text-right">{b.fixed_dep_0 ?? '–'}</td>
                        <td className="px-4 py-2.5 text-right">{b.fixed_dep_1 ?? '–'}</td>
                        <td className="px-4 py-2.5 text-right">{b.fixed_dep_2 ?? '–'}</td>
                        <td className="px-4 py-2.5 text-right">{b.fixed_dep_3 ?? '–'}</td>
                        <td className="px-4 py-2.5 text-right">{b.fixed_dep_4_plus ?? '–'}</td>
                        <td className="px-4 py-2.5 text-right">{b.coefficient ? Number(b.coefficient).toFixed(2) : '–'}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>

            <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-2">
                <h2 className="text-sm font-semibold text-slate-900">Salários mínimos desde 01/04/2026 (MT)</h2>
                <span className="text-xs font-semibold text-amber-700">Por confirmar no texto oficial</span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-xs text-left">
                  <thead className="bg-slate-50 text-slate-600 border-b border-slate-200">
                    <tr>
                      <th className="px-4 py-2.5 font-semibold">Sector</th>
                      <th className="px-4 py-2.5 font-semibold">Subsector</th>
                      <th className="px-4 py-2.5 text-right font-semibold">Valor mensal</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {STATUTORY_MIN_WAGES_2026.map((w) => (
                      <tr key={`${w.sector_code}-${w.subsector_code}`} className="hover:bg-slate-50">
                        <td className="px-4 py-2 text-slate-900">{w.sector_name}</td>
                        <td className="px-4 py-2 text-slate-600">{w.subsector_name}</td>
                        <td className="px-4 py-2 text-right font-mono tabular-nums text-slate-900">
                          {formatMzn(w.monthly_amount)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          </div>
        )}
      </main>

      <CalculationModal explanation={explanation} onClose={() => setExplanation(null)} />
    </div>
  );
}
