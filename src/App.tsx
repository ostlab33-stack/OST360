import { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  Briefcase,
  Building2,
  Calculator,
  FileSpreadsheet,
  HelpCircle,
  Home,
  LogOut,
  Menu,
  Search,
  Settings,
  ShoppingCart,
  Users,
  Wallet,
  X,
} from 'lucide-react';
import {
  NAV_MODULES,
  ROLE_LABELS,
  type ModuleKey,
} from '../shared/constants.ts';
import type { EnvironmentStatus, SessionContext } from '../shared/types.ts';
import { ApiError, apiRequest, getAuthToken, setAuthToken } from './lib/api.ts';
import { SetupChecklistView } from './components/SetupChecklistView.tsx';
import { AuthView } from './components/AuthView.tsx';
import { OnboardingWizard } from './components/OnboardingWizard.tsx';
import { SettingsView, type SettingsTab } from './components/SettingsView.tsx';
import { PeopleView, type PeopleTab } from './components/PeopleView.tsx';
import { PayrollView, type PayrollTab } from './components/PayrollView.tsx';
import { SalesView, type SalesTab } from './components/SalesView.tsx';
import { PurchasesStockView, type PurchasesTab } from './components/PurchasesStockView.tsx';
import { TreasuryView, type TreasuryTab } from './components/TreasuryView.tsx';
import { AccountingView, type AccountingTab } from './components/AccountingView.tsx';
import { TaxesView, type TaxesTab } from './components/TaxesView.tsx';
import { ReportsView, type ReportsTab } from './components/ReportsView.tsx';
import { EmptyState, HelpDrawer, LoadingRows, StateBanner } from './components/ui.tsx';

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

interface TodayDashboard {
  summary: {
    establishments: number;
    bankAccounts: number;
    departments: number;
    activeUsers: number;
    pendingInvites: number;
    unconfirmedLegal: number;
  };
  tasks: Array<{
    id: string;
    title: string;
    detail: string;
    severity: 'info' | 'warning' | 'action';
    targetSection: string;
  }>;
  fiscalCalendar: Array<{
    tax_type: string;
    obligation_name: string;
    frequency: string;
    due_rule: Record<string, unknown>;
    verification_status: 'confirmado' | 'por_confirmar';
  }>;
  taxRegime: 'geral' | 'ispc';
}

const HELP_BY_MODULE: Record<string, Array<{ q: string; a: string }>> = {
  inicio: [
    { q: 'O que aparece em "O que fazer hoje"?', a: 'Apenas pendências reais da base de dados da sua empresa em todos os módulos (M1–M14): configuração inicial, contratos, férias, salários, facturas vencidas, stock mínimo, reconciliação, plano PGC, obrigações fiscais e pedidos de RH.' },
    { q: 'Existem dados simulados nesta app?', a: 'Não. Sem ligação Neon configurada é apresentada a lista de verificação real. Integrações externas sem credenciais aparecem explicitamente como "Não integrado".' },
  ],
  pessoas: [
    { q: 'Quem pode ver processos disciplinares e cessações?', a: 'Acesso restrito exclusivamente a Admin e RH, com auditoria completa e validação dos limites da Lei 13/2023.' },
    { q: 'Como funciona o portal do colaborador?', a: 'Cada colaborador acede apenas aos seus dados, recibos, férias, faltas e pode pedir actualização de dados sujeita a aprovação de RH/Admin.' },
  ],
  salarios: [
    { q: 'Posso editar uma folha depois de fechada?', a: 'Não. As folhas fechadas ou pagas são protegidas por gatilhos na base de dados. Para correcções, crie uma folha de rectificação ligada à folha original.' },
    { q: 'Quando devem ser entregues IRPS e INSS?', a: 'O INSS (3% trabalhador + 4% empresa) entrega-se até ao dia 10 do mês seguinte. O IRPS retido na fonte entrega-se até ao dia 20 do mês seguinte.' },
    { q: 'O que vê um colaborador no portal?', a: 'Apenas os seus próprios recibos fechados ou pagos e a sua declaração anual de rendimentos.' },
  ],
  vendas: [
    { q: 'Posso editar ou apagar uma factura emitida?', a: 'Não. Depois de emitida com numeração sequencial, é imutável na base de dados. Use uma Nota de crédito para anular ou rectificar.' },
    { q: 'Qual é o efeito do regime ISPC?', a: 'As empresas no regime ISPC emitem facturas obrigatórias sem liquidação de IVA (Lei 9/2025).' },
  ],
  compras: [
    { q: 'Quando o IVA de uma compra é dedutível?', a: 'Apenas com factura de fornecedor inscrito no IVA ou com despacho de importação associado (Lei 10/2025).' },
    { q: 'Como funciona o stock?', a: 'A emissão de vendas abate o stock e a aprovação de compras dá entrada e actualiza o custo médio ponderado automaticamente.' },
  ],
  dinheiro: [
    { q: 'Como funciona a reconciliação?', a: 'Importe o extracto bancário (Excel/CSV) e associe cada linha ao movimento correspondente registado em tesouraria.' },
  ],
  contabilidade: [
    { q: 'Onde está o plano de contas PGC?', a: 'O sistema não inventa contas. Importe o ficheiro oficial PGC-NIRF ou PGC-PE no separador Plano de contas.' },
    { q: 'Posso corrigir um lançamento errado?', a: 'Não se apagam nem se editam lançamentos. Utilize o botão Estornar para lançar o movimento inverso.' },
  ],
  impostos: [
    { q: 'A entrega à AT e ao INSS é automática?', a: 'Não integrado. O módulo apura os valores a partir dos documentos reais, exporta CSV e permite anexar a guia e o comprovativo.' },
    { q: 'Porque não vejo IVA ou IRPC?', a: 'O módulo apresenta apenas os impostos do regime fiscal configurado para a sua empresa (Geral ou ISPC).' },
  ],
  relatorios: [
    { q: 'Como funciona o código QR nos documentos?', a: 'Cada documento arquivado recebe um hash SHA-256 e um código de verificação único dentro da empresa. A assinatura certificada (Lei 3/2017) está marcada como Não integrado.' },
  ],
  definicoes: [
    { q: 'Como funciona o isolamento de dados?', a: 'Cada pedido autenticado define a empresa na transacção PostgreSQL (SET LOCAL) com FORCE ROW LEVEL SECURITY. Nenhuma empresa consegue aceder a registos, ficheiros ou exportações de outra.' },
    { q: 'Quem cria pode aprovar?', a: 'Não, quando existem dois ou mais utilizadores activos na empresa. Se houver apenas um utilizador activo, a aprovação é permitida e explicitamente auditada.' },
    { q: 'Como alterar uma tabela legal sem estragar meses antigos?', a: 'Crie uma nova vigência em rascunho com nova data de início. Ao aprovar, a versão anterior fica preservada como substituída para períodos passados.' },
  ],
};

export default function App() {
  const [envStatus, setEnvStatus] = useState<EnvironmentStatus | null>(null);
  const [envLoading, setEnvLoading] = useState(true);
  const [session, setSession] = useState<SessionContext | null>(null);
  const [sessionLoading, setSessionLoading] = useState(false);

  const [activeModule, setActiveModule] = useState<ModuleKey>('inicio');
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('empresa');
  const [peopleTab, setPeopleTab] = useState<PeopleTab>('colaboradores');
  const [payrollTab, setPayrollTab] = useState<PayrollTab>('folhas');
  const [salesTab, setSalesTab] = useState<SalesTab>('documentos');
  const [purchasesTab, setPurchasesTab] = useState<PurchasesTab>('documentos');
  const [treasuryTab, setTreasuryTab] = useState<TreasuryTab>('saldos');
  const [accountingTab, setAccountingTab] = useState<AccountingTab>('plano');
  const [taxesTab, setTaxesTab] = useState<TaxesTab>('obrigacoes');
  const [reportsTab, setReportsTab] = useState<ReportsTab>('relatorios');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);

  const [today, setToday] = useState<TodayDashboard | null>(null);
  const [todayLoading, setTodayLoading] = useState(false);
  const [todayError, setTodayError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<Array<{ type: string; label: string; section: string }>>([]);

  const inviteToken = new URLSearchParams(window.location.search).get('convite');

  const checkEnvironment = useCallback(async () => {
    setEnvLoading(true);
    try {
      const status = await apiRequest<EnvironmentStatus>('/api/config/status');
      setEnvStatus(status);
    } catch {
      setEnvStatus(null);
    } finally {
      setEnvLoading(false);
    }
  }, []);

  const loadSession = useCallback(async () => {
    if (!getAuthToken()) {
      setSession(null);
      return;
    }
    setSessionLoading(true);
    try {
      const data = await apiRequest<SessionContext>('/api/me');
      setSession(data);
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setAuthToken(null);
      }
      setSession(null);
    } finally {
      setSessionLoading(false);
    }
  }, []);

  const loadToday = useCallback(async () => {
    setTodayLoading(true);
    setTodayError(null);
    try {
      const data = await apiRequest<TodayDashboard>('/api/dashboard/today');
      setToday(data);
    } catch (err) {
      setTodayError(err instanceof Error ? err.message : 'Erro ao carregar resumo diário.');
    } finally {
      setTodayLoading(false);
    }
  }, []);

  useEffect(() => {
    void checkEnvironment();
  }, [checkEnvironment]);

  useEffect(() => {
    if (session?.hasCompany && activeModule === 'inicio') {
      void loadToday();
    }
  }, [activeModule, loadToday, session?.hasCompany]);

  useEffect(() => {
    if (!session?.hasCompany || searchQuery.trim().length < 2) {
      setSearchResults([]);
      return;
    }
    const timer = setTimeout(() => {
      void apiRequest<Array<{ type: string; label: string; section: string }>>(
        `/api/search?q=${encodeURIComponent(searchQuery.trim())}`
      )
        .then(setSearchResults)
        .catch(() => setSearchResults([]));
    }, 250);
    return () => clearTimeout(timer);
  }, [searchQuery, session?.hasCompany]);

  function handleSignOut() {
    setAuthToken(null);
    setSession(null);
    setToday(null);
    setActiveModule('inicio');
  }

  function navigateToSettings(section: string) {
    if (section.startsWith('pessoas:')) {
      const sub = section.slice('pessoas:'.length) as PeopleTab;
      setActiveModule('pessoas');
      setPeopleTab(sub);
      setSearchQuery('');
      setSearchResults([]);
      return;
    }
    if (section.startsWith('salarios:')) {
      const sub = section.slice('salarios:'.length) as PayrollTab;
      setActiveModule('salarios');
      setPayrollTab(sub);
      setSearchQuery('');
      setSearchResults([]);
      return;
    }
    if (section.startsWith('vendas:')) {
      const sub = section.slice('vendas:'.length) as SalesTab;
      setActiveModule('vendas');
      setSalesTab(sub);
      setSearchQuery('');
      setSearchResults([]);
      return;
    }
    if (section.startsWith('compras:')) {
      const sub = section.slice('compras:'.length) as PurchasesTab;
      setActiveModule('compras');
      setPurchasesTab(sub);
      setSearchQuery('');
      setSearchResults([]);
      return;
    }
    if (section.startsWith('dinheiro:')) {
      const sub = section.slice('dinheiro:'.length) as TreasuryTab;
      setActiveModule('dinheiro');
      setTreasuryTab(sub);
      setSearchQuery('');
      setSearchResults([]);
      return;
    }
    if (section.startsWith('contabilidade:')) {
      const sub = section.slice('contabilidade:'.length) as AccountingTab;
      setActiveModule('contabilidade');
      setAccountingTab(sub);
      setSearchQuery('');
      setSearchResults([]);
      return;
    }
    if (section.startsWith('impostos:')) {
      const sub = section.slice('impostos:'.length) as TaxesTab;
      setActiveModule('impostos');
      setTaxesTab(sub);
      setSearchQuery('');
      setSearchResults([]);
      return;
    }
    if (section.startsWith('relatorios:')) {
      const sub = section.slice('relatorios:'.length) as ReportsTab;
      setActiveModule('relatorios');
      setReportsTab(sub);
      setSearchQuery('');
      setSearchResults([]);
      return;
    }
    setActiveModule('definicoes');
    const validTabs: SettingsTab[] = [
      'empresa',
      'estabelecimentos',
      'bancos',
      'estrutura',
      'utilizadores',
      'tabelas_legais',
      'auditoria',
      'exportacoes',
      'seguranca',
    ];
    if (validTabs.includes(section as SettingsTab)) {
      setSettingsTab(section as SettingsTab);
    }
    setSearchQuery('');
    setSearchResults([]);
  }

  // 1. A verificar ligacao real Neon
  if (envLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="w-full max-w-md space-y-3">
          <p className="font-display text-lg font-bold text-slate-900">OST Business360</p>
          <p className="text-sm text-slate-600">A verificar estado do servidor e isolamento da base de dados...</p>
          <LoadingRows rows={3} />
        </div>
      </div>
    );
  }

  // 2. Sem credenciais Neon ou migracoes/RLS por concluir -> checklist real (sem dados simulados)
  if (!envStatus?.ready) {
    return (
      <SetupChecklistView
        status={envStatus}
        loading={envLoading}
        onRecheck={() => void checkEnvironment()}
      />
    );
  }

  // 3. Sem sessao JWT -> ecra real Neon Auth
  if (!session?.authenticated) {
    return (
      <AuthView
        inviteToken={inviteToken}
        onAuthenticated={() => void loadSession()}
      />
    );
  }

  if (sessionLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="w-full max-w-md"><LoadingRows rows={4} /></div>
      </div>
    );
  }

  // 4. Utilizador autenticado mas sem empresa -> assistente inicial / convite
  if (!session.hasCompany || !session.company || !session.membership) {
    return (
      <OnboardingWizard
        userEmail={session.authUser.email}
        userName={session.authUser.name}
        initialInviteToken={inviteToken}
        onComplete={() => void loadSession()}
        onSignOut={handleSignOut}
      />
    );
  }

  const currentModule = NAV_MODULES.find((m) => m.key === activeModule) ?? NAV_MODULES[0];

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
          {NAV_MODULES.map((mod) => {
            const Icon = MODULE_ICONS[mod.key] ?? Home;
            const active = activeModule === mod.key;
            return (
              <button
                key={mod.key}
                type="button"
                onClick={() => setActiveModule(mod.key)}
                className={`w-full flex items-center justify-between gap-2 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors min-h-[42px] ${
                  active
                    ? 'bg-brand-50 text-brand-800'
                    : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
                }`}
              >
                <span className="flex items-center gap-2.5 truncate">
                  <Icon className="w-4 h-4 shrink-0" aria-hidden="true" />
                  <span className="truncate">{mod.label}</span>
                </span>
                {!mod.activeInPhase1 && (
                  <span className="text-[11px] font-mono text-slate-400 shrink-0">F{mod.phase}</span>
                )}
              </button>
            );
          })}
        </nav>

        <div className="p-4 border-t border-slate-200 space-y-2 text-xs">
          <p className="font-semibold text-slate-900 truncate">{session.company.name}</p>
          <p className="text-slate-500 truncate">
            {session.membership.full_name} · {ROLE_LABELS[session.membership.role]}
          </p>
          <button
            type="button"
            onClick={handleSignOut}
            className="inline-flex items-center gap-1.5 text-slate-600 hover:text-red-700 font-medium pt-1"
          >
            <LogOut className="w-3.5 h-3.5" aria-hidden="true" />
            Terminar sessão
          </button>
        </div>
      </aside>

      {/* Gaveta mobile */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-64 bg-white h-full border-r border-slate-200 flex flex-col">
            <div className="h-14 px-4 flex items-center justify-between border-b border-slate-200">
              <span className="font-display text-base font-bold text-slate-900">OST Business360</span>
              <button type="button" onClick={() => setMobileMenuOpen(false)} className="p-2 text-slate-600" aria-label="Fechar menu">
                <X className="w-5 h-5" />
              </button>
            </div>
            <nav className="flex-1 p-3 space-y-1 overflow-y-auto">
              {NAV_MODULES.map((mod) => {
                const Icon = MODULE_ICONS[mod.key] ?? Home;
                return (
                  <button
                    key={mod.key}
                    type="button"
                    onClick={() => {
                      setActiveModule(mod.key);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full flex items-center justify-between px-3 py-2.5 rounded-lg text-sm font-medium min-h-[44px] ${
                      activeModule === mod.key ? 'bg-brand-50 text-brand-800' : 'text-slate-700'
                    }`}
                  >
                    <span className="flex items-center gap-2.5">
                      <Icon className="w-4 h-4" />
                      {mod.label}
                    </span>
                    {!mod.activeInPhase1 && <span className="text-[11px] font-mono text-slate-400">F{mod.phase}</span>}
                  </button>
                );
              })}
            </nav>
            <div className="p-4 border-t border-slate-200">
              <button type="button" onClick={handleSignOut} className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700">
                <LogOut className="w-3.5 h-3.5" /> Terminar sessão
              </button>
            </div>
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
              {currentModule.label}
              {activeModule === 'definicoes' && (
                <span className="text-slate-400 font-normal"> / {settingsTab.replace('_', ' ')}</span>
              )}
            </p>
          </div>

          <div className="flex items-center gap-3 shrink-0">
            <div className="relative hidden sm:block">
              <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="search"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder="Pesquisar..."
                className="pl-9 pr-3 py-1.5 text-xs bg-slate-50 border border-slate-200 rounded-lg w-52 focus:bg-white focus:border-brand-600 outline-none min-h-[36px]"
              />
              {searchResults.length > 0 && (
                <div className="absolute right-0 mt-1 w-72 bg-white border border-slate-200 rounded-lg shadow-lg z-40 divide-y divide-slate-100">
                  {searchResults.map((r, i) => (
                    <button
                      key={i}
                      type="button"
                      onClick={() => navigateToSettings(r.section)}
                      className="w-full text-left px-3 py-2 text-xs hover:bg-slate-50"
                    >
                      <p className="text-slate-400">{r.type}</p>
                      <p className="font-medium text-slate-900 truncate">{r.label}</p>
                    </button>
                  ))}
                </div>
              )}
            </div>
            <button
              type="button"
              onClick={() => setHelpOpen(true)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 whitespace-nowrap min-h-[36px]"
            >
              <HelpCircle className="w-4 h-4" />
              Ajuda
            </button>
          </div>
        </header>

        <main className="flex-1 p-4 sm:p-6 lg:p-8 max-w-6xl w-full mx-auto">
          {activeModule === 'inicio' && (
            <div className="space-y-6">
              <div>
                <h1 className="text-2xl font-bold tracking-tight text-slate-900">O que fazer hoje</h1>
                <p className="mt-1 text-sm text-slate-600">
                  {session.company.name} · Regime {session.company.tax_regime === 'ispc' ? 'ISPC' : 'Geral (IVA + IRPC)'} · {session.company.accounting_standard.toUpperCase()} · MZN
                </p>
              </div>

              {todayError && <StateBanner tone="error" message={todayError} />}
              {todayLoading ? (
                <LoadingRows rows={4} />
              ) : today ? (
                <>
                  <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
                    <div className="bg-white border border-slate-200 rounded-xl p-4">
                      <p className="text-xs text-slate-500">Estabelecimentos</p>
                      <p className="mt-1 font-mono tabular-nums text-2xl font-semibold text-slate-900">{today.summary.establishments}</p>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-xl p-4">
                      <p className="text-xs text-slate-500">Contas bancárias</p>
                      <p className="mt-1 font-mono tabular-nums text-2xl font-semibold text-slate-900">{today.summary.bankAccounts}</p>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-xl p-4">
                      <p className="text-xs text-slate-500">Utilizadores activos</p>
                      <p className="mt-1 font-mono tabular-nums text-2xl font-semibold text-slate-900">{today.summary.activeUsers}</p>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-xl p-4">
                      <p className="text-xs text-slate-500">Tabelas &ldquo;Por confirmar&rdquo;</p>
                      <p className="mt-1 font-mono tabular-nums text-2xl font-semibold text-amber-700">{today.summary.unconfirmedLegal}</p>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 lg:grid-cols-3 gap-6 items-start">
                    <section className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
                      <div className="px-5 py-4 border-b border-slate-200">
                        <h2 className="text-sm font-semibold text-slate-900">Pendências reais ({today.tasks.length})</h2>
                      </div>
                      {today.tasks.length === 0 ? (
                        <div className="p-6 text-sm text-slate-600">Sem pendências imediatas na sua empresa.</div>
                      ) : (
                        <ul className="divide-y divide-slate-100">
                          {today.tasks.map((task) => (
                            <li key={task.id} className="px-5 py-4 flex items-center justify-between gap-4">
                              <div>
                                <p className="text-sm font-medium text-slate-900">{task.title}</p>
                                <p className="mt-0.5 text-xs text-slate-600">{task.detail}</p>
                              </div>
                              <button
                                type="button"
                                onClick={() => navigateToSettings(task.targetSection)}
                                className="px-3 py-1.5 text-xs font-semibold text-brand-700 border border-brand-200 rounded-lg hover:bg-brand-50 whitespace-nowrap shrink-0 min-h-[36px]"
                              >
                                Abrir
                              </button>
                            </li>
                          ))}
                        </ul>
                      )}
                    </section>

                    <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                      <div className="px-5 py-4 border-b border-slate-200">
                        <h2 className="text-sm font-semibold text-slate-900">Obrigações do regime ({today.taxRegime.toUpperCase()})</h2>
                      </div>
                      <ul className="divide-y divide-slate-100 text-xs">
                        {today.fiscalCalendar.map((item, idx) => (
                          <li key={idx} className="px-5 py-3 flex items-start justify-between gap-3">
                            <div>
                              <p className="font-medium text-slate-900">{item.tax_type} · {item.obligation_name}</p>
                              <p className="text-slate-500 mt-0.5">
                                {item.frequency === 'monthly' ? 'Mensal' : item.frequency === 'quarterly' ? 'Trimestral' : 'Anual'}
                              </p>
                            </div>
                            <span className={item.verification_status === 'confirmado' ? 'text-emerald-700 font-semibold shrink-0' : 'text-amber-700 font-semibold shrink-0'}>
                              {item.verification_status === 'confirmado' ? 'Confirmado' : 'Por confirmar'}
                            </span>
                          </li>
                        ))}
                      </ul>
                    </section>
                  </div>
                </>
              ) : null}
            </div>
          )}

          {activeModule === 'pessoas' && (
            <PeopleView
              session={session}
              activeTab={peopleTab}
              onTabChange={setPeopleTab}
            />
          )}

          {activeModule === 'salarios' && (
            <PayrollView
              session={session}
              activeTab={payrollTab}
              onTabChange={setPayrollTab}
            />
          )}

          {activeModule === 'vendas' && (
            <SalesView
              session={session}
              activeTab={salesTab}
              onTabChange={setSalesTab}
            />
          )}

          {activeModule === 'compras' && (
            <PurchasesStockView
              session={session}
              activeTab={purchasesTab}
              onTabChange={setPurchasesTab}
            />
          )}

          {activeModule === 'dinheiro' && (
            <TreasuryView
              session={session}
              activeTab={treasuryTab}
              onTabChange={setTreasuryTab}
            />
          )}

          {activeModule === 'contabilidade' && (
            <AccountingView
              session={session}
              activeTab={accountingTab}
              onTabChange={setAccountingTab}
            />
          )}

          {activeModule === 'impostos' && (
            <TaxesView
              session={session}
              activeTab={taxesTab}
              onTabChange={setTaxesTab}
            />
          )}

          {activeModule === 'relatorios' && (
            <ReportsView
              session={session}
              activeTab={reportsTab}
              onTabChange={setReportsTab}
            />
          )}

          {activeModule === 'definicoes' && (
            <SettingsView
              session={session}
              activeTab={settingsTab}
              onTabChange={setSettingsTab}
              onCompanyUpdated={() => void loadSession()}
            />
          )}

          {activeModule !== 'inicio' &&
            activeModule !== 'definicoes' &&
            activeModule !== 'pessoas' &&
            activeModule !== 'salarios' &&
            activeModule !== 'vendas' &&
            activeModule !== 'compras' &&
            activeModule !== 'dinheiro' &&
            activeModule !== 'contabilidade' &&
            activeModule !== 'impostos' &&
            activeModule !== 'relatorios' && (
              <EmptyState
                title={`${currentModule.label} — Fase ${currentModule.phase}`}
                description={`${currentModule.description} Este módulo será implementado na Fase ${currentModule.phase}, após confirmação da Fase 6 (M13–M14).`}
                action={
                  <button
                    type="button"
                    onClick={() => navigateToSettings('tabelas_legais')}
                    className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[40px]"
                  >
                    Consultar tabelas legais vigentes
                  </button>
                }
              />
            )}
        </main>
      </div>

      <HelpDrawer
        open={helpOpen}
        title={currentModule.label}
        items={HELP_BY_MODULE[activeModule] ?? HELP_BY_MODULE.inicio}
        onClose={() => setHelpOpen(false)}
      />
    </div>
  );
}
