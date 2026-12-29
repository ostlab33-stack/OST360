-- OST Business360 — Fase 8: POS (Ponto de Venda) e Funcionalidades Comerciais tipo Primavera
-- Todas as novas tabelas possuem company_id e FORCE ROW LEVEL SECURITY.

-- 1. Codigo de barras e categoria no catalogo de artigos
ALTER TABLE catalog_items
  ADD COLUMN IF NOT EXISTS barcode text,
  ADD COLUMN IF NOT EXISTS category text;

CREATE UNIQUE INDEX IF NOT EXISTS idx_catalog_items_company_barcode
  ON catalog_items (company_id, barcode)
  WHERE barcode IS NOT NULL AND barcode <> '';

CREATE INDEX IF NOT EXISTS idx_catalog_items_company_category
  ON catalog_items (company_id, category)
  WHERE category IS NOT NULL AND category <> '';

-- 2. Pontos de venda / caixas (POS Registers)
CREATE TABLE IF NOT EXISTS pos_registers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  establishment_id uuid REFERENCES establishments(id) ON DELETE SET NULL,
  warehouse_id uuid REFERENCES warehouses(id) ON DELETE SET NULL,
  treasury_account_id uuid REFERENCES treasury_accounts(id) ON DELETE SET NULL,
  default_doc_type text NOT NULL DEFAULT 'factura_recibo'
    CHECK (default_doc_type IN ('factura_recibo', 'talao_venda')),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);

DROP TRIGGER IF EXISTS trg_pos_registers_updated_at ON pos_registers;
CREATE TRIGGER trg_pos_registers_updated_at
  BEFORE UPDATE ON pos_registers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE pos_registers ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_registers FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS pos_registers_tenant_isolation ON pos_registers;
CREATE POLICY pos_registers_tenant_isolation ON pos_registers
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 3. Turnos / Sessoes de Caixa POS (Abertura, Fecho X/Z e Quebras)
CREATE TABLE IF NOT EXISTS pos_shifts (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  register_id uuid NOT NULL REFERENCES pos_registers(id) ON DELETE RESTRICT,
  opened_by_membership_id uuid NOT NULL REFERENCES company_memberships(id) ON DELETE RESTRICT,
  closed_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  opening_float numeric(16,2) NOT NULL DEFAULT 0 CHECK (opening_float >= 0),
  expected_cash numeric(16,2) NOT NULL DEFAULT 0,
  counted_cash numeric(16,2),
  cash_variance numeric(16,2),
  total_sales numeric(16,2) NOT NULL DEFAULT 0,
  sales_count integer NOT NULL DEFAULT 0,
  totals_by_method_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  notes text,
  opened_at timestamptz NOT NULL DEFAULT now(),
  closed_at timestamptz,
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pos_shifts_company_status
  ON pos_shifts (company_id, status, opened_at DESC);

CREATE UNIQUE INDEX IF NOT EXISTS idx_pos_shifts_one_open_per_register
  ON pos_shifts (register_id)
  WHERE status = 'open';

DROP TRIGGER IF EXISTS trg_pos_shifts_updated_at ON pos_shifts;
CREATE TRIGGER trg_pos_shifts_updated_at
  BEFORE UPDATE ON pos_shifts
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE pos_shifts ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_shifts FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS pos_shifts_tenant_isolation ON pos_shifts;
CREATE POLICY pos_shifts_tenant_isolation ON pos_shifts
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 4. Movimentos de numerario no turno (Reforcos e Sangrias)
CREATE TABLE IF NOT EXISTS pos_cash_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  shift_id uuid NOT NULL REFERENCES pos_shifts(id) ON DELETE RESTRICT,
  movement_type text NOT NULL CHECK (movement_type IN ('reforco', 'sangria')),
  amount numeric(16,2) NOT NULL CHECK (amount > 0),
  reason text NOT NULL,
  created_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_pos_cash_movements_shift
  ON pos_cash_movements (company_id, shift_id, created_at DESC);

ALTER TABLE pos_cash_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE pos_cash_movements FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS pos_cash_movements_tenant_isolation ON pos_cash_movements;
CREATE POLICY pos_cash_movements_tenant_isolation ON pos_cash_movements
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 5. Ligacao opcional de documentos de venda ao turno POS
ALTER TABLE sales_documents
  ADD COLUMN IF NOT EXISTS pos_shift_id uuid REFERENCES pos_shifts(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_sales_documents_pos_shift
  ON sales_documents (company_id, pos_shift_id)
  WHERE pos_shift_id IS NOT NULL;
