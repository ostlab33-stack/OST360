-- OST Business360 — Fase 7 (M6–M7): Disciplina, Cessação, Recrutamento, Desempenho e Portal
-- Todas as tabelas de negocio possuem company_id e FORCE ROW LEVEL SECURITY.

-- 1. Processos disciplinares (M6 — acesso restrito a Admin/RH)
CREATE TABLE IF NOT EXISTS disciplinary_cases (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  case_number text NOT NULL,
  infraction_date date NOT NULL,
  summary text NOT NULL,
  charge_sheet_text text,
  response_deadline date,
  employee_response text,
  union_opinion text,
  status text NOT NULL DEFAULT 'aberto' CHECK (status IN ('aberto', 'nota_culpa', 'aguarda_resposta', 'parecer_sindical', 'decidido', 'arquivado')),
  sanction_type text NOT NULL DEFAULT 'nenhuma' CHECK (sanction_type IN ('nenhuma', 'admoestacao_verbal', 'repreensao_registada', 'suspensao', 'multa', 'despedimento')),
  suspension_days integer NOT NULL DEFAULT 0 CHECK (suspension_days >= 0),
  fine_days integer NOT NULL DEFAULT 0 CHECK (fine_days >= 0),
  decision_text text,
  warnings_json jsonb NOT NULL DEFAULT '[]'::jsonb,
  created_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  decided_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  decided_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, case_number)
);

CREATE TRIGGER trg_disciplinary_cases_updated_at
  BEFORE UPDATE ON disciplinary_cases
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE OR REPLACE FUNCTION protect_decided_disciplinary_cases()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.status = 'decidido' THEN
    RAISE EXCEPTION 'Processo disciplinar ja decidido nao pode ser apagado.';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'decidido' THEN
    IF NEW.sanction_type IS DISTINCT FROM OLD.sanction_type
       OR NEW.decision_text IS DISTINCT FROM OLD.decision_text
       OR NEW.status <> 'decidido' THEN
      RAISE EXCEPTION 'Decisao disciplinar registada e imutavel.';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_decided_disciplinary ON disciplinary_cases;
CREATE TRIGGER trg_protect_decided_disciplinary
  BEFORE UPDATE OR DELETE ON disciplinary_cases
  FOR EACH ROW EXECUTE FUNCTION protect_decided_disciplinary_cases();

ALTER TABLE disciplinary_cases ENABLE ROW LEVEL SECURITY;
ALTER TABLE disciplinary_cases FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS disciplinary_cases_tenant_isolation ON disciplinary_cases;
CREATE POLICY disciplinary_cases_tenant_isolation ON disciplinary_cases
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 2. Cessacoes de contrato (M6 — calculo assistido, decisao humana e bloqueio de acesso)
CREATE TABLE IF NOT EXISTS terminations (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE RESTRICT,
  reason text NOT NULL CHECK (reason IN ('mutuo_acordo', 'caducidade_prazo', 'denuncia_trabalhador', 'motivos_economicos', 'justa_causa_empregador', 'justa_causa_trabalhador')),
  termination_date date NOT NULL,
  notice_required_days integer NOT NULL DEFAULT 0,
  notice_given_days integer NOT NULL DEFAULT 0,
  unused_leave_days numeric(6,2) NOT NULL DEFAULT 0,
  unused_leave_amount numeric(14,2) NOT NULL DEFAULT 0,
  severance_amount numeric(14,2) NOT NULL DEFAULT 0,
  total_final_settlement numeric(14,2) NOT NULL DEFAULT 0,
  asset_return_notes text,
  access_revoked boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'rascunho' CHECK (status IN ('rascunho', 'concluida')),
  notes text,
  explanation_json jsonb NOT NULL DEFAULT '{}'::jsonb,
  created_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  confirmed_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  confirmed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_terminations_updated_at
  BEFORE UPDATE ON terminations
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

CREATE OR REPLACE FUNCTION protect_completed_terminations()
RETURNS trigger
LANGUAGE plpgsql
AS $$
BEGIN
  IF TG_OP = 'DELETE' AND OLD.status = 'concluida' THEN
    RAISE EXCEPTION 'Cessacao concluida nao pode ser apagada.';
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'concluida' THEN
    IF NEW.total_final_settlement IS DISTINCT FROM OLD.total_final_settlement
       OR NEW.termination_date IS DISTINCT FROM OLD.termination_date
       OR NEW.status <> 'concluida' THEN
      RAISE EXCEPTION 'Cessacao concluida e imutavel.';
    END IF;
  END IF;
  IF TG_OP = 'DELETE' THEN RETURN OLD; END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS trg_protect_completed_terminations ON terminations;
CREATE TRIGGER trg_protect_completed_terminations
  BEFORE UPDATE OR DELETE ON terminations
  FOR EACH ROW EXECUTE FUNCTION protect_completed_terminations();

ALTER TABLE terminations ENABLE ROW LEVEL SECURITY;
ALTER TABLE terminations FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS terminations_tenant_isolation ON terminations;
CREATE POLICY terminations_tenant_isolation ON terminations
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 3. Vagas de recrutamento (M7)
CREATE TABLE IF NOT EXISTS job_openings (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  public_slug text NOT NULL UNIQUE,
  title text NOT NULL,
  department_id uuid REFERENCES departments(id) ON DELETE SET NULL,
  location text NOT NULL DEFAULT 'Maputo',
  description text NOT NULL,
  is_public boolean NOT NULL DEFAULT true,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closes_at date,
  created_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_job_openings_updated_at
  BEFORE UPDATE ON job_openings
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE job_openings ENABLE ROW LEVEL SECURITY;
ALTER TABLE job_openings FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS job_openings_tenant_isolation ON job_openings;
CREATE POLICY job_openings_tenant_isolation ON job_openings
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 4. Candidaturas com consentimento explicito (M7)
CREATE TABLE IF NOT EXISTS job_applications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  opening_id uuid NOT NULL REFERENCES job_openings(id) ON DELETE CASCADE,
  candidate_name text NOT NULL,
  candidate_email text NOT NULL,
  candidate_phone text,
  cover_note text,
  consent_accepted boolean NOT NULL CHECK (consent_accepted = true),
  consent_at timestamptz NOT NULL DEFAULT now(),
  stage text NOT NULL DEFAULT 'nova' CHECK (stage IN ('nova', 'triagem', 'entrevista', 'oferta', 'contratada', 'recusada')),
  interview_date date,
  interview_notes text,
  converted_employee_id uuid REFERENCES employees(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_job_applications_updated_at
  BEFORE UPDATE ON job_applications
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE job_applications ENABLE ROW LEVEL SECURITY;
ALTER TABLE job_applications FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS job_applications_tenant_isolation ON job_applications;
CREATE POLICY job_applications_tenant_isolation ON job_applications
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 5. Objectivos de desempenho (M7)
CREATE TABLE IF NOT EXISTS performance_goals (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  title text NOT NULL,
  description text,
  target_date date,
  weight_percent numeric(5,2) NOT NULL DEFAULT 100 CHECK (weight_percent > 0 AND weight_percent <= 100),
  progress_percent integer NOT NULL DEFAULT 0 CHECK (progress_percent >= 0 AND progress_percent <= 100),
  status text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'completed', 'cancelled')),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now()
);

CREATE TRIGGER trg_performance_goals_updated_at
  BEFORE UPDATE ON performance_goals
  FOR EACH ROW EXECUTE FUNCTION set_updated_at();

ALTER TABLE performance_goals ENABLE ROW LEVEL SECURITY;
ALTER TABLE performance_goals FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS performance_goals_tenant_isolation ON performance_goals;
CREATE POLICY performance_goals_tenant_isolation ON performance_goals
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 6. Avaliacoes de desempenho (M7)
CREATE TABLE IF NOT EXISTS performance_reviews (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  reviewer_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  period_label text NOT NULL,
  score numeric(3,2) NOT NULL CHECK (score >= 1 AND score <= 5),
  strengths text,
  improvements text,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE performance_reviews ENABLE ROW LEVEL SECURITY;
ALTER TABLE performance_reviews FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS performance_reviews_tenant_isolation ON performance_reviews;
CREATE POLICY performance_reviews_tenant_isolation ON performance_reviews
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 7. Registo de formacao (M7)
CREATE TABLE IF NOT EXISTS training_records (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  title text NOT NULL,
  provider text,
  training_date date NOT NULL,
  hours numeric(7,2) NOT NULL CHECK (hours > 0),
  cost_mzn numeric(14,2) NOT NULL DEFAULT 0 CHECK (cost_mzn >= 0),
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE training_records ENABLE ROW LEVEL SECURITY;
ALTER TABLE training_records FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS training_records_tenant_isolation ON training_records;
CREATE POLICY training_records_tenant_isolation ON training_records
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 8. Tarefas de RH (M7)
CREATE TABLE IF NOT EXISTS hr_tasks (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  employee_id uuid REFERENCES employees(id) ON DELETE SET NULL,
  title text NOT NULL,
  due_date date,
  status text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'done')),
  created_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE hr_tasks ENABLE ROW LEVEL SECURITY;
ALTER TABLE hr_tasks FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS hr_tasks_tenant_isolation ON hr_tasks;
CREATE POLICY hr_tasks_tenant_isolation ON hr_tasks
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());

-- 9. Pedidos de actualizacao de dados no Portal do Colaborador (com aprovacao)
CREATE TABLE IF NOT EXISTS employee_data_update_requests (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  company_id uuid NOT NULL REFERENCES companies(id) ON DELETE RESTRICT,
  employee_id uuid NOT NULL REFERENCES employees(id) ON DELETE CASCADE,
  requested_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  field_name text NOT NULL CHECK (field_name IN ('phone', 'address', 'email', 'bank_name', 'dependents_count')),
  requested_value text NOT NULL,
  reason text,
  status text NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected')),
  reviewed_by_membership_id uuid REFERENCES company_memberships(id) ON DELETE SET NULL,
  reviewed_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

ALTER TABLE employee_data_update_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE employee_data_update_requests FORCE ROW LEVEL SECURITY;
DROP POLICY IF EXISTS employee_data_update_requests_tenant_isolation ON employee_data_update_requests;
CREATE POLICY employee_data_update_requests_tenant_isolation ON employee_data_update_requests
  USING (company_id = app_current_company_id())
  WITH CHECK (company_id = app_current_company_id());
