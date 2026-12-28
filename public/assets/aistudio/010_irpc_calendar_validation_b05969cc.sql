ALTER TABLE legal_calendar_rules
  ADD COLUMN IF NOT EXISTS legal_reference text,
  ADD COLUMN IF NOT EXISTS confirmed_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS confirmed_at timestamptz;

UPDATE legal_calendar_rules
SET due_rule = CASE obligation_name
      WHEN 'Modelos 20H / 20I' THEN '{"month":3,"day":31}'::jsonb
      WHEN 'Modelo 22' THEN '{"month":5,"day":31,"fiscal_period":{"month_after_close":5}}'::jsonb
      WHEN 'Modelo 20' THEN '{"month":6,"day":30}'::jsonb
      WHEN 'Pagamentos por conta (3 prestações)' THEN '{"dates":["31/05","31/07","30/09"],"fiscal_period":{"months":[5,7,9]}}'::jsonb
      WHEN 'Pagamentos especiais por conta (3 prestações)' THEN '{"dates":["30/06","31/08","31/10"],"fiscal_period":{"months":[6,8,10]}}'::jsonb
      ELSE due_rule
    END,
    verification_status = 'por_confirmar',
    legal_reference = NULL,
    confirmed_by_membership_id = NULL,
    confirmed_at = NULL
WHERE tax_type = 'IRPC'
  AND obligation_name IN (
    'Modelos 20H / 20I',
    'Modelo 22',
    'Modelo 20',
    'Pagamentos por conta (3 prestações)',
    'Pagamentos especiais por conta (3 prestações)'
  );

CREATE OR REPLACE FUNCTION reset_calendar_rule_confirmation()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF OLD.due_rule IS DISTINCT FROM NEW.due_rule THEN
    NEW.verification_status := 'por_confirmar';
    NEW.legal_reference := NULL;
    NEW.confirmed_by_membership_id := NULL;
    NEW.confirmed_at := NULL;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_reset_calendar_rule_confirmation ON legal_calendar_rules;
CREATE TRIGGER trg_reset_calendar_rule_confirmation
  BEFORE UPDATE OF due_rule ON legal_calendar_rules
  FOR EACH ROW
  EXECUTE FUNCTION reset_calendar_rule_confirmation();
