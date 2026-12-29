-- OST Business360 — Fase 4 (M8–M10): Vendas, Facturação Imutável, Compras, Despesas e Stock
-- Todas as tabelas de negocio possuem company_id e FORCE ROW LEVEL SECURITY.

-- 1. Clientes (M8)
CREATE TABLE IF NOT EXISTS customers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  nuit text CHECK (nuit IS NULL OR nuit ~ '^[0-9]{9}$'),
  email text,
  phone text,
  address text,
  province text,
  payment_terms_days integer NOT NULL DEFAULT 30 CHECK (payment_terms_days >= 0),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);

CREATE TRIGGER trg_customers_updated_at
  BEFORE UPDATE ON customers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE customers ENABLE ROW LEVEL SECURITY;
ALTER TABLE customers FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS customers_tenant_isolation ON customers;
CREATE POLICY customers_tenant_isolation ON customers
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 2. Fornecedores (M9)
CREATE TABLE IF NOT EXISTS suppliers (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  nuit text CHECK (nuit IS NULL OR nuit ~ '^[0-9]{9}$'),
  email text,
  phone text,
  address text,
  is_vat_registered boolean NOT NULL DEFAULT true,
  is_unregistered_individual boolean NOT NULL DEFAULT false,
  default_wht_rate numeric(6,2) NOT NULL DEFAULT 0 CHECK (default_wht_rate >= 0 AND default_wht_rate <= 35),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);

CREATE TRIGGER trg_suppliers_updated_at
  BEFORE UPDATE ON suppliers
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE suppliers ENABLE ROW LEVEL SECURITY;
ALTER TABLE suppliers FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS suppliers_tenant_isolation ON suppliers;
CREATE POLICY suppliers_tenant_isolation ON suppliers
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 3. Catalogo de produtos e servicos (M8–M10)
CREATE TABLE IF NOT EXISTS catalog_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  item_kind text NOT NULL DEFAULT 'produto' CHECK (item_kind IN ('produto', 'servico')),
  unit text NOT NULL DEFAULT 'un',
  unit_price numeric(16,2) NOT NULL DEFAULT 0 CHECK (unit_price >= 0),
  cost_price numeric(16,4) NOT NULL DEFAULT 0 CHECK (cost_price >= 0),
  tax_code text NOT NULL DEFAULT 'normal_16' CHECK (tax_code IN ('normal_16', 'reduzida_5', 'isento', 'ispc_nao_sujeito')),
  exemption_reason text,
  track_stock boolean NOT NULL DEFAULT true,
  min_stock numeric(14,3) NOT NULL DEFAULT 0 CHECK (min_stock >= 0),
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);

CREATE TRIGGER trg_catalog_items_updated_at
  BEFORE UPDATE ON catalog_items
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE catalog_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE catalog_items FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS catalog_items_tenant_isolation ON catalog_items;
CREATE POLICY catalog_items_tenant_isolation ON catalog_items
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 4. Armazens (M10)
CREATE TABLE IF NOT EXISTS warehouses (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  establishment_id uuid REFERENCES establishments(id) ON DELETE SET NULL,
  is_default boolean NOT NULL DEFAULT false,
  is_active boolean NOT NULL DEFAULT true,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);

ALTER TABLE warehouses ENABLE ROW LEVEL SECURITY;
ALTER TABLE warehouses FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS warehouses_tenant_isolation ON warehouses;
CREATE POLICY warehouses_tenant_isolation ON warehouses
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 5. Saldos e custo medio ponderado por armazem e artigo (M10)
CREATE TABLE IF NOT EXISTS stock_balances (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  warehouse_id uuid NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  item_id uuid NOT NULL REFERENCES catalog_items(id) ON DELETE RESTRICT,
  qty_on_hand numeric(14,3) NOT NULL DEFAULT 0,
  avg_unit_cost numeric(16,4) NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, warehouse_id, item_id)
);

CREATE TRIGGER trg_stock_balances_updated_at
  BEFORE UPDATE ON stock_balances
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE stock_balances ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_balances FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS stock_balances_tenant_isolation ON stock_balances;
CREATE POLICY stock_balances_tenant_isolation ON stock_balances
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 6. Razao de movimentos de stock (M10 — apenas insercao)
CREATE TABLE IF NOT EXISTS stock_movements (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  movement_type text NOT NULL CHECK (movement_type IN ('entrada', 'saida', 'transferencia', 'contagem', 'venda', 'compra')),
  warehouse_id uuid NOT NULL REFERENCES warehouses(id) ON DELETE RESTRICT,
  target_warehouse_id uuid REFERENCES warehouses(id) ON DELETE RESTRICT,
  item_id uuid NOT NULL REFERENCES catalog_items(id) ON DELETE RESTRICT,
  quantity numeric(14,3) NOT NULL,
  unit_cost numeric(16,4) NOT NULL DEFAULT 0,
  avg_cost_after numeric(16,4) NOT NULL DEFAULT 0,
  qty_after numeric(14,3) NOT NULL DEFAULT 0,
  reference text,
  source_entity text,
  source_id uuid,
  notes text,
  created_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_stock_movements_item ON stock_movements (company_id, item_id, created_at DESC);

ALTER TABLE stock_movements ENABLE ROW LEVEL SECURITY;
ALTER TABLE stock_movements FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS stock_movements_tenant_isolation ON stock_movements;
CREATE POLICY stock_movements_tenant_isolation ON stock_movements
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 7. Sequencia numerica sem falhas por empresa, tipo e ano (M8)
CREATE TABLE IF NOT EXISTS document_sequences (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  doc_type text NOT NULL,
  fiscal_year integer NOT NULL,
  last_number integer NOT NULL DEFAULT 0,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, doc_type, fiscal_year)
);

ALTER TABLE document_sequences ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_sequences FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS document_sequences_tenant_isolation ON document_sequences;
CREATE POLICY document_sequences_tenant_isolation ON document_sequences
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 8. Documentos de venda (M8 — imutaveis apos emissao)
CREATE TABLE IF NOT EXISTS sales_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  doc_type text NOT NULL CHECK (doc_type IN ('cotacao', 'factura', 'recibo', 'factura_recibo', 'talao_venda', 'nota_credito', 'nota_debito', 'guia_remessa')),
  doc_number text,
  fiscal_year integer NOT NULL,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  establishment_id uuid REFERENCES establishments(id) ON DELETE SET NULL,
  warehouse_id uuid REFERENCES warehouses(id) ON DELETE SET NULL,
  related_doc_id uuid REFERENCES sales_documents(id) ON DELETE RESTRICT,
  company_tax_regime text NOT NULL CHECK (company_tax_regime IN ('geral', 'ispc')),
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'issued', 'void_by_credit')),
  payment_status text NOT NULL DEFAULT 'unpaid' CHECK (payment_status IN ('unpaid', 'partial', 'paid')),
  issue_date date NOT NULL,
  due_date date,
  currency text NOT NULL DEFAULT 'MZN',
  subtotal numeric(16,2) NOT NULL DEFAULT 0,
  tax_total numeric(16,2) NOT NULL DEFAULT 0,
  grand_total numeric(16,2) NOT NULL DEFAULT 0,
  amount_paid numeric(16,2) NOT NULL DEFAULT 0,
  notes text,
  explanation_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  issued_at timestamptz,
  created_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, doc_number)
);

CREATE INDEX IF NOT EXISTS idx_sales_docs_company_date ON sales_documents (company_id, issue_date DESC);

CREATE TRIGGER trg_sales_documents_updated_at
  BEFORE UPDATE ON sales_documents
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE OR REPLACE FUNCTION protect_issued_sales_documents()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.status IN ('issued', 'void_by_credit') THEN
    RAISE EXCEPTION 'Documento de venda emitido nao pode ser apagado; emita uma nota de credito.';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status IN ('issued', 'void_by_credit') THEN
    -- Permite apenas actualizacoes de cobranca (amount_paid / payment_status) e anulacao via nota de credito
    IF NEW.doc_number IS DISTINCT FROM OLD.doc_number
       OR NEW.doc_type IS DISTINCT FROM OLD.doc_type
       OR NEW.customer_id IS DISTINCT FROM OLD.customer_id
       OR NEW.issue_date IS DISTINCT FROM OLD.issue_date
       OR NEW.subtotal IS DISTINCT FROM OLD.subtotal
       OR NEW.tax_total IS DISTINCT FROM OLD.tax_total
       OR NEW.grand_total IS DISTINCT FROM OLD.grand_total
       OR (NEW.status <> OLD.status AND NOT (OLD.status = 'issued' AND NEW.status = 'void_by_credit')) THEN
      RAISE EXCEPTION 'Documento de venda emitido e imutavel; utilize nota de credito para rectificar.';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_issued_sales_documents ON sales_documents;
CREATE TRIGGER trg_protect_issued_sales_documents
  BEFORE UPDATE OR DELETE ON sales_documents
  FOR EACH ROW EXECUTE FUNCTION protect_issued_sales_documents();

ALTER TABLE sales_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_documents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sales_documents_tenant_isolation ON sales_documents;
CREATE POLICY sales_documents_tenant_isolation ON sales_documents
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

CREATE TABLE IF NOT EXISTS sales_document_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  document_id uuid NOT NULL REFERENCES sales_documents(id) ON DELETE CASCADE,
  item_id uuid REFERENCES catalog_items(id) ON DELETE SET NULL,
  description text NOT NULL,
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  unit_price numeric(16,2) NOT NULL CHECK (unit_price >= 0),
  discount_amount numeric(16,2) NOT NULL DEFAULT 0 CHECK (discount_amount >= 0),
  tax_code text NOT NULL,
  tax_rate_percent numeric(6,2) NOT NULL DEFAULT 0,
  exemption_reason text,
  line_net numeric(16,2) NOT NULL,
  line_vat numeric(16,2) NOT NULL,
  line_total numeric(16,2) NOT NULL,
  sort_order integer NOT NULL DEFAULT 0
);

CREATE OR REPLACE FUNCTION protect_issued_sales_lines()
RETURNS trigger
LANGUAGE plpgsql
AS $$
DECLARE
  v_doc_id uuid;
  v_status text;
BEGIN
  v_doc_id := CASE WHEN TG_OP = 'DELETE' THEN OLD.document_id ELSE NEW.document_id END;
  SELECT status INTO v_status FROM sales_documents WHERE id = v_doc_id;
  IF v_status IN ('issued', 'void_by_credit') THEN
    RAISE EXCEPTION 'Linhas de documento de venda emitido sao imutaveis.';
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_issued_sales_lines ON sales_document_lines;
CREATE TRIGGER trg_protect_issued_sales_lines
  BEFORE INSERT OR UPDATE OR DELETE ON sales_document_lines
  FOR EACH ROW EXECUTE FUNCTION protect_issued_sales_lines();

ALTER TABLE sales_document_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_document_lines FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sales_document_lines_tenant_isolation ON sales_document_lines;
CREATE POLICY sales_document_lines_tenant_isolation ON sales_document_lines
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 9. Pagamentos de vendas (cobrancas parciais e antiguidade)
CREATE TABLE IF NOT EXISTS sales_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  document_id uuid NOT NULL REFERENCES sales_documents(id) ON DELETE RESTRICT,
  payment_date date NOT NULL,
  amount numeric(16,2) NOT NULL CHECK (amount > 0),
  method text NOT NULL CHECK (method IN ('numerario', 'transferencia', 'mpesa', 'emola', 'mkesh', 'cheque', 'cartao')),
  reference text,
  notes text,
  recorded_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE sales_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE sales_payments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS sales_payments_tenant_isolation ON sales_payments;
CREATE POLICY sales_payments_tenant_isolation ON sales_payments
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 10. Facturas recorrentes (M8)
CREATE TABLE IF NOT EXISTS recurring_invoices (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  customer_id uuid NOT NULL REFERENCES customers(id) ON DELETE RESTRICT,
  frequency text NOT NULL CHECK (frequency IN ('monthly', 'quarterly', 'annual')),
  next_run_date date NOT NULL,
  description text NOT NULL,
  lines_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  is_active boolean NOT NULL DEFAULT true,
  last_generated_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE recurring_invoices ENABLE ROW LEVEL SECURITY;
ALTER TABLE recurring_invoices FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS recurring_invoices_tenant_isolation ON recurring_invoices;
CREATE POLICY recurring_invoices_tenant_isolation ON recurring_invoices
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 11. Orcamentos por categoria de compras/despesas (M9)
CREATE TABLE IF NOT EXISTS purchase_budgets (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  category text NOT NULL,
  period_year integer NOT NULL,
  monthly_limit numeric(16,2) NOT NULL CHECK (monthly_limit >= 0),
  notes text,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, category, period_year)
);

ALTER TABLE purchase_budgets ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_budgets FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS purchase_budgets_tenant_isolation ON purchase_budgets;
CREATE POLICY purchase_budgets_tenant_isolation ON purchase_budgets
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 12. Documentos de compra e despesas (M9)
CREATE TABLE IF NOT EXISTS purchase_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  doc_type text NOT NULL CHECK (doc_type IN ('encomenda', 'factura_compra', 'despesa', 'auto_factura_ispc')),
  doc_number text,
  supplier_id uuid NOT NULL REFERENCES suppliers(id) ON DELETE RESTRICT,
  warehouse_id uuid REFERENCES warehouses(id) ON DELETE SET NULL,
  supplier_doc_number text,
  category text NOT NULL DEFAULT 'Operacional',
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'paid')),
  issue_date date NOT NULL,
  due_date date,
  has_import_declaration boolean NOT NULL DEFAULT false,
  subtotal numeric(16,2) NOT NULL DEFAULT 0,
  raw_vat_total numeric(16,2) NOT NULL DEFAULT 0,
  deductible_vat numeric(16,2) NOT NULL DEFAULT 0,
  non_deductible_vat numeric(16,2) NOT NULL DEFAULT 0,
  wht_rate_percent numeric(6,2) NOT NULL DEFAULT 0,
  wht_amount numeric(16,2) NOT NULL DEFAULT 0,
  wht_trigger_reason text,
  gross_total numeric(16,2) NOT NULL DEFAULT 0,
  net_payable numeric(16,2) NOT NULL DEFAULT 0,
  amount_paid numeric(16,2) NOT NULL DEFAULT 0,
  attachment_file_id uuid REFERENCES company_files(id) ON DELETE SET NULL,
  notes text,
  warnings_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  explanation_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  approved_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  approved_at timestamptz,
  paid_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_purchase_documents_updated_at
  BEFORE UPDATE ON purchase_documents
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE purchase_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_documents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS purchase_documents_tenant_isolation ON purchase_documents;
CREATE POLICY purchase_documents_tenant_isolation ON purchase_documents
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

CREATE TABLE IF NOT EXISTS purchase_document_lines (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  document_id uuid NOT NULL REFERENCES purchase_documents(id) ON DELETE CASCADE,
  item_id uuid REFERENCES catalog_items(id) ON DELETE SET NULL,
  description text NOT NULL,
  quantity numeric(14,3) NOT NULL CHECK (quantity > 0),
  unit_price numeric(16,2) NOT NULL CHECK (unit_price >= 0),
  discount_amount numeric(16,2) NOT NULL DEFAULT 0,
  tax_code text NOT NULL,
  tax_rate_percent numeric(6,2) NOT NULL DEFAULT 0,
  line_net numeric(16,2) NOT NULL,
  line_vat numeric(16,2) NOT NULL,
  line_total numeric(16,2) NOT NULL,
  sort_order integer NOT NULL DEFAULT 0
);

ALTER TABLE purchase_document_lines ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_document_lines FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS purchase_document_lines_tenant_isolation ON purchase_document_lines;
CREATE POLICY purchase_document_lines_tenant_isolation ON purchase_document_lines
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

CREATE TABLE IF NOT EXISTS purchase_payments (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  document_id uuid NOT NULL REFERENCES purchase_documents(id) ON DELETE RESTRICT,
  payment_date date NOT NULL,
  amount numeric(16,2) NOT NULL CHECK (amount > 0),
  method text NOT NULL CHECK (method IN ('numerario', 'transferencia', 'mpesa', 'emola', 'mkesh', 'cheque', 'cartao')),
  reference text,
  recorded_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE purchase_payments ENABLE ROW LEVEL SECURITY;
ALTER TABLE purchase_payments FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS purchase_payments_tenant_isolation ON purchase_payments;
CREATE POLICY purchase_payments_tenant_isolation ON purchase_payments
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());
