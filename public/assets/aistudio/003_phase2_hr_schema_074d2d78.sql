-- OST Business360 — Fase 2 (M2–M4): Colaboradores, Contratos, Assiduidade, Férias e Licenças
-- Todas as tabelas de negocio possuem company_id e FORCE ROW LEVEL SECURITY.

-- 1. Colaboradores (M2) — Base unica usada por Assiduidade e Salarios
CREATE TABLE IF NOT EXISTS employees (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  employee_code text NOT NULL,
  full_name text NOT NULL,
  email text,
  phone text,
  birth_date date,
  gender text CHECK (gender IS NULL OR gender IN ('M', 'F', 'outro')),
  nationality text NOT NULL DEFAULT 'Moçambicana',
  is_foreign boolean NOT NULL DEFAULT false,
  id_doc_type text NOT NULL DEFAULT 'bi' CHECK (id_doc_type IN ('bi', 'passaporte', 'dire')),
  id_doc_number_enc text NOT NULL,
  id_doc_last4 text NOT NULL,
  id_doc_expiry date,
  nuit text CHECK (nuit IS NULL OR nuit ~ '^[0-9]{9}$'),
  inss_number text,
  dependents_count integer NOT NULL DEFAULT 0 CHECK (dependents_count >= 0),
  address text,
  department_id uuid REFERENCES departments(id) ON DELETE SET NULL,
  job_title_id uuid REFERENCES job_titles(id) ON DELETE SET NULL,
  cost_center_id uuid REFERENCES cost_centers(id) ON DELETE SET NULL,
  establishment_id uuid REFERENCES establishments(id) ON DELETE SET NULL,
  manager_employee_id uuid REFERENCES employees(id) ON DELETE SET NULL,
  membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  hire_date date NOT NULL,
  technical_level text NOT NULL DEFAULT 'basico' CHECK (technical_level IN ('basico', 'medio', 'superior_chefia')),
  base_salary numeric(14,2) NOT NULL DEFAULT 0 CHECK (base_salary >= 0),
  bank_name text,
  bank_account_enc text,
  bank_nib_enc text,
  bank_account_last4 text,
  work_permit_number text,
  work_permit_expiry date,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'inactive', 'terminated')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, employee_code)
);

CREATE TRIGGER trg_employees_updated_at
  BEFORE UPDATE ON employees
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE INDEX IF NOT EXISTS idx_employees_company_dept ON employees (company_id, department_id);
CREATE INDEX IF NOT EXISTS idx_employees_company_status ON employees (company_id, status);

ALTER TABLE employees ENABLE ROW LEVEL SECURITY;
ALTER TABLE employees FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS employees_tenant_isolation ON employees;
CREATE POLICY employees_tenant_isolation ON employees
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 2. Historico de cargos e salarios
CREATE TABLE IF NOT EXISTS employee_history (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  effective_date date NOT NULL,
  change_type text NOT NULL CHECK (change_type IN ('admissao', 'promocao', 'ajuste_salarial', 'transferencia', 'alteracao_estado')),
  previous_job_title_id uuid REFERENCES job_titles(id) ON DELETE SET NULL,
  new_job_title_id uuid REFERENCES job_titles(id) ON DELETE SET NULL,
  previous_salary numeric(14,2),
  new_salary numeric(14,2),
  reason text,
  recorded_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE employee_history ENABLE ROW LEVEL SECURITY;
ALTER TABLE employee_history FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS employee_history_tenant_isolation ON employee_history;
CREATE POLICY employee_history_tenant_isolation ON employee_history
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 3. Documentos com validade
CREATE TABLE IF NOT EXISTS employee_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  doc_type text NOT NULL CHECK (doc_type IN ('bi', 'passaporte', 'dire', 'autorizacao_trabalho', 'carta_conducao', 'certificado', 'outro')),
  doc_number_enc text,
  doc_last4 text,
  issue_date date,
  expiry_date date,
  file_id uuid REFERENCES company_files(id) ON DELETE SET NULL,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE employee_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE employee_documents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS employee_documents_tenant_isolation ON employee_documents;
CREATE POLICY employee_documents_tenant_isolation ON employee_documents
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 4. Contratos e adendas/renovacoes
CREATE TABLE IF NOT EXISTS employment_contracts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  contract_type text NOT NULL CHECK (contract_type IN ('sem_termo', 'prazo_certo', 'prazo_incerto', 'tempo_parcial', 'prestacao_servicos')),
  start_date date NOT NULL,
  end_date date,
  probation_end_date date,
  probation_in_writing boolean NOT NULL DEFAULT true,
  weekly_hours numeric(5,2) NOT NULL DEFAULT 48.00,
  base_salary numeric(14,2) NOT NULL CHECK (base_salary >= 0),
  renewal_number integer NOT NULL DEFAULT 0,
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'expired', 'terminated', 'renewed')),
  notes text,
  created_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_employment_contracts_updated_at
  BEFORE UPDATE ON employment_contracts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE employment_contracts ENABLE ROW LEVEL SECURITY;
ALTER TABLE employment_contracts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS employment_contracts_tenant_isolation ON employment_contracts;
CREATE POLICY employment_contracts_tenant_isolation ON employment_contracts
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

CREATE TABLE IF NOT EXISTS contract_amendments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  contract_id uuid NOT NULL REFERENCES employment_contracts(id) ON DELETE CASCADE,
  amendment_type text NOT NULL CHECK (amendment_type IN ('renovacao', 'adenda', 'ajuste_salarial', 'alteracao_cargo')),
  effective_date date NOT NULL,
  new_end_date date,
  new_base_salary numeric(14,2),
  summary text NOT NULL,
  created_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE contract_amendments ENABLE ROW LEVEL SECURITY;
ALTER TABLE contract_amendments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS contract_amendments_tenant_isolation ON contract_amendments;
CREATE POLICY contract_amendments_tenant_isolation ON contract_amendments
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 5. Turnos (M3)
CREATE TABLE IF NOT EXISTS work_shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  start_time text NOT NULL,
  end_time text NOT NULL,
  break_minutes integer NOT NULL DEFAULT 60,
  is_night_shift boolean NOT NULL DEFAULT false,
  daily_hours numeric(5,2) NOT NULL DEFAULT 8.00,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);

ALTER TABLE work_shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE work_shifts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS work_shifts_tenant_isolation ON work_shifts;
CREATE POLICY work_shifts_tenant_isolation ON work_shifts
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 6. Fecho mensal de assiduidade (imutavel apos fechado, alimenta salarios)
CREATE TABLE IF NOT EXISTS attendance_closures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  period_month text NOT NULL CHECK (period_month ~ '^[0-9]{4}-[0-9]{2}$'),
  status text NOT NULL DEFAULT 'closed' CHECK (status IN ('closed')),
  total_records integer NOT NULL DEFAULT 0,
  total_absences integer NOT NULL DEFAULT 0,
  total_overtime_hours numeric(10,2) NOT NULL DEFAULT 0,
  notes text,
  closed_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  closed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, period_month)
);

ALTER TABLE attendance_closures ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_closures FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS attendance_closures_tenant_isolation ON attendance_closures;
CREATE POLICY attendance_closures_tenant_isolation ON attendance_closures
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 7. Registos diarios de assiduidade (M3)
CREATE TABLE IF NOT EXISTS attendance_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  work_date date NOT NULL,
  shift_id uuid REFERENCES work_shifts(id) ON DELETE SET NULL,
  check_in text,
  check_out text,
  status text NOT NULL CHECK (status IN ('presente', 'falta_justificada', 'falta_injustificada', 'atraso', 'ferias', 'licenca', 'feriado', 'folga')),
  late_minutes integer NOT NULL DEFAULT 0,
  worked_hours numeric(5,2) NOT NULL DEFAULT 8.00,
  night_hours numeric(5,2) NOT NULL DEFAULT 0.00,
  source text NOT NULL DEFAULT 'manual' CHECK (source IN ('manual', 'excel_import', 'zkteco_file')),
  notes text,
  correction_reason text,
  recorded_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, employee_id, work_date)
);

CREATE OR REPLACE FUNCTION prevent_closed_attendance_edit()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_month text;
  v_company uuid;
BEGIN
  IF TG_OP = 'DELETE' THEN
    v_month := to_char(OLD.work_date, 'YYYY-MM');
    v_company := OLD.company_id;
  ELSE
    v_month := to_char(NEW.work_date, 'YYYY-MM');
    v_company := NEW.company_id;
  END IF;

  IF EXISTS (
    SELECT 1 FROM attendance_closures
    WHERE company_id = v_company AND period_month = v_month
  ) THEN
    RAISE EXCEPTION 'O periodo de assiduidade % ja se encontra fechado e e imutavel.', v_month;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_attendance_closed_guard ON attendance_records;
CREATE TRIGGER trg_attendance_closed_guard
  BEFORE INSERT OR UPDATE OR DELETE ON attendance_records
  FOR EACH ROW EXECUTE FUNCTION prevent_closed_attendance_edit();

ALTER TABLE attendance_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_records FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS attendance_records_tenant_isolation ON attendance_records;
CREATE POLICY attendance_records_tenant_isolation ON attendance_records
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 8. Pedidos de horas extra com aprovacao e limites legais
CREATE TABLE IF NOT EXISTS overtime_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  work_date date NOT NULL,
  hours numeric(5,2) NOT NULL CHECK (hours > 0 AND hours <= 12),
  category text NOT NULL CHECK (category IN ('normal_50', 'apos_20h_100', 'excepcional_100')),
  reason text NOT NULL,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  limit_warning text,
  created_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  approved_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE overtime_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE overtime_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS overtime_requests_tenant_isolation ON overtime_requests;
CREATE POLICY overtime_requests_tenant_isolation ON overtime_requests
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 9. Ferias, licencas e feriados (M4)
CREATE TABLE IF NOT EXISTS leave_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  leave_type text NOT NULL CHECK (leave_type IN ('ferias', 'maternidade', 'paternidade', 'doenca', 'falta_justificada', 'licenca_sem_vencimento')),
  start_date date NOT NULL,
  end_date date NOT NULL CHECK (end_date >= start_date),
  days_requested numeric(6,2) NOT NULL CHECK (days_requested > 0),
  reason text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'cancelled')),
  created_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  approved_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE leave_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE leave_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS leave_requests_tenant_isolation ON leave_requests;
CREATE POLICY leave_requests_tenant_isolation ON leave_requests
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

CREATE TABLE IF NOT EXISTS company_holidays (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  holiday_date date NOT NULL,
  name text NOT NULL,
  is_national boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, holiday_date)
);

ALTER TABLE company_holidays ENABLE ROW LEVEL SECURITY;
ALTER TABLE company_holidays FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS company_holidays_tenant_isolation ON company_holidays;
CREATE POLICY company_holidays_tenant_isolation ON company_holidays
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());
