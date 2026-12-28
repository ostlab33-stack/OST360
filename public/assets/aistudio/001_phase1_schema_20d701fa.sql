-- OST Business360 — Fase 1 (M1) Schema
-- Todas as tabelas de negocio possuem company_id e FORCE ROW LEVEL SECURITY.
-- Executar EXCLUSIVAMENTE com MIGRATION_DATABASE_URL (papel owner).

CREATE EXTENSION IF NOT EXISTS pgcrypto;

-- 1. Controle de migracoes
CREATE TABLE IF NOT EXISTS schema_migrations (
  version text PRIMARY KEY,
  applied_at timestamptz NOT NULL DEFAULT now()
);

-- 2. Funcoes utilitarias de contexto RLS (por transaccao via SET LOCAL)
CREATE OR REPLACE FUNCTION app_current_company_id()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(current_setting('app.current_company_id', true), '')::uuid;
$$;

CREATE OR REPLACE FUNCTION app_current_membership_id()
RETURNS uuid
LANGUAGE sql
STABLE
AS $$
  SELECT NULLIF(current_setting('app.current_membership_id', true), '')::uuid;
$$;

CREATE OR REPLACE FUNCTION set_updated_at()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  NEW.updated_at := now();
  RETURN NEW;
END;
$$;

-- 3. Empresas (M1)
CREATE TABLE IF NOT EXISTS companies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  name text NOT NULL,
  legal_name text,
  nuit text NOT NULL UNIQUE CHECK (nuit ~ '^[0-9]{9}$'),
  nuel text,
  sector_code text NOT NULL,
  subsector_code text,
  address text,
  province text,
  city text,
  phone text,
  email text,
  logo_file_id uuid,
  tax_regime text NOT NULL CHECK (tax_regime IN ('geral', 'ispc')),
  ispc_activity_type text CHECK (
    ispc_activity_type IS NULL OR
    ispc_activity_type IN ('comercio_industria_agraria', 'servicos_especificos', 'profissao_liberal')
  ),
  ispc_start_date date,
  accounting_standard text NOT NULL CHECK (accounting_standard IN ('pgc_nirf', 'pgc_pe')),
  base_currency text NOT NULL DEFAULT 'MZN',
  timezone text NOT NULL DEFAULT 'Africa/Maputo',
  onboarding_completed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_companies_updated_at
  BEFORE UPDATE ON companies
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE companies FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS companies_tenant_isolation ON companies;
CREATE POLICY companies_tenant_isolation ON companies
  USING (id = app_current_company_id())
  WITH CHECK (id = app_current_company_id());

-- 4. Estabelecimentos / sucursais
CREATE TABLE IF NOT EXISTS establishments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  address text,
  province text,
  is_headquarters boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);

CREATE TRIGGER trg_establishments_updated_at
  BEFORE UPDATE ON establishments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE establishments ENABLE ROW LEVEL SECURITY;
ALTER TABLE establishments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS establishments_tenant_isolation ON establishments;
CREATE POLICY establishments_tenant_isolation ON establishments
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 5. Ficheiros privados (isolados por company_id + RLS)
CREATE TABLE IF NOT EXISTS company_files (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  storage_driver text NOT NULL DEFAULT 'pg' CHECK (storage_driver IN ('pg', 's3')),
  storage_key text NOT NULL,
  original_name text NOT NULL,
  mime_type text NOT NULL,
  size_bytes integer NOT NULL CHECK (size_bytes >= 0),
  sha256 text NOT NULL,
  category text NOT NULL CHECK (category IN ('logo', 'legal_doc', 'backup_export', 'attachment')),
  blob_data bytea,
  uploaded_by_membership_id uuid,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE company_files ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_files FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS company_files_tenant_isolation ON company_files;
CREATE POLICY company_files_tenant_isolation ON company_files
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 6. Bancos e carteiras moveis da empresa (dados completos cifrados com AES-256-GCM)
CREATE TABLE IF NOT EXISTS company_bank_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  bank_name text NOT NULL,
  account_type text NOT NULL CHECK (account_type IN ('banco', 'carteira_movel')),
  currency text NOT NULL DEFAULT 'MZN',
  account_number_enc text NOT NULL,
  nib_enc text,
  iban_enc text,
  account_last4 text NOT NULL,
  is_default boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_company_bank_accounts_updated_at
  BEFORE UPDATE ON company_bank_accounts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE company_bank_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_bank_accounts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bank_accounts_tenant_isolation ON company_bank_accounts;
CREATE POLICY bank_accounts_tenant_isolation ON company_bank_accounts
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 7. Departamentos, cargos e centros de custo
CREATE TABLE IF NOT EXISTS departments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  parent_id uuid REFERENCES departments(id) ON DELETE SET NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);

CREATE TRIGGER trg_departments_updated_at
  BEFORE UPDATE ON departments
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE departments ENABLE ROW LEVEL SECURITY;
ALTER TABLE departments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS departments_tenant_isolation ON departments;
CREATE POLICY departments_tenant_isolation ON departments
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

CREATE TABLE IF NOT EXISTS job_titles (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  department_id uuid REFERENCES departments(id) ON DELETE SET NULL,
  category_level text,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);

CREATE TRIGGER trg_job_titles_updated_at
  BEFORE UPDATE ON job_titles
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE job_titles ENABLE ROW LEVEL SECURITY;
ALTER TABLE job_titles FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS job_titles_tenant_isolation ON job_titles;
CREATE POLICY job_titles_tenant_isolation ON job_titles
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

CREATE TABLE IF NOT EXISTS cost_centers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);

CREATE TRIGGER trg_cost_centers_updated_at
  BEFORE UPDATE ON cost_centers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE cost_centers ENABLE ROW LEVEL SECURITY;
ALTER TABLE cost_centers FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS cost_centers_tenant_isolation ON cost_centers;
CREATE POLICY cost_centers_tenant_isolation ON cost_centers
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 8. Membros / utilizadores (1 utilizador = 1 empresa via UNIQUE(auth_user_id))
CREATE TABLE IF NOT EXISTS company_memberships (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  auth_user_id text NOT NULL UNIQUE,
  email text NOT NULL,
  full_name text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'rh', 'contabilista', 'supervisor', 'colaborador')),
  department_id uuid REFERENCES departments(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'suspended', 'removed')),
  mfa_enabled boolean NOT NULL DEFAULT false,
  mfa_secret_enc text,
  mfa_recovery_hashes text[],
  last_login_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, email)
);

CREATE TRIGGER trg_company_memberships_updated_at
  BEFORE UPDATE ON company_memberships
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

-- Protecao: impedir remocao/rebaixamento do ultimo admin activo
CREATE OR REPLACE FUNCTION protect_last_admin()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  remaining_admins integer;
BEGIN
  IF (OLD.role = 'admin' AND OLD.status = 'active') AND
     (TG_OP = 'DELETE' OR NEW.role <> 'admin' OR NEW.status <> 'active') THEN
    SELECT count(*) INTO remaining_admins
    FROM company_memberships
    WHERE company_id = OLD.company_id
      AND id <> OLD.id
      AND role = 'admin'
      AND status = 'active';
    IF remaining_admins = 0 THEN
      RAISE EXCEPTION 'Nao e possivel remover ou desactivar o ultimo Admin activo da empresa.';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_last_admin ON company_memberships;
CREATE TRIGGER trg_protect_last_admin
  BEFORE UPDATE OR DELETE ON company_memberships
  FOR EACH ROW EXECUTE FUNCTION protect_last_admin();

ALTER TABLE company_memberships ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_memberships FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS memberships_tenant_isolation ON company_memberships;
CREATE POLICY memberships_tenant_isolation ON company_memberships
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 9. Permissoes granulares por perfil e modulo
CREATE TABLE IF NOT EXISTS role_permissions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  role text NOT NULL CHECK (role IN ('admin', 'rh', 'contabilista', 'supervisor', 'colaborador')),
  module_key text NOT NULL,
  can_view boolean NOT NULL DEFAULT false,
  can_create boolean NOT NULL DEFAULT false,
  can_edit boolean NOT NULL DEFAULT false,
  can_approve boolean NOT NULL DEFAULT false,
  can_export boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, role, module_key)
);

ALTER TABLE role_permissions ENABLE ROW LEVEL SECURITY;
ALTER TABLE role_permissions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS role_permissions_tenant_isolation ON role_permissions;
CREATE POLICY role_permissions_tenant_isolation ON role_permissions
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

CREATE TABLE IF NOT EXISTS user_permission_overrides (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  membership_id uuid NOT NULL REFERENCES company_memberships(id) ON DELETE CASCADE,
  module_key text NOT NULL,
  can_view boolean NOT NULL DEFAULT false,
  can_create boolean NOT NULL DEFAULT false,
  can_edit boolean NOT NULL DEFAULT false,
  can_approve boolean NOT NULL DEFAULT false,
  can_export boolean NOT NULL DEFAULT false,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, membership_id, module_key)
);

ALTER TABLE user_permission_overrides ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_permission_overrides FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_perm_overrides_tenant_isolation ON user_permission_overrides;
CREATE POLICY user_perm_overrides_tenant_isolation ON user_permission_overrides
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 10. Convites e sessoes
CREATE TABLE IF NOT EXISTS user_invitations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  email text NOT NULL,
  role text NOT NULL CHECK (role IN ('admin', 'rh', 'contabilista', 'supervisor', 'colaborador')),
  department_id uuid REFERENCES departments(id) ON DELETE SET NULL,
  token_hash text NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  accepted_at timestamptz,
  revoked_at timestamptz,
  created_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE user_invitations ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_invitations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_invitations_tenant_isolation ON user_invitations;
CREATE POLICY user_invitations_tenant_isolation ON user_invitations
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

CREATE TABLE IF NOT EXISTS user_sessions (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  membership_id uuid NOT NULL REFERENCES company_memberships(id) ON DELETE CASCADE,
  jti_hash text NOT NULL UNIQUE,
  user_agent text,
  ip_prefix text,
  created_at timestamptz NOT NULL DEFAULT now(),
  last_seen_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz,
  expires_at timestamptz NOT NULL
);

ALTER TABLE user_sessions ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_sessions FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS user_sessions_tenant_isolation ON user_sessions;
CREATE POLICY user_sessions_tenant_isolation ON user_sessions
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 11. Politicas de aprovacao (segregacao de funcoes)
CREATE TABLE IF NOT EXISTS approval_policies (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  module_key text NOT NULL,
  require_distinct_approver boolean NOT NULL DEFAULT true,
  single_user_override_audited boolean NOT NULL DEFAULT true,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, module_key)
);

ALTER TABLE approval_policies ENABLE ROW LEVEL SECURITY;
ALTER TABLE approval_policies FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS approval_policies_tenant_isolation ON approval_policies;
CREATE POLICY approval_policies_tenant_isolation ON approval_policies
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 12. Auditoria inalteravel (append-only)
CREATE TABLE IF NOT EXISTS audit_logs (
  id bigserial PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  actor_membership_id uuid,
  actor_email text NOT NULL,
  action text NOT NULL,
  entity_type text NOT NULL,
  entity_id text,
  before_json jsonb,
  after_json jsonb,
  reason text,
  ip_prefix text,
  request_id text,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_audit_logs_company_created
  ON audit_logs (company_id, created_at DESC);

CREATE OR REPLACE FUNCTION prevent_audit_modification()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  RAISE EXCEPTION 'Registos de auditoria sao inalteraveis (append-only).';
END;
$$;

DROP TRIGGER IF EXISTS trg_audit_logs_immutable ON audit_logs;
CREATE TRIGGER trg_audit_logs_immutable
  BEFORE UPDATE OR DELETE ON audit_logs
  FOR EACH ROW EXECUTE FUNCTION prevent_audit_modification();

ALTER TABLE audit_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE audit_logs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS audit_logs_tenant_isolation ON audit_logs;
CREATE POLICY audit_logs_tenant_isolation ON audit_logs
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 13. Exportacoes e copias de seguranca isoladas
CREATE TABLE IF NOT EXISTS data_exports (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  requested_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  export_type text NOT NULL CHECK (export_type IN ('full_json', 'legal_tables', 'audit_csv')),
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'ready', 'failed')),
  file_id uuid REFERENCES company_files(id) ON DELETE SET NULL,
  checksum_sha256 text,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

ALTER TABLE data_exports ENABLE ROW LEVEL SECURITY;
ALTER TABLE data_exports FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS data_exports_tenant_isolation ON data_exports;
CREATE POLICY data_exports_tenant_isolation ON data_exports
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 14. Tabelas legais e fiscais versionadas por vigencia
-- company_id NULL = tabela nacional de referencia (somente leitura para app_user)
CREATE TABLE IF NOT EXISTS legal_rule_sets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid REFERENCES companies(id) ON DELETE RESTRICT,
  rule_code text NOT NULL CHECK (
    rule_code IN (
      'irps_salary_table',
      'irps_capital_gains',
      'vat_rates',
      'ispc_rates',
      'irpc_rates',
      'inss_rates',
      'min_wage',
      'labor_params',
      'foreign_quota',
      'tax_calendar'
    )
  ),
  name text NOT NULL,
  legal_source text NOT NULL,
  verification_status text NOT NULL DEFAULT 'por_confirmar' CHECK (verification_status IN ('confirmado', 'por_confirmar')),
  effective_from date NOT NULL,
  effective_to date,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'active', 'superseded')),
  created_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  approved_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  approved_at timestamptz,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_legal_rule_sets_lookup
  ON legal_rule_sets (rule_code, effective_from DESC, status);

CREATE OR REPLACE FUNCTION protect_active_legal_rules()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.status IN ('active', 'superseded') THEN
    RAISE EXCEPTION 'Tabelas legais activas ou substituidas nao podem ser apagadas.';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'superseded' THEN
    RAISE EXCEPTION 'Tabelas legais substituidas sao imutaveis.';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'active' THEN
    IF NEW.effective_from <> OLD.effective_from OR NEW.rule_code <> OLD.rule_code OR NEW.legal_source <> OLD.legal_source THEN
      RAISE EXCEPTION 'Para alterar regras ou vigencia crie uma nova versao em rascunho.';
    END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_active_legal_rules ON legal_rule_sets;
CREATE TRIGGER trg_protect_active_legal_rules
  BEFORE UPDATE OR DELETE ON legal_rule_sets
  FOR EACH ROW EXECUTE FUNCTION protect_active_legal_rules();

ALTER TABLE legal_rule_sets ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_rule_sets FORCE ROW LEVEL SECURITY;

DROP POLICY IF EXISTS legal_rule_sets_select ON legal_rule_sets;
CREATE POLICY legal_rule_sets_select ON legal_rule_sets
  FOR SELECT
  USING (company_id IS NULL OR company_id = app_current_company_id());

DROP POLICY IF EXISTS legal_rule_sets_insert ON legal_rule_sets;
CREATE POLICY legal_rule_sets_insert ON legal_rule_sets
  FOR INSERT
  WITH CHECK (company_id = app_current_company_id());

DROP POLICY IF EXISTS legal_rule_sets_update ON legal_rule_sets;
CREATE POLICY legal_rule_sets_update ON legal_rule_sets
  FOR UPDATE
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

DROP POLICY IF EXISTS legal_rule_sets_delete ON legal_rule_sets;
CREATE POLICY legal_rule_sets_delete ON legal_rule_sets
  FOR DELETE
  USING (company_id = app_current_company_id() AND status = 'draft');

CREATE TABLE IF NOT EXISTS legal_irps_brackets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_set_id uuid NOT NULL REFERENCES legal_rule_sets(id) ON DELETE CASCADE,
  company_id uuid REFERENCES companies(id) ON DELETE RESTRICT,
  lower_limit numeric(14,2) NOT NULL,
  fixed_dep_0 numeric(14,2),
  fixed_dep_1 numeric(14,2),
  fixed_dep_2 numeric(14,2),
  fixed_dep_3 numeric(14,2),
  fixed_dep_4_plus numeric(14,2),
  coefficient numeric(6,4),
  sort_order integer NOT NULL
);

ALTER TABLE legal_irps_brackets ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_irps_brackets FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS legal_irps_brackets_select ON legal_irps_brackets;
CREATE POLICY legal_irps_brackets_select ON legal_irps_brackets
  FOR SELECT USING (company_id IS NULL OR company_id = app_current_company_id());
DROP POLICY IF EXISTS legal_irps_brackets_write ON legal_irps_brackets;
CREATE POLICY legal_irps_brackets_write ON legal_irps_brackets
  FOR ALL USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

CREATE TABLE IF NOT EXISTS legal_tax_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_set_id uuid NOT NULL REFERENCES legal_rule_sets(id) ON DELETE CASCADE,
  company_id uuid REFERENCES companies(id) ON DELETE RESTRICT,
  rate_code text NOT NULL,
  label text NOT NULL,
  rate_percent numeric(8,4) NOT NULL,
  threshold_min numeric(16,2),
  threshold_max numeric(16,2),
  applies_to_regime text,
  is_exempt boolean NOT NULL DEFAULT false,
  legal_ref text,
  verification_status text NOT NULL DEFAULT 'por_confirmar' CHECK (verification_status IN ('confirmado', 'por_confirmar')),
  metadata jsonb NOT NULL DEFAULT '{}'::jsonb
);

ALTER TABLE legal_tax_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_tax_rates FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS legal_tax_rates_select ON legal_tax_rates;
CREATE POLICY legal_tax_rates_select ON legal_tax_rates
  FOR SELECT USING (company_id IS NULL OR company_id = app_current_company_id());
DROP POLICY IF EXISTS legal_tax_rates_write ON legal_tax_rates;
CREATE POLICY legal_tax_rates_write ON legal_tax_rates
  FOR ALL USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

CREATE TABLE IF NOT EXISTS legal_min_wages (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_set_id uuid NOT NULL REFERENCES legal_rule_sets(id) ON DELETE CASCADE,
  company_id uuid REFERENCES companies(id) ON DELETE RESTRICT,
  sector_code text NOT NULL,
  sector_name text NOT NULL,
  subsector_code text NOT NULL,
  subsector_name text NOT NULL,
  monthly_amount numeric(14,2) NOT NULL,
  is_custom boolean NOT NULL DEFAULT false
);

ALTER TABLE legal_min_wages ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_min_wages FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS legal_min_wages_select ON legal_min_wages;
CREATE POLICY legal_min_wages_select ON legal_min_wages
  FOR SELECT USING (company_id IS NULL OR company_id = app_current_company_id());
DROP POLICY IF EXISTS legal_min_wages_write ON legal_min_wages;
CREATE POLICY legal_min_wages_write ON legal_min_wages
  FOR ALL USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

CREATE TABLE IF NOT EXISTS legal_calendar_rules (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  rule_set_id uuid NOT NULL REFERENCES legal_rule_sets(id) ON DELETE CASCADE,
  company_id uuid REFERENCES companies(id) ON DELETE RESTRICT,
  tax_type text NOT NULL,
  obligation_name text NOT NULL,
  applies_to_regime text NOT NULL,
  frequency text NOT NULL CHECK (frequency IN ('monthly', 'quarterly', 'annual')),
  due_rule jsonb NOT NULL,
  verification_status text NOT NULL DEFAULT 'por_confirmar' CHECK (verification_status IN ('confirmado', 'por_confirmar'))
);

ALTER TABLE legal_calendar_rules ENABLE ROW LEVEL SECURITY;
ALTER TABLE legal_calendar_rules FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS legal_calendar_rules_select ON legal_calendar_rules;
CREATE POLICY legal_calendar_rules_select ON legal_calendar_rules
  FOR SELECT USING (company_id IS NULL OR company_id = app_current_company_id());
DROP POLICY IF EXISTS legal_calendar_rules_write ON legal_calendar_rules;
CREATE POLICY legal_calendar_rules_write ON legal_calendar_rules
  FOR ALL USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 15. Funcoes SECURITY DEFINER minimas para resolucao de sessao, onboarding e convites
-- Permite que o papel app_user (sem BYPASSRLS) resolva apenas o proprio vinculo de empresa.
CREATE OR REPLACE FUNCTION ost_resolve_membership(p_auth_user_id text)
RETURNS TABLE (
  membership_id uuid,
  company_id uuid,
  email text,
  full_name text,
  role text,
  status text,
  department_id uuid,
  mfa_enabled boolean
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
BEGIN
  RETURN QUERY
  SELECT
    cm.id,
    cm.company_id,
    cm.email,
    cm.full_name,
    cm.role,
    cm.status,
    cm.department_id,
    cm.mfa_enabled
  FROM company_memberships cm
  WHERE cm.auth_user_id = p_auth_user_id
  LIMIT 1;
END;
$$;

CREATE OR REPLACE FUNCTION ost_create_company_onboarding(
  p_auth_user_id text,
  p_user_email text,
  p_admin_full_name text,
  p_name text,
  p_legal_name text,
  p_nuit text,
  p_nuel text,
  p_sector_code text,
  p_subsector_code text,
  p_address text,
  p_province text,
  p_city text,
  p_phone text,
  p_email text,
  p_tax_regime text,
  p_ispc_activity_type text,
  p_ispc_start_date date,
  p_accounting_standard text,
  p_ip_prefix text,
  p_request_id text
)
RETURNS TABLE (
  out_company_id uuid,
  out_membership_id uuid
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_company_id uuid;
  v_membership_id uuid;
  v_existing integer;
BEGIN
  SELECT count(*) INTO v_existing
  FROM company_memberships
  WHERE auth_user_id = p_auth_user_id;

  IF v_existing > 0 THEN
    RAISE EXCEPTION 'Este utilizador ja pertence a uma empresa.';
  END IF;

  INSERT INTO companies (
    name, legal_name, nuit, nuel, sector_code, subsector_code,
    address, province, city, phone, email, tax_regime,
    ispc_activity_type, ispc_start_date, accounting_standard,
    onboarding_completed_at
  ) VALUES (
    p_name, p_legal_name, p_nuit, p_nuel, p_sector_code, p_subsector_code,
    p_address, p_province, p_city, p_phone, p_email, p_tax_regime,
    p_ispc_activity_type, p_ispc_start_date, p_accounting_standard,
    now()
  )
  RETURNING id INTO v_company_id;

  -- Define contexto local na propria transaccao
  PERFORM set_config('app.current_company_id', v_company_id::text, true);

  INSERT INTO establishments (company_id, code, name, address, province, is_headquarters, is_active)
  VALUES (v_company_id, 'SEDE', 'Sede Principal', p_address, p_province, true, true);

  INSERT INTO company_memberships (company_id, auth_user_id, email, full_name, role, status)
  VALUES (v_company_id, p_auth_user_id, lower(p_user_email), p_admin_full_name, 'admin', 'active')
  RETURNING id INTO v_membership_id;

  PERFORM set_config('app.current_membership_id', v_membership_id::text, true);

  INSERT INTO approval_policies (company_id, module_key, require_distinct_approver, single_user_override_audited)
  VALUES
    (v_company_id, 'tabelas_legais', true, true),
    (v_company_id, 'salarios', true, true),
    (v_company_id, 'compras', true, true),
    (v_company_id, 'vendas', true, true);

  INSERT INTO audit_logs (
    company_id, actor_membership_id, actor_email, action, entity_type, entity_id,
    after_json, reason, ip_prefix, request_id
  ) VALUES (
    v_company_id, v_membership_id, lower(p_user_email), 'company.create', 'companies', v_company_id::text,
    jsonb_build_object('name', p_name, 'nuit', p_nuit, 'tax_regime', p_tax_regime, 'accounting_standard', p_accounting_standard),
    'Registo inicial da empresa pelo Admin', p_ip_prefix, p_request_id
  );

  RETURN QUERY SELECT v_company_id, v_membership_id;
END;
$$;

CREATE OR REPLACE FUNCTION ost_accept_invitation(
  p_token_hash text,
  p_auth_user_id text,
  p_user_email text,
  p_full_name text,
  p_ip_prefix text,
  p_request_id text
)
RETURNS TABLE (
  out_company_id uuid,
  out_membership_id uuid,
  out_role text
)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
DECLARE
  v_inv record;
  v_membership_id uuid;
  v_existing integer;
BEGIN
  SELECT count(*) INTO v_existing
  FROM company_memberships
  WHERE auth_user_id = p_auth_user_id;

  IF v_existing > 0 THEN
    RAISE EXCEPTION 'Este utilizador ja pertence a uma empresa.';
  END IF;

  SELECT * INTO v_inv
  FROM user_invitations
  WHERE token_hash = p_token_hash
    AND accepted_at IS NULL
    AND revoked_at IS NULL
    AND expires_at > now()
  LIMIT 1;

  IF v_inv.id IS NULL THEN
    RAISE EXCEPTION 'Convite invalido, revogado ou expirado.';
  END IF;

  IF lower(v_inv.email) <> lower(p_user_email) THEN
    RAISE EXCEPTION 'Este convite pertence a outro endereco de e-mail.';
  END IF;

  PERFORM set_config('app.current_company_id', v_inv.company_id::text, true);

  INSERT INTO company_memberships (
    company_id, auth_user_id, email, full_name, role, department_id, status
  ) VALUES (
    v_inv.company_id, p_auth_user_id, lower(p_user_email), p_full_name, v_inv.role, v_inv.department_id, 'active'
  )
  RETURNING id INTO v_membership_id;

  UPDATE user_invitations
  SET accepted_at = now()
  WHERE id = v_inv.id;

  INSERT INTO audit_logs (
    company_id, actor_membership_id, actor_email, action, entity_type, entity_id,
    after_json, reason, ip_prefix, request_id
  ) VALUES (
    v_inv.company_id, v_membership_id, lower(p_user_email), 'invitation.accept', 'company_memberships', v_membership_id::text,
    jsonb_build_object('role', v_inv.role, 'invitation_id', v_inv.id),
    'Convite aceite pelo utilizador', p_ip_prefix, p_request_id
  );

  RETURN QUERY SELECT v_inv.company_id, v_membership_id, v_inv.role;
END;
$$;
