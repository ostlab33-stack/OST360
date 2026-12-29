-- Salários e variáveis lançados no módulo de Assiduidade.
CREATE TABLE IF NOT EXISTS attendance_payroll_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  work_date date NOT NULL,
  entry_type text NOT NULL CHECK (entry_type IN ('base_salary', 'rubric')),
  payroll_item_id uuid REFERENCES payroll_items(id) ON DELETE RESTRICT,
  salary_history_id uuid REFERENCES employee_history(id) ON DELETE RESTRICT,
  amount numeric(14,2) NOT NULL CHECK (amount > 0),
  notes text,
  recorded_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (
    (entry_type = 'base_salary' AND payroll_item_id IS NULL AND salary_history_id IS NOT NULL)
    OR (entry_type = 'rubric' AND payroll_item_id IS NOT NULL AND salary_history_id IS NULL)
  )
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_attendance_payroll_base_salary_date
  ON attendance_payroll_entries (company_id, employee_id, work_date)
  WHERE entry_type = 'base_salary';

CREATE INDEX IF NOT EXISTS idx_attendance_payroll_entries_period
  ON attendance_payroll_entries (company_id, work_date, employee_id);

ALTER TABLE attendance_payroll_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE attendance_payroll_entries FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS attendance_payroll_entries_tenant_isolation ON attendance_payroll_entries;
CREATE POLICY attendance_payroll_entries_tenant_isolation ON attendance_payroll_entries
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

CREATE OR REPLACE FUNCTION prevent_closed_attendance_payroll_entry_edit()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_company_id uuid;
  v_work_date date;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    PERFORM pg_advisory_xact_lock(
      hashtext(OLD.company_id::text),
      hashtext(to_char(OLD.work_date, 'YYYY-MM'))
    );
    IF EXISTS (
      SELECT 1
      FROM attendance_closures
      WHERE company_id = OLD.company_id
        AND period_month = to_char(OLD.work_date, 'YYYY-MM')
    ) THEN
      RAISE EXCEPTION 'O período de assiduidade está fechado; os lançamentos salariais são imutáveis.';
    END IF;
  END IF;

  IF TG_OP <> 'DELETE' THEN
    v_company_id := NEW.company_id;
    v_work_date := NEW.work_date;
    PERFORM pg_advisory_xact_lock(
      hashtext(v_company_id::text),
      hashtext(to_char(v_work_date, 'YYYY-MM'))
    );
    IF EXISTS (
      SELECT 1
      FROM attendance_closures
      WHERE company_id = v_company_id
        AND period_month = to_char(v_work_date, 'YYYY-MM')
    ) THEN
      RAISE EXCEPTION 'O período de assiduidade está fechado; os lançamentos salariais são imutáveis.';
    END IF;
  END IF;

  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_closed_attendance_payroll_entry_edit ON attendance_payroll_entries;
CREATE TRIGGER trg_prevent_closed_attendance_payroll_entry_edit
  BEFORE INSERT OR UPDATE OR DELETE ON attendance_payroll_entries
  FOR EACH ROW EXECUTE FUNCTION prevent_closed_attendance_payroll_entry_edit();

CREATE OR REPLACE FUNCTION prevent_closed_attendance_source_edit()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_company_id uuid;
  v_work_date date;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    PERFORM pg_advisory_xact_lock(
      hashtext(OLD.company_id::text),
      hashtext(to_char(OLD.work_date, 'YYYY-MM'))
    );
    IF EXISTS (
      SELECT 1
      FROM attendance_closures
      WHERE company_id = OLD.company_id
        AND period_month = to_char(OLD.work_date, 'YYYY-MM')
    ) THEN
      RAISE EXCEPTION 'O período de assiduidade está fechado; os registos são imutáveis.';
    END IF;
  END IF;

  IF TG_OP <> 'DELETE' THEN
    v_company_id := NEW.company_id;
    v_work_date := NEW.work_date;
    PERFORM pg_advisory_xact_lock(
      hashtext(v_company_id::text),
      hashtext(to_char(v_work_date, 'YYYY-MM'))
    );
    IF EXISTS (
      SELECT 1
      FROM attendance_closures
      WHERE company_id = v_company_id
        AND period_month = to_char(v_work_date, 'YYYY-MM')
    ) THEN
      RAISE EXCEPTION 'O período de assiduidade está fechado; os registos são imutáveis.';
    END IF;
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
  FOR EACH ROW EXECUTE FUNCTION prevent_closed_attendance_source_edit();

DROP TRIGGER IF EXISTS trg_overtime_closed_guard ON overtime_requests;
CREATE TRIGGER trg_overtime_closed_guard
  BEFORE INSERT OR UPDATE OR DELETE ON overtime_requests
  FOR EACH ROW EXECUTE FUNCTION prevent_closed_attendance_source_edit();

CREATE OR REPLACE FUNCTION prevent_employee_salary_profile_update()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.base_salary IS DISTINCT FROM NEW.base_salary THEN
    RAISE EXCEPTION 'As alterações salariais devem ser registadas através da Assiduidade.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_employee_salary_profile_update ON employees;
CREATE TRIGGER trg_prevent_employee_salary_profile_update
  BEFORE UPDATE OF base_salary ON employees
  FOR EACH ROW EXECUTE FUNCTION prevent_employee_salary_profile_update();

CREATE OR REPLACE FUNCTION prevent_contract_salary_update()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.base_salary IS DISTINCT FROM NEW.base_salary THEN
    RAISE EXCEPTION 'As alterações salariais devem ser registadas através da Assiduidade.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_contract_salary_update ON employment_contracts;
CREATE TRIGGER trg_prevent_contract_salary_update
  BEFORE UPDATE OF base_salary ON employment_contracts
  FOR EACH ROW EXECUTE FUNCTION prevent_contract_salary_update();

CREATE OR REPLACE FUNCTION prevent_contract_amendment_salary_bypass()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF NEW.new_base_salary IS NOT NULL THEN
    RAISE EXCEPTION 'As alterações salariais devem ser registadas através da Assiduidade.';
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_prevent_contract_amendment_salary_bypass ON contract_amendments;
CREATE TRIGGER trg_prevent_contract_amendment_salary_bypass
  BEFORE INSERT OR UPDATE OF new_base_salary ON contract_amendments
  FOR EACH ROW EXECUTE FUNCTION prevent_contract_amendment_salary_bypass();
