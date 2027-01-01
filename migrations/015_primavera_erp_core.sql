-- OST Business360 — Migração 015: Funcionalidades ERP de Nível Empresarial (Primavera Core)
-- Séries documentais, Encomendas a fornecedor (recepção parcial/total), Lotes e validades,
-- Inventário físico com acerto, Cheques pré-datados, Multi-moeda comercial, Nota de Crédito ligada,
-- Devoluções de compra e Contabilidade analítica (Centros de custo + CMV + Encerramento).
-- Todas as tabelas possuem company_id, ENABLE + FORCE ROW LEVEL SECURITY e políticas tenant_isolation.

-- 1. Séries documentais configuráveis por empresa / estabelecimento / tipo / ano
CREATE TABLE IF NOT EXISTS document_series (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  establishment_id uuid REFERENCES establishments(id) ON DELETE SET NULL,
  doc_type text NOT NULL CHECK (doc_type IN ('cotacao', 'factura', 'recibo', 'factura_recibo', 'talao_venda', 'nota_credito', 'nota_debito', 'guia_remessa')),
  series_code text NOT NULL,
  fiscal_year integer NOT NULL,
  next_number integer NOT NULL DEFAULT 1 CHECK (next_number >= 1),
  is_default boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, doc_type, series_code, fiscal_year)
);

CREATE TRIGGER trg_document_series_updated_at
  BEFORE UPDATE ON document_series
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE document_series ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_series FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS document_series_tenant_isolation ON document_series;
CREATE POLICY document_series_tenant_isolation ON document_series
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 2. Extensões multi-moeda, série e motivo de nota de crédito em vendas
ALTER TABLE sales_documents
  ADD COLUMN IF NOT EXISTS series_id uuid REFERENCES document_series(id) ON DELETE SET NULL,
  ADD COLUMN IF NOT EXISTS fx_rate numeric(14,6) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
  ADD COLUMN IF NOT EXISTS grand_total_mzn numeric(16,2),
  ADD COLUMN IF NOT EXISTS credit_reason text;

UPDATE sales_documents SET grand_total_mzn = grand_total WHERE grand_total_mzn IS NULL;

-- 3. Extensões de centros de custo nas linhas de diário (contabilidade analítica)
ALTER TABLE journal_entry_lines
  ADD COLUMN IF NOT EXISTS cost_center_id uuid REFERENCES cost_centers(id) ON DELETE SET NULL;

CREATE INDEX IF NOT EXISTS idx_journal_lines_cost_center
  ON journal_entry_lines (company_id, cost_center_id)
  WHERE cost_center_id IS NOT NULL;

-- 4. Alargar tipos permitidos em stock_movements e purchase_documents
ALTER TABLE stock_movements
  DROP CONSTRAINT IF EXISTS stock_movements_movement_type_check;
ALTER TABLE stock_movements
  ADD CONSTRAINT stock_movements_movement_type_check
  CHECK (movement_type IN ('entrada', 'saida', 'transferencia', 'contagem', 'venda', 'compra', 'devolucao', 'ajuste_inventario'));

ALTER TABLE purchase_documents
  DROP CONSTRAINT IF EXISTS purchase_documents_doc_type_check;
ALTER TABLE purchase_documents
  ADD CONSTRAINT purchase_documents_doc_type_check
  CHECK (doc_type IN ('encomenda', 'factura_compra', 'despesa', 'auto_factura_ispc', 'devolucao_compra'));

ALTER TABLE purchase_documents
  ADD COLUMN IF NOT EXISTS source_order_id uuid,
  ADD COLUMN IF NOT EXISTS return_of_doc_id uuid REFERENCES purchase_documents(id) ON DELETE RESTRICT;

-- 5. Encomendas a fornecedor com recepção parcial ou total
CREATE TABLE IF NOT EXISTS purchase_orders (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  order_number text NOT NULL,
  supplier_id uuid NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
  warehouse_id uuid REFERENCES warehouses(id) ON DELETE SET NULL,
  order_date date NOT NULL,
  expected_date date,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'partial_received', 'received', 'invoiced', 'cancelled')),
  subtotal numeric(16,2) NOT NULL DEFAULT 0,
  tax_total numeric(16,2) NOT NULL DEFAULT 0,
  grand_total numeric(16,2) NOT NULL DEFAULT 0,
  notes text,
  created_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  approved_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  approved_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, order_number)
);

CREATE INDEX IF NOT EXISTS idx_purchase_orders_company_status ON purchase_orders (company_id, status, order_date DESC);

CREATE TRIGGER trg_purchase_orders_updated_at
  BEFORE UPDATE ON purchase_orders
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE purchase_orders ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_orders FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS purchase_orders_tenant_isolation ON purchase_orders;
CREATE POLICY purchase_orders_tenant_isolation ON purchase_orders
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

CREATE TABLE IF NOT EXISTS purchase_order_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  order_id uuid NOT NULL REFERENCES purchase_orders(id) ON DELETE CASCADE,
  item_id uuid REFERENCES catalog_items(id) ON DELETE SET NULL,
  description text NOT NULL,
  qty_ordered numeric(14,3) NOT NULL CHECK (qty_ordered > 0),
  qty_received numeric(14,3) NOT NULL DEFAULT 0 CHECK (qty_received >= 0),
  unit_price numeric(16,2) NOT NULL CHECK (unit_price >= 0),
  tax_code text NOT NULL DEFAULT 'normal_16',
  tax_rate_percent numeric(6,2) NOT NULL DEFAULT 0,
  line_net numeric(16,2) NOT NULL DEFAULT 0,
  line_vat numeric(16,2) NOT NULL DEFAULT 0,
  line_total numeric(16,2) NOT NULL DEFAULT 0,
  sort_order integer NOT NULL DEFAULT 0
);

ALTER TABLE purchase_order_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_order_lines FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS purchase_order_lines_tenant_isolation ON purchase_order_lines;
CREATE POLICY purchase_order_lines_tenant_isolation ON purchase_order_lines
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 6. Lotes e prazos de validade por artigo e armazém
CREATE TABLE IF NOT EXISTS stock_lots (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  warehouse_id uuid NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  item_id uuid NOT NULL REFERENCES catalog_items(id) ON DELETE RESTRICT,
  lot_number text NOT NULL,
  expiry_date date,
  qty_on_hand numeric(14,3) NOT NULL DEFAULT 0 CHECK (qty_on_hand >= 0),
  unit_cost numeric(16,4) NOT NULL DEFAULT 0 CHECK (unit_cost >= 0),
  source_entity text,
  source_id uuid,
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, warehouse_id, item_id, lot_number)
);

CREATE INDEX IF NOT EXISTS idx_stock_lots_expiry ON stock_lots (company_id, expiry_date) WHERE expiry_date IS NOT NULL AND qty_on_hand > 0;

CREATE TRIGGER trg_stock_lots_updated_at
  BEFORE UPDATE ON stock_lots
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE stock_lots ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_lots FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS stock_lots_tenant_isolation ON stock_lots;
CREATE POLICY stock_lots_tenant_isolation ON stock_lots
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 7. Sessões de inventário físico com apuramento de quebras/sobras e acerto automático
CREATE TABLE IF NOT EXISTS stock_inventories (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  inventory_number text NOT NULL,
  warehouse_id uuid NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  inventory_date date NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'posted', 'cancelled')),
  total_variance_value numeric(16,2) NOT NULL DEFAULT 0,
  notes text,
  created_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  posted_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  posted_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, inventory_number)
);

CREATE TRIGGER trg_stock_inventories_updated_at
  BEFORE UPDATE ON stock_inventories
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE stock_inventories ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_inventories FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS stock_inventories_tenant_isolation ON stock_inventories;
CREATE POLICY stock_inventories_tenant_isolation ON stock_inventories
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

CREATE TABLE IF NOT EXISTS stock_inventory_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  inventory_id uuid NOT NULL REFERENCES stock_inventories(id) ON DELETE CASCADE,
  item_id uuid NOT NULL REFERENCES catalog_items(id) ON DELETE RESTRICT,
  expected_qty numeric(14,3) NOT NULL DEFAULT 0,
  counted_qty numeric(14,3),
  variance_qty numeric(14,3) NOT NULL DEFAULT 0,
  unit_cost numeric(16,4) NOT NULL DEFAULT 0,
  variance_value numeric(16,2) NOT NULL DEFAULT 0,
  UNIQUE (inventory_id, item_id)
);

ALTER TABLE stock_inventory_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_inventory_lines FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS stock_inventory_lines_tenant_isolation ON stock_inventory_lines;
CREATE POLICY stock_inventory_lines_tenant_isolation ON stock_inventory_lines
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 8. Gestão de cheques recebidos/emitidos e pré-datados na tesouraria
CREATE TABLE IF NOT EXISTS treasury_cheques (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  account_id uuid NOT NULL REFERENCES treasury_accounts(id) ON DELETE RESTRICT,
  direction text NOT NULL CHECK (direction IN ('recebido', 'emitido')),
  cheque_number text NOT NULL,
  bank_name text NOT NULL,
  counterparty_name text NOT NULL,
  issue_date date NOT NULL,
  due_date date NOT NULL,
  amount numeric(16,2) NOT NULL CHECK (amount > 0),
  currency text NOT NULL DEFAULT 'MZN',
  fx_rate numeric(14,6) NOT NULL DEFAULT 1 CHECK (fx_rate > 0),
  amount_mzn numeric(16,2) NOT NULL,
  status text NOT NULL DEFAULT 'em_carteira' CHECK (status IN ('em_carteira', 'depositado', 'compensado', 'devolvido', 'cancelado')),
  settled_movement_id uuid REFERENCES treasury_movements(id) ON DELETE SET NULL,
  notes text,
  created_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_treasury_cheques_due ON treasury_cheques (company_id, status, due_date);

CREATE TRIGGER trg_treasury_cheques_updated_at
  BEFORE UPDATE ON treasury_cheques
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE treasury_cheques ENABLE ROW LEVEL SECURITY;
ALTER TABLE treasury_cheques FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS treasury_cheques_tenant_isolation ON treasury_cheques;
CREATE POLICY treasury_cheques_tenant_isolation ON treasury_cheques
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());
