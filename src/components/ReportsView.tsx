import { useCallback, useEffect, useState } from 'react';
import {
  Archive,
  BarChart3,
  CheckCircle2,
  Download,
  FileText,
  HelpCircle,
  Pencil,
  Printer,
  QrCode,
  ShieldCheck,
} from 'lucide-react';
import {
  DOCUMENT_TEMPLATE_CATEGORIES,
  DOCUMENT_TEMPLATE_CATEGORY_LABELS,
  type DocumentTemplateCategory,
  type ReportCategory,
} from '../../shared/taxReportSchemas.ts';
import { formatDateMz, formatMzn } from '../../shared/mozambiqueTaxEngine.ts';
import type { SessionContext } from '../../shared/types.ts';
import { apiRequest, downloadProtectedFile, getAuthToken } from '../lib/api.ts';
import { EmptyState, LoadingRows, SectionHeader, StateBanner } from './ui.tsx';

export type ReportsTab = 'relatorios' | 'modelos' | 'arquivo' | 'faq';

interface ReportsOverview {
  allowedCategories: Array<{ key: ReportCategory; label: string }>;
  templates: Array<{
    id: string;
    code: string;
    name: string;
    category: DocumentTemplateCategory;
    body_template: string;
    footer_text: string | null;
    is_active: boolean;
  }>;
  documents: Array<{
    id: string;
    doc_code: string;
    title: string;
    category: DocumentTemplateCategory;
    recipient_name: string | null;
    body_text: string;
    verification_code: string;
    sha256_hash: string;
    status: 'draft' | 'signed' | 'archived';
    signed_by_name: string | null;
    signed_at: string | null;
    signature_hash: string | null;
    created_at: string;
  }>;
  allowedVariables: string[];
  digitalSignatureStatus: string;
}

interface ReportDataset {
  category: ReportCategory;
  startDate: string;
  endDate: string;
  title: string;
  columns: string[];
  rows: Array<Array<string | number>>;
  totals?: Record<string, number>;
  note?: string;
}

const MODULE_FAQS: Array<{ module: string; q: string; a: string }> = [
  {
    module: 'Empresa e segurança',
    q: 'Como é garantido o isolamento entre empresas?',
    a: 'Os dados de cada empresa ficam separados. Nenhuma empresa consegue aceder aos dados de outra.',
  },
  {
    module: 'Pessoas, assiduidade e férias',
    q: 'Quais são os limites legais de horas extra e férias?',
    a: 'Horas extra: máximo 8h/semana, 96h/trimestre e 200h/ano. Férias: 12 dias no 1.º ano e 30 dias nos seguintes (acumulação máxima 60 dias). Confirmar sempre no texto oficial da Lei 13/2023.',
  },
  {
    module: 'Salários',
    q: 'Como se calcula o IRPS e o INSS?',
    a: 'IRPS segundo a Lei 11/2025 (art. 65-A) e INSS 3% trabalhador + 4% empresa. Folha fechada é imutável; correcções fazem-se por folha de rectificação.',
  },
  {
    module: 'Vendas, compras e stock',
    q: 'Posso apagar uma factura emitida?',
    a: 'Não. A numeração é sequencial e os documentos emitidos são imutáveis. Para anular ou corrigir, emita uma Nota de crédito.',
  },
  {
    module: 'Tesouraria e contabilidade',
    q: 'Porque o plano de contas começa vazio?',
    a: 'Para não inventar contas PGC-NIRF nem PGC-PE. Importe o ficheiro oficial da sua empresa em Contabilidade → Plano de contas. API oficial de câmbios do Banco de Moçambique: Actualização futura (registo manual).',
  },
  {
    module: 'Impostos',
    q: 'A submissão para a AT e INSS é automática?',
    a: 'Submissão directa por API: Actualização futura (não existe API pública aberta). O sistema exporta o ficheiro mensal e-Declaração (XML/XLSX/CSV, Aviso 40/AT/DGI/2025) e mapas CSV para carregamento manual nos portais oficiais.',
  },
  {
    module: 'Assinatura e QR',
    q: 'A assinatura interna substitui assinatura digital certificada?',
    a: 'Não. A app usa uma identificação interna e código QR para verificar os documentos. Entidade certificadora qualificada (Lei 3/2017 / SCDM): Actualização futura.',
  },
];

export function ReportsView({
  session,
  activeTab,
  onTabChange,
}: {
  session: SessionContext;
  activeTab: ReportsTab;
  onTabChange: (tab: ReportsTab) => void;
}) {
  const [overview, setOverview] = useState<ReportsOverview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [success, setSuccess] = useState<string | null>(null);

  // Relatorios
  const [selectedCat, setSelectedCat] = useState<ReportCategory>('vendas');
  const [startDate, setStartDate] = useState(() => `${new Date().getFullYear()}-01-01`);
  const [endDate, setEndDate] = useState(() => new Date().toISOString().slice(0, 10));
  const [dataset, setDataset] = useState<ReportDataset | null>(null);
  const [reportLoading, setReportLoading] = useState(false);

  // Modelos
  const [tplCode, setTplCode] = useState('');
  const [tplName, setTplName] = useState('');
  const [tplCat, setTplCat] = useState<DocumentTemplateCategory>('declaracao_rh');
  const [tplBody, setTplBody] = useState(
    'A {{empresa_nome}}, com NUIT {{empresa_nuit}}, declara para os devidos efeitos que {{destinatario_nome}}...\n\nEmitido em {{data_emissao}}.'
  );
  const [tplFooter, setTplFooter] = useState('');
  const [editingTplId, setEditingTplId] = useState<string | null>(null);

  // Emissao de documento
  const [docTemplateId, setDocTemplateId] = useState('');
  const [docTitle, setDocTitle] = useState('');
  const [docCategory, setDocCategory] = useState<DocumentTemplateCategory>('declaracao_rh');
  const [docRecipient, setDocRecipient] = useState('');
  const [docBody, setDocBody] = useState('');
  const [docSignNow, setDocSignNow] = useState(true);

  // Verificacao QR
  const [verifyCode, setVerifyCode] = useState('');
  const [verifyResult, setVerifyResult] = useState<{
    valid: boolean;
    document?: { doc_code: string; title: string; status: string; verification_code: string; sha256_hash: string; signed_by_name: string | null };
  } | null>(null);
  const [qrDoc, setQrDoc] = useState<ReportsOverview['documents'][number] | null>(null);
  const [qrSvg, setQrSvg] = useState<string | null>(null);

  const canExport = session.permissions?.relatorios?.can_export ?? false;

  const loadOverview = useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const data = await apiRequest<ReportsOverview>('/api/reports/overview');
      setOverview(data);
      if (data.allowedCategories.length > 0 && !data.allowedCategories.some((c) => c.key === selectedCat)) {
        setSelectedCat(data.allowedCategories[0].key);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar relatórios e arquivo.');
    } finally {
      setLoading(false);
    }
  }, [selectedCat]);

  useEffect(() => {
    void loadOverview();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  async function handleRunReport() {
    setReportLoading(true);
    setError(null);
    try {
      const res = await apiRequest<ReportDataset>(
        `/api/reports/data?category=${encodeURIComponent(selectedCat)}&startDate=${encodeURIComponent(startDate)}&endDate=${encodeURIComponent(endDate)}`
      );
      setDataset(res);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao gerar relatório.');
    } finally {
      setReportLoading(false);
    }
  }

  async function handleCreateTemplate(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    try {
      if (editingTplId) {
        await apiRequest(`/api/reports/templates/${editingTplId}`, {
          method: 'PATCH',
          body: JSON.stringify({
            name: tplName,
            category: tplCat,
            bodyTemplate: tplBody,
            footerText: tplFooter.trim() || null,
          }),
        });
        setSuccess('Modelo de documento actualizado.');
      } else {
        await apiRequest('/api/reports/templates', {
          method: 'POST',
          body: JSON.stringify({
            code: tplCode,
            name: tplName,
            category: tplCat,
            bodyTemplate: tplBody,
            footerText: tplFooter || undefined,
            isActive: true,
          }),
        });
        setSuccess('Modelo de documento gravado com sucesso.');
      }
      setEditingTplId(null);
      setTplCode('');
      setTplName('');
      setTplFooter('');
      setTplBody('A {{empresa_nome}}, com NUIT {{empresa_nuit}}, declara para os devidos efeitos que {{destinatario_nome}}...\n\nEmitido em {{data_emissao}}.');
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : editingTplId ? 'Erro ao actualizar modelo.' : 'Erro ao criar modelo.');
    }
  }

  async function handleToggleTemplateActive(tpl: ReportsOverview['templates'][number]) {
    setError(null);
    setSuccess(null);
    try {
      await apiRequest(`/api/reports/templates/${tpl.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ isActive: !tpl.is_active }),
      });
      setSuccess(tpl.is_active ? `Modelo ${tpl.code} desactivado.` : `Modelo ${tpl.code} reactivado.`);
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao alterar estado do modelo.');
    }
  }

  async function handleIssueDocument(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setSuccess(null);
    try {
      const doc = await apiRequest<ReportsOverview['documents'][number]>('/api/reports/documents', {
        method: 'POST',
        body: JSON.stringify({
          templateId: docTemplateId || undefined,
          title: docTitle,
          category: docCategory,
          recipientName: docRecipient || undefined,
          bodyText: docBody,
          signNow: docSignNow,
        }),
      });
      setDocTitle('');
      setDocRecipient('');
      setDocBody('');
      setSuccess(`Documento ${doc.doc_code} emitido no arquivo privado (código QR: ${doc.verification_code}).`);
      await loadOverview();
      onTabChange('arquivo');
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao emitir documento.');
    }
  }

  async function handleSignDocument(id: string) {
    setError(null);
    setSuccess(null);
    try {
      await apiRequest(`/api/reports/documents/${id}/sign`, { method: 'POST' });
      setSuccess('Documento assinado e selado com identificação interna.');
      await loadOverview();
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao assinar documento.');
    }
  }

  async function handleShowQr(doc: ReportsOverview['documents'][number]) {
    setQrDoc(doc);
    setQrSvg(null);
    try {
      const token = getAuthToken();
      const res = await fetch(`/api/reports/documents/${doc.id}/qr`, {
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      });
      if (!res.ok) throw new Error('Não foi possível gerar o código QR.');
      const svg = await res.text();
      setQrSvg(svg);
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Erro ao carregar QR.');
    }
  }

  async function handleVerifyCode(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setVerifyResult(null);
    try {
      const res = await apiRequest<{
        valid: boolean;
        document: { doc_code: string; title: string; status: string; verification_code: string; sha256_hash: string; signed_by_name: string | null };
      }>(`/api/reports/verify/${encodeURIComponent(verifyCode.trim())}`);
      setVerifyResult(res);
    } catch (err) {
      setVerifyResult({ valid: false });
      setError(err instanceof Error ? err.message : 'Código não encontrado.');
    }
  }

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Relatórios e documentos"
        subtitle="Exportação Excel/CSV/PDF, modelos de documentos, assinatura interna, código QR e perguntas frequentes"
      />

      <div className="flex flex-wrap gap-2 border-b border-slate-200">
        {(
          [
            { key: 'relatorios', label: 'Relatórios', icon: BarChart3 },
            { key: 'modelos', label: 'Modelos e emissão', icon: FileText },
            { key: 'arquivo', label: 'Arquivo e QR', icon: Archive },
            { key: 'faq', label: 'FAQ e ajuda', icon: HelpCircle },
          ] as const
        ).map(({ key, label, icon: Icon }) => (
          <button
            key={key}
            type="button"
            onClick={() => onTabChange(key)}
            className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors min-h-[44px] ${
              activeTab === key
                ? 'border-brand-700 text-brand-800'
                : 'border-transparent text-slate-600 hover:text-slate-900'
            }`}
          >
            <Icon className="w-4 h-4" aria-hidden="true" />
            {label}
          </button>
        ))}
      </div>

      {error && <StateBanner tone="error" message={error} onDismiss={() => setError(null)} />}
      {success && <StateBanner tone="success" message={success} onDismiss={() => setSuccess(null)} />}

      {loading ? (
        <LoadingRows rows={5} />
      ) : !overview ? (
        <EmptyState title="Sem acesso" description="Não foi possível carregar a área de relatórios." />
      ) : activeTab === 'relatorios' ? (
        <div className="space-y-5">
          {overview.allowedCategories.length === 0 ? (
            <EmptyState title="Sem áreas disponíveis" description="O seu perfil não tem permissão de leitura em nenhuma área de origem." />
          ) : (
            <>
              <div className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
                <label className="block text-xs font-medium text-slate-700">
                  Relatório
                  <select
                    value={selectedCat}
                    onChange={(e) => setSelectedCat(e.target.value as ReportCategory)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm min-h-[42px]"
                  >
                    {overview.allowedCategories.map((c) => (
                      <option key={c.key} value={c.key}>
                        {c.label}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-xs font-medium text-slate-700">
                  Data inicial
                  <input
                    type="date"
                    value={startDate}
                    onChange={(e) => setStartDate(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                  />
                </label>
                <label className="block text-xs font-medium text-slate-700">
                  Data final
                  <input
                    type="date"
                    value={endDate}
                    onChange={(e) => setEndDate(e.target.value)}
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[42px]"
                  />
                </label>
                <button
                  type="button"
                  disabled={reportLoading}
                  onClick={() => void handleRunReport()}
                  className="px-4 py-2 text-sm font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 disabled:opacity-50 min-h-[42px]"
                >
                  {reportLoading ? 'A gerar...' : 'Gerar relatório'}
                </button>
              </div>

              {dataset && (
                <section className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                  <div className="px-5 py-4 border-b border-slate-200 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                    <div>
                      <h3 className="text-sm font-semibold text-slate-900">{dataset.title}</h3>
                      <p className="text-xs text-slate-500">
                        {dataset.rows.length} registo(s)
                        {dataset.note ? ` · ${dataset.note}` : ''}
                      </p>
                    </div>
                    <div className="flex flex-wrap gap-2 print:hidden">
                      {canExport && (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              void downloadProtectedFile(
                                `/api/reports/export?category=${encodeURIComponent(dataset.category)}&format=xlsx&startDate=${encodeURIComponent(dataset.startDate)}&endDate=${encodeURIComponent(dataset.endDate)}`,
                                `relatorio-${dataset.category}.xlsx`
                              )
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 min-h-[36px]"
                          >
                            <Download className="w-3.5 h-3.5" /> Excel (.xlsx)
                          </button>
                          <button
                            type="button"
                            onClick={() =>
                              void downloadProtectedFile(
                                `/api/reports/export?category=${encodeURIComponent(dataset.category)}&format=csv&startDate=${encodeURIComponent(dataset.startDate)}&endDate=${encodeURIComponent(dataset.endDate)}`,
                                `relatorio-${dataset.category}.csv`
                              )
                            }
                            className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 border border-slate-200 rounded-lg hover:bg-slate-50 min-h-[36px]"
                          >
                            <Download className="w-3.5 h-3.5" /> CSV
                          </button>
                        </>
                      )}
                      <button
                        type="button"
                        onClick={() => window.print()}
                        className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-brand-700 border border-brand-200 rounded-lg hover:bg-brand-50 min-h-[36px]"
                      >
                        <Printer className="w-3.5 h-3.5" /> Imprimir / PDF
                      </button>
                    </div>
                  </div>

                  {dataset.totals && (
                    <div className="px-5 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap gap-6 text-xs">
                      {Object.entries(dataset.totals).map(([k, v]) => (
                        <div key={k}>
                          <span className="text-slate-500">{k}: </span>
                          <span className="font-mono font-semibold text-slate-900">
                            {k.toLowerCase().includes('colaboradores') ? v : formatMzn(v)}
                          </span>
                        </div>
                      ))}
                    </div>
                  )}

                  {dataset.rows.length === 0 ? (
                    <div className="p-6 text-sm text-slate-500">Sem registos reais neste período.</div>
                  ) : (
                    <div className="overflow-x-auto">
                      <table className="w-full text-xs min-w-[720px]">
                        <thead className="bg-slate-50 border-b border-slate-200 text-slate-600 text-left">
                          <tr>
                            {dataset.columns.map((col, idx) => (
                              <th key={idx} className="px-3 py-2.5 font-medium whitespace-nowrap">
                                {col}
                              </th>
                            ))}
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-slate-100">
                          {dataset.rows.map((row, rIdx) => (
                            <tr key={rIdx} className="hover:bg-slate-50">
                              {row.map((cell, cIdx) => (
                                <td
                                  key={cIdx}
                                  className={`px-3 py-2 whitespace-nowrap ${
                                    typeof cell === 'number' ? 'font-mono tabular-nums text-right' : 'text-slate-700'
                                  }`}
                                >
                                  {typeof cell === 'number' ? cell.toLocaleString('pt-MZ', { maximumFractionDigits: 2 }) : cell}
                                </td>
                              ))}
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </section>
              )}
            </>
          )}
        </div>
      ) : activeTab === 'modelos' ? (
        <div className="space-y-6">
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-6 items-start">
            <form onSubmit={(e) => void handleCreateTemplate(e)} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between">
                <h3 className="text-sm font-semibold text-slate-900">
                  {editingTplId ? `Editar modelo (${tplCode})` : 'Novo modelo de documento'}
                </h3>
                {editingTplId && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingTplId(null);
                      setTplCode('');
                      setTplName('');
                      setTplFooter('');
                      setTplBody('A {{empresa_nome}}, com NUIT {{empresa_nuit}}, declara para os devidos efeitos que {{destinatario_nome}}...\n\nEmitido em {{data_emissao}}.');
                    }}
                    className="text-xs text-slate-600 hover:underline"
                  >
                    Cancelar edição
                  </button>
                )}
              </div>
              <p className="text-xs text-slate-600">
                Variáveis seguras disponíveis: {overview.allowedVariables.map((v) => `{{${v}}}`).join(', ')}
              </p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <label className="text-xs font-medium text-slate-700">
                  Código
                  <input
                    required
                    disabled={Boolean(editingTplId)}
                    value={tplCode}
                    onChange={(e) => setTplCode(e.target.value)}
                    placeholder="DECL_SERVICO"
                    className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono min-h-[40px] disabled:bg-slate-50"
                  />
                </label>
                <label className="text-xs font-medium text-slate-700">
                  Categoria
                  <select
                    value={tplCat}
                    onChange={(e) => setTplCat(e.target.value as DocumentTemplateCategory)}
                    className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm min-h-[40px]"
                  >
                    {DOCUMENT_TEMPLATE_CATEGORIES.map((c) => (
                      <option key={c} value={c}>
                        {DOCUMENT_TEMPLATE_CATEGORY_LABELS[c]}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <label className="block text-xs font-medium text-slate-700">
                Nome do modelo
                <input
                  required
                  value={tplName}
                  onChange={(e) => setTplName(e.target.value)}
                  placeholder="Declaração de vínculo laboral"
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]"
                />
              </label>
              <label className="block text-xs font-medium text-slate-700">
                Texto do modelo
                <textarea
                  required
                  rows={5}
                  value={tplBody}
                  onChange={(e) => setTplBody(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </label>
              <label className="block text-xs font-medium text-slate-700">
                Rodapé (opcional)
                <input
                  value={tplFooter}
                  onChange={(e) => setTplFooter(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]"
                />
              </label>
              {canExport && (
                <button
                  type="submit"
                  className="px-4 py-2 text-sm font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[42px]"
                >
                  {editingTplId ? 'Actualizar modelo' : 'Guardar modelo'}
                </button>
              )}
            </form>

            <form onSubmit={(e) => void handleIssueDocument(e)} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <h3 className="text-sm font-semibold text-slate-900">Emitir documento para arquivo privado</h3>
              <p className="text-xs text-slate-600">{overview.digitalSignatureStatus}</p>
              <label className="block text-xs font-medium text-slate-700">
                Partir de modelo (opcional)
                <select
                  value={docTemplateId}
                  onChange={(e) => {
                    const id = e.target.value;
                    setDocTemplateId(id);
                    const found = overview.templates.find((t) => t.id === id);
                    if (found) {
                      setDocTitle(found.name);
                      setDocCategory(found.category);
                      setDocBody(found.body_template);
                    }
                  }}
                  className="mt-1 w-full rounded-lg border border-slate-300 bg-white px-3 py-2 text-sm min-h-[40px]"
                >
                  <option value="">Documento livre</option>
                  {overview.templates.filter((t) => t.is_active).map((t) => (
                    <option key={t.id} value={t.id}>
                      {t.code} — {t.name}
                    </option>
                  ))}
                </select>
              </label>
              <label className="block text-xs font-medium text-slate-700">
                Título do documento
                <input
                  required
                  value={docTitle}
                  onChange={(e) => setDocTitle(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]"
                />
              </label>
              <label className="block text-xs font-medium text-slate-700">
                Destinatário (opcional)
                <input
                  value={docRecipient}
                  onChange={(e) => setDocRecipient(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm min-h-[40px]"
                />
              </label>
              <label className="block text-xs font-medium text-slate-700">
                Conteúdo
                <textarea
                  required
                  rows={5}
                  value={docBody}
                  onChange={(e) => setDocBody(e.target.value)}
                  className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </label>
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input
                  type="checkbox"
                  checked={docSignNow}
                  onChange={(e) => setDocSignNow(e.target.checked)}
                  className="rounded border-slate-300"
                />
                Assinar e selar imediatamente (código QR)
              </label>
              {canExport && (
                <button
                  type="submit"
                  className="px-4 py-2 text-sm font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[42px]"
                >
                  Emitir e arquivar
                </button>
              )}
            </form>
          </div>

          {overview.templates.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
              <div className="px-4 py-3 bg-slate-50 border-b border-slate-200">
                <h3 className="text-sm font-semibold text-slate-900">Modelos registados ({overview.templates.length})</h3>
              </div>
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="text-left px-4 py-2.5 font-semibold">Código</th>
                    <th className="text-left px-4 py-2.5 font-semibold">Nome</th>
                    <th className="text-left px-4 py-2.5 font-semibold">Categoria</th>
                    <th className="text-left px-4 py-2.5 font-semibold">Estado</th>
                    {canExport && <th className="text-right px-4 py-2.5 font-semibold">Acções</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {overview.templates.map((tpl) => (
                    <tr key={tpl.id} className={tpl.is_active ? '' : 'opacity-60'}>
                      <td className="px-4 py-2.5 font-mono text-xs font-semibold">{tpl.code}</td>
                      <td className="px-4 py-2.5 font-medium text-slate-900">{tpl.name}</td>
                      <td className="px-4 py-2.5 text-xs text-slate-600">{DOCUMENT_TEMPLATE_CATEGORY_LABELS[tpl.category]}</td>
                      <td className="px-4 py-2.5 text-xs">{tpl.is_active ? <span className="text-emerald-700 font-medium">Activo</span> : <span className="text-slate-500">Inactivo</span>}</td>
                      {canExport && (
                        <td className="px-4 py-2.5 text-right text-xs space-x-3 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingTplId(tpl.id);
                              setTplCode(tpl.code);
                              setTplName(tpl.name);
                              setTplCat(tpl.category);
                              setTplBody(tpl.body_template);
                              setTplFooter(tpl.footer_text ?? '');
                            }}
                            className="inline-flex items-center gap-1 font-medium text-brand-700 hover:underline"
                          >
                            <Pencil className="w-3 h-3" /> Editar
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleToggleTemplateActive(tpl)}
                            className="font-medium text-slate-600 hover:underline"
                          >
                            {tpl.is_active ? 'Desactivar' : 'Activar'}
                          </button>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      ) : activeTab === 'arquivo' ? (
        <div className="space-y-6">
          <form onSubmit={(e) => void handleVerifyCode(e)} className="bg-white border border-slate-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-end gap-3">
            <label className="flex-1 text-xs font-medium text-slate-700">
              Verificar autenticidade por código QR / verificação (isolado na sua empresa)
              <input
                required
                value={verifyCode}
                onChange={(e) => setVerifyCode(e.target.value)}
                placeholder="Ex.: OST-A1B2C3D4E5"
                className="mt-1 w-full rounded-lg border border-slate-300 px-3 py-2 text-sm font-mono min-h-[40px]"
              />
            </label>
            <button
              type="submit"
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2 text-sm font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[40px]"
            >
              <ShieldCheck className="w-4 h-4" /> Verificar
            </button>
          </form>

          {verifyResult?.valid && verifyResult.document && (
            <StateBanner
              tone="success"
              title={`Documento válido: ${verifyResult.document.doc_code}`}
              message={`${verifyResult.document.title} · Estado: ${verifyResult.document.status} · Identificação: ${verifyResult.document.sha256_hash.slice(0, 16)}…`}
            />
          )}

          {overview.documents.length === 0 ? (
            <EmptyState
              title="Arquivo privado vazio"
              description="Emita um documento no separador Modelos e emissão para gerar a identificação e o código QR."
            />
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
              <table className="w-full text-sm min-w-[720px]">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600 text-left">
                  <tr>
                    <th className="px-4 py-3 font-medium">Código</th>
                    <th className="px-4 py-3 font-medium">Título</th>
                    <th className="px-4 py-3 font-medium">Código QR</th>
                    <th className="px-4 py-3 font-medium">Estado</th>
                    <th className="px-4 py-3 font-medium">Assinado por</th>
                    <th className="px-4 py-3 font-medium text-right">Acções</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {overview.documents.map((d) => (
                    <tr key={d.id} className="hover:bg-slate-50">
                      <td className="px-4 py-3 font-mono text-xs text-slate-900">{d.doc_code}</td>
                      <td className="px-4 py-3 font-medium text-slate-900">
                        {d.title}
                        {d.recipient_name && <p className="text-xs font-normal text-slate-500">{d.recipient_name}</p>}
                      </td>
                      <td className="px-4 py-3 font-mono text-xs text-brand-800">{d.verification_code}</td>
                      <td className="px-4 py-3 text-xs text-slate-700">{d.status}</td>
                      <td className="px-4 py-3 text-xs text-slate-600">
                        {d.signed_by_name ? `${d.signed_by_name} (${formatDateMz(d.signed_at)})` : 'Rascunho'}
                      </td>
                      <td className="px-4 py-3 text-right whitespace-nowrap space-x-2">
                        {d.status === 'draft' && canExport && (
                          <button
                            type="button"
                            onClick={() => void handleSignDocument(d.id)}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-emerald-700 hover:underline"
                          >
                            <CheckCircle2 className="w-3.5 h-3.5" /> Assinar
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => void handleShowQr(d)}
                          className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline"
                        >
                          <QrCode className="w-3.5 h-3.5" /> Ver QR / Imprimir
                        </button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {qrDoc && (
            <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
              <div className="flex items-start justify-between gap-4 border-b border-slate-200 pb-4">
                <div>
                  <p className="font-mono text-xs text-slate-500">{qrDoc.doc_code} · {qrDoc.verification_code}</p>
                  <h3 className="text-lg font-semibold text-slate-900">{qrDoc.title}</h3>
                  {qrDoc.recipient_name && <p className="text-sm text-slate-600">Para: {qrDoc.recipient_name}</p>}
                </div>
                <div className="flex gap-2 print:hidden">
                  <button
                    type="button"
                    onClick={() => window.print()}
                    className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-brand-700 border border-brand-200 rounded-lg hover:bg-brand-50"
                  >
                    <Printer className="w-3.5 h-3.5" /> Imprimir PDF
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setQrDoc(null);
                      setQrSvg(null);
                    }}
                    className="px-3 py-2 text-xs font-medium text-slate-600 border border-slate-200 rounded-lg hover:bg-slate-50"
                  >
                    Fechar
                  </button>
                </div>
              </div>
              <p className="whitespace-pre-wrap text-sm text-slate-800 leading-relaxed">{qrDoc.body_text}</p>
              <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 border-t border-slate-200 pt-4">
                <div className="text-xs text-slate-600 space-y-1">
                  <p>Identificação do documento: <span className="font-mono text-slate-900 break-all">{qrDoc.sha256_hash}</span></p>
                  {qrDoc.signed_by_name && (
                    <p>Assinado internamente por <strong>{qrDoc.signed_by_name}</strong> em {formatDateMz(qrDoc.signed_at)}</p>
                  )}
                  <p className="text-amber-700">Certificação digital qualificada (Lei 3/2017 / SCDM): Actualização futura.</p>
                </div>
                {qrSvg && (
                  <img
                    src={`data:image/svg+xml;charset=utf-8,${encodeURIComponent(qrSvg)}`}
                    alt={`Código QR de verificação ${qrDoc.verification_code}`}
                    className="w-36 h-36 border border-slate-200 rounded-lg p-2 bg-white shrink-0"
                  />
                )}
              </div>
            </section>
          )}
        </div>
      ) : (
        <div className="bg-white border border-slate-200 rounded-xl divide-y divide-slate-100">
          {MODULE_FAQS.map((item, idx) => (
            <div key={idx} className="p-5">
              <p className="text-xs font-semibold text-brand-700">{item.module}</p>
              <h3 className="mt-1 text-sm font-semibold text-slate-900">{item.q}</h3>
              <p className="mt-1 text-sm text-slate-600 leading-relaxed">{item.a}</p>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
