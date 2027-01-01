-- OST Business360 — Migração 016
-- Assiduidade: suporte opcional a ZKTeco ADMS / iClock Push + mapeamento biometric_pin
-- Nota: todas as tabelas de negócio usam ENABLE + FORCE ROW LEVEL SECURITY.

-- 1. Alargar origem de assiduidade para incluir 'zkteco_push'
DO $$
DECLARE
  v_conname text;
BEGIN
  SELECT c.conname INTO v_conname
  FROM pg_constraint c
  JOIN pg_class t ON t.oid = c.conrelid
  WHERE t.relname = 'attendance_records'
    AND c.contype = 'c'
    AND pg_get_constraintdef(c.oid) ILIKE '%source%';

  IF v_conname IS NOT NULL THEN
    EXECUTE format('ALTER TABLE attendance_records DROP CONSTRAINT %I', v_conname);
  END IF;
END
$$;

ALTER TABLE attendance_records
  ADD CONSTRAINT attendance_records_source_check
  CHECK (source IN ('manual', 'excel_import', 'zkteco_file', 'zkteco_push'));

-- 2. PIN biométrico opcional no colaborador (único por empresa quando preenchido)
ALTER TABLE employees
  ADD COLUMN IF NOT EXISTS biometric_pin text;

CREATE UNIQUE INDEX IF NOT EXISTS idx_employees_company_biometric_pin
  ON employees (company_id, biometric_pin)
  WHERE biometric_pin IS NOT NULL AND btrim(biometric_pin) <> '';

-- 3. Terminais biométricos ZKTeco (canal opcional de assiduidade)
CREATE TABLE IF NOT EXISTS biometric_devices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  serial_number text NOT NULL UNIQUE CHECK (length(btrim(serial_number)) BETWEEN 3 AND 64),
  name text NOT NULL CHECK (length(btrim(name)) BETWEEN 2 AND 120),
  location text,
  device_token_hash text NOT NULL,
  require_token boolean NOT NULL DEFAULT true,
  is_active boolean NOT NULL DEFAULT true,
  last_seen_at timestamptz,
  last_ip text,
  created_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

DROP TRIGGER IF EXISTS trg_biometric_devices_updated_at ON biometric_devices;
CREATE TRIGGER trg_biometric_devices_updated_at
  BEFORE UPDATE ON biometric_devices
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE biometric_devices ENABLE ROW LEVEL SECURITY;
ALTER TABLE biometric_devices FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS biometric_devices_tenant_isolation ON biometric_devices;
CREATE POLICY biometric_devices_tenant_isolation ON biometric_devices
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 4. Picagens brutas recebidas via ADMS / iClock (idempotentes e rastreáveis)
CREATE TABLE IF NOT EXISTS biometric_punches_raw (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  device_id uuid NOT NULL REFERENCES biometric_devices(id) ON DELETE CASCADE,
  device_pin text NOT NULL,
  employee_id uuid REFERENCES employees(id) ON DELETE SET NULL,
  punch_time_local text NOT NULL,
  work_date date NOT NULL,
  punch_hhmm text NOT NULL,
  punch_status integer NOT NULL DEFAULT 0,
  verify_mode integer NOT NULL DEFAULT 0,
  raw_line text,
  processed boolean NOT NULL DEFAULT false,
  process_note text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, device_id, device_pin, punch_time_local)
);

CREATE INDEX IF NOT EXISTS idx_biometric_punches_company_date
  ON biometric_punches_raw (company_id, work_date DESC);

CREATE INDEX IF NOT EXISTS idx_biometric_punches_unprocessed
  ON biometric_punches_raw (company_id, processed)
  WHERE processed = false;

ALTER TABLE biometric_punches_raw ENABLE ROW LEVEL SECURITY;
ALTER TABLE biometric_punches_raw FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS biometric_punches_raw_tenant_isolation ON biometric_punches_raw;
CREATE POLICY biometric_punches_raw_tenant_isolation ON biometric_punches_raw
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 5. Função SECURITY DEFINER mínima para resolver o terminal pelo número de série
CREATE OR REPLACE FUNCTION ost_resolve_biometric_device(p_serial text)
RETURNS TABLE (
  id uuid,
  company_id uuid,
  is_active boolean,
  device_token_hash text,
  require_token boolean
)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public, pg_temp
AS $$
  SELECT d.id, d.company_id, d.is_active, d.device_token_hash, d.require_token
  FROM biometric_devices d
  WHERE d.serial_number = btrim(p_serial)
  LIMIT 1;
$$;

REVOKE ALL ON FUNCTION ost_resolve_biometric_device(text) FROM PUBLIC;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'app_user') THEN
    GRANT EXECUTE ON FUNCTION ost_resolve_biometric_device(text) TO app_user;
  END IF;
END
$$;
