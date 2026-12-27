import { useState } from 'react';
import {
  AlertTriangle,
  BarChart3,
  Briefcase,
  Building2,
  Calculator,
  Check,
  CheckCircle2,
  Copy,
  Database,
  FileSpreadsheet,
  Home,
  Lock,
  Menu,
  RefreshCw,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import type { EnvironmentStatus, CalculationExplanation } from '../../shared/types.ts';
import {
  STATUTORY_IRPS_2026_BRACKETS,
  STATUTORY_MIN_WAGES_2026,
  calculateIrpsAndInss,
  calculateIspc,
  calculateVat,
  formatMzn,
} from '../../shared/mozambiqueTaxEngine.ts';
import {
  ISPC_ACTIVITY_LABELS,
  NAV_MODULES,
  type IspcActivityType,
  type ModuleKey,
} from '../../shared/constants.ts';
import { CalculationModal, StateBanner } from './ui.tsx';

const MODULE_ICONS: Record<string, typeof Home> = {
  inicio: Home,
  pessoas: Users,
  salarios: Calculator,
  vendas: FileSpreadsheet,
  compras: ShoppingCart,
  dinheiro: Wallet,
  contabilidade: Building2,
  impostos: Briefcase,
  relatorios: BarChart3,
  definicoes: Settings,
};

const APP_USER_SQL = `DO $$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    CREATE ROLE app_user LOGIN PASSWORD '<DEFINA_SENHA_FORTE>';
  ELSE
    ALTER ROLE app_user LOGIN PASSWORD '<DEFINA_SENHA_FORTE>';
  END IF;
END
$$;
GRANT USAGE ON SCHEMA public TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON ALL TABLES IN SCHEMA public TO app_user;
REVOKE UPDATE, DELETE, TRUNCATE ON TABLE audit_logs FROM app_user;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO app_user;
SELECT rolname, rolsuper, rolbypassrls FROM pg_roles WHERE rolname = 'app_user';`;

const ENCRYPTION_KEY_CMD = 'openssl rand -base64 32';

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
  const [selectedModule, setSelectedModule] = useState<ModuleKey | null>(null);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [copiedId, setCopiedId] = useState<string | null>(null);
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

  async function copyText(id: string, text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedId(id);
      setTimeout(() => setCopiedId((curr) => (curr === id ? null : curr)), 2000);
    } catch {
      setCopiedId(null);
    }
  }

  const checks = [
    {
      label: 'DATABASE_URL (papel app_user, sem BYPASSRLS)',
      ok: Boolean(status?.databaseConfigured),
      detail: 'Ligação de runtime à base de dados Neon PostgreSQL.',
    },
    {
      label: 'MIGRATION_DATABASE_URL (papel owner)',
      ok: Boolean(status?.migrationDatabaseConfigured),
      detail: 'Usada apenas para aplicar migrações e privilégios mínimos do papel app_user.',
    },
    {
      label: 'NEON_AUTH_BASE_URL',
      ok: Boolean(status?.neonAuthConfigured),
      detail: 'Endpoint base do Neon Auth (e-mail/senha e Google) mantido só no servidor.',
    },
    {
      label: 'ENCRYPTION_KEY (32 bytes em base64 ou hex)',
      ok: Boolean(status?.encryptionKeyConfigured),
      detail:
        status?.encryptionKeyState === 'invalid'
          ? 'A variável existe no servidor, mas não contém exactamente 32 bytes válidos em base64 (44 caracteres) ou hex (64 caracteres).'
          : 'Cifra AES-256-GCM de contas bancárias, NIB, IBAN e segredos MFA.',
    },
    {
      label: 'Ligação PostgreSQL & esquema M1–M14',
      ok: Boolean(status?.databaseReachable && status?.schemaReady),
      detail: status?.schemaReady
        ? 'Migrações 001–008 aplicadas e tabelas M1–M14 encontradas.'
        : 'As migrações são aplicadas automaticamente no arranque com MIGRATION_DATABASE_URL.',
    },
    {
      label: 'Isolamento FORCE RLS & papel restrito',
      ok: Boolean(status?.rlsVerified),
      detail: status?.appRoleInfo
        ? `Papel actual: ${status.appRoleInfo.roleName} · BYPASSRLS: ${status.appRoleInfo.bypassRls ? 'SIM (corrigir)' : 'Não'}`
        : 'Será verificado assim que a ligação PostgreSQL estiver activa.',
    },
  ];

  const pendingCount = checks.filter((c) => !c.ok).length;
  const needsEncryptionKey = !status?.encryptionKeyConfigured;
  const needsRestrictedRole = Boolean(
    status?.appRoleInfo && (status.appRoleInfo.bypassRls || status.appRoleInfo.isSuperuser)
  );
  const currentLockedModule = selectedModule
    ? NAV_MODULES.find((m) => m.key === selectedModule) ?? null
    : null;

  const irpsResult = calculateIrpsAndInss(Number(gross) || 0, Number(deps) || 0);
  const vatResult = calculateVat(Number(vatAmount) || 0, Number(vatRate) || 16, vatIncluded);
  const ispcResult = calculateIspc(
    Number(ispcQuarter) || 0,
    ispcActivity,
    Number(ispcAnnual) || 0
  );

  function renderNavItems(onSelect?: () => void) {
    return (
      <>
        <p className="px-3 pt-1 pb-1.5 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          Menu principal (M1–M14)
        </p>
        {NAV_MODULES.map((mod) => {
          const Icon = MODULE_ICONS[mod.key] ?? Home;
          const isSelected = selectedModule === mod.key;
          return (
            <button
              key={mod.key}
              type="button"
              onClick={() => {
                setSelectedModule(mod.key);
                setActiveTab('setup');
                onSelect?.();
              }}
              className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors min-h-[42px] ${
                isSelected
                  ? 'bg-brand-50 text-brand-800'
                  : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
              }`}
            >
              <span className="flex items-center gap-2.5 truncate">
                <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                <span className="truncate">{mod.label}</span>
              </span>
              <Lock className="w-3.5 h-3.5 text-slate-400 shrink-0" aria-label="Aguarda ligação segura" />
            </button>
          );
        })}

        <div className="pt-3 mt-3 border-t border-slate-200 space-y-1">
          <p className="px-3 pb-1 text-[11px] font-semibold uppercase tracking-wider text-slate-400">
            Disponível agora
          </p>
          <button
            type="button"
            onClick={() => {
              setSelectedModule(null);
              setActiveTab('setup');
              onSelect?.();
            }}
            className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors min-h-[42px] ${
              !selectedModule && activeTab === 'setup'
                ? 'bg-brand-50 text-brand-800'
                : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <span className="flex items-center gap-2.5 truncate">
              <ShieldCheck className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span className="truncate">Estado da ligação</span>
            </span>
            <span className="text-[11px] font-mono font-semibold text-amber-700 shrink-0">
              {pendingCount}
            </span>
          </button>
          <button
            type="button"
            onClick={() => {
              setSelectedModule(null);
              setActiveTab('legal');
              onSelect?.();
            }}
            className={`w-full flex items-center gap-2 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors min-h-[42px] ${
              !selectedModule && activeTab === 'legal'
                ? 'bg-brand-50 text-brand-800'
                : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
            }`}
          >
            <span className="flex items-center gap-2.5 truncate">
              <Calculator className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span className="truncate">Regras legais 2026</span>
            </span>
          </button>
        </div>
      </>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Sidebar desktop */}
      <aside className="hidden lg:flex lg:flex-col w-64 bg-white border-r border-slate-200 shrink-0">
        <div className="h-16 px-5 flex items-center border-b border-slate-200">
          <span className="font-display text-base font-bold tracking-tight text-slate-900 whitespace-nowrap">
            OST Business360
          </span>
        </div>

        <nav className="flex-1 p-3 space-y-1 overflow-y-auto" aria-label="Menu principal">
          {renderNavItems()}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-1 text-xs">
          <p className="font-semibold text-slate-900">Acesso real protegido</p>
          <p className="text-slate-500">
            Faltam {pendingCount} {pendingCount === 1 ? 'requisito de segurança' : 'requisitos de segurança'} para abrir o início de sessão.
          </p>
        </div>
      </aside>

      {/* Gaveta mobile */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-64 bg-white h-full border-r border-slate-200 flex flex-col">
            <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200">
              <span className="font-display text-base font-bold text-slate-900">OST Business360</span>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="p-2 text-slate-600"
                aria-label="Fechar menu"
              >
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto" aria-label="Menu principal móvel">
              {renderNavItems(() => setMobileMenuOpen(false))}
            </nav>
          </div>
          <div className="flex-1 bg-slate-950/30" onClick={() => setMobileMenuOpen(false)} />
        </div>
      )}

      {/* Conteudo principal */}
      <div className="flex-1 min-w-0 flex flex-col">
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4">
          <div className="flex items-center gap-3 min-w-0">
            <button
              type="button"
              onClick={() => setMobileMenuOpen(true)}
              className="lg:hidden p-2 rounded-lg text-slate-600 hover:bg-slate-100"
              aria-label="Abrir menu"
            >
              <Menu className="w-5 h-5" />
            </button>
            <p className="text-sm font-semibold text-slate-900 truncate">
              {currentLockedModule
                ? currentLockedModule.label
                : activeTab === 'legal'
                  ? 'Regras legais 2026'
                  : 'Estado da ligação Neon'}
            </p>
          </div>
          <button
            type="button"
            onClick={onRecheck}
            disabled={loading}
            className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-medium text-slate-700 bg-white border border-slate-300 rounded-lg hover:bg-slate-50 transition-colors whitespace-nowrap shrink-0 min-h-[38px]"
          >
            <RefreshCw className={`w-3.5 h-3.5 ${loading ? 'animate-spin' : ''}`} />
            Verificar ligação
          </button>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-6xl w-full mx-auto space-y-6">
          {currentLockedModule && (
            <div className="bg-amber-50 border border-amber-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
              <div className="flex items-start gap-3">
                <Lock className="w-5 h-5 text-amber-700 shrink-0 mt-0.5" aria-hidden="true" />
                <div>
                  <h2 className="text-sm font-semibold text-amber-950">
                    {currentLockedModule.label} está pronto, mas aguarda activação segura
                  </h2>
                  <p className="mt-1 text-xs text-amber-900">
                    {currentLockedModule.description} Para não apresentar dados simulados nem ignorar o isolamento entre empresas, conclua os {pendingCount} requisitos abaixo e clique em <strong>Verificar ligação</strong>.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setSelectedModule(null)}
                className="px-3.5 py-2 text-xs font-semibold text-amber-900 bg-white border border-amber-300 rounded-lg hover:bg-amber-100 whitespace-nowrap shrink-0 min-h-[38px]"
              >
                Ver estado geral
              </button>
            </div>
          )}

          <div className="flex flex-col sm:flex-row sm:items-end sm:justify-between gap-4">
            <div>
              <h1 className="text-2xl sm:text-3xl font-bold tracking-tight text-slate-900">
                Configuração real do ambiente Neon
              </h1>
              <p className="mt-2 text-sm text-slate-600 max-w-2xl">
                Todos os módulos (M1–M14) estão prontos e o menu principal já está visível à esquerda. O início de sessão e o acesso aos dados reais desbloqueiam-se assim que os requisitos obrigatórios (incluindo <span className="font-mono">ENCRYPTION_KEY</span> e papel restrito com <span className="font-mono">FORCE ROW LEVEL SECURITY</span>) estiverem concluídos.
              </p>
            </div>
            <div className="inline-flex items-center gap-1 p-1 bg-slate-200/70 rounded-lg self-start">
              <button
                type="button"
                onClick={() => {
                  setSelectedModule(null);
                  setActiveTab('setup');
                }}
                className={`px-3.5 py-2 text-xs font-medium rounded-md transition-colors whitespace-nowrap min-h-[36px] ${
                  activeTab === 'setup' ? 'bg-white text-slate-900 shadow-sm' : 'text-slate-600 hover:text-slate-900'
                }`}
              >
                Estado da ligação
              </button>
              <button
                type="button"
                onClick={() => {
                  setSelectedModule(null);
                  setActiveTab('legal');
                }}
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
              <section className="lg:col-span-2 space-y-6">
                <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                      <Database className="w-4 h-4 text-brand-700" aria-hidden="true" />
                      <h2 className="text-sm font-semibold text-slate-900">Verificações obrigatórias (M1–M14)</h2>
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
                </div>

                {(needsEncryptionKey || needsRestrictedRole) && (
                  <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-5">
                    <h2 className="text-sm font-semibold text-slate-900">
                      Acções exactas para desbloquear o início de sessão
                    </h2>

                    {needsEncryptionKey && (
                      <div className="space-y-2">
                        <p className="text-xs font-medium text-slate-800">
                          1. Gere e adicione <code className="font-mono bg-slate-100 px-1 rounded">ENCRYPTION_KEY</code> no painel <strong>Secrets</strong>:
                        </p>
                        <div className="flex items-center justify-between gap-2 bg-slate-900 text-slate-100 rounded-lg px-3.5 py-2.5 text-xs font-mono">
                          <span className="truncate">{ENCRYPTION_KEY_CMD}</span>
                          <button
                            type="button"
                            onClick={() => void copyText('enc', ENCRYPTION_KEY_CMD)}
                            className="inline-flex items-center gap-1 text-slate-300 hover:text-white shrink-0"
                          >
                            {copiedId === 'enc' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                            {copiedId === 'enc' ? 'Copiado' : 'Copiar'}
                          </button>
                        </div>
                      </div>
                    )}

                    {needsRestrictedRole && (
                      <div className="space-y-2">
                        <p className="text-xs font-medium text-slate-800">
                          {needsEncryptionKey ? '2.' : '1.'} No <strong>Neon SQL Editor</strong>, crie o papel <code className="font-mono bg-slate-100 px-1 rounded">app_user</code> sem <code className="font-mono bg-slate-100 px-1 rounded">BYPASSRLS</code> e actualize <code className="font-mono bg-slate-100 px-1 rounded">DATABASE_URL</code> em <strong>Secrets</strong> para usar esse utilizador (mantenha <code className="font-mono bg-slate-100 px-1 rounded">MIGRATION_DATABASE_URL</code> com <code className="font-mono bg-slate-100 px-1 rounded">{status?.appRoleInfo?.roleName}</code>):
                        </p>
                        <div className="relative bg-slate-900 text-slate-100 rounded-lg p-3.5 text-xs font-mono overflow-x-auto">
                          <button
                            type="button"
                            onClick={() => void copyText('sql', APP_USER_SQL)}
                            className="absolute top-2.5 right-2.5 inline-flex items-center gap-1 text-slate-300 hover:text-white bg-slate-800 px-2 py-1 rounded"
                          >
                            {copiedId === 'sql' ? <Check className="w-3.5 h-3.5 text-emerald-400" /> : <Copy className="w-3.5 h-3.5" />}
                            {copiedId === 'sql' ? 'Copiado' : 'Copiar'}
                          </button>
                          <pre className="pr-20 leading-relaxed">{APP_USER_SQL}</pre>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </section>

              <aside className="space-y-4">
                <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                  <div className="flex items-center gap-2">
                    <ShieldCheck className="w-4 h-4 text-brand-700" aria-hidden="true" />
                    <h2 className="text-sm font-semibold text-slate-900">Sequência após configurar</h2>
                  </div>
                  <ol className="text-xs text-slate-700 space-y-2.5 list-decimal pl-4 leading-relaxed">
                    <li>
                      Guarde <code className="font-mono bg-slate-100 px-1 rounded">ENCRYPTION_KEY</code> e a nova <code className="font-mono bg-slate-100 px-1 rounded">DATABASE_URL</code> (com <code className="font-mono bg-slate-100 px-1 rounded">app_user</code>) em <strong>Secrets</strong>.
                    </li>
                    <li>
                      Ao reiniciar o servidor, os privilégios mínimos em todas as tabelas e funções serão aplicados automaticamente.
                    </li>
                    <li>
                      Registe o domínio desta aplicação em <strong>Trusted Domains</strong> no Neon Auth.
                    </li>
                    <li>
                      Clique em <strong>Verificar ligação</strong> para abrir o início de sessão e o menu completo da sua empresa.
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
      </div>

      <CalculationModal explanation={explanation} onClose={() => setExplanation(null)} />
    </div>
  );
}
