import { useCallback, useEffect, useState } from 'react';
import {
  BarChart3,
  Bell,
  Briefcase,
  Building2,
  Calculator,
  ChevronDown,
  ChevronLeft,
  ChevronRight,
  FileSpreadsheet,
  HelpCircle,
  Home,
  LayoutDashboard,
  LogOut,
  Menu,
  Search,
  Settings,
  ShoppingCart,
  Store,
  Users,
  UserCircle,
  Wallet,
  X,
} from 'lucide-react';
import {
  NAV_MODULES,
  ROLE_LABELS,
  type ModuleKey,
} from '../shared/constants.ts';
import type { EnvironmentStatus, SessionContext } from '../shared/types.ts';
import { formatMzn } from '../shared/mozambiqueTaxEngine.ts';
import { ApiError, apiRequest, getAuthToken, setAuthToken } from './lib/api.ts';
import { SetupChecklistView } from './components/SetupChecklistView.tsx';
import { AppLogo } from './components/AppLogo.tsx';
import { AuthView } from './components/AuthView.tsx';
import { OnboardingWizard } from './components/OnboardingWizard.tsx';
import { SettingsView, type SettingsTab } from './components/SettingsView.tsx';
import { PeopleView, type PeopleTab } from './components/PeopleView.tsx';
import { PayrollView, type PayrollTab } from './components/PayrollView.tsx';
import { SalesView, type SalesTab } from './components/SalesView.tsx';
import { PosView } from './components/PosView.tsx';
import { PurchasesStockView, type PurchasesTab } from './components/PurchasesStockView.tsx';
import { TreasuryView, type TreasuryTab } from './components/TreasuryView.tsx';
import { AccountingView, type AccountingTab } from './components/AccountingView.tsx';
import { TaxesView } from './components/TaxesView.tsx';
import { ReportsView, type ReportsTab } from './components/ReportsView.tsx';
import { PrivacyPolicyPage } from './components/PrivacyPolicyPage.tsx';
import { EmptyState, HelpDrawer, LoadingRows, StateBanner } from './components/ui.tsx';

const MODULE_ICONS: Record<string, typeof Home> = {
  inicio: Home,
  pessoas: Users,
  salarios: Calculator,
  pos: Store,
  vendas: FileSpreadsheet,
  compras: ShoppingCart,
  dinheiro: Wallet,
  contabilidade: Building2,
  impostos: Briefcase,
  relatorios: BarChart3,
  definicoes: Settings,
};

const SETTINGS_TAB_LABELS: Record<SettingsTab, string> = {
  empresa: 'Empresa',
  estabelecimentos: 'Estabelecimentos',
  bancos: 'Bancos',
  estrutura: 'Estrutura',
  utilizadores: 'Utilizadores',
  tabelas_legais: 'Tabelas legais',
  auditoria: 'Auditoria',
  exportacoes: 'Exportações',
  seguranca: 'Segurança',
};

const NAV_SECTIONS: Array<{
  key: 'geral' | 'pessoas' | 'operacoes' | 'financeiro' | 'analise' | 'administracao';
  label: string;
  icon: typeof Home;
  modules: ModuleKey[];
}> = [
  { key: 'geral', label: 'GERAL', icon: LayoutDashboard, modules: ['inicio'] },
  { key: 'pessoas', label: 'GESTÃO DE PESSOAS', icon: Users, modules: ['pessoas', 'salarios'] },
  { key: 'operacoes', label: 'OPERAÇÕES', icon: Briefcase, modules: ['pos', 'vendas', 'compras'] },
  { key: 'financeiro', label: 'FINANCEIRO', icon: Wallet, modules: ['dinheiro', 'contabilidade', 'impostos'] },
  { key: 'analise', label: 'ANÁLISE', icon: BarChart3, modules: ['relatorios'] },
  { key: 'administracao', label: 'ADMINISTRAÇÃO', icon: Settings, modules: ['definicoes'] },
];

interface TodayDashboard {
  summary: {
    establishments: number;
    bankAccounts: number;
    departments: number;
    activeUsers: number;
    pendingInvites: number;
    unconfirmedLegal: number;
    activeEmployees: number;
    openSalesCount: number;
    overdueSalesCount: number;
    overdueSalesAmount: number;
    openPurchasesCount: number;
    treasuryBalance: number;
    lowStockCount: number;
    pendingPayrollRuns: number;
    pendingTaxObligations: number;
  };
  tasks: Array<{
    id: string;
    title: string;
    detail: string;
    severity: 'info' | 'warning' | 'action';
    targetSection: string;
  }>;
}

const HELP_BY_MODULE: Record<string, Array<{ q: string; a: string }>> = {
  inicio: [
    { q: 'O que aparece em "O que fazer hoje"?', a: 'Apenas pendências reais da sua empresa: configuração inicial, contratos, férias, salários, facturas vencidas, stock mínimo, reconciliação, plano PGC, obrigações fiscais e pedidos de RH.' },
    { q: 'Existem dados simulados nesta app?', a: 'Não. Sem ligação configurada é apresentada a lista de verificação real. Integrações externas sem credenciais aparecem explicitamente como "Não integrado".' },
  ],
  pessoas: [
    { q: 'Quem pode ver processos disciplinares e cessações?', a: 'Acesso restrito exclusivamente a Admin e RH, com auditoria completa e validação dos limites da Lei 13/2023.' },
    { q: 'Como funciona o portal do colaborador?', a: 'O acesso dos colaboradores aos recibos e à declaração anual está temporariamente suspenso. Os restantes pedidos de RH continuam sujeitos a aprovação.' },
  ],
  salarios: [
    { q: 'Posso editar uma folha depois de fechada?', a: 'Não. As folhas fechadas ou pagas ficam protegidas. Para correcções, crie uma folha de rectificação ligada à folha original.' },
    { q: 'Quando devem ser entregues IRPS e INSS?', a: 'O INSS (3% trabalhador + 4% empresa) entrega-se até ao dia 10 do mês seguinte. O IRPS retido na fonte entrega-se até ao dia 20 do mês seguinte.' },
    { q: 'Um colaborador pode consultar recibos?', a: 'Não neste momento. O portal de recibos está temporariamente suspenso.' },
  ],
  pos: [
    { q: 'Como usar leitor de código de barras?', a: 'Coloque o cursor no campo de pesquisa no Balcão de venda e passe o código de barras. Ao premir Enter o artigo entra automaticamente no carrinho.' },
    { q: 'Qual é a diferença entre Relatório X e Fecho Z?', a: 'O Relatório X é uma leitura parcial sem fechar o turno. O Fecho Z encerra o turno, regista o numerário contado e apura quebras ou sobras.' },
    { q: 'Suporta pagamentos mistos?', a: 'Sim. Pode combinar Numerário, M-Pesa, e-Mola, mKesh, Cartão/POS e Transferência numa mesma venda, com cálculo automático de troco em numerário.' },
  ],
  vendas: [
    { q: 'Posso editar ou apagar uma factura emitida?', a: 'Não. Depois de emitida com numeração sequencial, fica protegida. Use uma Nota de crédito para anular ou rectificar.' },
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
    { q: 'A entrega à AT e ao INSS é automática?', a: 'Não integrado. A área apura os valores a partir dos documentos reais, exporta CSV e permite anexar a guia e o comprovativo.' },
    { q: 'Porque não vejo IVA ou IRPC?', a: 'A área apresenta apenas os impostos do regime fiscal configurado para a sua empresa (Geral ou ISPC).' },
  ],
  relatorios: [
    { q: 'Como funciona o código QR nos documentos?', a: 'Cada documento arquivado recebe um código de verificação único dentro da empresa. A assinatura certificada (Lei 3/2017) está marcada como Não integrado.' },
  ],
  definicoes: [
    { q: 'Como funciona o isolamento de dados?', a: 'Os dados de cada empresa ficam separados. Nenhuma empresa consegue aceder a registos, ficheiros ou exportações de outra.' },
    { q: 'Quem cria pode aprovar?', a: 'Não, quando existem dois ou mais utilizadores activos na empresa. Se houver apenas um utilizador activo, a aprovação é permitida e explicitamente auditada.' },
    { q: 'Como alterar uma tabela legal sem estragar meses antigos?', a: 'Crie uma nova vigência em rascunho com nova data de início. Ao aprovar, a versão anterior fica preservada como substituída para períodos passados.' },
  ],
};

export default function App() {
  const [envStatus, setEnvStatus] = useState<EnvironmentStatus | null>(null);
  const [envLoading, setEnvLoading] = useState(true);
  const [session, setSession] = useState<SessionContext | null>(null);
  const [sessionLoading, setSessionLoading] = useState(false);
  const [authCallbackError, setAuthCallbackError] = useState<string | null>(null);

  const [activeModule, setActiveModule] = useState<ModuleKey>('inicio');
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('empresa');
  const [peopleTab, setPeopleTab] = useState<PeopleTab>('colaboradores');
  const [payrollTab, setPayrollTab] = useState<PayrollTab>('processamento');
  const [salesTab, setSalesTab] = useState<SalesTab>('documentos');
  const [purchasesTab, setPurchasesTab] = useState<PurchasesTab>('documentos');
  const [treasuryTab, setTreasuryTab] = useState<TreasuryTab>('saldos');
  const [accountingTab, setAccountingTab] = useState<AccountingTab>('plano');
  const [reportsTab, setReportsTab] = useState<ReportsTab>('relatorios');
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [helpOpen, setHelpOpen] = useState(false);
  const [sidebarCollapsed, setSidebarCollapsed] = useState(() =>
    window.localStorage.getItem('ost360-sidebar-collapsed') === 'true'
  );
  const [expandedSections, setExpandedSections] = useState<Record<string, boolean>>({
    geral: false,
    pessoas: false,
    operacoes: false,
    financeiro: false,
    analise: false,
    administracao: false,
  });
  const [headerPanel, setHeaderPanel] = useState<'notifications' | 'profile' | null>(null);

  const [today, setToday] = useState<TodayDashboard | null>(null);
  const [todayLoading, setTodayLoading] = useState(false);
  const [todayError, setTodayError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [searchResults, setSearchResults] = useState<Array<{ type: string; label: string; section: string }>>([]);

  const inviteToken = new URLSearchParams(window.location.search).get('convite');
  const isPrivacyPolicyPage =
    window.location.pathname.replace(/\/+$/, '') === '/politica-de-privacidade';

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

  // Concluir retorno do Google OAuth (Neon Auth neon_auth_session_verifier -> JWT em memoria)
  useEffect(() => {
    if (!envStatus?.ready) return;
    const params = new URLSearchParams(window.location.search);
    const verifier = params.get('neon_auth_session_verifier');
    if (!verifier) return;

    params.delete('neon_auth_session_verifier');
    const cleanSearch = params.toString();
    window.history.replaceState({}, '', `${window.location.pathname}${cleanSearch ? `?${cleanSearch}` : ''}`);

    setSessionLoading(true);
    setAuthCallbackError(null);
    void apiRequest<{ token: string }>('/api/auth/exchange-verifier', {
      method: 'POST',
      body: JSON.stringify({ verifier }),
    })
      .then((res) => {
        setAuthToken(res.token);
        return loadSession();
      })
      .catch((err) => {
        setAuthCallbackError(
          err instanceof Error ? err.message : 'Não foi possível concluir o início de sessão Google.'
        );
      })
      .finally(() => {
        setSessionLoading(false);
      });
  }, [envStatus?.ready, loadSession]);

  useEffect(() => {
    if (session?.hasCompany) {
      void loadToday();
    }
  }, [loadToday, session?.hasCompany]);

  useEffect(() => {
    window.localStorage.setItem(
      'ost360-sidebar-collapsed',
      sidebarCollapsed ? 'true' : 'false'
    );
  }, [sidebarCollapsed]);

  useEffect(() => {
    const section = NAV_SECTIONS.find((item) => item.modules.includes(activeModule));
    if (!section) return;
    setExpandedSections((current) =>
      current[section.key] ? current : { ...current, [section.key]: true }
    );
  }, [activeModule]);

  useEffect(() => {
    if (!session?.permissions || session.permissions[activeModule]?.can_view) return;
    const fallback = NAV_MODULES.find(
      (mod) => session.permissions?.[mod.key]?.can_view
    );
    if (fallback) setActiveModule(fallback.key);
  }, [activeModule, session?.permissions]);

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

  if (isPrivacyPolicyPage) {
    return <PrivacyPolicyPage />;
  }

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
    if (section === 'pos') {
      setActiveModule('pos');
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
      setActiveModule('impostos');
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
          <AppLogo className="w-52" />
          <p className="text-sm text-slate-600">A verificar o estado do sistema...</p>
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

  if (sessionLoading) {
    return (
      <div className="min-h-screen bg-slate-50 flex items-center justify-center p-6">
        <div className="w-full max-w-md space-y-3">
          <AppLogo className="w-52" />
          <p className="text-sm text-slate-600">A concluir início de sessão...</p>
          <LoadingRows rows={4} />
        </div>
      </div>
    );
  }

  // 3. Sem sessao JWT -> ecra real Neon Auth
  if (!session?.authenticated) {
    return (
      <AuthView
        inviteToken={inviteToken}
        initialError={authCallbackError}
        onAuthenticated={() => {
          setAuthCallbackError(null);
          void loadSession();
        }}
      />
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
  const visibleNavModules = NAV_MODULES.filter(
    (mod) => session.permissions?.[mod.key]?.can_view
  );
  const visibleSections = NAV_SECTIONS.map((section) => ({
    ...section,
    modules: section.modules.filter((key) =>
      visibleNavModules.some((mod) => mod.key === key)
    ),
  })).filter((section) => section.modules.length > 0);

  const renderSidebarNavigation = (mobile = false) => {
    const compact = sidebarCollapsed && !mobile;
    return (
      <div className="space-y-2">
        {visibleSections.map((section) => {
          const SectionIcon = section.icon;
          const expanded = expandedSections[section.key];
          return (
            <div
              key={section.key}
              onMouseEnter={() => {
                if (!mobile) {
                  setExpandedSections((current) => ({
                    ...current,
                    [section.key]: true,
                  }));
                }
              }}
              onMouseLeave={() => {
                if (!mobile && !section.modules.includes(activeModule)) {
                  setExpandedSections((current) => ({
                    ...current,
                    [section.key]: false,
                  }));
                }
              }}
            >
              <button
                type="button"
                onClick={() =>
                  setExpandedSections((current) => ({
                    ...current,
                    [section.key]: mobile
                      ? !current[section.key]
                      : true,
                  }))
                }
                className={`group w-full flex items-center gap-2 rounded-lg text-slate-500 hover:bg-slate-50 hover:text-slate-900 transition-colors ${
                  compact ? 'justify-center px-2 py-2' : 'px-3 py-2'
                }`}
                aria-label={section.label}
                aria-expanded={expanded}
              >
                <SectionIcon className="ost-nav-icon w-4 h-4 shrink-0" aria-hidden="true" />
                {!compact && (
                  <>
                    <span className="flex-1 text-left text-[10px] font-bold tracking-[0.12em]">
                      {section.label}
                    </span>
                    <ChevronDown
                      className={`w-3.5 h-3.5 transition-transform ${
                        expanded ? 'rotate-180' : ''
                      }`}
                      aria-hidden="true"
                    />
                  </>
                )}
              </button>

              {expanded && (
                <div
                  className={`ost-panel-enter ${
                    compact ? 'mt-1 space-y-1' : 'mt-1 ml-2 space-y-1'
                  }`}
                >
                  {section.modules.map((key) => {
                    const mod = visibleNavModules.find((item) => item.key === key);
                    if (!mod) return null;
                    const Icon = MODULE_ICONS[mod.key] ?? Home;
                    const active = activeModule === mod.key;
                    return (
                      <button
                        key={mod.key}
                        type="button"
                        onClick={() => {
                          setActiveModule(mod.key);
                          if (mobile) setMobileMenuOpen(false);
                        }}
                        className={`group w-full flex items-center gap-2.5 rounded-lg text-sm font-medium transition-colors min-h-[42px] ${
                          compact ? 'justify-center px-2' : 'px-3'
                        } ${
                          active
                            ? 'bg-brand-50 text-brand-800'
                            : 'text-slate-700 hover:bg-slate-100 hover:text-slate-900'
                        }`}
                        aria-current={active ? 'page' : undefined}
                        aria-label={compact ? mod.label : undefined}
                        title={compact ? mod.label : undefined}
                      >
                        <Icon className="ost-nav-icon w-4 h-4 shrink-0" aria-hidden="true" />
                        {!compact && (
                          <span className="truncate">{mod.label}</span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          );
        })}
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-slate-50 flex">
      {/* Sidebar desktop */}
      <aside
        className={`hidden lg:flex lg:flex-col fixed inset-y-0 left-0 z-40 bg-white border-r border-slate-200 transition-[width] ${
          sidebarCollapsed ? 'w-20' : 'w-64'
        }`}
      >
        <div className="h-16 px-4 flex items-center justify-center border-b border-slate-200 relative">
          <AppLogo className={sidebarCollapsed ? 'w-12' : 'w-44'} />
          <button
            type="button"
            onClick={() => setSidebarCollapsed((current) => !current)}
            className="absolute -right-3 top-5 w-7 h-7 rounded-full bg-white border border-slate-200 shadow-sm flex items-center justify-center text-slate-500 hover:text-slate-900"
            aria-label={sidebarCollapsed ? 'Expandir sidebar' : 'Recolher sidebar'}
          >
            {sidebarCollapsed ? (
              <ChevronRight className="w-4 h-4" />
            ) : (
              <ChevronLeft className="w-4 h-4" />
            )}
          </button>
        </div>

        {!sidebarCollapsed && (
          <div className="px-4 py-3 border-b border-slate-200">
            <p className="text-xs font-semibold text-slate-900 truncate">
              {session.company.name}
            </p>
            <p className="mt-0.5 text-[11px] text-slate-500 truncate">
              Empresa activa
            </p>
          </div>
        )}

        <nav className="flex-1 p-3 overflow-y-auto" aria-label="Menu principal">
          {renderSidebarNavigation()}
        </nav>

        <div className="p-3 border-t border-slate-200">
          {sidebarCollapsed ? (
            <button
              type="button"
              onClick={handleSignOut}
              className="w-full flex justify-center p-2 rounded-lg text-slate-500 hover:bg-red-50 hover:text-red-700"
              aria-label="Terminar sessão"
              title="Terminar sessão"
            >
              <LogOut className="w-4 h-4" />
            </button>
          ) : (
            <div className="space-y-2">
              <div className="flex items-center gap-2.5">
                <UserCircle className="w-8 h-8 text-slate-400 shrink-0" />
                <div className="min-w-0">
                  <p className="text-xs font-semibold text-slate-900 truncate">
                    {session.membership.full_name}
                  </p>
                  <p className="text-[11px] text-slate-500 truncate">
                    {ROLE_LABELS[session.membership.role]}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleSignOut}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-red-700"
              >
                <LogOut className="w-3.5 h-3.5" />
                Terminar sessão
              </button>
            </div>
          )}
        </div>
      </aside>

      {/* Gaveta mobile */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-72 bg-white h-full border-r border-slate-200 flex flex-col">
            <div className="h-16 px-4 flex items-center justify-between border-b border-slate-200">
              <AppLogo className="w-40" />
              <button type="button" onClick={() => setMobileMenuOpen(false)} className="p-2 text-slate-600" aria-label="Fechar menu">
                <X className="w-5 h-5" />
              </button>
            </div>
            <div className="px-4 py-3 border-b border-slate-200">
              <p className="text-xs font-semibold text-slate-900 truncate">
                {session.company.name}
              </p>
              <p className="mt-0.5 text-[11px] text-slate-500">Empresa activa</p>
            </div>
            <nav className="flex-1 p-3 overflow-y-auto" aria-label="Menu principal móvel">
              {renderSidebarNavigation(true)}
            </nav>
            <div className="p-4 border-t border-slate-200 space-y-2">
              <p className="text-xs font-semibold text-slate-900 truncate">
                {session.membership.full_name}
              </p>
              <p className="text-[11px] text-slate-500">
                {ROLE_LABELS[session.membership.role]}
              </p>
              <button type="button" onClick={handleSignOut} className="inline-flex items-center gap-1.5 text-xs font-medium text-red-700">
                <LogOut className="w-3.5 h-3.5" /> Terminar sessão
              </button>
            </div>
          </div>
          <div className="flex-1 bg-slate-950/30" onClick={() => setMobileMenuOpen(false)} />
        </div>
      )}

      {/* Conteudo principal */}
      <div
        className={`flex-1 min-w-0 flex flex-col transition-[margin] ${
          sidebarCollapsed ? 'lg:ml-20' : 'lg:ml-64'
        }`}
      >
        <header className="h-16 bg-white border-b border-slate-200 px-4 sm:px-6 flex items-center justify-between gap-4 sticky top-0 z-30">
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
                <span className="text-slate-400 font-normal"> / {SETTINGS_TAB_LABELS[settingsTab] ?? settingsTab}</span>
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

            <div
              className="relative"
              onMouseEnter={() => setHeaderPanel('notifications')}
              onMouseLeave={() => setHeaderPanel(null)}
            >
              <button
                type="button"
                onClick={() =>
                  setHeaderPanel((current) =>
                    window.matchMedia('(hover: none)').matches
                      ? current === 'notifications'
                        ? null
                        : 'notifications'
                      : 'notifications'
                  )
                }
                className="group relative w-9 h-9 flex items-center justify-center rounded-lg text-slate-600 border border-slate-200 hover:bg-slate-50"
                aria-label="Pendências da empresa"
                aria-expanded={headerPanel === 'notifications'}
              >
                <Bell className="ost-nav-icon w-4 h-4" />
                {(today?.tasks.length ?? 0) > 0 && (
                  <span className="absolute -top-1.5 -right-1.5 min-w-[18px] h-[18px] px-1 rounded-full bg-brand-700 text-white text-[10px] font-semibold flex items-center justify-center">
                    {today?.tasks.length}
                  </span>
                )}
              </button>
              {headerPanel === 'notifications' && (
                <div className="ost-panel-enter absolute right-0 top-full mt-2 w-80 max-w-[calc(100vw-2rem)] bg-white border border-slate-200 rounded-xl shadow-lg z-40 overflow-hidden">
                  <div className="px-4 py-3 border-b border-slate-200">
                    <p className="text-sm font-semibold text-slate-900">
                      Pendências reais
                    </p>
                    <p className="text-xs text-slate-500">
                      {session.company.name}
                    </p>
                  </div>
                  {todayLoading ? (
                    <p className="px-4 py-5 text-xs text-slate-500">
                      A carregar pendências...
                    </p>
                  ) : todayError ? (
                    <p className="px-4 py-5 text-xs text-red-700">{todayError}</p>
                  ) : today?.tasks.length ? (
                    <div className="divide-y divide-slate-100 max-h-96 overflow-y-auto">
                      {today.tasks.map((task) => (
                        <button
                          key={task.id}
                          type="button"
                          onClick={() => {
                            navigateToSettings(task.targetSection);
                            setHeaderPanel(null);
                          }}
                          className="w-full px-4 py-3 text-left hover:bg-slate-50"
                        >
                          <p className="text-xs font-medium text-slate-900">
                            {task.title}
                          </p>
                          <p className="mt-0.5 text-[11px] text-slate-500 line-clamp-2">
                            {task.detail}
                          </p>
                        </button>
                      ))}
                    </div>
                  ) : (
                    <p className="px-4 py-5 text-xs text-slate-500">
                      Sem pendências imediatas.
                    </p>
                  )}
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

            <div
              className="relative"
              onMouseEnter={() => setHeaderPanel('profile')}
              onMouseLeave={() => setHeaderPanel(null)}
            >
              <button
                type="button"
                onClick={() =>
                  setHeaderPanel((current) =>
                    window.matchMedia('(hover: none)').matches
                      ? current === 'profile'
                        ? null
                        : 'profile'
                      : 'profile'
                  )
                }
                className="group flex items-center gap-2 px-2 py-1.5 rounded-lg hover:bg-slate-50"
                aria-label="Perfil da conta"
                aria-expanded={headerPanel === 'profile'}
              >
                <UserCircle className="ost-nav-icon w-8 h-8 text-slate-400" />
                <span className="hidden xl:block text-left">
                  <span className="block text-xs font-semibold text-slate-900 max-w-32 truncate">
                    {session.authUser.name || session.authUser.email}
                  </span>
                  <span className="block text-[11px] text-slate-500">
                    {ROLE_LABELS[session.membership.role]}
                  </span>
                </span>
              </button>
              {headerPanel === 'profile' && (
                <div className="ost-panel-enter absolute right-0 top-full mt-2 w-72 bg-white border border-slate-200 rounded-xl shadow-lg z-40 p-4">
                  <p className="text-sm font-semibold text-slate-900 truncate">
                    {session.authUser.name || session.authUser.email}
                  </p>
                  <p className="text-xs text-slate-500 truncate">
                    {session.authUser.email}
                  </p>
                  <div className="mt-3 pt-3 border-t border-slate-200">
                    <p className="text-xs font-medium text-slate-900 truncate">
                      {session.company.name}
                    </p>
                    <p className="text-[11px] text-slate-500">
                      {ROLE_LABELS[session.membership.role]}
                    </p>
                  </div>
                  <button
                    type="button"
                    onClick={handleSignOut}
                    className="mt-3 inline-flex items-center gap-1.5 text-xs font-medium text-red-700"
                  >
                    <LogOut className="w-3.5 h-3.5" />
                    Terminar sessão
                  </button>
                </div>
              )}
            </div>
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
                  <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                    <div className="px-5 py-4 border-b border-slate-200">
                      <h2 className="text-sm font-semibold text-slate-900">Indicadores essenciais</h2>
                      <p className="mt-1 text-xs text-slate-500">
                        Dados reais para acompanhar liquidez, operação e obrigações da empresa.
                      </p>
                    </div>
                    <div className="p-4 grid grid-cols-2 sm:grid-cols-4 gap-3">
                      <button type="button" onClick={() => navigateToSettings('pessoas:colaboradores')} className="text-left rounded-lg bg-slate-50 border border-slate-100 hover:border-brand-300 hover:bg-brand-50/40 transition-colors p-3">
                        <p className="text-[11px] text-slate-500">Colaboradores activos</p>
                        <p className="mt-1 font-mono tabular-nums text-xl font-semibold text-slate-900">
                          {today.summary.activeEmployees}
                        </p>
                      </button>
                      <button type="button" onClick={() => navigateToSettings('dinheiro:saldos')} className="text-left rounded-lg bg-slate-50 border border-slate-100 hover:border-brand-300 hover:bg-brand-50/40 transition-colors p-3">
                        <p className="text-[11px] text-slate-500">Saldo de tesouraria</p>
                        <p className="mt-1 font-mono tabular-nums text-lg font-semibold text-slate-900">
                          {formatMzn(today.summary.treasuryBalance)}
                        </p>
                      </button>
                      <button type="button" onClick={() => navigateToSettings('vendas:antiguidade')} className="text-left rounded-lg bg-slate-50 border border-slate-100 hover:border-amber-300 hover:bg-amber-50/40 transition-colors p-3">
                        <p className="text-[11px] text-slate-500">Contas vencidas</p>
                        <p className="mt-1 font-mono tabular-nums text-lg font-semibold text-amber-700">
                          {formatMzn(today.summary.overdueSalesAmount)}
                        </p>
                        <p className="mt-0.5 text-[10px] text-slate-500">
                          {today.summary.overdueSalesCount} documento(s)
                        </p>
                      </button>
                      <button type="button" onClick={() => navigateToSettings('vendas:documentos')} className="text-left rounded-lg bg-slate-50 border border-slate-100 hover:border-brand-300 hover:bg-brand-50/40 transition-colors p-3">
                        <p className="text-[11px] text-slate-500">Facturas abertas</p>
                        <p className="mt-1 font-mono tabular-nums text-xl font-semibold text-slate-900">
                          {today.summary.openSalesCount}
                        </p>
                      </button>
                      <button type="button" onClick={() => navigateToSettings('compras:documentos')} className="text-left rounded-lg bg-slate-50 border border-slate-100 hover:border-brand-300 hover:bg-brand-50/40 transition-colors p-3">
                        <p className="text-[11px] text-slate-500">Compras abertas</p>
                        <p className="mt-1 font-mono tabular-nums text-xl font-semibold text-slate-900">
                          {today.summary.openPurchasesCount}
                        </p>
                      </button>
                      <button type="button" onClick={() => navigateToSettings('compras:stock')} className="text-left rounded-lg bg-slate-50 border border-slate-100 hover:border-amber-300 hover:bg-amber-50/40 transition-colors p-3">
                        <p className="text-[11px] text-slate-500">Stock no mínimo</p>
                        <p className="mt-1 font-mono tabular-nums text-xl font-semibold text-amber-700">
                          {today.summary.lowStockCount}
                        </p>
                      </button>
                      <button type="button" onClick={() => navigateToSettings('salarios:folhas')} className="text-left rounded-lg bg-slate-50 border border-slate-100 hover:border-brand-300 hover:bg-brand-50/40 transition-colors p-3">
                        <p className="text-[11px] text-slate-500">Folhas por aprovar</p>
                        <p className="mt-1 font-mono tabular-nums text-xl font-semibold text-slate-900">
                          {today.summary.pendingPayrollRuns}
                        </p>
                      </button>
                      <button type="button" onClick={() => navigateToSettings('impostos:resumo')} className="text-left rounded-lg bg-slate-50 border border-slate-100 hover:border-brand-300 hover:bg-brand-50/40 transition-colors p-3">
                        <p className="text-[11px] text-slate-500">Obrigações fiscais</p>
                        <p className="mt-1 font-mono tabular-nums text-xl font-semibold text-slate-900">
                          {today.summary.pendingTaxObligations}
                        </p>
                      </button>
                    </div>
                  </section>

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

                    <aside className="space-y-4">
                      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                        <h2 className="text-sm font-semibold text-slate-900">Acções rápidas</h2>
                        <div className="grid grid-cols-1 gap-2">
                          {session.permissions?.vendas?.can_create && (
                            <button
                              type="button"
                              onClick={() => navigateToSettings('vendas:documentos')}
                              className="w-full text-left px-3 py-2.5 text-xs font-medium text-slate-800 bg-slate-50 border border-slate-200 rounded-lg hover:bg-brand-50 hover:border-brand-200 hover:text-brand-800 transition-colors"
                            >
                              Nova factura ou cotação
                            </button>
                          )}
                          {session.permissions?.pos?.can_view && (
                            <button
                              type="button"
                              onClick={() => navigateToSettings('pos')}
                              className="w-full text-left px-3 py-2.5 text-xs font-medium text-slate-800 bg-slate-50 border border-slate-200 rounded-lg hover:bg-brand-50 hover:border-brand-200 hover:text-brand-800 transition-colors"
                            >
                              Abrir balcão POS
                            </button>
                          )}
                          {session.permissions?.compras?.can_create && (
                            <button
                              type="button"
                              onClick={() => navigateToSettings('compras:documentos')}
                              className="w-full text-left px-3 py-2.5 text-xs font-medium text-slate-800 bg-slate-50 border border-slate-200 rounded-lg hover:bg-brand-50 hover:border-brand-200 hover:text-brand-800 transition-colors"
                            >
                              Registar compra / stock
                            </button>
                          )}
                          {session.permissions?.dinheiro?.can_create && (
                            <button
                              type="button"
                              onClick={() => navigateToSettings('dinheiro:saldos')}
                              className="w-full text-left px-3 py-2.5 text-xs font-medium text-slate-800 bg-slate-50 border border-slate-200 rounded-lg hover:bg-brand-50 hover:border-brand-200 hover:text-brand-800 transition-colors"
                            >
                              Movimentar tesouraria
                            </button>
                          )}
                          {session.permissions?.salarios?.can_create && (
                            <button
                              type="button"
                              onClick={() => navigateToSettings('salarios:folhas')}
                              className="w-full text-left px-3 py-2.5 text-xs font-medium text-slate-800 bg-slate-50 border border-slate-200 rounded-lg hover:bg-brand-50 hover:border-brand-200 hover:text-brand-800 transition-colors"
                            >
                              Processar salários
                            </button>
                          )}
                          {session.permissions?.impostos?.can_view && (
                            <button
                              type="button"
                              onClick={() => navigateToSettings('impostos:resumo')}
                              className="w-full text-left px-3 py-2.5 text-xs font-medium text-slate-800 bg-slate-50 border border-slate-200 rounded-lg hover:bg-brand-50 hover:border-brand-200 hover:text-brand-800 transition-colors"
                            >
                              Preparar impostos
                            </button>
                          )}
                        </div>
                      </section>

                      <section className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                        <h2 className="text-sm font-semibold text-slate-900">Resumo de configuração</h2>
                        <dl className="space-y-2.5 text-xs">
                          <div className="flex items-center justify-between gap-2">
                            <dt className="text-slate-600">Estabelecimentos</dt>
                            <dd>
                              <button type="button" onClick={() => navigateToSettings('estabelecimentos')} className="font-mono font-semibold text-slate-900 hover:text-brand-700 hover:underline">
                                {today.summary.establishments}
                              </button>
                            </dd>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <dt className="text-slate-600">Contas bancárias</dt>
                            <dd>
                              <button type="button" onClick={() => navigateToSettings('bancos')} className="font-mono font-semibold text-slate-900 hover:text-brand-700 hover:underline">
                                {today.summary.bankAccounts}
                              </button>
                            </dd>
                          </div>
                          <div className="flex items-center justify-between gap-2">
                            <dt className="text-slate-600">Utilizadores activos</dt>
                            <dd>
                              <button type="button" onClick={() => navigateToSettings('utilizadores')} className="font-mono font-semibold text-slate-900 hover:text-brand-700 hover:underline">
                                {today.summary.activeUsers}
                              </button>
                            </dd>
                          </div>
                          <div className="flex items-center justify-between gap-2 pt-2 border-t border-slate-100">
                            <dt className="text-slate-600">Tabelas &ldquo;Por confirmar&rdquo;</dt>
                            <dd>
                              <button type="button" onClick={() => navigateToSettings('tabelas_legais')} className={`font-mono font-semibold hover:underline ${today.summary.unconfirmedLegal > 0 ? 'text-amber-700' : 'text-emerald-700'}`}>
                                {today.summary.unconfirmedLegal}
                              </button>
                            </dd>
                          </div>
                        </dl>
                      </section>
                    </aside>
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

          {activeModule === 'pos' && (
            <PosView session={session} />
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
            <TaxesView session={session} />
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
            activeModule !== 'pos' &&
            activeModule !== 'vendas' &&
            activeModule !== 'compras' &&
            activeModule !== 'dinheiro' &&
            activeModule !== 'contabilidade' &&
            activeModule !== 'impostos' &&
            activeModule !== 'relatorios' && (
              <EmptyState
                title={currentModule.label}
                description={`${currentModule.description} Esta área ainda não está disponível.`}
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
          <footer className="mt-10 border-t border-slate-200 px-4 py-4 text-center text-xs text-slate-500">
            <a href="/politica-de-privacidade" className="font-medium text-brand-700 hover:underline">
              Política de Privacidade
            </a>
            {' · '}Versão 1.0
          </footer>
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
