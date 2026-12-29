-- OST Business360 — Fase 5 (M11–M12): Tesouraria, Reconciliação, Câmbios, Contabilidade (PGC) e Activos Fixos
-- Todas as tabelas de negocio possuem company_id e FORCE ROW LEVEL SECURITY.
-- ATENCAO: Nenhuma conta PGC-NIRF / PGC-PE e inventada/inserida aqui; o plano oficial e importado pela empresa.

-- 1. Contas de tesouraria (caixa, bancos, carteiras moveis)
CREATE TABLE IF NOT EXISTS treasury_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  account_type text NOT NULL CHECK (account_type IN ('caixa', 'banco', 'mpesa', 'emola', 'mkesh')),
  currency text NOT NULL DEFAULT 'MZN',
  opening_balance numeric(16,2) NOT NULL DEFAULT 0,
  current_balance numeric(16,2) NOT NULL DEFAULT 0,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);

ALTER TABLE treasury_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE treasury_accounts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS treasury_accounts_tenant_isolation ON treasury_accounts;
CREATE POLICY treasury_accounts_tenant_isolation ON treasury_accounts
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 2. Movimentos de tesouraria
CREATE TABLE IF NOT EXISTS treasury_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL REFERENCES treasury_accounts(id) ON DELETE RESTRICT,
  target_account_id uuid REFERENCES treasury_accounts(id) ON DELETE RESTRICT,
  movement_type text NOT NULL CHECK (movement_type IN ('entrada', 'saida', 'transferencia')),
  movement_date date NOT NULL,
  amount numeric(16,2) NOT NULL CHECK (amount > 0),
  currency text NOT NULL DEFAULT 'MZN',
  fx_rate numeric(14,6) NOT NULL DEFAULT 1,
  amount_mzn numeric(16,2) NOT NULL,
  description text NOT NULL,
  reference text,
  reconciled boolean NOT NULL DEFAULT false,
  created_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_treasury_movements_acc_date ON treasury_movements (company_id, account_id, movement_date DESC);

ALTER TABLE treasury_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE treasury_movements FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS treasury_movements_tenant_isolation ON treasury_movements;
CREATE POLICY treasury_movements_tenant_isolation ON treasury_movements
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 3. Fecho de caixa diario
CREATE TABLE IF NOT EXISTS cash_closures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL REFERENCES treasury_accounts(id) ON DELETE RESTRICT,
  closure_date date NOT NULL,
  expected_balance numeric(16,2) NOT NULL,
  counted_balance numeric(16,2) NOT NULL,
  variance numeric(16,2) NOT NULL,
  notes text,
  closed_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE cash_closures ENABLE ROW LEVEL SECURITY;
ALTER TABLE cash_closures FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS cash_closures_tenant_isolation ON cash_closures;
CREATE POLICY cash_closures_tenant_isolation ON cash_closures
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 4. Linhas de extracto bancario importadas para reconciliacao
CREATE TABLE IF NOT EXISTS bank_statement_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL REFERENCES treasury_accounts(id) ON DELETE RESTRICT,
  line_date date NOT NULL,
  description text NOT NULL,
  amount numeric(16,2) NOT NULL,
  reference text,
  matched_movement_id uuid REFERENCES treasury_movements(id) ON DELETE SET NULL,
  reconciled_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE bank_statement_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE bank_statement_lines FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS bank_statement_lines_tenant_isolation ON bank_statement_lines;
CREATE POLICY bank_statement_lines_tenant_isolation ON bank_statement_lines
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 5. Taxas de cambio manuais (sem simulacao de API externa)
CREATE TABLE IF NOT EXISTS exchange_rates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  currency text NOT NULL,
  rate_to_mzn numeric(14,6) NOT NULL CHECK (rate_to_mzn > 0),
  effective_date date NOT NULL,
  source_note text NOT NULL DEFAULT 'Taxa manual',
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, currency, effective_date)
);

ALTER TABLE exchange_rates ENABLE ROW LEVEL SECURITY;
ALTER TABLE exchange_rates FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS exchange_rates_tenant_isolation ON exchange_rates;
CREATE POLICY exchange_rates_tenant_isolation ON exchange_rates
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 6. Plano de contas oficial (importado pela empresa — PGC-NIRF ou PGC-PE)
CREATE TABLE IF NOT EXISTS chart_of_accounts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  account_class text NOT NULL CHECK (account_class IN ('ativo', 'passivo', 'capital_proprio', 'rendimento', 'gasto')),
  parent_code text,
  is_postable boolean NOT NULL DEFAULT true,
  standard text NOT NULL CHECK (standard IN ('pgc_nirf', 'pgc_pe')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);

ALTER TABLE chart_of_accounts ENABLE ROW LEVEL SECURITY;
ALTER TABLE chart_of_accounts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS chart_of_accounts_tenant_isolation ON chart_of_accounts;
CREATE POLICY chart_of_accounts_tenant_isolation ON chart_of_accounts
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 7. Mapeamento configuravel para lancamentos automaticos (sem codigos inventados)
CREATE TABLE IF NOT EXISTS accounting_mappings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  mapping_key text NOT NULL,
  account_id uuid NOT NULL REFERENCES chart_of_accounts(id) ON DELETE RESTRICT,
  notes text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, mapping_key)
);

ALTER TABLE accounting_mappings ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounting_mappings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS accounting_mappings_tenant_isolation ON accounting_mappings;
CREATE POLICY accounting_mappings_tenant_isolation ON accounting_mappings
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 8. Fecho mensal/anual de periodos contabilisticos (bloqueio imutavel)
CREATE TABLE IF NOT EXISTS accounting_period_closures (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  period_month text NOT NULL CHECK (period_month ~ '^[0-9]{4}-[0-9]{2}$'),
  is_annual_close boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'closed' CHECK (status IN ('closed')),
  notes text,
  closed_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  closed_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, period_month)
);

ALTER TABLE accounting_period_closures ENABLE ROW LEVEL SECURITY;
ALTER TABLE accounting_period_closures FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS accounting_period_closures_tenant_isolation ON accounting_period_closures;
CREATE POLICY accounting_period_closures_tenant_isolation ON accounting_period_closures
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 9. Lancamentos contabilisticos (partidas dobradas, correcções apenas por estorno)
CREATE TABLE IF NOT EXISTS journal_entries (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  entry_number integer NOT NULL,
  journal_code text NOT NULL DEFAULT 'DIARIO_GERAL',
  entry_date date NOT NULL,
  period_month text NOT NULL CHECK (period_month ~ '^[0-9]{4}-[0-9]{2}$'),
  description text NOT NULL,
  reference text,
  source_entity text,
  source_id uuid,
  status text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'reversed')),
  reversal_of_entry_id uuid REFERENCES journal_entries(id) ON DELETE RESTRICT,
  total_debit numeric(16,2) NOT NULL CHECK (total_debit > 0),
  total_credit numeric(16,2) NOT NULL CHECK (total_credit = total_debit),
  created_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, entry_number)
);

CREATE OR REPLACE FUNCTION protect_closed_journal_entries()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Lancamentos contabilisticos nao podem ser apagados; utilize estorno.';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF EXISTS (
      SELECT 1 FROM accounting_period_closures
      WHERE company_id = NEW.company_id AND period_month = NEW.period_month
    ) THEN
      RAISE EXCEPTION 'O periodo contabilistico % encontra-se fechado e bloqueado.', NEW.period_month;
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF OLD.status = 'reversed' OR (NEW.status <> 'reversed')
       OR NEW.total_debit <> OLD.total_debit
       OR NEW.total_credit <> OLD.total_credit
       OR NEW.entry_date <> OLD.entry_date THEN
      RAISE EXCEPTION 'Lancamentos contabilisticos lancados sao imutaveis; utilize estorno.';
    END IF;
    RETURN NEW;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_closed_journal_entries ON journal_entries;
CREATE TRIGGER trg_protect_closed_journal_entries
  BEFORE INSERT OR UPDATE OR DELETE ON journal_entries
  FOR EACH ROW EXECUTE FUNCTION protect_closed_journal_entries();

ALTER TABLE journal_entries ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_entries FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS journal_entries_tenant_isolation ON journal_entries;
CREATE POLICY journal_entries_tenant_isolation ON journal_entries
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

CREATE TABLE IF NOT EXISTS journal_entry_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  entry_id uuid NOT NULL REFERENCES journal_entries(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL REFERENCES chart_of_accounts(id) ON DELETE RESTRICT,
  description text,
  debit numeric(16,2) NOT NULL DEFAULT 0 CHECK (debit >= 0),
  credit numeric(16,2) NOT NULL DEFAULT 0 CHECK (credit >= 0),
  sort_order integer NOT NULL DEFAULT 0
);

ALTER TABLE journal_entry_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE journal_entry_lines FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS journal_entry_lines_tenant_isolation ON journal_entry_lines;
CREATE POLICY journal_entry_lines_tenant_isolation ON journal_entry_lines
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 10. Activos fixos, amortizacao e abate/venda com mais-valias
CREATE TABLE IF NOT EXISTS fixed_assets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  category text NOT NULL,
  acquisition_date date NOT NULL,
  acquisition_cost numeric(16,2) NOT NULL CHECK (acquisition_cost > 0),
  residual_value numeric(16,2) NOT NULL DEFAULT 0 CHECK (residual_value >= 0),
  useful_life_months integer NOT NULL CHECK (useful_life_months > 0),
  accumulated_depreciation numeric(16,2) NOT NULL DEFAULT 0 CHECK (accumulated_depreciation >= 0),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'sold', 'disposed')),
  disposal_date date,
  sale_proceeds numeric(16,2),
  disposal_gain_loss numeric(16,2),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);

ALTER TABLE fixed_assets ENABLE ROW LEVEL SECURITY;
ALTER TABLE fixed_assets FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS fixed_assets_tenant_isolation ON fixed_assets;
CREATE POLICY fixed_assets_tenant_isolation ON fixed_assets
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());
