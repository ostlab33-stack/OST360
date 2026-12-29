ALTER TABLE companies
  ADD COLUMN IF NOT EXISTS incorporation_date date;

ALTER TABLE employment_contracts
  ALTER COLUMN probation_in_writing SET DEFAULT false,
  ADD COLUMN IF NOT EXISTS category_snapshot text,
  ADD COLUMN IF NOT EXISTS justification text,
  ADD COLUMN IF NOT EXISTS work_location text,
  ADD COLUMN IF NOT EXISTS salary_periodicity text NOT NULL DEFAULT 'mensal',
  ADD COLUMN IF NOT EXISTS probation_duration_value integer,
  ADD COLUMN IF NOT EXISTS probation_duration_unit text,
  ADD COLUMN IF NOT EXISTS contract_file_id uuid REFERENCES company_files(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS fixed_term_exception_applied boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS terminated_at date,
  ADD COLUMN IF NOT EXISTS termination_reason text;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'employment_contracts_weekly_hours_max_48'
      AND conrelid = 'employment_contracts'::regclass
  ) THEN
    ALTER TABLE employment_contracts
      ADD CONSTRAINT employment_contracts_weekly_hours_max_48
      CHECK (weekly_hours <= 48) NOT VALID;
  END IF;
END
$$;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_constraint
    WHERE conname = 'employment_contracts_salary_periodicity_valid'
      AND conrelid = 'employment_contracts'::regclass
  ) THEN
    ALTER TABLE employment_contracts
      ADD CONSTRAINT employment_contracts_salary_periodicity_valid
      CHECK (salary_periodicity IN ('mensal', 'quinzenal', 'semanal'));
  END IF;
END
$$;

CREATE INDEX IF NOT EXISTS idx_employment_contracts_company_start
  ON employment_contracts (company_id, start_date DESC);
CREATE INDEX IF NOT EXISTS idx_employment_contracts_company_end
  ON employment_contracts (company_id, end_date)
  WHERE status = 'active';

CREATE TABLE IF NOT EXISTS contract_alerts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  contract_id uuid NOT NULL REFERENCES employment_contracts(id) ON DELETE CASCADE,
  alert_type text NOT NULL CHECK (alert_type IN (
    'fim_contrato', 'aviso_nao_renovacao', 'fim_probatorio', 'documento_em_falta'
  )),
  due_date date NOT NULL,
  event_date date NOT NULL,
  status text NOT NULL DEFAULT 'por_tratar' CHECK (status IN ('por_tratar', 'resolvido')),
  resolution_reason text,
  resolved_at timestamptz,
  resolved_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, contract_id, alert_type, due_date)
);

CREATE INDEX IF NOT EXISTS idx_contract_alerts_due
  ON contract_alerts (company_id, due_date, status);

ALTER TABLE contract_alerts ENABLE ROW LEVEL SECURITY;
ALTER TABLE contract_alerts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS contract_alerts_tenant_isolation ON contract_alerts;
CREATE POLICY contract_alerts_tenant_isolation ON contract_alerts
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

CREATE TABLE IF NOT EXISTS contract_alert_email_logs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  summary_date date NOT NULL,
  recipient_emails text[] NOT NULL DEFAULT '{}',
  status text NOT NULL CHECK (status IN ('sending', 'sent', 'failed')),
  alert_count integer NOT NULL DEFAULT 0,
  provider_reference text,
  error_message text,
  sent_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, summary_date)
);

ALTER TABLE contract_alert_email_logs ENABLE ROW LEVEL SECURITY;
ALTER TABLE contract_alert_email_logs FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS contract_alert_email_logs_tenant_isolation ON contract_alert_email_logs;
CREATE POLICY contract_alert_email_logs_tenant_isolation ON contract_alert_email_logs
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

CREATE OR REPLACE FUNCTION ost_list_company_ids_for_contract_alerts()
RETURNS SETOF uuid
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT id FROM companies ORDER BY id;
$$;

REVOKE ALL ON FUNCTION ost_list_company_ids_for_contract_alerts() FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION ost_list_company_ids_for_contract_alerts() TO app_user;
  END IF;
END
$$;
