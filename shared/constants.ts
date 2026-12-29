export const APP_NAME = 'OST Business360';
export const BASE_CURRENCY = 'MZN';
export const APP_TIMEZONE = 'Africa/Maputo';

export const USER_ROLES = [
  'admin',
  'rh',
  'contabilista',
  'supervisor',
  'colaborador',
] as const;

export type UserRole = (typeof USER_ROLES)[number];

export const ROLE_LABELS: Record<UserRole, string> = {
  admin: 'Admin',
  rh: 'RH',
  contabilista: 'Contabilista',
  supervisor: 'Supervisor',
  colaborador: 'Colaborador',
};

export const ROLE_DESCRIPTIONS: Record<UserRole, string> = {
  admin: 'Acesso total à sua empresa; gere utilizadores, permissões e tabelas legais.',
  rh: 'Pessoas, assiduidade, férias e salários.',
  contabilista: 'Vendas, compras, tesouraria, contabilidade e impostos.',
  supervisor: 'Apenas a sua equipa: presenças e pedidos.',
  colaborador: 'Apenas os seus próprios dados e recibos.',
};

export const MODULE_KEYS = [
  'inicio',
  'pessoas',
  'salarios',
  'pos',
  'vendas',
  'compras',
  'dinheiro',
  'contabilidade',
  'impostos',
  'relatorios',
  'definicoes',
  'tabelas_legais',
  'utilizadores',
  'auditoria',
  'exportacoes',
] as const;

export type ModuleKey = (typeof MODULE_KEYS)[number];

export const NAV_MODULES: Array<{
  key: ModuleKey;
  label: string;
  phase: number;
  activeInPhase1: boolean;
  description: string;
}> = [
  { key: 'inicio', label: 'Visão geral', phase: 1, activeInPhase1: true, description: 'O que fazer hoje, pendências de configuração e alertas legais.' },
  { key: 'pessoas', label: 'Pessoas', phase: 2, activeInPhase1: true, description: 'Colaboradores, contratos, assiduidade, férias e licenças (M2–M4).' },
  { key: 'salarios', label: 'Salários', phase: 3, activeInPhase1: true, description: 'Processamento mensal, IRPS, INSS, recibos PDF e portal (M5).' },
  { key: 'pos', label: 'POS (Balcão)', phase: 4, activeInPhase1: true, description: 'Ponto de venda, turnos de caixa, pagamentos mistos, talão 80mm e fecho X/Z.' },
  { key: 'vendas', label: 'Vendas', phase: 4, activeInPhase1: true, description: 'Clientes, cotações, facturas, recibos e exportação AT (M8).' },
  { key: 'compras', label: 'Compras e Stock', phase: 4, activeInPhase1: true, description: 'Fornecedores, despesas, stock e retenções (M9–M10).' },
  { key: 'dinheiro', label: 'Tesouraria', phase: 5, activeInPhase1: true, description: 'Caixa, bancos, carteiras móveis e reconciliação (M11).' },
  { key: 'contabilidade', label: 'Contabilidade', phase: 5, activeInPhase1: true, description: 'Plano PGC-NIRF/PGC-PE, lançamentos e demonstrações (M12).' },
  { key: 'impostos', label: 'Fiscalidade', phase: 6, activeInPhase1: true, description: 'IVA, ISPC, IRPS, IRPC, INSS e calendário fiscal (M13).' },
  { key: 'relatorios', label: 'Relatórios', phase: 6, activeInPhase1: true, description: 'Mapas, PDF/Excel, modelos com QR e arquivo (M14).' },
  { key: 'definicoes', label: 'Definições', phase: 1, activeInPhase1: true, description: 'Empresa, estrutura, utilizadores, tabelas legais, auditoria e cópias (M1).' },
];

export const ACTION_KEYS = [
  'can_view',
  'can_create',
  'can_edit',
  'can_approve',
  'can_export',
] as const;

export type ActionKey = (typeof ACTION_KEYS)[number];

export const MOZAMBIQUE_PROVINCES = [
  'Maputo Cidade',
  'Maputo Província',
  'Gaza',
  'Inhambane',
  'Sofala',
  'Manica',
  'Tete',
  'Zambézia',
  'Nampula',
  'Cabo Delgado',
  'Niassa',
] as const;

export const TAX_REGIMES = ['geral', 'ispc'] as const;
export type TaxRegime = (typeof TAX_REGIMES)[number];

export const ISPC_ACTIVITY_TYPES = [
  'comercio_industria_agraria',
  'servicos_especificos',
  'profissao_liberal',
] as const;
export type IspcActivityType = (typeof ISPC_ACTIVITY_TYPES)[number];

export const ISPC_ACTIVITY_LABELS: Record<IspcActivityType, string> = {
  comercio_industria_agraria: 'Comércio, indústria e actividades agrárias (3% / 4% / 5%)',
  servicos_especificos: 'Serviços específicos (12% — ex.: canalização, electricidade, mecânica)',
  profissao_liberal: 'Profissões liberais e consultoria (15% — máx. 5 anos no regime)',
};

export const ACCOUNTING_STANDARDS = ['pgc_nirf', 'pgc_pe'] as const;
export type AccountingStandard = (typeof ACCOUNTING_STANDARDS)[number];

export const LEGAL_RULE_CODES = [
  'irps_salary_table',
  'irps_capital_gains',
  'vat_rates',
  'ispc_rates',
  'irpc_rates',
  'inss_rates',
  'min_wage',
  'labor_params',
  'foreign_quota',
  'tax_calendar',
] as const;
export type LegalRuleCode = (typeof LEGAL_RULE_CODES)[number];

export const LEGAL_RULE_LABELS: Record<LegalRuleCode, string> = {
  irps_salary_table: 'IRPS sobre salários',
  irps_capital_gains: 'IRPS — mais-valias e outros',
  vat_rates: 'IVA — taxas e prazos',
  ispc_rates: 'ISPC — escalões e limites',
  irpc_rates: 'IRPC e retenções na fonte',
  inss_rates: 'INSS — contribuições',
  min_wage: 'Salários mínimos por sector',
  labor_params: 'Parâmetros laborais (Lei 13/2023)',
  foreign_quota: 'Quota de estrangeiros (Decreto 88/2024)',
  tax_calendar: 'Calendário de obrigações fiscais',
};

export const DEFAULT_ROLE_MATRIX: Record<
  UserRole,
  Record<ModuleKey, Record<ActionKey, boolean>>
> = {
  admin: Object.fromEntries(
    MODULE_KEYS.map((k) => [
      k,
      { can_view: true, can_create: true, can_edit: true, can_approve: true, can_export: true },
    ])
  ) as Record<ModuleKey, Record<ActionKey, boolean>>,
  rh: {
    inicio: { can_view: true, can_create: false, can_edit: false, can_approve: false, can_export: false },
    pessoas: { can_view: true, can_create: true, can_edit: true, can_approve: true, can_export: true },
    salarios: { can_view: true, can_create: true, can_edit: true, can_approve: true, can_export: true },
    pos: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    vendas: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    compras: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    dinheiro: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    contabilidade: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    impostos: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    relatorios: { can_view: true, can_create: false, can_edit: false, can_approve: false, can_export: true },
    definicoes: { can_view: true, can_create: false, can_edit: false, can_approve: false, can_export: false },
    tabelas_legais: { can_view: true, can_create: false, can_edit: false, can_approve: false, can_export: true },
    utilizadores: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    auditoria: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    exportacoes: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
  },
  contabilista: {
    inicio: { can_view: true, can_create: false, can_edit: false, can_approve: false, can_export: false },
    pessoas: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    salarios: { can_view: true, can_create: false, can_edit: false, can_approve: false, can_export: true },
    pos: { can_view: true, can_create: true, can_edit: true, can_approve: true, can_export: true },
    vendas: { can_view: true, can_create: true, can_edit: true, can_approve: true, can_export: true },
    compras: { can_view: true, can_create: true, can_edit: true, can_approve: true, can_export: true },
    dinheiro: { can_view: true, can_create: true, can_edit: true, can_approve: true, can_export: true },
    contabilidade: { can_view: true, can_create: true, can_edit: true, can_approve: true, can_export: true },
    impostos: { can_view: true, can_create: true, can_edit: true, can_approve: true, can_export: true },
    relatorios: { can_view: true, can_create: false, can_edit: false, can_approve: false, can_export: true },
    definicoes: { can_view: true, can_create: false, can_edit: false, can_approve: false, can_export: false },
    tabelas_legais: { can_view: true, can_create: true, can_edit: true, can_approve: false, can_export: true },
    utilizadores: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    auditoria: { can_view: true, can_create: false, can_edit: false, can_approve: false, can_export: false },
    exportacoes: { can_view: true, can_create: true, can_edit: false, can_approve: false, can_export: true },
  },
  supervisor: {
    inicio: { can_view: true, can_create: false, can_edit: false, can_approve: false, can_export: false },
    pessoas: { can_view: true, can_create: false, can_edit: false, can_approve: true, can_export: false },
    salarios: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    pos: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    vendas: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    compras: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    dinheiro: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    contabilidade: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    impostos: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    relatorios: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    definicoes: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    tabelas_legais: { can_view: true, can_create: false, can_edit: false, can_approve: false, can_export: false },
    utilizadores: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    auditoria: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    exportacoes: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
  },
  colaborador: {
    inicio: { can_view: true, can_create: false, can_edit: false, can_approve: false, can_export: false },
    pessoas: { can_view: true, can_create: false, can_edit: false, can_approve: false, can_export: false },
    salarios: { can_view: true, can_create: false, can_edit: false, can_approve: false, can_export: false },
    pos: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    vendas: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    compras: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    dinheiro: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    contabilidade: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    impostos: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    relatorios: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    definicoes: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    tabelas_legais: { can_view: true, can_create: false, can_edit: false, can_approve: false, can_export: false },
    utilizadores: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    auditoria: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
    exportacoes: { can_view: false, can_create: false, can_edit: false, can_approve: false, can_export: false },
  },
};
