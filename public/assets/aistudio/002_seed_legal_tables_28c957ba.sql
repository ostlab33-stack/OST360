-- OST Business360 — Seed Idempotente das Tabelas Legais Nacionais (2026)
-- Fonte: Leis de 29/12/2025 (BR I Serie n.o 248, em vigor desde 01/01/2026)
-- Itens pendentes de confirmacao no texto oficial/regulamento estao marcados como 'por_confirmar'.

DO $$
DECLARE
  v_irps_id uuid;
  v_irps_cg_id uuid;
  v_vat_id uuid;
  v_ispc_id uuid;
  v_irpc_id uuid;
  v_inss_id uuid;
  v_min_wage_id uuid;
  v_labor_id uuid;
  v_quota_id uuid;
  v_cal_id uuid;
BEGIN
  -- 1. IRPS sobre salarios (Lei 11/2025, art. 65-A)
  IF NOT EXISTS (SELECT 1 FROM legal_rule_sets WHERE company_id IS NULL AND rule_code = 'irps_salary_table' AND effective_from = '2026-01-01') THEN
    INSERT INTO legal_rule_sets (company_id, rule_code, name, legal_source, verification_status, effective_from, status, approved_at, notes)
    VALUES (
      NULL, 'irps_salary_table', 'Tabela IRPS sobre Salários 2026',
      'Lei 11/2025, art. 65-A (BR I Série n.º 248, 29/12/2025)',
      'confirmado', '2026-01-01', 'active', now(),
      'Entrega até ao dia 20 do mês seguinte. Não residentes: 20% (excepções por confirmar).'
    ) RETURNING id INTO v_irps_id;

    INSERT INTO legal_irps_brackets (rule_set_id, company_id, lower_limit, fixed_dep_0, fixed_dep_1, fixed_dep_2, fixed_dep_3, fixed_dep_4_plus, coefficient, sort_order) VALUES
      (v_irps_id, NULL, 0.00,      NULL,     NULL,     NULL,     NULL,     NULL,     NULL,   1),
      (v_irps_id, NULL, 20250.00,  0.00,     NULL,     NULL,     NULL,     NULL,     0.1000, 2),
      (v_irps_id, NULL, 20750.00,  50.00,    0.00,     NULL,     NULL,     NULL,     0.1000, 3),
      (v_irps_id, NULL, 21000.00,  75.00,    25.00,    0.00,     NULL,     NULL,     0.1000, 4),
      (v_irps_id, NULL, 21250.00,  100.00,   50.00,    25.00,    0.00,     NULL,     0.1000, 5),
      (v_irps_id, NULL, 21750.00,  150.00,   100.00,   75.00,    50.00,    0.00,     0.1000, 6),
      (v_irps_id, NULL, 22250.00,  200.00,   150.00,   125.00,   100.00,   50.00,    0.1500, 7),
      (v_irps_id, NULL, 32750.00,  1775.00,  1725.00,  1700.00,  1675.00,  1625.00,  0.2000, 8),
      (v_irps_id, NULL, 60750.00,  7375.00,  7325.00,  7300.00,  7275.00,  7225.00,  0.2500, 9),
      (v_irps_id, NULL, 144750.00, 28375.00, 28325.00, 28300.00, 28275.00, 28225.00, 0.3200, 10);

    INSERT INTO legal_tax_rates (rule_set_id, company_id, rate_code, label, rate_percent, applies_to_regime, legal_ref, verification_status) VALUES
      (v_irps_id, NULL, 'irps_non_resident', 'Não residentes (taxa liberatória)', 20.0000, 'todos', 'Lei 11/2025 — excepções por confirmar', 'por_confirmar'),
      (v_irps_id, NULL, 'irps_digital_services', 'Serviços digitais (casos previstos)', 10.0000, 'todos', 'Lei 11/2025', 'por_confirmar');
  END IF;

  -- 2. IRPS mais-valias e despesas nao documentadas
  IF NOT EXISTS (SELECT 1 FROM legal_rule_sets WHERE company_id IS NULL AND rule_code = 'irps_capital_gains' AND effective_from = '2026-01-01') THEN
    INSERT INTO legal_rule_sets (company_id, rule_code, name, legal_source, verification_status, effective_from, status, approved_at)
    VALUES (NULL, 'irps_capital_gains', 'IRPS — Mais-Valias e Despesas Não Documentadas 2026', 'Lei 11/2025 e Lei 12/2025', 'por_confirmar', '2026-01-01', 'active', now())
    RETURNING id INTO v_irps_cg_id;

    INSERT INTO legal_tax_rates (rule_set_id, company_id, rate_code, label, rate_percent, threshold_min, threshold_max, applies_to_regime, legal_ref, verification_status) VALUES
      (v_irps_cg_id, NULL, 'irps_cg_1', 'Mais-valias até 42.000 MT', 10.0000, 0.00, 42000.00, 'todos', 'Lei 12/2025', 'confirmado'),
      (v_irps_cg_id, NULL, 'irps_cg_2', 'Mais-valias até 168.000 MT', 15.0000, 42000.01, 168000.00, 'todos', 'Lei 12/2025', 'confirmado'),
      (v_irps_cg_id, NULL, 'irps_cg_3', 'Mais-valias até 504.000 MT', 20.0000, 168000.01, 504000.00, 'todos', 'Lei 12/2025', 'confirmado'),
      (v_irps_cg_id, NULL, 'irps_cg_4', 'Mais-valias até 1.512.000 MT', 25.0000, 504000.01, 1512000.00, 'todos', 'Lei 12/2025', 'confirmado'),
      (v_irps_cg_id, NULL, 'irps_cg_5', 'Mais-valias acima de 1.512.000 MT', 32.0000, 1512000.01, NULL, 'todos', 'Lei 12/2025', 'confirmado'),
      (v_irps_cg_id, NULL, 'undocumented_expenses', 'Despesas não documentadas ou confidenciais', 35.0000, NULL, NULL, 'geral', 'Lei 12/2025', 'confirmado');
  END IF;

  -- 3. IVA (Lei 10/2025)
  IF NOT EXISTS (SELECT 1 FROM legal_rule_sets WHERE company_id IS NULL AND rule_code = 'vat_rates' AND effective_from = '2026-01-01') THEN
    INSERT INTO legal_rule_sets (company_id, rule_code, name, legal_source, verification_status, effective_from, status, approved_at, notes)
    VALUES (NULL, 'vat_rates', 'Taxas de IVA 2026', 'Lei 10/2025 e Código do IVA (BR I Série n.º 248, 29/12/2025)', 'confirmado', '2026-01-01', 'active', now(), 'Regimes simplificado e de isenção revogados. Facturas submetidas à AT.')
    RETURNING id INTO v_vat_id;

    INSERT INTO legal_tax_rates (rule_set_id, company_id, rate_code, label, rate_percent, applies_to_regime, is_exempt, legal_ref, verification_status) VALUES
      (v_vat_id, NULL, 'vat_normal', 'IVA Taxa Normal', 16.0000, 'geral', false, 'Lei 10/2025', 'confirmado'),
      (v_vat_id, NULL, 'vat_reduced', 'IVA Taxa Reduzida (saúde, ensino privados, formação)', 5.0000, 'geral', false, 'Lei 10/2025', 'confirmado'),
      (v_vat_id, NULL, 'vat_exempt', 'Isento de IVA (configurável por motivo legal)', 0.0000, 'geral', true, 'Código do IVA', 'por_confirmar');
  END IF;

  -- 4. ISPC (Lei 9/2025)
  IF NOT EXISTS (SELECT 1 FROM legal_rule_sets WHERE company_id IS NULL AND rule_code = 'ispc_rates' AND effective_from = '2026-01-01') THEN
    INSERT INTO legal_rule_sets (company_id, rule_code, name, legal_source, verification_status, effective_from, status, approved_at, notes)
    VALUES (NULL, 'ispc_rates', 'Taxas e Limites ISPC 2026', 'Lei 9/2025 (BR I Série n.º 248, 29/12/2025)', 'por_confirmar', '2026-01-01', 'active', now(), 'Por confirmar no regulamento: forma de escolher o escalão em cada trimestre. Imposto < 500 MT não se paga mas declara-se.')
    RETURNING id INTO v_ispc_id;

    INSERT INTO legal_tax_rates (rule_set_id, company_id, rate_code, label, rate_percent, threshold_min, threshold_max, applies_to_regime, legal_ref, verification_status, metadata) VALUES
      (v_ispc_id, NULL, 'ispc_trade_1', 'Comércio, indústria e agrária (até 1.000.000 MT/ano)', 3.0000, 0.00, 1000000.00, 'ispc', 'Lei 9/2025', 'por_confirmar', '{"activity":"comercio_industria_agraria"}'::jsonb),
      (v_ispc_id, NULL, 'ispc_trade_2', 'Comércio, indústria e agrária (até 2.500.000 MT/ano)', 4.0000, 1000000.01, 2500000.00, 'ispc', 'Lei 9/2025', 'por_confirmar', '{"activity":"comercio_industria_agraria"}'::jsonb),
      (v_ispc_id, NULL, 'ispc_trade_3', 'Comércio, indústria e agrária (até 4.000.000 MT/ano)', 5.0000, 2500000.01, 4000000.00, 'ispc', 'Lei 9/2025', 'por_confirmar', '{"activity":"comercio_industria_agraria"}'::jsonb),
      (v_ispc_id, NULL, 'ispc_services', 'Serviços específicos (canalização, carpintaria, electricidade, barbearia, jardinagem, mecânica)', 12.0000, 0.00, 4000000.00, 'ispc', 'Lei 9/2025', 'confirmado', '{"activity":"servicos_especificos"}'::jsonb),
      (v_ispc_id, NULL, 'ispc_liberal', 'Profissões liberais e consultores (máx. 5 anos)', 15.0000, 0.00, 4000000.00, 'ispc', 'Lei 9/2025', 'confirmado', '{"activity":"profissao_liberal","max_years":5}'::jsonb),
      (v_ispc_id, NULL, 'ispc_excess', 'Excesso anual acima de 4.000.000 MT', 20.0000, 4000000.01, NULL, 'ispc', 'Lei 9/2025', 'confirmado', '{}'::jsonb),
      (v_ispc_id, NULL, 'ispc_purchase_wht', 'Retenção em compras a não registados (até 2.500.000 MT/ano)', 5.0000, 0.00, 2500000.00, 'ispc', 'Lei 9/2025', 'por_confirmar', '{}'::jsonb);
  END IF;

  -- 5. IRPC (Lei 12/2025)
  IF NOT EXISTS (SELECT 1 FROM legal_rule_sets WHERE company_id IS NULL AND rule_code = 'irpc_rates' AND effective_from = '2026-01-01') THEN
    INSERT INTO legal_rule_sets (company_id, rule_code, name, legal_source, verification_status, effective_from, status, approved_at)
    VALUES (NULL, 'irpc_rates', 'IRPC e Retenções na Fonte 2026', 'Lei 12/2025 e Código do IRPC (BR I Série n.º 248, 29/12/2025)', 'por_confirmar', '2026-01-01', 'active', now())
    RETURNING id INTO v_irpc_id;

    INSERT INTO legal_tax_rates (rule_set_id, company_id, rate_code, label, rate_percent, applies_to_regime, legal_ref, verification_status) VALUES
      (v_irpc_id, NULL, 'irpc_general', 'Taxa Geral IRPC', 32.0000, 'geral', 'Lei 12/2025', 'confirmado'),
      (v_irpc_id, NULL, 'irpc_capital_gains', 'Mais-valias (tributação autónoma)', 32.0000, 'geral', 'Lei 12/2025', 'confirmado'),
      (v_irpc_id, NULL, 'wht_10', 'Retenção na fonte 10% (incl. serviços digitais e agentes e-money)', 10.0000, 'geral', 'Lei 12/2025', 'confirmado'),
      (v_irpc_id, NULL, 'wht_20', 'Retenção na fonte 20%', 20.0000, 'geral', 'Lei 12/2025', 'por_confirmar');
  END IF;

  -- 6. INSS
  IF NOT EXISTS (SELECT 1 FROM legal_rule_sets WHERE company_id IS NULL AND rule_code = 'inss_rates' AND effective_from = '2026-01-01') THEN
    INSERT INTO legal_rule_sets (company_id, rule_code, name, legal_source, verification_status, effective_from, status, approved_at, notes)
    VALUES (NULL, 'inss_rates', 'Contribuições INSS', 'Regulamento INSS (confirmar texto oficial)', 'por_confirmar', '2026-01-01', 'active', now(), 'Folha até ao dia 10 do mês seguinte.')
    RETURNING id INTO v_inss_id;

    INSERT INTO legal_tax_rates (rule_set_id, company_id, rate_code, label, rate_percent, applies_to_regime, legal_ref, verification_status) VALUES
      (v_inss_id, NULL, 'inss_employee', 'Contribuição do trabalhador', 3.0000, 'todos', 'INSS', 'confirmado'),
      (v_inss_id, NULL, 'inss_employer', 'Contribuição da entidade empregadora', 4.0000, 'todos', 'INSS', 'confirmado');
  END IF;

  -- 7. Salarios minimos desde 01/04/2026
  IF NOT EXISTS (SELECT 1 FROM legal_rule_sets WHERE company_id IS NULL AND rule_code = 'min_wage' AND effective_from = '2026-04-01') THEN
    INSERT INTO legal_rule_sets (company_id, rule_code, name, legal_source, verification_status, effective_from, status, approved_at, notes)
    VALUES (NULL, 'min_wage', 'Salários Mínimos por Sector (desde 01/04/2026)', 'Diploma de salários mínimos 2026 (Por confirmar no texto oficial)', 'por_confirmar', '2026-04-01', 'active', now(), 'Empresas podem acrescentar subsectores específicos através de nova vigência.')
    RETURNING id INTO v_min_wage_id;

    INSERT INTO legal_min_wages (rule_set_id, company_id, sector_code, sector_name, subsector_code, subsector_name, monthly_amount, is_custom) VALUES
      (v_min_wage_id, NULL, 'agricultura', 'Agricultura', 'geral', 'Agricultura geral', 7072.00, false),
      (v_min_wage_id, NULL, 'pesca', 'Pesca', 'geral', 'Pesca geral', 7063.22, false),
      (v_min_wage_id, NULL, 'pesca', 'Pesca', 'kapenta', 'Kapenta', 4991.09, false),
      (v_min_wage_id, NULL, 'minas', 'Indústria Extractiva / Minas', 'escalao_1', 'Minas — escalão 1', 16239.06, false),
      (v_min_wage_id, NULL, 'minas', 'Indústria Extractiva / Minas', 'escalao_2', 'Minas — escalão 2', 8488.48, false),
      (v_min_wage_id, NULL, 'minas', 'Indústria Extractiva / Minas', 'escalao_3', 'Minas — escalão 3', 6824.17, false),
      (v_min_wage_id, NULL, 'industria', 'Indústria Transformadora', 'geral', 'Indústria geral', 10622.50, false),
      (v_min_wage_id, NULL, 'industria', 'Indústria Transformadora', 'panificacao', 'Panificação', 7500.00, false),
      (v_min_wage_id, NULL, 'industria', 'Indústria Transformadora', 'caju', 'Caju', 7000.00, false),
      (v_min_wage_id, NULL, 'energia_agua', 'Energia e Água', 'escalao_1', 'Energia e água — escalão 1', 12775.00, false),
      (v_min_wage_id, NULL, 'energia_agua', 'Energia e Água', 'escalao_2', 'Energia e água — escalão 2', 10366.00, false),
      (v_min_wage_id, NULL, 'construcao', 'Construção', 'geral', 'Construção civil', 8652.00, false),
      (v_min_wage_id, NULL, 'servicos', 'Serviços', 'geral', 'Serviços gerais', 10845.00, false),
      (v_min_wage_id, NULL, 'servicos', 'Serviços', 'seguranca', 'Segurança privada', 8690.00, false),
      (v_min_wage_id, NULL, 'servicos', 'Serviços', 'combustiveis', 'Combustíveis', 10079.00, false),
      (v_min_wage_id, NULL, 'bancos', 'Banca e Finanças', 'bancos', 'Bancos comerciais', 20361.43, false),
      (v_min_wage_id, NULL, 'bancos', 'Banca e Finanças', 'microfinancas', 'Microfinanças', 17924.17, false);
  END IF;

  -- 8. Parametros laborais (Lei 13/2023)
  IF NOT EXISTS (SELECT 1 FROM legal_rule_sets WHERE company_id IS NULL AND rule_code = 'labor_params' AND effective_from = '2026-01-01') THEN
    INSERT INTO legal_rule_sets (company_id, rule_code, name, legal_source, verification_status, effective_from, status, approved_at)
    VALUES (NULL, 'labor_params', 'Parâmetros Laborais (Lei do Trabalho 13/2023)', 'Lei 13/2023 (Por confirmar no texto oficial)', 'por_confirmar', '2026-01-01', 'active', now())
    RETURNING id INTO v_labor_id;

    INSERT INTO legal_tax_rates (rule_set_id, company_id, rate_code, label, rate_percent, applies_to_regime, legal_ref, verification_status, metadata) VALUES
      (v_labor_id, NULL, 'overtime_normal', 'Acréscimo horas extra (normal)', 50.0000, 'todos', 'Lei 13/2023', 'por_confirmar', '{"max_week":8,"max_quarter":96,"max_year":200}'::jsonb),
      (v_labor_id, NULL, 'overtime_after_20h', 'Acréscimo horas extra após 20h / excepcional', 100.0000, 'todos', 'Lei 13/2023', 'por_confirmar', '{}'::jsonb),
      (v_labor_id, NULL, 'night_shift', 'Acréscimo trabalho nocturno', 25.0000, 'todos', 'Lei 13/2023', 'por_confirmar', '{}'::jsonb);
  END IF;

  -- 9. Quota de estrangeiros (Decreto 88/2024)
  IF NOT EXISTS (SELECT 1 FROM legal_rule_sets WHERE company_id IS NULL AND rule_code = 'foreign_quota' AND effective_from = '2026-01-01') THEN
    INSERT INTO legal_rule_sets (company_id, rule_code, name, legal_source, verification_status, effective_from, status, approved_at)
    VALUES (NULL, 'foreign_quota', 'Quota de Trabalhadores Estrangeiros', 'Decreto 88/2024 (Por confirmar no texto oficial)', 'por_confirmar', '2026-01-01', 'active', now())
    RETURNING id INTO v_quota_id;

    INSERT INTO legal_tax_rates (rule_set_id, company_id, rate_code, label, rate_percent, threshold_min, threshold_max, applies_to_regime, legal_ref, verification_status) VALUES
      (v_quota_id, NULL, 'quota_small', 'Empresas até 10 trabalhadores', 10.0000, 1, 10, 'todos', 'Decreto 88/2024', 'por_confirmar'),
      (v_quota_id, NULL, 'quota_medium', 'Empresas de 11 a 100 trabalhadores', 8.0000, 11, 100, 'todos', 'Decreto 88/2024', 'por_confirmar'),
      (v_quota_id, NULL, 'quota_large', 'Empresas com mais de 100 trabalhadores', 5.0000, 101, NULL, 'todos', 'Decreto 88/2024', 'por_confirmar');
  END IF;

  -- 10. Calendario fiscal
  IF NOT EXISTS (SELECT 1 FROM legal_rule_sets WHERE company_id IS NULL AND rule_code = 'tax_calendar' AND effective_from = '2026-01-01') THEN
    INSERT INTO legal_rule_sets (company_id, rule_code, name, legal_source, verification_status, effective_from, status, approved_at)
    VALUES (NULL, 'tax_calendar', 'Calendário de Obrigações Fiscais 2026', 'Leis 9–12/2025 e INSS (datas IRPC por confirmar)', 'por_confirmar', '2026-01-01', 'active', now())
    RETURNING id INTO v_cal_id;

    INSERT INTO legal_calendar_rules (rule_set_id, company_id, tax_type, obligation_name, applies_to_regime, frequency, due_rule, verification_status) VALUES
      (v_cal_id, NULL, 'INSS', 'Entrega da folha e pagamento INSS', 'todos', 'monthly', '{"day":10,"offset_months":1}'::jsonb, 'confirmado'),
      (v_cal_id, NULL, 'IRPS', 'Entrega da retenção IRPS sobre salários', 'todos', 'monthly', '{"day":20,"offset_months":1}'::jsonb, 'confirmado'),
      (v_cal_id, NULL, 'IVA', 'Declaração IVA (crédito ou sem operações)', 'geral', 'monthly', '{"day":15,"offset_months":1}'::jsonb, 'confirmado'),
      (v_cal_id, NULL, 'IVA', 'Declaração e pagamento IVA', 'geral', 'monthly', '{"last_day":true,"offset_months":1}'::jsonb, 'confirmado'),
      (v_cal_id, NULL, 'IVA', 'Serviços digitais de não residentes', 'geral', 'monthly', '{"day":10,"offset_months":1}'::jsonb, 'confirmado'),
      (v_cal_id, NULL, 'ISPC', 'Declaração e pagamento trimestral ISPC', 'ispc', 'quarterly', '{"description":"Trimestral (prazo exacto por confirmar no regulamento)"}'::jsonb, 'por_confirmar'),
      (v_cal_id, NULL, 'IRPC', 'Modelos 20H / 20I', 'geral', 'annual', '{"month":3,"day":31}'::jsonb, 'por_confirmar'),
      (v_cal_id, NULL, 'IRPC', 'Modelo 22', 'geral', 'annual', '{"month":5,"day":31}'::jsonb, 'por_confirmar'),
      (v_cal_id, NULL, 'IRPC', 'Modelo 20', 'geral', 'annual', '{"month":6,"day":30}'::jsonb, 'por_confirmar'),
      (v_cal_id, NULL, 'IRPC', 'Pagamentos por conta (3 prestações)', 'geral', 'annual', '{"dates":["31/05","31/07","30/09"]}'::jsonb, 'por_confirmar'),
      (v_cal_id, NULL, 'IRPC', 'Pagamentos especiais por conta (3 prestações)', 'geral', 'annual', '{"dates":["30/06","31/08","31/10"]}'::jsonb, 'por_confirmar');
  END IF;
END;
$$;
