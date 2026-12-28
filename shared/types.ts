import type {
  AccountingStandard,
  ActionKey,
  IspcActivityType,
  LegalRuleCode,
  ModuleKey,
  TaxRegime,
  UserRole,
} from './constants.ts';

export interface EnvironmentStatus {
  databaseConfigured: boolean;
  migrationDatabaseConfigured: boolean;
  neonAuthConfigured: boolean;
  encryptionKeyConfigured: boolean;
  encryptionKeyState?: 'ok' | 'missing' | 'invalid';
  emailServiceConfigured: boolean;
  fileStorageDriver: 'pg' | 's3';
  missingVars: string[];
  databaseReachable: boolean;
  schemaReady: boolean;
  rlsVerified: boolean;
  ready: boolean;
  appRoleInfo?: {
    roleName: string;
    bypassRls: boolean;
    isSuperuser: boolean;
  };
  errorMessage?: string;
}

export interface Company {
  id: string;
  name: string;
  legal_name: string | null;
  nuit: string;
  nuel: string | null;
  sector_code: string;
  subsector_code: string | null;
  address: string | null;
  province: string | null;
  city: string | null;
  phone: string | null;
  email: string | null;
  incorporation_date?: string | null;
  logo_file_id: string | null;
  tax_regime: TaxRegime;
  ispc_activity_type: IspcActivityType | null;
  ispc_start_date: string | null;
  accounting_standard: AccountingStandard;
  base_currency: string;
  timezone: string;
  onboarding_completed_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface Establishment {
  id: string;
  company_id: string;
  code: string;
  name: string;
  address: string | null;
  province: string | null;
  is_headquarters: boolean;
  is_active: boolean;
  created_at: string;
}

export interface CompanyBankAccount {
  id: string;
  company_id: string;
  bank_name: string;
  account_type: 'banco' | 'carteira_movel';
  currency: string;
  account_last4: string;
  is_default: boolean;
  is_active: boolean;
  created_at: string;
}

export interface Department {
  id: string;
  company_id: string;
  code: string;
  name: string;
  parent_id: string | null;
  is_active: boolean;
  created_at: string;
}

export interface JobTitle {
  id: string;
  company_id: string;
  code: string;
  name: string;
  department_id: string | null;
  department_name?: string | null;
  category_level: string | null;
  is_active: boolean;
  created_at: string;
}

export interface CostCenter {
  id: string;
  company_id: string;
  code: string;
  name: string;
  is_active: boolean;
  created_at: string;
}

export interface PermissionSet {
  can_view: boolean;
  can_create: boolean;
  can_edit: boolean;
  can_approve: boolean;
  can_export: boolean;
}

export interface MemberProfile {
  id: string;
  company_id: string;
  auth_user_id: string;
  email: string;
  full_name: string;
  role: UserRole;
  department_id: string | null;
  status: 'active' | 'suspended' | 'removed';
  mfa_enabled: boolean;
  last_login_at: string | null;
  created_at: string;
  updated_at: string;
}

export interface SessionContext {
  authenticated: boolean;
  authUser: {
    id: string;
    email: string;
    name?: string | null;
  };
  hasCompany: boolean;
  company: Company | null;
  membership: MemberProfile | null;
  permissions: Record<ModuleKey, PermissionSet> | null;
  activeUserCount?: number;
}

export interface InvitationRecord {
  id: string;
  email: string;
  role: UserRole;
  department_id: string | null;
  expires_at: string;
  accepted_at: string | null;
  revoked_at: string | null;
  created_at: string;
}

export interface UserSessionRecord {
  id: string;
  membership_id: string;
  user_agent: string | null;
  ip_prefix: string | null;
  created_at: string;
  last_seen_at: string;
  revoked_at: string | null;
  expires_at: string;
}

export interface LegalIrpsBracket {
  id?: string;
  lower_limit: string;
  fixed_dep_0: string | null;
  fixed_dep_1: string | null;
  fixed_dep_2: string | null;
  fixed_dep_3: string | null;
  fixed_dep_4_plus: string | null;
  coefficient: string | null;
  sort_order: number;
}

export interface LegalTaxRate {
  id?: string;
  rate_code: string;
  label: string;
  rate_percent: string;
  threshold_min: string | null;
  threshold_max: string | null;
  applies_to_regime: string | null;
  is_exempt: boolean;
  legal_ref: string | null;
  verification_status: 'confirmado' | 'por_confirmar';
  metadata?: Record<string, unknown>;
}

export interface LegalMinWage {
  id?: string;
  sector_code: string;
  sector_name: string;
  subsector_code: string;
  subsector_name: string;
  monthly_amount: string;
  is_custom: boolean;
}

export interface LegalCalendarRule {
  id?: string;
  tax_type: string;
  obligation_name: string;
  applies_to_regime: string;
  frequency: 'monthly' | 'quarterly' | 'annual';
  due_rule: Record<string, unknown>;
  verification_status: 'confirmado' | 'por_confirmar';
}

export interface LegalRuleSet {
  id: string;
  company_id: string | null;
  rule_code: LegalRuleCode;
  name: string;
  legal_source: string;
  verification_status: 'confirmado' | 'por_confirmar';
  effective_from: string;
  effective_to: string | null;
  status: 'draft' | 'active' | 'superseded';
  created_by_membership_id: string | null;
  approved_by_membership_id: string | null;
  approved_at: string | null;
  notes: string | null;
  created_at: string;
  irps_brackets?: LegalIrpsBracket[];
  tax_rates?: LegalTaxRate[];
  min_wages?: LegalMinWage[];
  calendar_rules?: LegalCalendarRule[];
}

export interface AuditLogEntry {
  id: string;
  company_id: string;
  actor_membership_id: string | null;
  actor_email: string;
  action: string;
  entity_type: string;
  entity_id: string | null;
  before_json: Record<string, unknown> | null;
  after_json: Record<string, unknown> | null;
  reason: string | null;
  ip_prefix: string | null;
  request_id: string | null;
  created_at: string;
}

export interface DataExportRecord {
  id: string;
  export_type: 'full_json' | 'legal_tables' | 'audit_csv';
  status: 'pending' | 'ready' | 'failed';
  file_id: string | null;
  checksum_sha256: string | null;
  created_at: string;
  completed_at: string | null;
}

export interface CalculationExplanation {
  title: string;
  formula: string;
  legalBasis: string;
  verificationStatus: 'confirmado' | 'por_confirmar';
  inputs: Array<{ label: string; value: string }>;
  steps: Array<{ label: string; detail: string; value: string }>;
  result: { label: string; value: string };
  notes?: string[];
}

export type RolePermissionRow = {
  role: UserRole;
  module_key: ModuleKey;
} & Record<ActionKey, boolean>;
