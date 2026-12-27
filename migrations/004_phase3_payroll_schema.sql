-- OST Business360 — Fase 3 (M5): Salários, Rubricas, Folhas Fechadas Imutáveis e Recibos
-- Todas as tabelas de negocio possuem company_id e FORCE ROW LEVEL SECURITY.

-- 1. Rubricas salariais (com sujeicao a IRPS e INSS)
CREATE TABLE IF NOT EXISTS payroll_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  item_type text NOT NULL CHECK (item_type IN ('base', 'subsidio', 'bonus', 'comissao', 'hora_extra', 'adiantamento', 'emprestimo', 'desconto')),
  kind text NOT NULL CHECK (kind IN ('earning', 'deduction')),
  subject_to_irps boolean NOT NULL DEFAULT true,
  subject_to_inss boolean NOT NULL DEFAULT true,
  is_regular boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);

ALTER TABLE payroll_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_items FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS payroll_items_tenant_isolation ON payroll_items;
CREATE POLICY payroll_items_tenant_isolation ON payroll_items
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 2. Folhas de salario mensais (processamento por estados ate fecho imutavel)
CREATE TABLE IF NOT EXISTS payroll_runs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  period_month text NOT NULL CHECK (period_month ~ '^[0-9]{4}-[0-9]{2}$'),
  run_type text NOT NULL DEFAULT 'regular' CHECK (run_type IN ('regular', 'rectification')),
  rectifies_run_id uuid REFERENCES payroll_runs(id) ON DELETE RESTRICT,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'calculated', 'in_review', 'approved', 'closed', 'paid')),
  total_gross numeric(16,2) NOT NULL DEFAULT 0,
  total_irps numeric(16,2) NOT NULL DEFAULT 0,
  total_inss_employee numeric(16,2) NOT NULL DEFAULT 0,
  total_inss_employer numeric(16,2) NOT NULL DEFAULT 0,
  total_deductions numeric(16,2) NOT NULL DEFAULT 0,
  total_net numeric(16,2) NOT NULL DEFAULT 0,
  employee_count integer NOT NULL DEFAULT 0,
  alerts_count integer NOT NULL DEFAULT 0,
  attendance_closure_id uuid REFERENCES attendance_closures(id) ON DELETE SET NULL,
  legal_rule_set_id uuid REFERENCES legal_rule_sets(id) ON DELETE SET NULL,
  notes text,
  created_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  approved_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  approved_at timestamptz,
  closed_at timestamptz,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_payroll_runs_unique_regular
  ON payroll_runs (company_id, period_month)
  WHERE run_type = 'regular';

CREATE TRIGGER trg_payroll_runs_updated_at
  BEFORE UPDATE ON payroll_runs
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE OR REPLACE FUNCTION protect_closed_payroll_runs()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.status IN ('closed', 'paid') THEN
    RAISE EXCEPTION 'Folha de salarios fechada ou paga nao pode ser apagada.';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'paid' THEN
    RAISE EXCEPTION 'Folha de salarios ja paga e totalmente imutavel; crie uma folha de rectificacao.';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'closed' THEN
    -- Unica transicao permitida: closed -> paid (marcar pagamento)
    IF NEW.status <> 'paid'
       OR NEW.total_gross <> OLD.total_gross
       OR NEW.total_irps <> OLD.total_irps
       OR NEW.total_net <> OLD.total_net
       OR NEW.period_month <> OLD.period_month THEN
      RAISE EXCEPTION 'Folha de salarios fechada e imutavel; crie uma folha de rectificacao.';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_closed_payroll_runs ON payroll_runs;
CREATE TRIGGER trg_protect_closed_payroll_runs
  BEFORE UPDATE OR DELETE ON payroll_runs
  FOR EACH ROW EXECUTE FUNCTION protect_closed_payroll_runs();

ALTER TABLE payroll_runs ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_runs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS payroll_runs_tenant_isolation ON payroll_runs;
CREATE POLICY payroll_runs_tenant_isolation ON payroll_runs
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 3. Lancamentos variaveis / rubricas por colaborador numa folha antes do fecho
CREATE TABLE IF NOT EXISTS payroll_adjustments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  run_id uuid NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  payroll_item_id uuid NOT NULL REFERENCES payroll_items(id) ON DELETE RESTRICT,
  amount numeric(14,2) NOT NULL CHECK (amount >= 0),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE payroll_adjustments ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_adjustments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS payroll_adjustments_tenant_isolation ON payroll_adjustments;
CREATE POLICY payroll_adjustments_tenant_isolation ON payroll_adjustments
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 4. Linhas finais (recibos) por colaborador em cada folha
CREATE TABLE IF NOT EXISTS payroll_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  run_id uuid NOT NULL REFERENCES payroll_runs(id) ON DELETE CASCADE,
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  employee_code text NOT NULL,
  employee_name text NOT NULL,
  department_name text,
  nuit text,
  inss_number text,
  bank_name text,
  bank_account_last4 text,
  dependents_count integer NOT NULL DEFAULT 0,
  base_salary numeric(14,2) NOT NULL,
  worked_days numeric(5,2) NOT NULL,
  unjustified_absences numeric(5,2) NOT NULL DEFAULT 0,
  overtime_50_hours numeric(6,2) NOT NULL DEFAULT 0,
  overtime_100_hours numeric(6,2) NOT NULL DEFAULT 0,
  night_hours numeric(6,2) NOT NULL DEFAULT 0,
  gross_total numeric(14,2) NOT NULL,
  irps_taxable_base numeric(14,2) NOT NULL,
  inss_taxable_base numeric(14,2) NOT NULL,
  irps_amount numeric(14,2) NOT NULL,
  inss_employee numeric(14,2) NOT NULL,
  inss_employer numeric(14,2) NOT NULL,
  other_deductions numeric(14,2) NOT NULL DEFAULT 0,
  net_total numeric(14,2) NOT NULL,
  alerts_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  explanation_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (run_id, employee_id)
);

CREATE OR REPLACE FUNCTION protect_closed_payroll_lines()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_run_id uuid;
  v_status text;
BEGIN
  v_run_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.run_id ELSE NEW.run_id END;
  SELECT status INTO v_status FROM payroll_runs WHERE id = v_run_id;
  IF v_status IN ('closed', 'paid') THEN
    RAISE EXCEPTION 'Recibos de folha fechada ou paga sao imutaveis.';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_closed_payroll_lines ON payroll_lines;
CREATE TRIGGER trg_protect_closed_payroll_lines
  BEFORE INSERT OR UPDATE OR DELETE ON payroll_lines
  FOR EACH ROW EXECUTE FUNCTION protect_closed_payroll_lines();

ALTER TABLE payroll_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE payroll_lines FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS payroll_lines_tenant_isolation ON payroll_lines;
CREATE POLICY payroll_lines_tenant_isolation ON payroll_lines
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());
