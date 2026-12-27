-- OST Business360 — Fase 6 (M13–M14): Impostos, Rastreabilidade Fiscal, Relatórios e Arquivo de Documentos
-- Todas as tabelas de negocio possuem company_id e FORCE ROW LEVEL SECURITY.
-- ATENCAO: Sem submissao automatica simulada para AT/INSS nem certificacao digital ficticia.

-- 1. Obrigacoes fiscais por periodo (M13)
CREATE TABLE IF NOT EXISTS tax_obligations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  tax_type text NOT NULL CHECK (tax_type IN ('IVA', 'ISPC', 'IRPS', 'INSS', 'RETENCOES', 'IRPC')),
  frequency text NOT NULL CHECK (frequency IN ('monthly', 'quarterly', 'annual')),
  period_key text NOT NULL CHECK (period_key ~ '^(?:[0-9]{4}-[0-9]{2}|[0-9]{4}-Q[1-4]|[0-9]{4})$'),
  status text NOT NULL DEFAULT 'por_preparar' CHECK (status IN ('por_preparar', 'preparado', 'submetido', 'pago')),
  tax_base_amount numeric(16,2) NOT NULL DEFAULT 0,
  computed_amount numeric(16,2) NOT NULL DEFAULT 0,
  credit_amount numeric(16,2) NOT NULL DEFAULT 0,
  payable_amount numeric(16,2) NOT NULL DEFAULT 0,
  due_date date,
  verification_status text NOT NULL DEFAULT 'confirmado' CHECK (verification_status IN ('confirmado', 'por_confirmar')),
  external_reference text,
  submitted_date date,
  paid_date date,
  guide_file_id uuid REFERENCES company_files(id) ON DELETE SET NULL,
  receipt_file_id uuid REFERENCES company_files(id) ON DELETE SET NULL,
  notes text,
  source_summary_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  explanation_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  prepared_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  submitted_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  paid_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, tax_type, period_key)
);

CREATE INDEX IF NOT EXISTS idx_tax_obligations_company_period
  ON tax_obligations (company_id, period_key DESC, tax_type);

CREATE TRIGGER trg_tax_obligations_updated_at
  BEFORE UPDATE ON tax_obligations
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE OR REPLACE FUNCTION protect_submitted_tax_obligations()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.status IN ('submetido', 'pago') THEN
    RAISE EXCEPTION 'Obrigacao fiscal submetida ou paga nao pode ser apagada.';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'pago' THEN
    IF NEW.tax_base_amount IS DISTINCT FROM OLD.tax_base_amount
       OR NEW.computed_amount IS DISTINCT FROM OLD.computed_amount
       OR NEW.payable_amount IS DISTINCT FROM OLD.payable_amount
       OR NEW.status <> 'pago' THEN
      RAISE EXCEPTION 'Obrigacao fiscal ja paga nao pode ter os valores alterados nem recuar de estado.';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_paid_tax_obligations ON tax_obligations;
CREATE TRIGGER trg_protect_paid_tax_obligations
  BEFORE UPDATE OR DELETE ON tax_obligations
  FOR EACH ROW EXECUTE FUNCTION protect_submitted_tax_obligations();

ALTER TABLE tax_obligations ENABLE ROW LEVEL SECURITY;
ALTER TABLE tax_obligations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tax_obligations_tenant_isolation ON tax_obligations;
CREATE POLICY tax_obligations_tenant_isolation ON tax_obligations
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 2. Itens rastreaveis que justificam cada obrigacao fiscal ate ao documento de origem
CREATE TABLE IF NOT EXISTS tax_obligation_items (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  obligation_id uuid NOT NULL REFERENCES tax_obligations(id) ON DELETE CASCADE,
  source_type text NOT NULL CHECK (source_type IN ('sales_document', 'purchase_document', 'payroll_run', 'fixed_asset_disposal', 'journal_account')),
  source_id uuid,
  source_ref text NOT NULL,
  source_date date,
  description text NOT NULL,
  base_amount numeric(16,2) NOT NULL DEFAULT 0,
  tax_amount numeric(16,2) NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS idx_tax_obligation_items_obl
  ON tax_obligation_items (company_id, obligation_id);

ALTER TABLE tax_obligation_items ENABLE ROW LEVEL SECURITY;
ALTER TABLE tax_obligation_items FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS tax_obligation_items_tenant_isolation ON tax_obligation_items;
CREATE POLICY tax_obligation_items_tenant_isolation ON tax_obligation_items
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 3. Modelos de documentos da empresa (M14)
CREATE TABLE IF NOT EXISTS document_templates (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  code text NOT NULL,
  name text NOT NULL,
  category text NOT NULL CHECK (category IN ('declaracao_rh', 'carta_comercial', 'relatorio_interno', 'nota_entrega', 'outro')),
  body_template text NOT NULL,
  footer_text text,
  is_active boolean NOT NULL DEFAULT true,
  created_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, code)
);

CREATE TRIGGER trg_document_templates_updated_at
  BEFORE UPDATE ON document_templates
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE document_templates ENABLE ROW LEVEL SECURITY;
ALTER TABLE document_templates FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS document_templates_tenant_isolation ON document_templates;
CREATE POLICY document_templates_tenant_isolation ON document_templates
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 4. Arquivo privado de documentos emitidos com hash SHA-256 e codigo QR de verificacao (M14)
CREATE TABLE IF NOT EXISTS issued_report_documents (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  template_id uuid REFERENCES document_templates(id) ON DELETE SET NULL,
  doc_code text NOT NULL,
  title text NOT NULL,
  category text NOT NULL CHECK (category IN ('declaracao_rh', 'carta_comercial', 'relatorio_interno', 'nota_entrega', 'outro')),
  recipient_name text,
  body_text text NOT NULL,
  verification_code text NOT NULL,
  sha256_hash text NOT NULL,
  status text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'signed', 'archived')),
  signed_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  signed_by_name text,
  signed_at timestamptz,
  signature_hash text,
  created_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, verification_code),
  UNIQUE (company_id, doc_code)
);

CREATE TRIGGER trg_issued_report_documents_updated_at
  BEFORE UPDATE ON issued_report_documents
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE OR REPLACE FUNCTION protect_signed_report_documents()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.status IN ('signed', 'archived') THEN
    RAISE EXCEPTION 'Documento assinado ou arquivado nao pode ser apagado.';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status IN ('signed', 'archived') THEN
    IF NEW.body_text IS DISTINCT FROM OLD.body_text
       OR NEW.title IS DISTINCT FROM OLD.title
       OR NEW.sha256_hash IS DISTINCT FROM OLD.sha256_hash
       OR NEW.verification_code IS DISTINCT FROM OLD.verification_code THEN
      RAISE EXCEPTION 'Documento assinado ou arquivado e imutavel.';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN
    RETURN OLD;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_signed_report_documents ON issued_report_documents;
CREATE TRIGGER trg_protect_signed_report_documents
  BEFORE UPDATE OR DELETE ON issued_report_documents
  FOR EACH ROW EXECUTE FUNCTION protect_signed_report_documents();

ALTER TABLE issued_report_documents ENABLE ROW LEVEL SECURITY;
ALTER TABLE issued_report_documents FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS issued_report_documents_tenant_isolation ON issued_report_documents;
CREATE POLICY issued_report_documents_tenant_isolation ON issued_report_documents
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());
