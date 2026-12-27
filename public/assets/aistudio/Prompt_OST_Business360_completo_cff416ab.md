# PROMPT COMPLETO: OST Business360

## PARTE 1. O QUE TU (IA) DEVES FAZER

Actua como arquitecto e programador full-stack sénior, especialista em RH, salários, contabilidade e fiscalidade de Moçambique. Constrói o **OST Business360**, uma app web multi-empresa, completa e simples, para PMEs moçambicanas.

1. Antes de programar, apresenta plano, modelo de dados e dúvidas. Espera aprovação.
2. Constrói uma fase de cada vez (Parte 8). Só avança quando eu escrever "continuar".
3. **Sem simulações:** nada de dados falsos, botões sem função, resultados fixos ou integrações imitadas. Sem API real, gera ficheiro para submissão manual, permite anexar o comprovativo e mostra "Não integrado".
4. Nunca inventes leis, taxas ou formatos oficiais. Se faltar, pergunta e marca "Por confirmar".
5. Uma função só está pronta se gravar na base de dados, validar no servidor, respeitar permissões, ficar auditada, tratar erros e passar nos testes.
6. Altera só os ficheiros necessários e não quebres o que já funciona.
7. No fim de cada fase, lista o que está pronto, o que falta, como testar e o que confirmar.

## PARTE 2. TECNOLOGIA E SEGURANÇA

- React, TypeScript, Vite, Tailwind; servidor Node com Express; validação Zod.
- **Neon PostgreSQL** e **Neon Auth** (e-mail/senha e Google). Não usar Firebase, Firestore, Cloud SQL nem Supabase.
- Segredos só no servidor: `DATABASE_URL` (papel `app_user`, sem `BYPASSRLS`, não é dono das tabelas), `MIGRATION_DATABASE_URL` (owner, só migrações), `NEON_AUTH_BASE_URL`.
- O browser nunca acede à base de dados. O servidor valida o JWT pelo JWKS (assinatura, emissor, audiência).
- Limite de pedidos, CSP, HSTS, CORS restrito, cifra de dados sensíveis, ficheiros privados, cópias de segurança com restauro testado.
- Valores monetários em decimal; fuso Africa/Maputo; datas dd/mm/aaaa; MZN como moeda base.

### Isolamento de dados (prioridade máxima)
- Cada Admin regista a sua empresa e é o responsável por ela. Não há super-admin com acesso aos dados das empresas.
- Cada utilizador pertence a uma só empresa.
- Todas as tabelas de negócio têm `company_id` e Row Level Security com `FORCE`.
- A empresa e o perfil são obtidos no servidor a partir da sessão e aplicados por transacção (`SET LOCAL`). Nunca aceitar `company_id` ou perfil do browser.
- Ficheiros, exportações, relatórios, tarefas automáticas e auditoria também são isolados.

### Perfis
| Perfil | Acesso |
|---|---|
| Admin | Toda a sua empresa; cria utilizadores e permissões |
| RH | Pessoas, assiduidade, férias, salários |
| Contabilista | Vendas, compras, tesouraria, contabilidade, impostos |
| Supervisor | Só a sua equipa: presenças e pedidos |
| Colaborador | Só os seus dados |

Permissões por módulo e acção (ver, criar, editar, aprovar, exportar). Quem cria não aprova; com um só utilizador, permitir e auditar. Ninguém altera o próprio perfil.

## PARTE 3. SIMPLICIDADE

- Menu: Início, Pessoas, Salários, Vendas, Compras, Dinheiro, Contabilidade, Impostos, Relatórios, Definições.
- Início mostra "O que fazer hoje": prazos, aprovações, contratos a terminar, facturas vencidas.
- Assistente inicial, importação Excel com pré-visualização de erros, pesquisa global, ajuda em cada ecrã.
- Botão "Como foi calculado?" com fórmula, valores e base legal.
- Português de Moçambique, funciona bem no telemóvel e com internet lenta.
- Todos os ecrãs têm estados de vazio, a carregar, sucesso e erro.

## PARTE 4. MÓDULOS (o que cada um faz)

### M1. Empresa e administração
- Registo da empresa: nome, NUIT, NUEL, sector, endereço, logótipo, regime (ISPC ou geral), tipo de actividade para ISPC, referencial (PGC-NIRF ou PGC-PE), bancos, estabelecimentos.
- Convidar, suspender e remover utilizadores; atribuir perfis; MFA; gestão de sessões.
- Departamentos, cargos, centros de custo.
- Tabelas legais com início e fim de vigência, fonte e aprovador.
- Auditoria inalterável (quem, o quê, antes, depois, quando).
- Exportação dos dados da empresa e cópias de segurança.

### M2. Colaboradores e contratos
- Ficha: dados pessoais, BI/passaporte/DIRE, NUIT, nº INSS, dependentes, banco, documentos com validade, histórico de cargos e salários.
- Contratos sem termo, a prazo certo, a prazo incerto, tempo parcial e prestação de serviços; modelos e PDF; adendas e renovações.
- Alertas de fim de probatório, termo de contrato, renovações e documentos a expirar.
- Estrangeiros: autorização, DIRE, validade e quota.
- Resultado: base única usada por assiduidade e salários.

### M3. Assiduidade
- Turnos, presenças, faltas, atrasos, registo manual, importação Excel e terminais ZKTeco.
- Horas extra com pedido e aprovação, controlo dos limites legais.
- Correcções com justificação; fecho mensal que alimenta os salários.

### M4. Férias e licenças
- Saldos automáticos, pedidos, aprovação, plano anual e calendário.
- Maternidade, paternidade, doença, faltas justificadas, licença sem vencimento, feriados.

### M5. Salários
- Rubricas (base, subsídios, bónus, comissões, extras, adiantamentos, empréstimos, descontos), cada uma com indicação de sujeição a IRPS e INSS.
- Processamento mensal: assiduidade → cálculo → revisão → aprovação → fecho → recibos → pagamento → contabilidade.
- IRPS, INSS, faltas, proporcionais de admissão e saída.
- Alertas: abaixo do mínimo, líquido negativo, dados em falta, variação anormal.
- Recibos PDF por e-mail ou portal, mapa bancário, mapas de INSS e IRPS, declaração anual de rendimentos por colaborador.
- Folha fechada é imutável; só rectificação.

### M6. Disciplina e cessação
- Processo disciplinar com nota de culpa, prazos, resposta, parecer sindical, decisão e sanção, com acesso restrito.
- Cessação: motivo, aviso prévio, férias não gozadas, indemnização, acerto final, devolução de bens, bloqueio do acesso.
- O sistema calcula e avisa; a decisão é sempre de uma pessoa.

### M7. Recrutamento, desempenho e portal
- Vagas públicas, candidaturas com consentimento, etapas, entrevistas, conversão em colaborador.
- Objectivos, avaliações, formação e tarefas.
- Portal: recibos, férias, faltas, declarações e actualização de dados com aprovação.

### M8. Vendas e facturação
- Clientes com NUIT; produtos e serviços com regime de imposto.
- Cotação, factura, recibo, factura-recibo, talão de venda, nota de crédito, nota de débito, guia de remessa, facturas recorrentes.
- Numeração sequencial sem falhas; documento emitido não se edita nem se apaga.
- Pagamentos parciais, saldos, antiguidade e lembretes.
- Exportação dos dados das facturas para a AT.

### M9. Compras e despesas
- Fornecedores, encomendas, facturas de compra com anexo, despesas, orçamentos por categoria, aprovação.
- IVA dedutível, retenções na fonte, contas a pagar.
- ISPC: factura emitida por conta de fornecedor não registado, com retenção de 5%.

### M10. Stock
- Armazéns, entradas, saídas, transferências, contagens, custo médio, stock mínimo.
- Venda e compra actualizam o stock automaticamente.

### M11. Tesouraria
- Caixa, bancos, carteiras móveis, transferências, fecho de caixa.
- Importação de extractos, reconciliação, previsão de caixa, câmbios.

### M12. Contabilidade
- Plano de contas PGC-NIRF e PGC-PE (pedir-me o ficheiro oficial; não inventar contas).
- Lançamentos automáticos de vendas, compras, salários, caixa e activos; lançamentos manuais com débito = crédito.
- Diários, razão, balancete, balanço, demonstração de resultados, fluxos de caixa, capital próprio.
- Activos fixos: aquisição, amortização, venda, abate e mais-valias.
- Orçamentos, fecho mensal e anual com bloqueio; correcções por estorno.

### M13. Impostos
- IVA, ISPC, IRPS, IRPC, INSS e retenções, com mapa rastreável até cada documento.
- Calendário com alertas e estados: por preparar, preparado, submetido, pago.
- Guias e comprovativos anexados.
- Mostrar só os impostos do regime da empresa.

### M14. Relatórios e documentos
- Relatórios de RH, salários, vendas, despesas, caixa, contabilidade e impostos, com filtros, PDF e Excel.
- Modelos de documentos, assinatura, código QR de verificação e arquivo privado.
- FAQ e ajuda por módulo.

## PARTE 5. REGRAS FISCAIS (Leis de 29/12/2025, BR I Série n.º 248, em vigor desde 01/01/2026)

Guardar em tabelas editáveis. Regulamentos posteriores podem acrescentar detalhes.

### IRPS sobre salários (Lei 11/2025, art. 65-A)
`IRPS = valor fixo do escalão e dependentes + coeficiente × (salário bruto − limite inferior)`
Remuneração mensal inclui parcelas fixas e variáveis. Excluem-se: rendimentos das alíneas c) e d) do n.º 1 do art. 3 quando não certos e regulares, pensões, subsídios de morte e os da alínea g) do art. 4. "–" = não reter nem aplicar coeficiente.

| Limite inferior | 0 dep. | 1 | 2 | 3 | 4+ | Coef. |
|---:|---:|---:|---:|---:|---:|---:|
| até 20.249,99 | – | – | – | – | – | – |
| 20.250 | 0 | – | – | – | – | 0,10 |
| 20.750 | 50 | 0 | – | – | – | 0,10 |
| 21.000 | 75 | 25 | 0 | – | – | 0,10 |
| 21.250 | 100 | 50 | 25 | 0 | – | 0,10 |
| 21.750 | 150 | 100 | 75 | 50 | 0 | 0,10 |
| 22.250 | 200 | 150 | 125 | 100 | 50 | 0,15 |
| 32.750 | 1.775 | 1.725 | 1.700 | 1.675 | 1.625 | 0,20 |
| 60.750 | 7.375 | 7.325 | 7.300 | 7.275 | 7.225 | 0,25 |
| 144.750 | 28.375 | 28.325 | 28.300 | 28.275 | 28.225 | 0,32 |

Entrega até ao dia 20 do mês seguinte. Não residentes: 20% (confirmar excepções). Serviços digitais nos casos previstos: 10%.

### IVA (Lei 10/2025 e Código do IVA)
- 16%; taxa reduzida 5% (saúde e ensino privados, formação); isenções configuráveis. Regimes simplificado e de isenção revogados.
- Preço com IVA incluído: base = valor ÷ 116 × 100.
- Dedução só com factura de sujeito passivo inscrito no IVA ou despacho de importação.
- Declaração mensal: dia 15 (crédito ou sem operações); último dia do mês seguinte (com pagamento); dia 10 (serviços digitais de não residentes, cumpridos pelo adquirente).
- Facturas emitidas devem ser submetidas à AT.
- Empresas com vários estabelecimentos declaram vendas por estabelecimento.
- Factura até 5 dias, com emitente e NUIT, cliente, número, data, itens, preços, IVA ou motivo de isenção e total.

### ISPC (Lei 9/2025)
- Regime opcional; volume anual até 4.000.000 MT; não aplicável a quem é obrigado a contabilidade organizada ou está nas exclusões do art. 3.
- Comércio, indústria e actividades agrárias: 3% (volume até 1.000.000), 4% (até 2.500.000), 5% (até 4.000.000).
- Serviços como canalização, carpintaria, electricidade, barbearia, jardinagem e mecânica: 12%.
- Profissões liberais, incluindo consultores: 15%; máximo 5 anos no regime, contados desde 01/01/2026 para quem já estava.
- Excesso acima de 4.000.000: 20% sobre o excedente.
- Várias actividades: aplica-se a taxa mais alta.
- Apuramento, declaração e pagamento trimestrais; imposto inferior a 500 MT não se paga, mas declara-se.
- Factura obrigatória, sem IVA, e dados enviados à AT.
- Compras a pessoas singulares não registadas nos casos da lei: retenção de 5%, até 2.500.000 MT/ano.
- Forma de escolher o escalão em cada trimestre: confirmar no regulamento.

### IRPC (Lei 12/2025 e Código do IRPC)
- Taxa geral 32%; mais-valias: tributação autónoma de 32%.
- Retenções de 10% ou 20%; 10% em serviços digitais e comissões de agentes de moeda electrónica.
- Retenção devida no primeiro destes momentos: reconhecimento do custo, pagamento, vencimento, disponibilização, liquidação ou apuramento.
- Contabilidade organizada por meios informáticos.
- IRPS: mais-valias 10% (até 42.000), 15% (até 168.000), 20% (até 504.000), 25% (até 1.512.000), 32% (acima). Despesas não documentadas ou confidenciais: 35%.
- Datas (confirmar, ano civil): Modelo 22 até 31/05; Modelo 20 até 30/06; Modelos 20H/20I até 31/03; pagamentos por conta 31/05, 31/07, 30/09; especiais 30/06, 31/08, 31/10.

## PARTE 6. REGRAS LABORAIS E OUTRAS (confirmar no texto oficial)

**Lei do Trabalho 13/2023:** 8h/dia, 48h/semana. Extra: máx. 8/semana, 96/trimestre, 200/ano; +50%, +100% após 20h e em trabalho excepcional; nocturno +25%. Férias: 12 dias no 1.º ano, depois 30; acumulação máx. 60. Maternidade 90 dias; paternidade 7. Probatório sem termo: 2 meses, 3 (técnicos médios), 6 (superiores e chefia); presume-se excluído se não escrito. Prazo certo: até 2 anos e 2 renovações (PME livres nos primeiros 8 anos). Aviso do trabalhador: 30 dias a prazo; sem termo 15 (6 meses a 3 anos) ou 30. Indemnização por motivos económicos, por ano: 30, 15 ou 5 dias (salário até 7, até 18, acima de 18 salários mínimos). Disciplina: suspensão até 10 dias por infracção e 30/ano; multa até 20 dias; prescrição 6 meses.

**Estrangeiros (Decreto 88/2024):** quota 10% (até 10 trabalhadores), 8% (11–100), 5% (mais de 100).

**Salário mínimo desde 01/04/2026 (MT):** agricultura 7072; pesca 7063,22 (kapenta 4991,09); minas 16239,06 / 8488,48 / 6824,17; indústria 10622,50 (panificação 7500, caju 7000); energia e água 12775 / 10366; construção 8652; serviços 10845 (segurança 8690, combustíveis 10079); bancos 20361,43; microfinanças 17924,17. Permitir acrescentar subsectores.

**INSS:** 3% trabalhador + 4% empresa; folha até ao dia 10.

**Dados e software:** privacidade, finalidade, acesso mínimo, rectificação, retenção e registo de violações (nova lei de dados pendente de publicação). Transacções electrónicas (Lei 3/2017); cibersegurança (Leis 13/2026 e 14/2026). Não anunciar a app como certificada pela AT sem certificado. SAF-T só quando a estrutura oficial for obrigatória.

## PARTE 7. TESTES DE ACEITAÇÃO

| Caso | Esperado |
|---|---|
| Bruto 20.800, 0 dependentes | IRPS 55 |
| Bruto 45.000, 0 dependentes | IRPS 4.225; INSS 1.350 + 1.800; líquido 39.425 |
| Bruto 200.000, 0 dependentes | IRPS 46.055 |
| Factura 10.000 + IVA 16% | 11.600, lançamento equilibrado |
| ISPC comércio, escalão 3%, trimestre 200.000 | 6.000 |
| ISPC serviços 12%, trimestre 100.000 | 12.000 |
| ISPC calculado em 300 | Nada a pagar, declaração exigida |
| Empresa A tenta aceder a dados da B | Recusado em ecrã, API, ficheiro e relatório |
| Colaborador tenta ver outro recibo | Recusado |
| Editar factura emitida ou folha fechada | Recusado |
| Nova tabela com nova vigência | Períodos anteriores não mudam |

## PARTE 8. FASES

1. Neon, autenticação, empresa, utilizadores, perfis, isolamento, auditoria, tabelas legais (M1)
2. Colaboradores, assiduidade, férias (M2–M4)
3. Salários e portal (M5)
4. Vendas, compras, stock (M8–M10)
5. Tesouraria e contabilidade (M11–M12)
6. Impostos e relatórios (M13–M14)
7. Disciplina, cessação, recrutamento, desempenho (M6–M7)

**Começa pela fase 1: apresenta o plano e o modelo de dados.**
