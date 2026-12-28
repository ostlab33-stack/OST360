ALTER TABLE employment_contracts
  ADD COLUMN IF NOT EXISTS auto_renewal_enabled boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS alerts_enabled boolean NOT NULL DEFAULT true;
