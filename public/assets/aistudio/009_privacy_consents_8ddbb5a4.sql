CREATE TABLE IF NOT EXISTS privacy_consents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  auth_user_id text,
  email text NOT NULL,
  policy_version text NOT NULL CHECK (policy_version = '1.0'),
  accepted_at timestamptz NOT NULL DEFAULT now(),
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_privacy_consents_email
  ON privacy_consents (email);

CREATE INDEX IF NOT EXISTS idx_privacy_consents_auth_user_id
  ON privacy_consents (auth_user_id)
  WHERE auth_user_id IS NOT NULL;
