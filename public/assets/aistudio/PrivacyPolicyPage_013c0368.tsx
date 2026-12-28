import { AppLogo } from './AppLogo.tsx';

export function PrivacyPolicyPage() {
  return (
    <main lang="pt" className="min-h-screen bg-slate-50">
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-4 flex items-center justify-between gap-4">
          <AppLogo className="w-44" />
          <a href="/" className="text-sm font-semibold text-brand-700 hover:underline">
            Voltar ao início
          </a>
        </div>
      </header>

      <article className="max-w-4xl mx-auto px-4 sm:px-6 py-10 sm:py-14">
        <div className="bg-white border border-slate-200 rounded-2xl shadow-sm px-5 sm:px-10 lg:px-14 py-8 sm:py-12">
          <div className="privacy-policy-copy text-slate-800 leading-relaxed">
            <div className="text-center mb-10">
              <h1 className="text-2xl sm:text-3xl font-bold text-slate-900">
                Política de Privacidade do OST Business360
              </h1>
              <p className="mt-6">Oficina de Sistemas Tecnológicos</p>
              <p>Tete, Moçambique</p>
              <p>Versão 1.0</p>
              <p>28 de Dezembro de 2026</p>
            </div>

            <h2 className="text-xl font-bold text-slate-900 mt-8 mb-4">
              Política de Privacidade do OST Business360
            </h2>
            <p>
              A presente política explica como o OST Business360, aplicação de gestão empresarial,
              recolhe, utiliza, conserva e protege dados pessoais. A aplicação abrange recursos humanos,
              recrutamento, assiduidade, folha salarial, vendas, compras, stock, tesouraria, contabilidade e
              impostos. A política aplica-se às empresas clientes, aos utilizadores e às pessoas cujos dados
              são registados no sistema.
            </p>

            <h2 className="text-xl font-bold text-slate-900 mt-8 mb-4">
              Responsável e Enquadramento
            </h2>
            <h3 className="text-lg font-semibold text-slate-900 mt-6 mb-3">Identificação</h3>
            <p>
              O OST Business360 é da responsabilidade da Oficina de Sistemas Tecnológicos, NUIT
              134813792, com endereço no Bairro Chingodzi, cidade de Tete, Moçambique (doravante,
              "nós").
            </p>

            <h3 className="text-lg font-semibold text-slate-900 mt-6 mb-3">Enquadramento Legal</h3>
            <p>
              O tratamento de dados respeita a Constituição da República de Moçambique (2004), em
              particular o artigo 71, a Lei n.º 3/2017 (2017), a Resolução n.º 5/2019 (2019), a Lei n.º 14/2026
              (2026) e a legislação laboral, fiscal e de segurança social aplicável.
            </p>
            <p className="mt-4">
              A Assembleia da República aprovou na especialidade a proposta de Lei de Protecção de
              Dados Pessoais em Dezembro de 2026 (Instituto Nacional de Tecnologias de Informação e
              Comunicação [INTIC], 2026). À data desta política, a lei ainda não está em vigor. Seguimos
              desde já os seus princípios e reveremos o texto após a publicação oficial.
            </p>

            <h3 className="text-lg font-semibold text-slate-900 mt-6 mb-3">Papéis no Tratamento</h3>
            <p>
              A empresa cliente é a responsável pelo tratamento dos dados dos seus trabalhadores,
              candidatos, clientes e fornecedores. Nós tratamos esses dados em seu nome e segundo as suas
              instruções. Somos responsáveis pelos dados necessários à gestão das contas de acesso, ao
              suporte e à segurança do serviço.
            </p>

            <h2 className="text-xl font-bold text-slate-900 mt-8 mb-4">
              Recolha e Utilização
            </h2>
            <h3 className="text-lg font-semibold text-slate-900 mt-6 mb-3">Dados Tratados</h3>
            <p>A Tabela 1 resume as categorias de dados tratados.</p>

            <p className="font-semibold mt-6">Tabela 1</p>
            <p className="font-semibold">Categorias de Dados Pessoais</p>
            <div className="overflow-x-auto mt-3 border border-slate-200 rounded-lg">
              <table className="w-full min-w-[640px] text-sm text-left border-collapse">
                <thead className="bg-slate-50">
                  <tr>
                    <th className="px-4 py-3 font-semibold border-b border-slate-200">Categoria</th>
                    <th className="px-4 py-3 font-semibold border-b border-slate-200">Exemplos</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  <tr><td className="px-4 py-3 align-top">Contas de utilizador</td><td className="px-4 py-3 align-top">Nome, email, função, departamento, permissões e credenciais protegidas</td></tr>
                  <tr><td className="px-4 py-3 align-top">Trabalhadores</td><td className="px-4 py-3 align-top">Nome, data de nascimento, género, nacionalidade, documento de identificação, NUIT, número de INSS, morada e contactos</td></tr>
                  <tr><td className="px-4 py-3 align-top">Família e emergência</td><td className="px-4 py-3 align-top">Dependentes, parentesco, datas de nascimento e contactos de emergência</td></tr>
                  <tr><td className="px-4 py-3 align-top">Trabalho</td><td className="px-4 py-3 align-top">Contratos, assiduidade, férias, licenças (incluindo doença e maternidade), avaliações, formação, processos disciplinares e cessações</td></tr>
                  <tr><td className="px-4 py-3 align-top">Salários e pagamentos</td><td className="px-4 py-3 align-top">Salário, descontos, impostos, contas bancárias e números de carteira móvel</td></tr>
                  <tr><td className="px-4 py-3 align-top">Candidatos</td><td className="px-4 py-3 align-top">Nome, email, telefone, carta de motivação, notas de entrevista e registo do consentimento</td></tr>
                  <tr><td className="px-4 py-3 align-top">Clientes e fornecedores</td><td className="px-4 py-3 align-top">Nome, NUIT, contactos, morada, documentos comerciais e pagamentos</td></tr>
                  <tr><td className="px-4 py-3 align-top">Dados técnicos</td><td className="px-4 py-3 align-top">Parte do endereço IP, navegador, sessões e registos de auditoria</td></tr>
                </tbody>
              </table>
            </div>

            <p className="mt-6">
              Os dados são fornecidos pelo próprio titular, pela empresa cliente ou por ficheiros
              importados, incluindo ficheiros de relógios de ponto. Destes importam-se as marcações de
              presença, e não impressões digitais ou imagens faciais.
            </p>

            <h3 className="text-lg font-semibold text-slate-900 mt-6 mb-3">Finalidades e Fundamentos</h3>
            <p>Cada finalidade assenta num fundamento, indicado na Tabela 2.</p>

            <p className="font-semibold mt-6">Tabela 2</p>
            <p className="font-semibold">Finalidades e Fundamentos do Tratamento</p>
            <div className="overflow-x-auto mt-3 border border-slate-200 rounded-lg">
              <table className="w-full min-w-[640px] text-sm text-left border-collapse">
                <thead className="bg-slate-50">
                  <tr>
                    <th className="px-4 py-3 font-semibold border-b border-slate-200">Finalidade</th>
                    <th className="px-4 py-3 font-semibold border-b border-slate-200">Fundamento</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-200">
                  <tr><td className="px-4 py-3 align-top">Gerir contas e prestar o serviço</td><td className="px-4 py-3 align-top">Execução do contrato</td></tr>
                  <tr><td className="px-4 py-3 align-top">Gerir trabalhadores, assiduidade e salários</td><td className="px-4 py-3 align-top">Contrato de trabalho e obrigação legal</td></tr>
                  <tr><td className="px-4 py-3 align-top">Gerir candidaturas</td><td className="px-4 py-3 align-top">Consentimento do candidato</td></tr>
                  <tr><td className="px-4 py-3 align-top">Emitir documentos, contabilidade e impostos</td><td className="px-4 py-3 align-top">Obrigação legal</td></tr>
                  <tr><td className="px-4 py-3 align-top">Gerir vendas, compras e tesouraria</td><td className="px-4 py-3 align-top">Contrato e interesse legítimo</td></tr>
                  <tr><td className="px-4 py-3 align-top">Segurança, auditoria e prevenção de fraude</td><td className="px-4 py-3 align-top">Interesse legítimo e obrigação legal</td></tr>
                </tbody>
              </table>
            </div>

            <h3 className="text-lg font-semibold text-slate-900 mt-6 mb-3">Dados Sensíveis e de Menores</h3>
            <p>
              Licenças por doença, informação sindical em processos disciplinares e dados salariais
              exigem cuidado especial. A empresa cliente só deve registar o que for necessário e tiver
              fundamento legal. O acesso é limitado por perfil de utilizador.
            </p>
            <p className="mt-4">
              Os dados de menores de 18 anos, como os dependentes, são usados apenas para fins
              laborais, fiscais, de benefícios ou de contacto. Cabe à empresa cliente obter a autorização do
              responsável legal quando exigida.
            </p>

            <h2 className="text-xl font-bold text-slate-900 mt-8 mb-4">
              Partilha e Conservação
            </h2>
            <h3 className="text-lg font-semibold text-slate-900 mt-6 mb-3">Destinatários</h3>
            <p>Não vendemos dados pessoais. A partilha limita-se ao necessário:</p>
            <ul className="list-disc pl-6 mt-4 space-y-2">
              <li>utilizadores autorizados pela empresa cliente;</li>
              <li>autoridades fiscais, de segurança social, judiciais ou reguladoras, quando a lei o exigir;</li>
              <li>bancos e operadores de carteira móvel, através dos ficheiros de pagamento gerados pela empresa;</li>
              <li>prestadores de alojamento, base de dados, autenticação e envio de email, obrigados a confidencialidade.</li>
            </ul>

            <h3 className="text-lg font-semibold text-slate-900 mt-6 mb-3">Transferências Internacionais</h3>
            <p>
              Alguns prestadores podem tratar dados fora de Moçambique. Nesses casos, exigimos
              garantias contratuais de protecção e cumprimos as autorizações previstas na lei. A lista de
              prestadores é disponibilizada às empresas clientes a pedido.
            </p>

            <h3 className="text-lg font-semibold text-slate-900 mt-6 mb-3">Prazos de Conservação</h3>
            <p>
              Os dados são conservados durante o contrato e pelos prazos legais laborais, fiscais e
              contabilísticos aplicáveis. Após o fim do contrato, a empresa cliente dispõe de 90 dias para
              pedir a exportação. Depois, os dados são eliminados ou anonimizados, salvo obrigação legal de
              conservação.
            </p>

            <h2 className="text-xl font-bold text-slate-900 mt-8 mb-4">
              Segurança e Direitos
            </h2>
            <h3 className="text-lg font-semibold text-slate-900 mt-6 mb-3">Medidas de Segurança</h3>
            <p>
              Aplicamos ligações cifradas, cifra de documentos de identificação e dados bancários,
              separação dos dados de cada empresa, permissões por perfil, autenticação em dois passos
              disponível para os utilizadores, limitação de tentativas de acesso e registos de auditoria.
              Nenhum sistema é totalmente imune a falhas. O utilizador deve proteger as suas credenciais e
              comunicar acessos suspeitos.
            </p>

            <h3 className="text-lg font-semibold text-slate-900 mt-6 mb-3">Incidentes</h3>
            <p>
              Perante uma violação de dados, contemos e investigamos o incidente e informamos sem
              demora a empresa cliente afectada. Quando aplicável, a autoridade competente é notificada no
              prazo de 72 horas e os titulares são informados nos prazos legais.
            </p>

            <h3 className="text-lg font-semibold text-slate-900 mt-6 mb-3">Direitos dos Titulares</h3>
            <p>
              O titular pode pedir informação, acesso, correcção, actualização, eliminação, oposição,
              portabilidade e retirada do consentimento, nos limites da lei. Trabalhadores e candidatos devem
              dirigir o pedido à empresa em causa, que apoiaremos na resposta. Respondemos no prazo
              máximo de 20 dias úteis. O titular pode também reclamar junto da autoridade competente.
            </p>

            <h3 className="text-lg font-semibold text-slate-900 mt-6 mb-3">
              Cookies e Armazenamento Local
            </h3>
            <p>
              Usamos cookies necessários ao início de sessão e à segurança. O navegador guarda
              também preferências de apresentação, como o estado do menu. Não usamos cookies de
              publicidade.
            </p>

            <h2 className="text-xl font-bold text-slate-900 mt-8 mb-4">Disposições Finais</h2>
            <h3 className="text-lg font-semibold text-slate-900 mt-6 mb-3">Alterações</h3>
            <p>
              Esta política pode ser actualizada. As alterações importantes são comunicadas na
              aplicação ou por email antes de produzirem efeito.
            </p>

            <h3 className="text-lg font-semibold text-slate-900 mt-6 mb-3">Contactos</h3>
            <p>
              Encarregado de Protecção de Dados: Levi Chingoma. Email: ostlab33@gmail.com.
              Telefone: +258 87 509 5686. Endereço: Bairro Chingodzi, cidade de Tete.
            </p>

            <h2 className="text-xl font-bold text-slate-900 mt-8 mb-4">Referências</h2>
            <p>
              Constituição da República de Moçambique. (2004). Boletim da República.
            </p>
            <p className="mt-4">
              Instituto Nacional de Tecnologias de Informação e Comunicação. (2026, 18 de Dezembro).
            </p>
            <p className="pl-6">
              Parlamento aprova na especialidade proposta de Lei de Protecção de Dados
              Pessoais.{' '}
              <a
                href="https://intic.gov.mz/parlamento-aprova-na-especialidade-proposta-de-lei-de-proteccao-de-dados-pessoais/"
                target="_blank"
                rel="noreferrer"
                className="text-brand-700 hover:underline break-all"
              >
                https://intic.gov.mz/parlamento-aprova-na-especialidade-proposta-de-lei-de-proteccao-de-dados-pessoais/
              </a>
            </p>
            <p className="mt-4">
              Lei n.º 3/2017, de 9 de Janeiro: Lei de Transacções Electrónicas. (2017). Boletim da
              República.
            </p>
            <p className="mt-4">
              Lei n.º 14/2026: Lei dos Crimes Cibernéticos. (2026). Boletim da República.
            </p>
            <p className="mt-4">
              Resolução n.º 5/2019, de 20 de Junho: Ratifica a Convenção da União Africana sobre
              Cibersegurança e Protecção de Dados Pessoais. (2019). Boletim da República.
            </p>
          </div>
        </div>
      </article>

      <footer className="border-t border-slate-200 bg-white">
        <div className="max-w-5xl mx-auto px-4 sm:px-6 py-5 text-center text-xs text-slate-500">
          Oficina de Sistemas Tecnológicos · Política de Privacidade · Versão 1.0
        </div>
      </footer>
    </main>
  );
}
