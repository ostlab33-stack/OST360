-- OST Business360 - Fase 009: perfil completo de colaboradores
-- Nao altera migracoes anteriores.

ALTER TABLE employees
  ADD COLUMN IF NOT EXISTS marital_status text,
  ADD COLUMN IF NOT EXISTS birthplace text,
  ADD COLUMN IF NOT EXISTS province text,
  ADD COLUMN IF NOT EXISTS district text,
  ADD COLUMN IF NOT EXISTS personal_email text,
  ADD COLUMN IF NOT EXISTS alt_phone text,
  ADD COLUMN IF NOT EXISTS professional_category text,
  ADD COLUMN IF NOT EXISTS education_level text,
  ADD COLUMN IF NOT EXISTS payment_method text NOT NULL DEFAULT 'transferencia'
    CHECK (payment_method IN ('transferencia','mpesa','emola','mkesh','numerario','cheque')),
  ADD COLUMN IF NOT EXISTS mobile_money_number text,
  ADD COLUMN IF NOT EXISTS bank_nib_last4 text,
  ADD COLUMN IF NOT EXISTS photo_file_id uuid REFERENCES company_files(id) ON DELETE SET NULL;

ALTER TABLE employee_history
  ADD COLUMN IF NOT EXISTS previous_department_id uuid REFERENCES departments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS new_department_id uuid REFERENCES departments(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS previous_status text,
  ADD COLUMN IF NOT EXISTS new_status text;

CREATE TABLE IF NOT EXISTS employee_emergency_contacts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  full_name text NOT NULL,
  relationship text NOT NULL,
  phone text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS employee_dependents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  full_name text NOT NULL,
  relationship text NOT NULL,
  birth_date date,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE employee_emergency_contacts ENABLE ROW LEVEL SECURITY;
ALTER TABLE employee_emergency_contacts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS employee_emergency_contacts_tenant_isolation ON employee_emergency_contacts;
CREATE POLICY employee_emergency_contacts_tenant_isolation ON employee_emergency_contacts
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

ALTER TABLE employee_dependents ENABLE ROW LEVEL SECURITY;
ALTER TABLE employee_dependents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS employee_dependents_tenant_isolation ON employee_dependents;
CREATE POLICY employee_dependents_tenant_isolation ON employee_dependents
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

CREATE OR REPLACE FUNCTION ost_sync_employee_dependents_count()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_employee_id uuid;
  v_count integer;
BEGIN
  v_employee_id := COALESCE(NEW.employee_id, OLD.employee_id);
  SELECT count(*)::int INTO v_count
  FROM employee_dependents
  WHERE employee_id = v_employee_id;

  -- Preserva dependents_count legado quando nao existem registos detalhados.
  IF v_count > 0 THEN
    UPDATE employees
    SET dependents_count = v_count
    WHERE id = v_employee_id;
  END IF;
  RETURN COALESCE(NEW, OLD);
END;
$$;

DROP TRIGGER IF EXISTS trg_sync_employee_dependents_count ON employee_dependents;
CREATE TRIGGER trg_sync_employee_dependents_count
AFTER INSERT OR DELETE OR UPDATE OF employee_id ON employee_dependents
FOR EACH ROW EXECUTE FUNCTION ost_sync_employee_dependents_count();
