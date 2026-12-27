# OST Business360 — Plano e Modelo de Dados (Fase 1 / M1)

O **OST Business360** é uma plataforma web multi-empresa de gestão (RH, salários, facturação, compras, stock, tesouraria, contabilidade e fiscalidade) pensada para PMEs moçambicanas, em Português de Moçambique, fuso horário `Africa/Maputo`, datas `dd/mm/aaaa` e moeda base `MZN`. Este plano detalha a **Fase 1 (Módulo M1)**: ligação ao Neon PostgreSQL, autenticação via Neon Auth, isolamento estrito por empresa com `FORCE ROW LEVEL SECURITY`, gestão da empresa, utilizadores, perfis e permissões, auditoria imutável e tabelas legais versionadas por vigência.

> [!IMPORTANT]
> Nenhuma linha de código de aplicação será escrita até à aprovação deste plano e ao esclarecimento das dúvidas abaixo. Não serão usados dados fictícios, simulações, Firebase, Firestore, Cloud SQL nem Supabase.

---

## Revisão do Utilizador e Dúvidas Críticas

Antes de avançar para a implementação da Fase 1, preciso da sua confirmação sobre os pontos seguintes:

- **1. Credenciais Neon e Configuração de Ambiente**: Já tem o projecto Neon criado com base de dados PostgreSQL e Neon Auth activos? Necessitarei que adicione nos *Secrets* do servidor:
  - `MIGRATION_DATABASE_URL` (papel *owner*, usado apenas por scripts de migração — nunca pelo servidor Express em runtime)
  - `DATABASE_URL` (papel `app_user`, sem `BYPASSRLS`, não proprietário das tabelas)
  - `NEON_AUTH_BASE_URL` (e `NEON_AUTH_JWKS_URL`, caso seja distinto de `<NEON_AUTH_BASE_URL>/.well-known/jwks.json`)
  - `ENCRYPTION_KEY` (chave simétrica de 32 bytes em base64 para cifra AES-256-GCM de dados sensíveis em repouso)
  - `ALLOWED_ORIGINS` (origens permitidas para CORS restrito)
  - *Nota sobre Google Sign-In*: No Neon Auth é necessário registar os domínios de pré-visualização e produção em *Trusted Domains*. Pretende activar o Google Sign-In já nesta fase com as credenciais de desenvolvimento da Neon ou prefere configurar credenciais OAuth próprias?
- **2. Armazenamento de Ficheiros Privados** (logótipo da empresa na Fase 1; documentos, anexos e comprovativos nas fases seguintes): Qual a infra-estrutura preferida?
  - *Opção A (Recomendada em produção)*: Armazenamento compatível com S3 (ex.: Cloudflare R2 / AWS S3 / Backblaze B2) com URLs pré-assinados de curta duração e prefixo isolado por `company_id`.
  - *Opção B (Alternativa sem serviço externo)*: Tabela privada no próprio PostgreSQL (`company_files` com `BYTEA` protegido por RLS), ideal para ficheiros pequenos (logótipos e PDFs) enquanto não há bucket externo.
- **3. Envio de E-mails (Convites de Utilizadores e MFA)**: Tem um serviço de envio real (ex.: Resend, Postmark ou SMTP próprio) para convites de utilizadores na Fase 1? Caso ainda não exista, na Fase 1 geramos o link de convite seguro (com token hash e expiração) para partilha manual e marcamos o envio automático por e-mail como **"Não integrado"**.
- **4. MFA e Sessões**: Pretende usar o MFA nativo do Neon Auth (se suportado no seu plano/instância) ou implementar verificação TOTP própria no servidor (RFC 6238 com segredo cifrado via `ENCRYPTION_KEY` e códigos de recuperação com hash)?
- **5. Domínios e Proxy de Autenticação**: Para manter `NEON_AUTH_BASE_URL` apenas no servidor (ou evitar problemas de cookies/CORS entre iframe e Neon Auth), prefere que o Express actue como proxy `/api/auth/*` para o Neon Auth (recomendado) mantendo o JWT em memória no browser, em vez de expor `VITE_NEON_AUTH_URL` directamente ao cliente?
- **6. Formato do Número de Telefone, NUIT e NUEL**: Confirmar as regras de validação oficiais aceites em Moçambique (ex.: NUIT de 9 dígitos numéricos com algoritmo de dígito de controlo — **Por confirmar** se deseja validação apenas de comprimento/formato ou dígito de controlo específico).
- **7. Regras Fiscais e Laborais "Por confirmar"**: Os valores base das Leis de 29/12/2025 (BR I Série n.º 248) e da Lei do Trabalho 13/2023 serão carregados em tabelas legais com estado `por_confirmar` onde a lei ou o regulamento posterior ainda não esteja fechado:
  - Excepções à taxa de 20% para não residentes (IRPS).
  - Forma exacta de escolha/apuração do escalão trimestral do ISPC no regulamento.
  - Datas do calendário fiscal do IRPC (Modelo 22, Modelo 20, Modelos 20H/20I, pagamentos por conta e especiais).
  - Confirmação do texto oficial dos salários mínimos desde 01/04/2026 e regras laborais (probatório, férias, horas extra, indemnização, disciplina).
  - **Plano de Contas PGC-NIRF e PGC-PE**: Só será importado na Fase 5 quando fornecer o ficheiro oficial (não será inventada nenhuma conta).
  - **Cópias de segurança com restauro testado**: Os backups automáticos da Neon (branching/PITR) complementam a exportação lógica JSON/ZIP por empresa. Confirma se o seu plano Neon inclui retenção PITR suficiente para o objectivo de RPO/RTO?

---

## 1. Visão Geral e Âmbito da Fase 1

- **O que a Fase 1 entrega (M1 — Fundação e Administração)**:
  - Autenticação real via Neon Auth (e-mail/senha e Google), validação server-side do JWT por JWKS (assinatura, emissor, audiência e expiração) e revogação/gestão de sessões.
  - Registo de nova empresa pelo Admin (assistente inicial) com: nome, NUIT, NUEL, sector/subsector de actividade, endereço, logótipo privado, regime fiscal (`ispc` ou `geral`), tipo de actividade para ISPC, referencial contabilístico (`pgc_nirf` ou `pgc_pe`), contas bancárias e estabelecimentos.
  - Estrutura organizacional base: departamentos, cargos e centros de custo.
  - Gestão de utilizadores: convidar (com link seguro e estado pendente), suspender, reactivar, remover, atribuir perfil e permissões granulares por módulo e acção (`ver`, `criar`, `editar`, `aprovar`, `exportar`).
  - Regras de segregação de funções: quem cria não aprova (excepção permitida e explicitamente auditada quando a empresa tem apenas 1 utilizador activo); ninguém pode alterar o próprio perfil ou permissões.
  - Tabelas legais e fiscais editáveis com início e fim de vigência, fonte legal, estado (`confirmado` / `por_confirmar`) e aprovador (preservando períodos anteriores intactos quando entra uma nova vigência).
  - Auditoria inalterável (`append-only`) com registo de quem, o quê, antes, depois e quando (UTC e apresentado em `Africa/Maputo`).
  - Exportação isolada dos dados da empresa (JSON estruturado) e cópia/verificação de restauro isolado por empresa.
  - Ecrã **Início** ("O que fazer hoje") já estruturado em modo real (mostra pendências reais de configuração da empresa, convites por aceitar e tabelas legais "Por confirmar"; módulos futuros surgem claramente identificados por fase, sem dados simulados nem botões mortos).
- **Público-alvo**: Proprietários/Admins, responsáveis de RH, Contabilistas, Supervisores e Colaboradores de PMEs moçambicanas.
- **Roteiro de Fases (Parte 8)** — apenas a Fase 1 será construída após aprovação:
  1. **Fase 1 (actual)**: Neon, autenticação, empresa, utilizadores, perfis, isolamento, auditoria, tabelas legais (M1)
  2. Fase 2: Colaboradores, assiduidade, férias (M2–M4)
  3. Fase 3: Salários e portal (M5)
  4. Fase 4: Vendas, compras, stock (M8–M10)
  5. Fase 5: Tesouraria e contabilidade (M11–M12)
  6. Fase 6: Impostos e relatórios (M13–M14)
  7. Fase 7: Disciplina, cessação, recrutamento, desempenho (M6–M7)

---

## 2. Experiência de Utilizador e Design Visual

- **Navegação e Menu Oficial (Português de Moçambique)**:
  - Menu lateral (`248px` em desktop, recolhível para gaveta em telemóvel): **Início**, **Pessoas**, **Salários**, **Vendas**, **Compras**, **Dinheiro**, **Contabilidade**, **Impostos**, **Relatórios**, **Definições**.
  - Na Fase 1, **Início** e **Definições** (Empresa, Estabelecimentos, Bancos, Departamentos, Cargos, Centros de Custo, Utilizadores e Permissões, Tabelas Legais, Auditoria, Exportação/Cópias, Sessões/Segurança) estão totalmente funcionais e ligados à base de dados. Os restantes módulos exibem um ecrã limpo de módulo planeado indicando a fase correspondente (sem botões falsos nem métricas simuladas).
  - Barra superior minimalista com breadcrumb contextual à esquerda (ex.: `Definições / Tabelas Legais`), pesquisa global (funcional nos registos da Fase 1) e atalho de ajuda contextual à direita.
- **Identidade Visual e Tipografia**:
  - *Direcção*: Ferramenta empresarial sóbria, clara e de alta legibilidade, adaptada a redes lentas e utilização prolongada em ecrã grande ou telemóvel.
  - *Paleta (60-30-10)*: Canvas neutro claro (`#F8FAFC`), superfícies estruturais brancas (`#FFFFFF`) com bordas finas (`#E2E8F0`) e acento principal verde-petróleo profundo (`#0F5C4D`, evocando sobriedade financeira e identidade moçambicana sem excessos). Cores semânticas usadas apenas para estado real e sempre acompanhadas de texto: verde (`#16A34A` confirmado/activo), âmbar (`#D97706` por confirmar/pendente), vermelho (`#DC2626` suspenso/erro/recusado).
  - *Tipografia*: `Plus Jakarta Sans` para títulos e navegação, `Public Sans` para texto denso e formulários, e `JetBrains Mono` / `tabular-nums` para valores monetários em `MZN`, datas `dd/mm/aaaa`, NUIT, percentagens e logs de auditoria.
  - *Disciplina de Interface*: Sem *pills* decorativas em metadados (usar separadores tipográficos `·` ou `/`), sem pontos coloridos decorativos, sem cartões aninhados, sem barras laterais grossas coloridas. Elevação plana de 1 nível com divisórias finas de `1px`.
- **Simplicidade e Estados Obrigatórios**:
  - Assistente inicial em 4 passos no primeiro acesso de um novo Admin (Dados da Empresa → Regime Fiscal e Referencial → Primeiro Estabelecimento e Conta Bancária → Convite de Equipa / Revisão de Tabelas Legais).
  - Todos os ecrãs incluem estados reais de **a carregar** (esqueletos geométricos), **vazio** (explicação clara + acção primária), **sucesso** (confirmação discreta) e **erro** (mensagem em PT-MZ orientada à acção).
  - Botão **"Como foi calculado?"** já disponível como componente reutilizável nas tabelas legais (mostrando fórmula, exemplo com base na Lei 11/2025 / Lei 9/2025 / Lei 10/2025, valores e base legal, ou indicação "Por confirmar").
  - Ajuda contextual em cada ecrã de Definições e suporte à importação Excel (`.xlsx`/`.csv`) com pré-visualização e validação linha a linha para departamentos, cargos, centros de custo e tabelas legais.
  - Responsivo para telemóvel com alvos de toque mínimos de `44px` e carregamento leve (sem bibliotecas visuais pesadas).

---

## 3. Decisões de Produto e Trade-Offs

- **Neon PostgreSQL + Neon Auth (zero alternativas proibidas)**:
  - *Escolha*: PostgreSQL na Neon com dois papéis separados (`migration_owner` para DDL e `app_user` sem `BYPASSRLS` para runtime) e autenticação gerida pela Neon Auth com verificação JWT via `jose` + JWKS.
  - *Motivo*: Cumpre rigorosamente o isolamento multi-empresa a nível de motor de base de dados, mesmo em caso de bug na aplicação.
- **Isolamento Estrito via `SET LOCAL` por Transacção**:
  - *Escolha*: Em cada pedido autenticado, o servidor abre uma transacção SQL, lê `company_id`, `membership_id` e `role` da base de dados (nunca do browser), executa `SET LOCAL app.current_company_id = ...` e `SET LOCAL app.current_user_id = ...`, e todas as queries correm dentro dessa transacção.
  - *Motivo*: Como o pool de ligações reutiliza conexões, `SET LOCAL` garante que o contexto é automaticamente limpo no `COMMIT`/`ROLLBACK`, impedindo qualquer fuga entre empresas.
- **Sem Super-Admin com Acesso a Dados de Clientes**:
  - *Escolha*: Não existe painel nem papel global capaz de ler tabelas de negócio de múltiplas empresas. Cada Admin acede apenas à sua empresa. Um utilizador pertence exactamente a uma empresa (`UNIQUE(auth_user_id)` em `company_memberships`).
- **Segurança Integrada (Resumo)**:
  - Os segredos (`DATABASE_URL`, `MIGRATION_DATABASE_URL`, `NEON_AUTH_BASE_URL`, `ENCRYPTION_KEY`) permanecem exclusivamente no servidor, todas as queries SQL são parametrizadas e nenhum identificador de empresa ou perfil vindo do cliente é aceite.
  - As rotas Express incluem Helmet (CSP e HSTS), CORS restrito à allowlist, limite de pedidos (global e mais restrito em `/api/auth`), validação de payloads com Zod e cifra AES-256-GCM para campos sensíveis (ex.: IBAN/NIB, segredos MFA, dados pessoais sensíveis).
  - Ficheiros privados e exportações passam sempre por verificação server-side de autenticação, permissão `exportar` e transacção com RLS activa antes de serem gerados ou entregues.

---

## 4. Arquitectura Técnica e Modelo de Dados (Fase 1)

### Diagrama de Arquitectura

```text
┌─────────────────────────────────────────────────────────────────────────┐
│ Browser (React + Vite + TypeScript + Tailwind)                          │
│ - Sessão JWT apenas em memória (nunca em localStorage/sessionStorage)   │
│ - Nunca acede directamente à BD nem envia company_id / perfil           │
└───────────────────────────────┬─────────────────────────────────────────┘
                                │ HTTPS (CORS restrito, CSP, HSTS)
                                ▼
┌─────────────────────────────────────────────────────────────────────────┐
│ Servidor Node.js + Express (API /api/* + Zod + Rate Limit)              │
│ 1. Proxy / verificação de autenticação contra Neon Auth (JWKS / jose)   │
│ 2. Middleware resolve company_id + role + permissions da BD             │
│ 3. Regra "quem cria não aprova" (excepção auditada p/ 1 utilizador)     │
│ 4. Cifra AES-256-GCM para campos sensíveis + auditoria antes/depois     │
│ 5. Transacção PostgreSQL com SET LOCAL app.current_company_id / user_id │
└───────────────┬───────────────────────────────────────┬─────────────────┘
                │                                       │
                ▼                                       ▼
┌───────────────────────────────┐     ┌───────────────────────────────────┐
│ Neon Auth (Better Auth)       │     │ Neon PostgreSQL (papel: app_user) │
│ - E-mail/senha + Google       │     │ - Sem BYPASSRLS, não owner        │
│ - Emissão JWT + JWKS público  │     │ - Todas as tabelas negócio têm    │
│                               │     │   company_id + FORCE RLS          │
└───────────────────────────────┘     └───────────────────────────────────┘
                                                        ▲
                                                        │ (apenas CLI migrações)
                                      ┌─────────────────┴─────────────────┐
                                      │ Papel owner (MIGRATION_DB_URL)    │
                                      │ - Aplica DDL, políticas RLS,      │
                                      │   triggers imutáveis e seeds      │
                                      └───────────────────────────────────┘
```

### Estratégia de Papéis e Row Level Security (RLS)

- `app_owner` (usado exclusivamente via `MIGRATION_DATABASE_URL`): cria tabelas, índices, triggers, políticas RLS e carrega as tabelas legais oficiais iniciais.
- `app_user` (usado exclusivamente via `DATABASE_URL` no servidor Express): `NOBYPASSRLS`, `NOSUPERUSER`, `NOCREATEDB`, sem permissão de `DDL`, `DELETE`/`TRUNCATE` revogado em `audit_logs`.
- **Padrão obrigatório em todas as tabelas de negócio**:
  ```sql
  ALTER TABLE <tabela> ENABLE ROW LEVEL SECURITY;
  ALTER TABLE <tabela> FORCE ROW LEVEL SECURITY;

  CREATE POLICY tenant_isolation ON <tabela>
    USING (company_id = current_setting('app.current_company_id', true)::uuid)
    WITH CHECK (company_id = current_setting('app.current_company_id', true)::uuid);
  ```
- **Fluxo de Bootstrap (Onboarding de Nova Empresa / Aceitação de Convite)**:
  - A criação inicial da empresa por um utilizador autenticado sem empresa, e a leitura/aceitação de um convite válido via hash de token, são executadas através de **funções PostgreSQL `SECURITY DEFINER` com `search_path` fixo**, mínimas e auditadas, nunca concedendo `BYPASSRLS` ao `app_user`.

### Modelo de Dados da Fase 1 (Entidades e Relações)

#### A. Empresa, Estrutura e Utilizadores (Isoladas por `company_id` + `FORCE RLS`)

| Tabela | Propósito | Colunas Principais | Notas de Segurança / Regras |
|---|---|---|---|
| `companies` | Registo mestre da empresa | `id (uuid PK)`, `name`, `legal_name`, `nuit (unique)`, `nuel`, `sector_code`, `subsector_code`, `address`, `province`, `city`, `phone`, `email`, `logo_file_id`, `tax_regime ('ispc'\|'geral')`, `ispc_activity_type ('comercio_industria_agraria'\|'servicos_especificos'\|'profissao_liberal')`, `ispc_start_date`, `accounting_standard ('pgc_nirf'\|'pgc_pe')`, `base_currency ('MZN')`, `timezone ('Africa/Maputo')`, `onboarding_completed_at`, `created_at`, `updated_at` | `FORCE RLS` com `id = current_setting('app.current_company_id')::uuid`. Nunca apagada fisicamente. |
| `establishments` | Estabelecimentos / sucursais (exigência IVA multi-estabelecimento) | `id`, `company_id (FK)`, `code`, `name`, `address`, `province`, `is_headquarters`, `is_active`, `created_at` | `UNIQUE(company_id, code)`. Usado futuramente por Vendas e IVA. |
| `company_bank_accounts` | Contas bancárias e carteiras móveis da empresa | `id`, `company_id (FK)`, `bank_name`, `account_type ('banco'\|'carteira_movel')`, `currency`, `account_number_enc`, `nib_enc`, `iban_enc`, `account_last4`, `is_default`, `is_active` | Números completos cifrados com AES-256-GCM no servidor; máscara `last4` para listagens. |
| `departments` | Departamentos | `id`, `company_id (FK)`, `code`, `name`, `parent_id (FK nullable)`, `is_active` | `UNIQUE(company_id, code)`. Base para RH e aprovações. |
| `job_titles` | Cargos | `id`, `company_id (FK)`, `code`, `name`, `department_id (FK nullable)`, `category_level`, `is_active` | `UNIQUE(company_id, code)`. |
| `cost_centers` | Centros de custo | `id`, `company_id (FK)`, `code`, `name`, `is_active` | `UNIQUE(company_id, code)`. |
| `company_memberships` | Vínculo único utilizador ↔ empresa | `id`, `company_id (FK)`, `auth_user_id (text UNIQUE)`, `email`, `full_name`, `role ('admin'\|'rh'\|'contabilista'\|'supervisor'\|'colaborador')`, `department_id (nullable)`, `status ('active'\|'suspended'\|'removed')`, `mfa_enabled`, `mfa_secret_enc`, `mfa_recovery_hashes`, `last_login_at`, `created_at`, `updated_at` | `UNIQUE(auth_user_id)` garante 1 utilizador = 1 empresa. Trigger impede um utilizador de alterar o próprio `role` ou desactivar o último `admin`. |
| `role_permissions` | Permissões por perfil, módulo e acção | `id`, `company_id (FK)`, `role`, `module_key`, `can_view`, `can_create`, `can_edit`, `can_approve`, `can_export` | `UNIQUE(company_id, role, module_key)`. Defaults criados no onboarding; editáveis só pelo `admin`. |
| `user_permission_overrides` | Excepções individuais de permissão | `id`, `company_id (FK)`, `membership_id (FK)`, `module_key`, `can_view`, `can_create`, `can_edit`, `can_approve`, `can_export` | Sobrepõe `role_permissions` se definido; proibido editar o próprio registo. |
| `user_invitations` | Convites pendentes | `id`, `company_id (FK)`, `email`, `role`, `department_id`, `token_hash (UNIQUE)`, `expires_at`, `accepted_at`, `revoked_at`, `created_by_membership_id` | Token enviado só uma vez; na BD fica apenas hash SHA-256. Expira em 72h. |
| `user_sessions` | Controlo e revogação de sessões | `id`, `company_id (FK)`, `membership_id (FK)`, `jti_hash (UNIQUE)`, `user_agent`, `ip_prefix`, `created_at`, `last_seen_at`, `revoked_at`, `expires_at` | Permite ao Admin ou utilizador encerrar sessões activas e ver dispositivos. |
| `company_files` | Metadados (e opcionalmente conteúdo) de ficheiros privados | `id`, `company_id (FK)`, `storage_driver ('s3'\|'pg')`, `storage_key`, `original_name`, `mime_type`, `size_bytes`, `sha256`, `category ('logo'\|'legal_doc'\|'backup_export'\|'attachment')`, `blob_data (nullable)`, `uploaded_by_membership_id`, `created_at` | Validação de MIME real, limite de tamanho, acesso apenas via rota autenticada com RLS. |

#### B. Auditoria, Fluxo de Aprovação e Exportações (`FORCE RLS`)

| Tabela | Propósito | Colunas Principais | Notas de Segurança / Regras |
|---|---|---|---|
| `audit_logs` | Auditoria inalterável (`append-only`) | `id (bigserial)`, `company_id (FK)`, `actor_membership_id`, `actor_email`, `action`, `entity_type`, `entity_id`, `before_json (jsonb)`, `after_json (jsonb)`, `reason`, `ip_prefix`, `request_id`, `created_at (timestamptz)` | Trigger bloqueia `UPDATE` e `DELETE`; `app_user` só tem `SELECT` e `INSERT`. Campos sensíveis mascarados antes de gravar. |
| `approval_policies` | Regra "quem cria não aprova" | `id`, `company_id (FK)`, `module_key`, `require_distinct_approver (boolean default true)`, `single_user_override_audited (boolean default true)` | Quando há ≥ 2 utilizadores activos elegíveis, servidor recusa auto-aprovação (`403`). Com apenas 1 utilizador, permite e regista flag `single_user_override` na auditoria. |
| `data_exports` | Registo de exportações e backups | `id`, `company_id (FK)`, `requested_by_membership_id`, `export_type ('full_json'\|'legal_tables'\|'audit_csv')`, `status ('pending'\|'ready'\|'failed')`, `file_id (FK nullable)`, `checksum_sha256`, `created_at`, `completed_at` | Garante rastreabilidade e isolamento de cópias de segurança; inclui verificação de integridade. |

#### C. Tabelas Legais e Fiscais Versionadas por Vigência

Existem duas camadas com precedência clara: **referência nacional** (somente leitura pelo `app_user`, carregada via migrações a partir das leis oficiais) e **sobreposições/aprovações da empresa** (`company_id` + `FORCE RLS`, permitindo à empresa activar novas vigências, acrescentar subsectores de salário mínimo ou editar regras com fluxo de aprovação).

| Tabela | Propósito | Colunas Principais | Regras Chave |
|---|---|---|---|
| `legal_rule_sets` | Cabeçalho de cada tabela legal | `id`, `company_id (FK nullable — NULL = nacional)`, `rule_code ('irps_salary_table'\|'irps_capital_gains'\|'vat_rates'\|'ispc_rates'\|'irpc_rates'\|'inss_rates'\|'min_wage'\|'labor_params'\|'foreign_quota'\|'tax_calendar')`, `name`, `legal_source`, `verification_status ('confirmado'\|'por_confirmar')`, `effective_from (date)`, `effective_to (date nullable)`, `status ('draft'\|'active'\|'superseded')`, `created_by_membership_id`, `approved_by_membership_id`, `approved_at`, `notes` | Registos `active` com vigência encerrada ou usados em períodos fechados nunca se editam: cria-se nova vigência com `effective_from` posterior. |
| `legal_irps_brackets` | Escalões de IRPS (Lei 11/2025, art. 65-A) | `id`, `rule_set_id (FK)`, `lower_limit (numeric(14,2))`, `fixed_dep_0..fixed_dep_4_plus (numeric(14,2) nullable)`, `coefficient (numeric(6,4) nullable)`, `sort_order` | `NULL` representa "–" (não reter nem aplicar coeficiente). Todos os valores da Parte 5 já estruturados. |
| `legal_tax_rates` | Taxas de IVA, ISPC, IRPC, INSS, retenções e quotas | `id`, `rule_set_id (FK)`, `rate_code`, `label`, `rate_percent (numeric(8,4))`, `threshold_min (numeric(16,2) nullable)`, `threshold_max (numeric(16,2) nullable)`, `applies_to_regime`, `is_exempt`, `legal_ref`, `verification_status`, `metadata (jsonb)` | Cobre IVA 16%/5%, ISPC 3%/4%/5%/12%/15%/20% + retenção 5% + mínimo 500 MT, IRPC 32%/10%/20%/35%, INSS 3%+4%, quota estrangeiros 10%/8%/5%. |
| `legal_min_wages` | Salários mínimos por sector e subsector (desde 01/04/2026) | `id`, `rule_set_id (FK)`, `sector_code`, `sector_name`, `subsector_code`, `subsector_name`, `monthly_amount (numeric(14,2))`, `is_custom (boolean)` | Permite à empresa acrescentar novos subsectores com auditoria e vigência. |
| `legal_calendar_rules` | Obrigações e prazos fiscais | `id`, `rule_set_id (FK)`, `tax_type`, `obligation_name`, `applies_to_regime`, `frequency ('monthly'\|'quarterly'\|'annual')`, `due_rule (jsonb)`, `verification_status ('confirmado'\|'por_confirmar')` | Alimenta "O que fazer hoje" apenas para o regime da empresa (`ispc` ou `geral`). |

### Mapeamento de Interacções e Fluxos da Fase 1

- **Autenticação & Onboarding**: Ecrã de login/registo (e-mail/senha ou Google) → verificação JWT via JWKS → se o utilizador ainda não tiver `company_memberships`, abre o Assistente Inicial de criação da empresa → se tiver convite válido, conclui a aceitação → redirecciona para **Início**.
- **Definições da Empresa**: Formulários validados com Zod no cliente e servidor, máscaras de `dd/mm/aaaa` e `MZN`, upload do logótipo (validação MIME + tamanho), registo de alteração em `audit_logs` com snapshot antes/depois.
- **Utilizadores & Permissões**: Convidar utilizador (gera link único copiável enquanto SMTP estiver "Não integrado"), suspender/reactivar/remover, matriz de permissões por módulo e acção com validação de que ninguém altera o próprio perfil e que o último Admin activo não pode ser removido.
- **Tabelas Legais**: Visualização por tipo e vigência, selector de data de referência, botão **"Como foi calculado?"** (inclui simulador de leitura sobre a tabela real para conferir casos como 20.800 MT → IRPS 55 MT; 45.000 MT → IRPS 4.225 MT / INSS 1.350 + 1.800 MT / líquido 39.425 MT; 200.000 MT → IRPS 46.055 MT; ISPC 200.000 × 3% = 6.000 MT; ISPC 100.000 × 12% = 12.000 MT; ISPC 300 MT → declaração exigida sem pagamento), criação de nova vigência em rascunho e aprovação com regra de segregação de funções.
- **Auditoria & Exportação**: Tabela paginada com filtros por utilizador, entidade, acção e intervalo de datas (`dd/mm/aaaa`); modal de detalhe mostrando `antes` vs `depois`; exportação JSON/CSV com checksum SHA-256 gravada em `data_exports`.

### Verificações Automatizadas e Testes de Aceitação (Fase 1)

Após a implementação da Fase 1, serão executados testes reais contra a base de dados Neon (ou relatados como bloqueados se as credenciais ainda não estiverem configuradas):
1. **Isolamento multi-empresa (RLS)**: Empresa A tenta ler, editar ou exportar registos, ficheiros e auditoria da Empresa B via API e via SQL directo como `app_user` → recusado (0 linhas / `403`).
2. **Injecção de contexto**: Pedido com `company_id` ou `role` forjados no body/query/header → ignorados; servidor usa apenas a sessão validada.
3. **Auto-alteração de perfil e segregação**: Utilizador tenta alterar o próprio perfil → `403`; numa empresa com 2+ utilizadores, criador de uma nova vigência tenta aprová-la → `403`.
4. **Imutabilidade de auditoria**: Tentativa de `UPDATE` ou `DELETE` em `audit_logs` → recusada pelo PostgreSQL.
5. **Versionamento de tabelas legais**: Criar nova vigência de IRPS com data futura → cálculos em datas anteriores permanecem idênticos.
6. **Cálculos de referência (motor puro sobre tabelas da BD)**: Todos os casos de IRPS, INSS e ISPC da Parte 7 validados contra as tabelas gravadas no PostgreSQL.
7. **Segurança HTTP e inputs**: JWT expirado/inválido → `401`; headers CSP/HSTS presentes; rate limiting activo; inputs inválidos devolvem erros estruturados Zod em PT-MZ.
