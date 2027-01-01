import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  ArrowRightLeft,
  CheckCircle2,
  Clock,
  Download,
  FileMinus2,
  FileText,
  Hash,
  Package,
  Plus,
  Printer,
  Repeat,
  ScrollText,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import {
  SALES_DOC_LABELS,
  SALES_DOC_TYPES,
  TAX_CODES,
  TAX_CODE_LABELS,
  type SalesDocType,
  type TaxCode,
} from '../../shared/commercialSchemas.ts';
import type { CalculationExplanation, SessionContext } from '../../shared/types.ts';
import { formatDateMz, formatMzn } from '../../shared/mozambiqueTaxEngine.ts';
import { apiRequest, downloadProtectedFile } from '../lib/api.ts';
import { CalculationModal, EmptyState, LoadingRows, SectionHeader, StateBanner } from './ui.tsx';

export type SalesTab = 'documentos' | 'clientes' | 'conta_corrente' | 'catalogo' | 'antiguidade' | 'recorrentes' | 'series';

interface CustomerRow {
  id: string;
  code: string;
  name: string;
  nuit: string | null;
  email: string | null;
  phone: string | null;
  payment_terms_days: number;
  is_active?: boolean;
}

interface CatalogItemRow {
  id: string;
  code: string;
  barcode: string | null;
  category: string | null;
  name: string;
  item_kind: 'produto' | 'servico';
  unit: string;
  unit_price: string;
  cost_price: string;
  tax_code: TaxCode;
  track_stock: boolean;
  min_stock: string;
  is_active?: boolean;
}

interface CustomerStatementData {
  customer: { id: string; code: string; name: string; nuit: string | null; payment_terms_days: number };
  totalDebit: number;
  totalCredit: number;
  currentBalance: number;
  lines: Array<{
    id: string;
    date: string;
    kind: 'documento' | 'pagamento';
    reference: string;
    description: string;
    debit: number;
    credit: number;
    runningBalance: number;
  }>;
}

interface SalesDocRow {
  id: string;
  doc_type: SalesDocType;
  doc_number: string | null;
  customer_id: string;
  customer_name: string;
  customer_nuit: string | null;
  company_tax_regime: 'geral' | 'ispc';
  status: 'draft' | 'issued' | 'void_by_credit';
  payment_status: 'unpaid' | 'partial' | 'paid';
  issue_date: string;
  due_date: string | null;
  currency?: string;
  fx_rate?: string;
  subtotal: string;
  tax_total: string;
  grand_total: string;
  amount_paid: string;
  explanation_json: Record<string, unknown>;
}

interface DocumentSeriesRow {
  id: string;
  doc_type: SalesDocType;
  series_code: string;
  description: string | null;
  fiscal_year: number;
  last_number: number;
  is_default: boolean;
  is_active: boolean;
}

interface PrintableDocDetail {
  document: SalesDocRow & {
    company_name: string;
    company_nuit: string;
    company_address: string | null;
    company_province: string | null;
    customer_address: string | null;
    notes: string | null;
    grand_total_mzn?: string;
  };
  lines: Array<{
    id: string;
    description: string;
    quantity: string;
    unit_price: string;
    discount_amount?: string;
    tax_rate_percent: string;
    exemption_reason: string | null;
    line_net: string;
    line_vat: string;
    line_total: string;
  }>;
  payments: Array<{ id: string; payment_date: string; amount: string; method: string; reference: string | null }>;
}

interface AgingResponse {
  referenceDate: string;
  buckets: Record<'corrente' | '1-30' | '31-60' | '61-90' | '>90', number>;
  items: Array<{
    id: string;
    doc_number: string;
    customer_name: string;
    due_date: string;
    balance: number;
    bucket: string;
  }>;
}

interface RecurringRow {
  id: string;
  customer_id?: string;
  customer_name: string;
  frequency: string;
  next_run_date: string;
  description: string;
  lines_json?: Array<{ description?: string; quantity?: number; unit_price?: number }>;
  is_active: boolean;
}

export function SalesView({
  session,
  activeTab,
  onTabChange,
}: {
  session: SessionContext;
  activeTab: SalesTab;
  onTabChange: (tab: SalesTab) => void;
}) {
  const perms = session.permissions?.vendas;
  const isIspc = session.company?.tax_regime === 'ispc';

  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error' | 'warning' | 'info'; text: string } | null>(null);
  const [calcModal, setCalcModal] = useState<CalculationExplanation | null>(null);
  const [printableDoc, setPrintableDoc] = useState<PrintableDocDetail | null>(null);
  const [payDoc, setPayDoc] = useState<SalesDocRow | null>(null);
  const [payForm, setPayForm] = useState({
    payment_date: new Date().toISOString().slice(0, 10),
    amount: '',
    method: 'transferencia' as 'numerario' | 'transferencia' | 'mpesa' | 'emola' | 'mkesh' | 'cheque' | 'cartao',
    reference: '',
  });

  const [docs, setDocs] = useState<SalesDocRow[]>([]);
  const [customers, setCustomers] = useState<CustomerRow[]>([]);
  const [items, setItems] = useState<CatalogItemRow[]>([]);
  const [seriesList, setSeriesList] = useState<DocumentSeriesRow[]>([]);
  const [aging, setAging] = useState<AgingResponse | null>(null);
  const [recurring, setRecurring] = useState<RecurringRow[]>([]);
  const [statementCustomerId, setStatementCustomerId] = useState('');
  const [statement, setStatement] = useState<CustomerStatementData | null>(null);
  const [atMonth, setAtMonth] = useState(new Date().toISOString().slice(0, 7));

  const [creditDoc, setCreditDoc] = useState<SalesDocRow | null>(null);
  const [creditForm, setCreditForm] = useState({
    mode: 'total' as 'total' | 'parcial',
    partial_amount: '',
    issue_date: new Date().toISOString().slice(0, 10),
    reason: '',
    restore_stock: true,
    auto_issue: true,
  });

  const [seriesForm, setSeriesForm] = useState({
    doc_type: 'factura' as SalesDocType,
    series_code: 'A',
    description: '',
    fiscal_year: String(new Date().getFullYear()),
    is_default: false,
  });

  const [customerForm, setCustomerForm] = useState({
    code: '', name: '', nuit: '', email: '', phone: '', payment_terms_days: '30',
  });
  const [editingCustomerId, setEditingCustomerId] = useState<string | null>(null);
  const [itemForm, setItemForm] = useState({
    code: '', barcode: '', category: '', name: '', item_kind: 'produto' as 'produto' | 'servico', unit: 'un',
    unit_price: '', tax_code: (isIspc ? 'ispc_nao_sujeito' : 'normal_16') as TaxCode,
    exemption_reason: '', track_stock: true, min_stock: '0',
  });
  const [editingItemId, setEditingItemId] = useState<string | null>(null);

  const [docForm, setDocForm] = useState({
    doc_type: 'factura' as SalesDocType,
    series_id: '',
    customer_id: '',
    issue_date: new Date().toISOString().slice(0, 10),
    due_date: new Date().toISOString().slice(0, 10),
    currency: 'MZN',
    fx_rate: '1',
    notes: '',
  });
  const [draftLines, setDraftLines] = useState<
    Array<{ item_id: string; description: string; quantity: string; unit_price: string; tax_code: TaxCode; price_includes_vat: boolean }>
  >([
    { item_id: '', description: '', quantity: '1', unit_price: '', tax_code: isIspc ? 'ispc_nao_sujeito' : 'normal_16', price_includes_vat: false },
  ]);

  const [recForm, setRecForm] = useState({
    customer_id: '', frequency: 'monthly' as 'monthly' | 'quarterly' | 'annual',
    next_run_date: new Date().toISOString().slice(0, 10), description: '', amount: '',
  });
  const [editingRecId, setEditingRecId] = useState<string | null>(null);

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [cData, iData, dData, sData] = await Promise.all([
        apiRequest<CustomerRow[]>('/api/sales/customers'),
        apiRequest<CatalogItemRow[]>('/api/catalog/items'),
        apiRequest<SalesDocRow[]>('/api/sales/documents'),
        apiRequest<DocumentSeriesRow[]>('/api/sales/series').catch(() => [] as DocumentSeriesRow[]),
      ]);
      setCustomers(cData);
      setItems(iData);
      setDocs(dData);
      setSeriesList(sData);
      if (cData.length > 0) {
        setDocForm((p) => (p.customer_id ? p : { ...p, customer_id: cData[0].id }));
        setRecForm((p) => (p.customer_id ? p : { ...p, customer_id: cData[0].id }));
        setStatementCustomerId((prev) => prev || cData[0].id);
      }
      if (activeTab === 'antiguidade') {
        setAging(await apiRequest<AgingResponse>('/api/sales/aging'));
      }
      if (activeTab === 'recorrentes') {
        setRecurring(await apiRequest<RecurringRow[]>('/api/sales/recurring'));
      }
      if (activeTab === 'conta_corrente') {
        const targetCid = statementCustomerId || cData[0]?.id;
        if (targetCid) {
          setStatement(await apiRequest<CustomerStatementData>(`/api/sales/customers/${targetCid}/statement`));
        } else {
          setStatement(null);
        }
      }
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao carregar dados de vendas.' });
    } finally {
      setLoading(false);
    }
  }, [activeTab, statementCustomerId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function handleCreateCustomer(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      const payload = { ...customerForm, payment_terms_days: Number(customerForm.payment_terms_days) || 30 };
      if (editingCustomerId) {
        await apiRequest(`/api/sales/customers/${editingCustomerId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setMessage({ tone: 'success', text: 'Cliente actualizado.' });
      } else {
        await apiRequest('/api/sales/customers', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setMessage({ tone: 'success', text: 'Cliente registado.' });
      }
      setEditingCustomerId(null);
      setCustomerForm({ code: '', name: '', nuit: '', email: '', phone: '', payment_terms_days: '30' });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao guardar cliente.' });
    }
  }

  async function handleToggleCustomerActive(c: CustomerRow) {
    setMessage(null);
    try {
      const next = c.is_active === false ? true : false;
      await apiRequest(`/api/sales/customers/${c.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: next }),
      });
      setMessage({ tone: 'success', text: next ? 'Cliente reactivado.' : 'Cliente desactivado.' });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao actualizar cliente.' });
    }
  }

  async function handleCreateItem(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      const payload = {
        ...itemForm,
        unit_price: Number(itemForm.unit_price),
        min_stock: Number(itemForm.min_stock) || 0,
      };
      if (editingItemId) {
        await apiRequest(`/api/catalog/items/${editingItemId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setMessage({ tone: 'success', text: 'Artigo actualizado.' });
      } else {
        await apiRequest('/api/catalog/items', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setMessage({ tone: 'success', text: 'Artigo adicionado ao catálogo.' });
      }
      setEditingItemId(null);
      setItemForm({
        code: '', barcode: '', category: '', name: '', item_kind: 'produto', unit: 'un', unit_price: '',
        tax_code: isIspc ? 'ispc_nao_sujeito' : 'normal_16', exemption_reason: '', track_stock: true, min_stock: '0',
      });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao guardar artigo.' });
    }
  }

  async function handleToggleItemActive(it: CatalogItemRow) {
    setMessage(null);
    try {
      const next = it.is_active === false ? true : false;
      await apiRequest(`/api/catalog/items/${it.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: next }),
      });
      setMessage({ tone: 'success', text: next ? 'Artigo reactivado.' : 'Artigo desactivado.' });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao actualizar artigo.' });
    }
  }

  function applyCatalogItemToLine(idx: number, itemId: string) {
    const item = items.find((x) => x.id === itemId);
    setDraftLines((prev) =>
      prev.map((l, i) =>
        i !== idx
          ? l
          : item
          ? { ...l, item_id: item.id, description: item.name, unit_price: String(Number(item.unit_price)), tax_code: isIspc ? 'ispc_nao_sujeito' : item.tax_code }
          : { ...l, item_id: '' }
      )
    );
  }

  async function handleCreateDoc(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      await apiRequest('/api/sales/documents', {
        method: 'POST',
        body: JSON.stringify({
          ...docForm,
          series_id: docForm.series_id || null,
          fx_rate: docForm.currency === 'MZN' ? 1 : Number(docForm.fx_rate) || 1,
          lines: draftLines.map((l) => ({
            item_id: l.item_id || null,
            description: l.description,
            quantity: Number(l.quantity),
            unit_price: Number(l.unit_price),
            discount_amount: 0,
            tax_code: l.tax_code,
            price_includes_vat: l.price_includes_vat,
          })),
        }),
      });
      setDraftLines([
        { item_id: '', description: '', quantity: '1', unit_price: '', tax_code: isIspc ? 'ispc_nao_sujeito' : 'normal_16', price_includes_vat: false },
      ]);
      setDocForm({ ...docForm, notes: '' });
      setMessage({ tone: 'success', text: 'Rascunho criado. Clique em «Emitir» para atribuir numeração sequencial e actualizar stock.' });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao criar documento.' });
    }
  }

  async function handleIssueDoc(id: string) {
    setMessage(null);
    try {
      const issued = await apiRequest<SalesDocRow>(`/api/sales/documents/${id}/issue`, { method: 'POST' });
      setMessage({ tone: 'success', text: `Documento ${issued.doc_number} emitido e tornado imutável.` });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao emitir documento.' });
    }
  }

  async function handleConvertDoc(id: string, target: 'guia_remessa' | 'factura') {
    setMessage(null);
    try {
      await apiRequest(`/api/sales/documents/${id}/convert`, {
        method: 'POST',
        body: JSON.stringify({ target_doc_type: target }),
      });
      setMessage({
        tone: 'success',
        text: `Documento convertido em rascunho de ${SALES_DOC_LABELS[target]}. Reveja e clique em «Emitir».`,
      });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao converter documento.' });
    }
  }

  async function handleOpenDocPdf(id: string) {
    setMessage(null);
    try {
      setPrintableDoc(await apiRequest<PrintableDocDetail>(`/api/sales/documents/${id}`));
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao abrir documento.' });
    }
  }

  async function handleRecordPayment(e: FormEvent) {
    e.preventDefault();
    if (!payDoc) return;
    setMessage(null);
    try {
      await apiRequest(`/api/sales/documents/${payDoc.id}/payments`, {
        method: 'POST',
        body: JSON.stringify({ ...payForm, amount: Number(payForm.amount) }),
      });
      setPayDoc(null);
      setPayForm({ ...payForm, amount: '', reference: '' });
      setMessage({ tone: 'success', text: 'Pagamento registado com sucesso.' });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao registar pagamento.' });
    }
  }

  async function handleCreateRecurring(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      const payload = {
        customer_id: recForm.customer_id,
        frequency: recForm.frequency,
        next_run_date: recForm.next_run_date,
        description: recForm.description,
        lines: [
          {
            description: recForm.description,
            quantity: 1,
            unit_price: Number(recForm.amount),
            discount_amount: 0,
            tax_code: isIspc ? 'ispc_nao_sujeito' : 'normal_16',
            price_includes_vat: false,
          },
        ],
      };
      if (editingRecId) {
        await apiRequest(`/api/sales/recurring/${editingRecId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setMessage({ tone: 'success', text: 'Plano recorrente actualizado.' });
      } else {
        await apiRequest('/api/sales/recurring', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setMessage({ tone: 'success', text: 'Plano de facturação recorrente criado.' });
      }
      setEditingRecId(null);
      setRecForm({ ...recForm, description: '', amount: '' });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao guardar plano recorrente.' });
    }
  }

  async function handleToggleRecurringActive(r: RecurringRow) {
    setMessage(null);
    try {
      await apiRequest(`/api/sales/recurring/${r.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: !r.is_active }),
      });
      setMessage({ tone: 'success', text: !r.is_active ? 'Plano reactivado.' : 'Plano pausado.' });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao actualizar plano recorrente.' });
    }
  }

  async function handleRunDueRecurring() {
    setMessage(null);
    try {
      const r = await apiRequest<{ referenceDate: string; generatedCount: number }>('/api/sales/recurring/run-due', {
        method: 'POST',
      });
      setMessage({
        tone: r.generatedCount > 0 ? 'success' : 'info',
        text:
          r.generatedCount > 0
            ? `${r.generatedCount} rascunho(s) de factura gerado(s) a partir dos planos vencidos. Reveja e emita no separador Documentos.`
            : 'Nenhum plano de facturação recorrente vencido nesta data.',
      });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao gerar facturas recorrentes.' });
    }
  }

  async function handleIssueCreditNote(e: FormEvent) {
    e.preventDefault();
    if (!creditDoc) return;
    setMessage(null);
    try {
      const nc = await apiRequest<SalesDocRow>(`/api/sales/documents/${creditDoc.id}/credit-note`, {
        method: 'POST',
        body: JSON.stringify({
          mode: creditForm.mode,
          partial_amount: creditForm.mode === 'parcial' ? Number(creditForm.partial_amount) : undefined,
          issue_date: creditForm.issue_date,
          reason: creditForm.reason,
          restore_stock: creditForm.restore_stock,
          auto_issue: creditForm.auto_issue,
        }),
      });
      setCreditDoc(null);
      setCreditForm({ ...creditForm, partial_amount: '', reason: '' });
      setMessage({
        tone: 'success',
        text: nc.doc_number
          ? `Nota de crédito ${nc.doc_number} emitida e ligada a ${creditDoc.doc_number}.`
          : `Rascunho de nota de crédito criado para ${creditDoc.doc_number}.`,
      });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao emitir nota de crédito.' });
    }
  }

  async function handleCreateSeries(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      await apiRequest('/api/sales/series', {
        method: 'POST',
        body: JSON.stringify({
          doc_type: seriesForm.doc_type,
          series_code: seriesForm.series_code.toUpperCase(),
          description: seriesForm.description || null,
          fiscal_year: Number(seriesForm.fiscal_year),
          is_default: seriesForm.is_default,
        }),
      });
      setSeriesForm({ ...seriesForm, series_code: '', description: '', is_default: false });
      setMessage({ tone: 'success', text: 'Série documental criada.' });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao criar série.' });
    }
  }

  async function handleToggleSeries(s: DocumentSeriesRow, patch: { is_active?: boolean; is_default?: boolean }) {
    setMessage(null);
    try {
      await apiRequest(`/api/sales/series/${s.id}`, {
        method: 'PATCH',
        body: JSON.stringify(patch),
      });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao actualizar série.' });
    }
  }

  const tabs: Array<{ key: SalesTab; label: string; icon: typeof FileText }> = [
    { key: 'documentos', label: 'Documentos', icon: FileText },
    { key: 'clientes', label: 'Clientes', icon: Users },
    { key: 'conta_corrente', label: 'Conta corrente', icon: ScrollText },
    { key: 'catalogo', label: 'Produtos e serviços', icon: Package },
    { key: 'antiguidade', label: 'Cobranças e antiguidade', icon: Clock },
    { key: 'recorrentes', label: 'Recorrentes', icon: Repeat },
    { key: 'series', label: 'Séries', icon: Hash },
  ];

  return (
    <div className="space-y-6">
      <div className="print:hidden space-y-6">
        <SectionHeader
          title="Vendas e facturação"
          subtitle={
            isIspc
              ? 'Regime ISPC (Lei 9/2025): facturas obrigatórias sem IVA, numeração sequencial imutável e exportação para AT.'
              : 'Regime Geral (Lei 10/2025): IVA 16% / 5% / isento, numeração sequencial imutável, cobranças e exportação para AT.'
          }
        />

        <div className="flex flex-wrap gap-1 border-b border-slate-200">
          {tabs.map((tab) => {
            const Icon = tab.icon;
            const active = activeTab === tab.key;
            return (
              <button
                key={tab.key}
                type="button"
                onClick={() => onTabChange(tab.key)}
                className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors min-h-[44px] ${
                  active ? 'border-brand-700 text-brand-800' : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                <Icon className="w-4 h-4" />
                {tab.label}
              </button>
            );
          })}
        </div>

        {message && <StateBanner tone={message.tone} message={message.text} onDismiss={() => setMessage(null)} />}

        {/* TAB DOCUMENTOS */}
        {activeTab === 'documentos' && (
          <div className="space-y-6">
            <StateBanner
              tone="info"
              message="Submissão directa à AT por API: Actualização futura (sem API pública aberta). Exporte abaixo o ficheiro mensal e-Declaração (Aviso n.º 40/AT/DGI/2025) em XML, Excel ou CSV para carregamento no portal edeclaracao.at.gov.mz. A ligação automática à Tesouraria e à Contabilidade está activa."
            />

            {perms?.can_export && (
              <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-wrap items-center justify-between gap-3">
                <div>
                  <p className="text-sm font-semibold text-slate-900">Exportar e-Declaração AT (Aviso n.º 40/AT/DGI/2025)</p>
                  <p className="text-xs text-slate-600">
                    {isIspc
                      ? 'Nota: empresas em regime ISPC estão isentas desta comunicação mensal (disponível apenas para consulta).'
                      : 'Para carregamento mensal em edeclaracao.at.gov.mz até ao fim do mês seguinte (limite típico 2 MB).'}
                  </p>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <input
                    type="month"
                    value={atMonth}
                    onChange={(e) => setAtMonth(e.target.value)}
                    className="rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs font-mono min-h-[36px]"
                  />
                  {(['xml', 'xlsx', 'csv'] as const).map((fmt) => (
                    <button
                      key={fmt}
                      type="button"
                      onClick={() =>
                        void downloadProtectedFile(
                          `/api/sales/export-at-monthly?month=${atMonth}&format=${fmt}`,
                          `eDeclaracao_AT_${atMonth}.${fmt}`
                        )
                          .then(() => setMessage({ tone: 'success', text: `Ficheiro e-Declaração (${fmt.toUpperCase()}) de ${atMonth} descarregado.` }))
                          .catch((err) => setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao exportar e-Declaração AT.' }))
                      }
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-800 bg-slate-50 border border-slate-200 rounded-lg hover:bg-slate-100 min-h-[36px]"
                    >
                      <Download className="w-3.5 h-3.5" />
                      {fmt.toUpperCase()}
                    </button>
                  ))}
                </div>
              </div>
            )}

            {perms?.can_create && (
              <form onSubmit={(e) => void handleCreateDoc(e)} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
                <h3 className="text-sm font-semibold text-slate-900">Novo documento de venda (rascunho)</h3>
                {customers.length === 0 ? (
                  <p className="text-xs text-amber-800">Crie primeiro pelo menos um cliente no separador Clientes.</p>
                ) : (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Tipo</label>
                        <select
                          value={docForm.doc_type}
                          onChange={(e) => setDocForm({ ...docForm, doc_type: e.target.value as SalesDocType })}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]"
                        >
                          {SALES_DOC_TYPES.map((dt) => (
                            <option key={dt} value={dt}>{SALES_DOC_LABELS[dt]}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Cliente</label>
                        <select
                          value={docForm.customer_id}
                          onChange={(e) => setDocForm({ ...docForm, customer_id: e.target.value })}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]"
                        >
                          {customers.map((c) => (
                            <option key={c.id} value={c.id}>{c.name} {c.nuit ? `(${c.nuit})` : ''}</option>
                          ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Data emissão</label>
                        <input
                          type="date"
                          required
                          value={docForm.issue_date}
                          onChange={(e) => setDocForm({ ...docForm, issue_date: e.target.value })}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Vencimento</label>
                        <input
                          type="date"
                          value={docForm.due_date}
                          onChange={(e) => setDocForm({ ...docForm, due_date: e.target.value })}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]"
                        />
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Série (opcional)</label>
                        <select
                          value={docForm.series_id}
                          onChange={(e) => setDocForm({ ...docForm, series_id: e.target.value })}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]"
                        >
                          <option value="">Automática / padrão</option>
                          {seriesList
                            .filter((s) => s.is_active && s.doc_type === docForm.doc_type)
                            .map((s) => (
                              <option key={s.id} value={s.id}>
                                {s.series_code}/{s.fiscal_year} {s.description ? `· ${s.description}` : ''}
                              </option>
                            ))}
                        </select>
                      </div>
                      <div>
                        <label className="block text-xs font-medium text-slate-700 mb-1">Moeda</label>
                        <select
                          value={docForm.currency}
                          onChange={(e) => setDocForm({ ...docForm, currency: e.target.value, fx_rate: e.target.value === 'MZN' ? '1' : docForm.fx_rate })}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]"
                        >
                          <option value="MZN">MZN (Metical)</option>
                          <option value="USD">USD (Dólar)</option>
                          <option value="ZAR">ZAR (Rand)</option>
                          <option value="EUR">EUR (Euro)</option>
                        </select>
                      </div>
                      {docForm.currency !== 'MZN' && (
                        <div>
                          <label className="block text-xs font-medium text-slate-700 mb-1">Câmbio p/ MZN</label>
                          <input
                            type="number"
                            step="0.0001"
                            min="0.0001"
                            required
                            value={docForm.fx_rate}
                            onChange={(e) => setDocForm({ ...docForm, fx_rate: e.target.value })}
                            className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]"
                          />
                        </div>
                      )}
                    </div>

                    <div className="space-y-2">
                      {draftLines.map((line, idx) => (
                        <div key={idx} className="grid grid-cols-1 lg:grid-cols-12 gap-2 items-end border border-slate-100 rounded-lg p-2.5 bg-slate-50/50">
                          <div className="lg:col-span-3">
                            <label className="block text-[11px] text-slate-500 mb-1">Artigo (opcional)</label>
                            <select
                              value={line.item_id}
                              onChange={(e) => applyCatalogItemToLine(idx, e.target.value)}
                              className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white min-h-[38px]"
                            >
                              <option value="">Linha livre</option>
                              {items.map((it) => (
                                <option key={it.id} value={it.id}>{it.code} · {it.name}</option>
                              ))}
                            </select>
                          </div>
                          <div className="lg:col-span-3">
                            <label className="block text-[11px] text-slate-500 mb-1">Descrição</label>
                            <input
                              type="text"
                              required
                              value={line.description}
                              onChange={(e) => setDraftLines((p) => p.map((x, i) => (i === idx ? { ...x, description: e.target.value } : x)))}
                              className="w-full px-2.5 py-2 text-xs border border-slate-300 rounded-lg bg-white min-h-[38px]"
                            />
                          </div>
                          <div className="lg:col-span-1">
                            <label className="block text-[11px] text-slate-500 mb-1">Qtd.</label>
                            <input
                              type="number"
                              step="0.01"
                              min="0.01"
                              required
                              value={line.quantity}
                              onChange={(e) => setDraftLines((p) => p.map((x, i) => (i === idx ? { ...x, quantity: e.target.value } : x)))}
                              className="w-full px-2 py-2 text-xs font-mono border border-slate-300 rounded-lg bg-white min-h-[38px]"
                            />
                          </div>
                          <div className="lg:col-span-2">
                            <label className="block text-[11px] text-slate-500 mb-1">Preço un. (MZN)</label>
                            <input
                              type="number"
                              step="0.01"
                              min="0"
                              required
                              value={line.unit_price}
                              onChange={(e) => setDraftLines((p) => p.map((x, i) => (i === idx ? { ...x, unit_price: e.target.value } : x)))}
                              className="w-full px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-lg bg-white min-h-[38px]"
                            />
                          </div>
                          <div className="lg:col-span-2">
                            <label className="block text-[11px] text-slate-500 mb-1">Imposto</label>
                            <select
                              disabled={isIspc}
                              value={isIspc ? 'ispc_nao_sujeito' : line.tax_code}
                              onChange={(e) => setDraftLines((p) => p.map((x, i) => (i === idx ? { ...x, tax_code: e.target.value as TaxCode } : x)))}
                              className="w-full px-2 py-2 text-xs border border-slate-300 rounded-lg bg-white min-h-[38px] disabled:bg-slate-100"
                            >
                              {TAX_CODES.map((tc) => (
                                <option key={tc} value={tc}>{TAX_CODE_LABELS[tc]}</option>
                              ))}
                            </select>
                          </div>
                          <div className="lg:col-span-1 flex items-center justify-end gap-1">
                            {!isIspc && (
                              <label className="text-[10px] text-slate-600 flex items-center gap-1" title="Preço inclui IVA">
                                <input
                                  type="checkbox"
                                  checked={line.price_includes_vat}
                                  onChange={(e) => setDraftLines((p) => p.map((x, i) => (i === idx ? { ...x, price_includes_vat: e.target.checked } : x)))}
                                />
                                c/IVA
                              </label>
                            )}
                            {draftLines.length > 1 && (
                              <button
                                type="button"
                                onClick={() => setDraftLines((p) => p.filter((_, i) => i !== idx))}
                                className="p-1.5 text-slate-400 hover:text-red-700"
                                aria-label="Remover linha"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            )}
                          </div>
                        </div>
                      ))}
                      <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                        <button
                          type="button"
                          onClick={() =>
                            setDraftLines((p) => [
                              ...p,
                              { item_id: '', description: '', quantity: '1', unit_price: '', tax_code: isIspc ? 'ispc_nao_sujeito' : 'normal_16', price_includes_vat: false },
                            ])
                          }
                          className="inline-flex items-center gap-1 text-xs font-medium text-brand-700 hover:underline"
                        >
                          <Plus className="w-3.5 h-3.5" /> Adicionar linha
                        </button>
                        <button
                          type="submit"
                          className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[40px]"
                        >
                          Guardar rascunho
                        </button>
                      </div>
                    </div>
                  </>
                )}
              </form>
            )}

            {/* Barra exportacao AT */}
            <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <p className="text-sm font-semibold text-slate-900">Documentos registados ({docs.length})</p>
              {perms?.can_export && (
                <div className="flex items-center gap-2">
                  <input
                    type="month"
                    value={atMonth}
                    onChange={(e) => setAtMonth(e.target.value)}
                    className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg min-h-[36px]"
                  />
                  <button
                    type="button"
                    onClick={() =>
                      void downloadProtectedFile(`/api/sales/export-at?month=${atMonth}`, `ost-exportacao-at-${atMonth}.csv`)
                    }
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-slate-800 border border-slate-300 rounded-lg hover:bg-slate-50 min-h-[36px]"
                  >
                    <Download className="w-3.5 h-3.5" />
                    Exportar AT (CSV)
                  </button>
                </div>
              )}
            </div>

            {loading ? (
              <LoadingRows rows={4} />
            ) : docs.length === 0 ? (
              <EmptyState title="Sem documentos de venda" description="Emita a primeira cotação, factura ou recibo acima." />
            ) : (
              <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="text-left px-4 py-3 font-semibold">Número / Tipo</th>
                      <th className="text-left px-4 py-3 font-semibold">Cliente</th>
                      <th className="text-left px-4 py-3 font-semibold">Data</th>
                      <th className="text-right px-4 py-3 font-semibold">Total</th>
                      <th className="text-right px-4 py-3 font-semibold">Pago</th>
                      <th className="text-left px-4 py-3 font-semibold">Estado</th>
                      <th className="text-right px-4 py-3 font-semibold">Acções</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {docs.map((d) => {
                      const remaining = Math.max(0, Number(d.grand_total) - Number(d.amount_paid));
                      return (
                        <tr key={d.id}>
                          <td className="px-4 py-3">
                            <p className="font-mono text-xs font-semibold text-slate-900">{d.doc_number ?? 'RASCUNHO'}</p>
                            <p className="text-xs text-slate-500">{SALES_DOC_LABELS[d.doc_type]}</p>
                          </td>
                          <td className="px-4 py-3 text-slate-800">{d.customer_name}</td>
                          <td className="px-4 py-3 text-xs text-slate-600 whitespace-nowrap">{formatDateMz(String(d.issue_date).slice(0, 10))}</td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums whitespace-nowrap">
                            {formatMzn(Number(d.grand_total))}
                            {d.currency && d.currency !== 'MZN' && (
                              <span className="block text-[10px] text-slate-500">{d.currency} (×{Number(d.fx_rate ?? 1)})</span>
                            )}
                          </td>
                          <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600 whitespace-nowrap">{formatMzn(Number(d.amount_paid))}</td>
                          <td className="px-4 py-3 text-xs">
                            {d.status === 'draft'
                              ? 'Rascunho'
                              : d.status === 'void_by_credit'
                              ? 'Anulado (NC)'
                              : d.payment_status === 'paid'
                              ? 'Pago'
                              : d.payment_status === 'partial'
                              ? 'Pago parcial'
                              : 'Emitido'}
                          </td>
                          <td className="px-4 py-3 text-right whitespace-nowrap space-x-2 text-xs">
                            {d.status === 'draft' && perms?.can_approve && (
                              <button
                                type="button"
                                onClick={() => void handleIssueDoc(d.id)}
                                className="font-semibold text-emerald-700 hover:underline"
                              >
                                Emitir
                              </button>
                            )}
                            {d.doc_type === 'cotacao' && perms?.can_create && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => void handleConvertDoc(d.id, 'guia_remessa')}
                                  className="inline-flex items-center gap-0.5 font-medium text-slate-700 hover:text-brand-800 hover:underline"
                                  title="Converter cotação em guia de remessa"
                                >
                                  <ArrowRightLeft className="w-3 h-3" /> Guia
                                </button>
                                <button
                                  type="button"
                                  onClick={() => void handleConvertDoc(d.id, 'factura')}
                                  className="inline-flex items-center gap-0.5 font-semibold text-brand-700 hover:underline"
                                  title="Converter cotação em factura"
                                >
                                  <ArrowRightLeft className="w-3 h-3" /> Factura
                                </button>
                              </>
                            )}
                            {d.doc_type === 'guia_remessa' && perms?.can_create && (
                              <button
                                type="button"
                                onClick={() => void handleConvertDoc(d.id, 'factura')}
                                className="inline-flex items-center gap-0.5 font-semibold text-brand-700 hover:underline"
                                title="Converter guia de remessa em factura"
                              >
                                <ArrowRightLeft className="w-3 h-3" /> Factura
                              </button>
                            )}
                            {d.status === 'issued' && remaining > 0.01 && perms?.can_edit && (
                              <button
                                type="button"
                                onClick={() => {
                                  setPayDoc(d);
                                  setPayForm({ ...payForm, amount: remaining.toFixed(2) });
                                }}
                                className="font-semibold text-brand-700 hover:underline"
                              >
                                Registar pago
                              </button>
                            )}
                            {d.status === 'issued' &&
                              ['factura', 'factura_recibo', 'talao_venda', 'nota_debito'].includes(d.doc_type) &&
                              perms?.can_approve && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    setCreditDoc(d);
                                    setCreditForm({
                                      mode: 'total',
                                      partial_amount: Number(d.grand_total).toFixed(2),
                                      issue_date: new Date().toISOString().slice(0, 10),
                                      reason: '',
                                      restore_stock: true,
                                      auto_issue: true,
                                    });
                                  }}
                                  className="inline-flex items-center gap-0.5 font-medium text-amber-800 hover:underline"
                                  title="Emitir nota de crédito ligada"
                                >
                                  <FileMinus2 className="w-3 h-3" /> Nota crédito
                                </button>
                              )}
                            <button
                              type="button"
                              onClick={() => setCalcModal(d.explanation_json as unknown as CalculationExplanation)}
                              className="text-slate-600 hover:underline"
                            >
                              Cálculo
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleOpenDocPdf(d.id)}
                              className="text-slate-800 hover:underline"
                            >
                              PDF
                            </button>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* TAB CLIENTES */}
        {activeTab === 'clientes' && (
          <div className="space-y-6">
            {(perms?.can_create || editingCustomerId) && (
              <form onSubmit={(e) => void handleCreateCustomer(e)} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Código</label>
                  <input type="text" required value={customerForm.code} onChange={(e) => setCustomerForm({ ...customerForm, code: e.target.value })} placeholder="CLI01" className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                </div>
                <div className="lg:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1">Nome / razão social</label>
                  <input type="text" required value={customerForm.name} onChange={(e) => setCustomerForm({ ...customerForm, name: e.target.value })} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">NUIT (9 díg.)</label>
                  <input type="text" maxLength={9} value={customerForm.nuit} onChange={(e) => setCustomerForm({ ...customerForm, nuit: e.target.value })} className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Prazo (dias)</label>
                  <input type="number" min="0" value={customerForm.payment_terms_days} onChange={(e) => setCustomerForm({ ...customerForm, payment_terms_days: e.target.value })} className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                </div>
                <div className="flex gap-2">
                  <button type="submit" className="flex-1 px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[40px]">
                    {editingCustomerId ? 'Guardar' : 'Adicionar'}
                  </button>
                  {editingCustomerId && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingCustomerId(null);
                        setCustomerForm({ code: '', name: '', nuit: '', email: '', phone: '', payment_terms_days: '30' });
                      }}
                      className="px-3 py-2 text-xs font-medium border border-slate-300 rounded-lg min-h-[40px]"
                    >
                      Cancelar
                    </button>
                  )}
                </div>
              </form>
            )}
            {customers.length === 0 ? (
              <EmptyState title="Sem clientes registados" description="Adicione clientes com NUIT para emitir facturas." />
            ) : (
              <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="text-left px-4 py-3 font-semibold">Código</th>
                      <th className="text-left px-4 py-3 font-semibold">Nome</th>
                      <th className="text-left px-4 py-3 font-semibold">NUIT</th>
                      <th className="text-right px-4 py-3 font-semibold">Prazo pagamento</th>
                      <th className="text-left px-4 py-3 font-semibold">Estado</th>
                      {perms?.can_edit && <th className="text-right px-4 py-3 font-semibold">Acções</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {customers.map((c) => (
                      <tr key={c.id} className={c.is_active === false ? 'opacity-60' : ''}>
                        <td className="px-4 py-3 font-mono text-xs">{c.code}</td>
                        <td className="px-4 py-3 font-medium text-slate-900">{c.name}</td>
                        <td className="px-4 py-3 font-mono text-xs text-slate-600">{c.nuit ?? '—'}</td>
                        <td className="px-4 py-3 text-right text-xs text-slate-700">{c.payment_terms_days} dias</td>
                        <td className="px-4 py-3 text-xs">{c.is_active === false ? 'Inactivo' : 'Activo'}</td>
                        {perms?.can_edit && (
                          <td className="px-4 py-3 text-right whitespace-nowrap space-x-2 text-xs">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingCustomerId(c.id);
                                setCustomerForm({
                                  code: c.code,
                                  name: c.name,
                                  nuit: c.nuit ?? '',
                                  email: c.email ?? '',
                                  phone: c.phone ?? '',
                                  payment_terms_days: String(c.payment_terms_days),
                                });
                              }}
                              className="font-medium text-brand-700 hover:underline"
                            >
                              Editar
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleToggleCustomerActive(c)}
                              className="text-slate-600 hover:underline"
                            >
                              {c.is_active === false ? 'Reactivar' : 'Desactivar'}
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
        )}

        {/* TAB CONTA CORRENTE */}
        {activeTab === 'conta_corrente' && (
          <div className="space-y-5">
            {customers.length === 0 ? (
              <EmptyState title="Sem clientes registados" description="Registe clientes para consultar o extracto de conta corrente." />
            ) : (
              <>
                <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                  <div className="flex items-center gap-3">
                    <label className="text-xs font-medium text-slate-700">Cliente:</label>
                    <select
                      value={statementCustomerId}
                      onChange={(e) => setStatementCustomerId(e.target.value)}
                      className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]"
                    >
                      {customers.map((c) => (
                        <option key={c.id} value={c.id}>{c.code} — {c.name}</option>
                      ))}
                    </select>
                  </div>
                  {statement && (
                    <button
                      type="button"
                      onClick={() => window.print()}
                      className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-slate-800 border border-slate-300 rounded-lg hover:bg-slate-50 min-h-[38px]"
                    >
                      <Printer className="w-3.5 h-3.5" /> Imprimir extracto
                    </button>
                  )}
                </div>

                {statement && (
                  <>
                    <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
                      <div className="bg-white border border-slate-200 rounded-xl p-4">
                        <p className="text-xs text-slate-500">Total facturado (Débito)</p>
                        <p className="mt-1 font-mono text-lg font-semibold text-slate-900">{formatMzn(statement.totalDebit)}</p>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-xl p-4">
                        <p className="text-xs text-slate-500">Total recebido / NC (Crédito)</p>
                        <p className="mt-1 font-mono text-lg font-semibold text-emerald-700">{formatMzn(statement.totalCredit)}</p>
                      </div>
                      <div className="bg-white border border-slate-200 rounded-xl p-4">
                        <p className="text-xs text-slate-500">Saldo corrente</p>
                        <p className={`mt-1 font-mono text-lg font-bold ${statement.currentBalance > 0.01 ? 'text-amber-700' : 'text-slate-900'}`}>
                          {formatMzn(statement.currentBalance)}
                        </p>
                      </div>
                    </div>

                    {statement.lines.length === 0 ? (
                      <EmptyState title="Sem movimentos" description="Este cliente ainda não possui documentos emitidos ou pagamentos." />
                    ) : (
                      <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                        <table className="w-full text-sm">
                          <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                            <tr>
                              <th className="text-left px-4 py-3 font-semibold">Data</th>
                              <th className="text-left px-4 py-3 font-semibold">Referência</th>
                              <th className="text-left px-4 py-3 font-semibold">Movimento</th>
                              <th className="text-right px-4 py-3 font-semibold">Débito</th>
                              <th className="text-right px-4 py-3 font-semibold">Crédito</th>
                              <th className="text-right px-4 py-3 font-semibold">Saldo</th>
                            </tr>
                          </thead>
                          <tbody className="divide-y divide-slate-100">
                            {statement.lines.map((l) => (
                              <tr key={l.id}>
                                <td className="px-4 py-2.5 text-xs whitespace-nowrap">{formatDateMz(l.date)}</td>
                                <td className="px-4 py-2.5 font-mono text-xs">{l.reference}</td>
                                <td className="px-4 py-2.5 text-xs text-slate-700">{l.description}</td>
                                <td className="px-4 py-2.5 text-right font-mono text-xs">{l.debit > 0 ? formatMzn(l.debit) : '—'}</td>
                                <td className="px-4 py-2.5 text-right font-mono text-xs text-emerald-700">{l.credit > 0 ? formatMzn(l.credit) : '—'}</td>
                                <td className="px-4 py-2.5 text-right font-mono text-xs font-semibold">{formatMzn(l.runningBalance)}</td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    )}
                  </>
                )}
              </>
            )}
          </div>
        )}

        {/* TAB CATALOGO */}
        {activeTab === 'catalogo' && (
          <div className="space-y-6">
            {(perms?.can_create || editingItemId) && (
              <form onSubmit={(e) => void handleCreateItem(e)} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-8 gap-3 items-end">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Código</label>
                  <input type="text" required value={itemForm.code} onChange={(e) => setItemForm({ ...itemForm, code: e.target.value })} placeholder="ART01" className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                </div>
                <div className="lg:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 mb-1">Descrição</label>
                  <input type="text" required value={itemForm.name} onChange={(e) => setItemForm({ ...itemForm, name: e.target.value })} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Cód. barras</label>
                  <input type="text" value={itemForm.barcode} onChange={(e) => setItemForm({ ...itemForm, barcode: e.target.value })} placeholder="EAN-13" className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Categoria</label>
                  <input type="text" value={itemForm.category} onChange={(e) => setItemForm({ ...itemForm, category: e.target.value })} placeholder="Bebidas" className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Tipo</label>
                  <select value={itemForm.item_kind} onChange={(e) => setItemForm({ ...itemForm, item_kind: e.target.value as 'produto' | 'servico' })} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                    <option value="produto">Produto (stock)</option>
                    <option value="servico">Serviço</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Preço venda</label>
                  <input type="number" step="0.01" min="0" required value={itemForm.unit_price} onChange={(e) => setItemForm({ ...itemForm, unit_price: e.target.value })} className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                </div>
                <div className="flex gap-1.5">
                  <button type="submit" className="flex-1 px-3 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[40px]">
                    {editingItemId ? 'Guardar' : 'Adicionar'}
                  </button>
                  {editingItemId && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingItemId(null);
                        setItemForm({
                          code: '', barcode: '', category: '', name: '', item_kind: 'produto', unit: 'un', unit_price: '',
                          tax_code: isIspc ? 'ispc_nao_sujeito' : 'normal_16', exemption_reason: '', track_stock: true, min_stock: '0',
                        });
                      }}
                      className="px-2.5 py-2 text-xs border border-slate-300 rounded-lg min-h-[40px]"
                    >
                      ✕
                    </button>
                  )}
                </div>
              </form>
            )}
            {items.length === 0 ? (
              <EmptyState title="Sem produtos ou serviços" description="Registe o seu catálogo para acelerar vendas, compras e controlo de stock." />
            ) : (
              <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="text-left px-4 py-3 font-semibold">Código / Barras</th>
                      <th className="text-left px-4 py-3 font-semibold">Descrição</th>
                      <th className="text-left px-4 py-3 font-semibold">Categoria</th>
                      <th className="text-left px-4 py-3 font-semibold">Tipo</th>
                      <th className="text-left px-4 py-3 font-semibold">Imposto</th>
                      <th className="text-right px-4 py-3 font-semibold">Preço venda</th>
                      <th className="text-right px-4 py-3 font-semibold">Custo médio</th>
                      <th className="text-left px-4 py-3 font-semibold">Estado</th>
                      {perms?.can_edit && <th className="text-right px-4 py-3 font-semibold">Acções</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {items.map((it) => (
                      <tr key={it.id} className={it.is_active === false ? 'opacity-60' : ''}>
                        <td className="px-4 py-3">
                          <p className="font-mono text-xs">{it.code}</p>
                          {it.barcode && <p className="font-mono text-[10px] text-slate-500">{it.barcode}</p>}
                        </td>
                        <td className="px-4 py-3 font-medium text-slate-900">{it.name}</td>
                        <td className="px-4 py-3 text-xs text-slate-600">{it.category ?? '—'}</td>
                        <td className="px-4 py-3 text-xs text-slate-600">{it.item_kind === 'produto' ? 'Produto' : 'Serviço'}</td>
                        <td className="px-4 py-3 text-xs text-slate-600">{TAX_CODE_LABELS[it.tax_code]}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums">{formatMzn(Number(it.unit_price))}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-600">{formatMzn(Number(it.cost_price))}</td>
                        <td className="px-4 py-3 text-xs">{it.is_active === false ? 'Inactivo' : 'Activo'}</td>
                        {perms?.can_edit && (
                          <td className="px-4 py-3 text-right whitespace-nowrap space-x-2 text-xs">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingItemId(it.id);
                                setItemForm({
                                  code: it.code,
                                  barcode: it.barcode ?? '',
                                  category: it.category ?? '',
                                  name: it.name,
                                  item_kind: it.item_kind,
                                  unit: it.unit,
                                  unit_price: String(Number(it.unit_price)),
                                  tax_code: it.tax_code,
                                  exemption_reason: '',
                                  track_stock: it.track_stock,
                                  min_stock: String(Number(it.min_stock)),
                                });
                              }}
                              className="font-medium text-brand-700 hover:underline"
                            >
                              Editar
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleToggleItemActive(it)}
                              className="text-slate-600 hover:underline"
                            >
                              {it.is_active === false ? 'Reactivar' : 'Desactivar'}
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
        )}

        {/* TAB ANTIGUIDADE */}
        {activeTab === 'antiguidade' && aging && (
          <div className="space-y-5">
            <div className="grid grid-cols-2 lg:grid-cols-5 gap-3">
              {(['corrente', '1-30', '31-60', '61-90', '>90'] as const).map((b) => (
                <div key={b} className="bg-white border border-slate-200 rounded-xl p-4">
                  <p className="text-xs text-slate-500">{b === 'corrente' ? 'A vencer' : `${b} dias atraso`}</p>
                  <p className={`mt-1 font-mono tabular-nums text-lg font-semibold ${b === '>90' && aging.buckets[b] > 0 ? 'text-red-700' : 'text-slate-900'}`}>
                    {formatMzn(aging.buckets[b])}
                  </p>
                </div>
              ))}
            </div>
            {aging.items.length === 0 ? (
              <EmptyState title="Sem saldos em aberto" description="Todas as facturas emitidas encontram-se liquidadas." />
            ) : (
              <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="text-left px-4 py-3 font-semibold">Documento</th>
                      <th className="text-left px-4 py-3 font-semibold">Cliente</th>
                      <th className="text-left px-4 py-3 font-semibold">Vencimento</th>
                      <th className="text-left px-4 py-3 font-semibold">Escalão</th>
                      <th className="text-right px-4 py-3 font-semibold">Em dívida</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {aging.items.map((item) => (
                      <tr key={item.id}>
                        <td className="px-4 py-3 font-mono text-xs">{item.doc_number}</td>
                        <td className="px-4 py-3">{item.customer_name}</td>
                        <td className="px-4 py-3 text-xs">{formatDateMz(String(item.due_date).slice(0, 10))}</td>
                        <td className="px-4 py-3 text-xs">{item.bucket}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold">{formatMzn(item.balance)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}

        {/* TAB RECORRENTES */}
        {activeTab === 'recorrentes' && (
          <div className="space-y-6">
            {(perms?.can_create || editingRecId) && customers.length > 0 && (
              <form onSubmit={(e) => void handleCreateRecurring(e)} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Cliente</label>
                  <select value={recForm.customer_id} onChange={(e) => setRecForm({ ...recForm, customer_id: e.target.value })} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                    {customers.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Descrição</label>
                  <input type="text" required value={recForm.description} onChange={(e) => setRecForm({ ...recForm, description: e.target.value })} placeholder="Mensalidade de manutenção" className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Frequência</label>
                  <select value={recForm.frequency} onChange={(e) => setRecForm({ ...recForm, frequency: e.target.value as 'monthly' | 'quarterly' | 'annual' })} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                    <option value="monthly">Mensal</option>
                    <option value="quarterly">Trimestral</option>
                    <option value="annual">Anual</option>
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Valor (MZN)</label>
                  <input type="number" step="0.01" min="0.01" required value={recForm.amount} onChange={(e) => setRecForm({ ...recForm, amount: e.target.value })} className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                </div>
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Próxima data</label>
                  <input type="date" required value={recForm.next_run_date} onChange={(e) => setRecForm({ ...recForm, next_run_date: e.target.value })} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                </div>
                <div className="flex gap-2">
                  <button type="submit" className="flex-1 px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[40px]">
                    {editingRecId ? 'Guardar' : 'Criar plano'}
                  </button>
                  {editingRecId && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingRecId(null);
                        setRecForm({ ...recForm, description: '', amount: '' });
                      }}
                      className="px-3 py-2 text-xs border border-slate-300 rounded-lg min-h-[40px]"
                    >
                      Cancelar
                    </button>
                  )}
                </div>
              </form>
            )}
            {perms?.can_create && recurring.length > 0 && (
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={() => void handleRunDueRecurring()}
                  className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg hover:bg-slate-800 min-h-[40px]"
                >
                  <Repeat className="w-3.5 h-3.5" /> Gerar facturas vencidas
                </button>
              </div>
            )}
            {recurring.length === 0 ? (
              <EmptyState title="Sem facturas recorrentes" description="Configure avenças mensais, trimestrais ou anuais." />
            ) : (
              <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="text-left px-4 py-3 font-semibold">Cliente</th>
                      <th className="text-left px-4 py-3 font-semibold">Descrição</th>
                      <th className="text-left px-4 py-3 font-semibold">Frequência</th>
                      <th className="text-left px-4 py-3 font-semibold">Próxima data</th>
                      <th className="text-left px-4 py-3 font-semibold">Estado</th>
                      {perms?.can_edit && <th className="text-right px-4 py-3 font-semibold">Acções</th>}
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {recurring.map((r) => (
                      <tr key={r.id} className={!r.is_active ? 'opacity-60' : ''}>
                        <td className="px-4 py-3">{r.customer_name}</td>
                        <td className="px-4 py-3 font-medium text-slate-900">{r.description}</td>
                        <td className="px-4 py-3 text-xs">{r.frequency === 'monthly' ? 'Mensal' : r.frequency === 'quarterly' ? 'Trimestral' : 'Anual'}</td>
                        <td className="px-4 py-3 font-mono text-xs">{formatDateMz(String(r.next_run_date).slice(0, 10))}</td>
                        <td className="px-4 py-3 text-xs">{r.is_active ? 'Activo' : 'Pausado'}</td>
                        {perms?.can_edit && (
                          <td className="px-4 py-3 text-right whitespace-nowrap space-x-2 text-xs">
                            <button
                              type="button"
                              onClick={() => {
                                setEditingRecId(r.id);
                                const firstLine = Array.isArray(r.lines_json) ? r.lines_json[0] : undefined;
                                setRecForm({
                                  customer_id: r.customer_id ?? customers[0]?.id ?? '',
                                  frequency: (r.frequency as 'monthly' | 'quarterly' | 'annual') || 'monthly',
                                  next_run_date: String(r.next_run_date).slice(0, 10),
                                  description: r.description,
                                  amount: firstLine?.unit_price ? String(Number(firstLine.unit_price)) : '',
                                });
                              }}
                              className="font-medium text-brand-700 hover:underline"
                            >
                              Editar
                            </button>
                            <button
                              type="button"
                              onClick={() => void handleToggleRecurringActive(r)}
                              className="text-slate-600 hover:underline"
                            >
                              {r.is_active ? 'Pausar' : 'Reactivar'}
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
        )}

        {/* TAB SERIES DOCUMENTAIS */}
        {activeTab === 'series' && (
          <div className="space-y-6">
            <StateBanner
              tone="info"
              message="Configure séries independentes por tipo de documento, filial ou ano fiscal (ex.: FT A/2027/00001). Quando nenhuma série padrão estiver activa, o sistema usa a numeração sequencial automática."
            />
            {perms?.can_approve && (
              <form onSubmit={(e) => void handleCreateSeries(e)} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
                <select value={seriesForm.doc_type} onChange={(e) => setSeriesForm({ ...seriesForm, doc_type: e.target.value as SalesDocType })} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                  {SALES_DOC_TYPES.map((dt) => <option key={dt} value={dt}>{SALES_DOC_LABELS[dt]}</option>)}
                </select>
                <input type="text" required maxLength={12} value={seriesForm.series_code} onChange={(e) => setSeriesForm({ ...seriesForm, series_code: e.target.value.toUpperCase() })} placeholder="Código (ex.: A, MAT)" className="px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                <input type="text" value={seriesForm.description} onChange={(e) => setSeriesForm({ ...seriesForm, description: e.target.value })} placeholder="Descrição / filial" className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                <input type="number" min="2020" max="2100" required value={seriesForm.fiscal_year} onChange={(e) => setSeriesForm({ ...seriesForm, fiscal_year: e.target.value })} className="px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                <label className="flex items-center gap-2 text-xs text-slate-700 min-h-[40px]">
                  <input type="checkbox" checked={seriesForm.is_default} onChange={(e) => setSeriesForm({ ...seriesForm, is_default: e.target.checked })} />
                  Série padrão
                </label>
                <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg min-h-[40px]">Criar série</button>
              </form>
            )}
            {seriesList.length === 0 ? (
              <EmptyState title="Sem séries configuradas" description="Crie séries personalizadas para separar filiais, lojas ou exercícios fiscais." />
            ) : (
              <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="text-left px-4 py-3 font-semibold">Tipo</th>
                      <th className="text-left px-4 py-3 font-semibold">Série / Ano</th>
                      <th className="text-left px-4 py-3 font-semibold">Descrição</th>
                      <th className="text-right px-4 py-3 font-semibold">Último n.º</th>
                      <th className="text-left px-4 py-3 font-semibold">Estado</th>
                      <th className="text-right px-4 py-3 font-semibold">Acções</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {seriesList.map((s) => (
                      <tr key={s.id}>
                        <td className="px-4 py-3 text-xs">{SALES_DOC_LABELS[s.doc_type]}</td>
                        <td className="px-4 py-3 font-mono font-semibold">{s.series_code}/{s.fiscal_year}</td>
                        <td className="px-4 py-3 text-slate-700">{s.description ?? '—'}</td>
                        <td className="px-4 py-3 text-right font-mono">{s.last_number}</td>
                        <td className="px-4 py-3 text-xs">
                          {s.is_active ? (s.is_default ? 'Activa (Padrão)' : 'Activa') : 'Inactiva'}
                        </td>
                        <td className="px-4 py-3 text-right space-x-2 text-xs">
                          {perms?.can_approve && !s.is_default && s.is_active && (
                            <button type="button" onClick={() => void handleToggleSeries(s, { is_default: true })} className="font-medium text-brand-700 hover:underline">Tornar padrão</button>
                          )}
                          {perms?.can_approve && (
                            <button type="button" onClick={() => void handleToggleSeries(s, { is_active: !s.is_active })} className="text-slate-600 hover:underline">
                              {s.is_active ? 'Desactivar' : 'Activar'}
                            </button>
                          )}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>

      {/* Modal Nota de Crédito ligada */}
      {creditDoc && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4 print:hidden">
          <form onSubmit={(e) => void handleIssueCreditNote(e)} className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Nota de crédito — {creditDoc.doc_number}</h3>
              <button type="button" onClick={() => setCreditDoc(null)}><X className="w-4 h-4 text-slate-500" /></button>
            </div>
            <div className="space-y-3 text-sm">
              <div className="grid grid-cols-2 gap-2">
                <button
                  type="button"
                  onClick={() => setCreditForm({ ...creditForm, mode: 'total' })}
                  className={`px-3 py-2 text-xs font-semibold rounded-lg border ${creditForm.mode === 'total' ? 'bg-brand-50 border-brand-700 text-brand-800' : 'border-slate-300 text-slate-600'}`}
                >
                  Anulação total ({formatMzn(Number(creditDoc.grand_total))})
                </button>
                <button
                  type="button"
                  onClick={() => setCreditForm({ ...creditForm, mode: 'parcial' })}
                  className={`px-3 py-2 text-xs font-semibold rounded-lg border ${creditForm.mode === 'parcial' ? 'bg-brand-50 border-brand-700 text-brand-800' : 'border-slate-300 text-slate-600'}`}
                >
                  Rectificação parcial
                </button>
              </div>
              {creditForm.mode === 'parcial' && (
                <div>
                  <label className="block text-xs font-medium text-slate-700 mb-1">Valor parcial (MZN)</label>
                  <input type="number" step="0.01" min="0.01" max={Number(creditDoc.grand_total)} required value={creditForm.partial_amount} onChange={(e) => setCreditForm({ ...creditForm, partial_amount: e.target.value })} className="w-full px-3 py-2 font-mono border border-slate-300 rounded-lg" />
                </div>
              )}
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Data de emissão</label>
                <input type="date" required value={creditForm.issue_date} onChange={(e) => setCreditForm({ ...creditForm, issue_date: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Motivo legal da nota de crédito</label>
                <input type="text" required minLength={3} value={creditForm.reason} onChange={(e) => setCreditForm({ ...creditForm, reason: e.target.value })} placeholder="Ex.: Devolução de mercadoria, erro de facturação" className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
              </div>
              {creditForm.mode === 'total' && (
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input type="checkbox" checked={creditForm.restore_stock} onChange={(e) => setCreditForm({ ...creditForm, restore_stock: e.target.checked })} />
                  Repor stock e reverter CMV automaticamente
                </label>
              )}
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input type="checkbox" checked={creditForm.auto_issue} onChange={(e) => setCreditForm({ ...creditForm, auto_issue: e.target.checked })} />
                Emitir imediatamente (lançar na contabilidade)
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setCreditDoc(null)} className="px-4 py-2 text-xs border border-slate-300 rounded-lg">Cancelar</button>
              <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-amber-700 rounded-lg">Confirmar nota de crédito</button>
            </div>
          </form>
        </div>
      )}

      {/* Modal pagamento */}
      {payDoc && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4 print:hidden">
          <form onSubmit={(e) => void handleRecordPayment(e)} className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Registar pagamento — {payDoc.doc_number}</h3>
              <button type="button" onClick={() => setPayDoc(null)}><X className="w-4 h-4 text-slate-500" /></button>
            </div>
            <div className="space-y-3 text-sm">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Data</label>
                <input type="date" required value={payForm.payment_date} onChange={(e) => setPayForm({ ...payForm, payment_date: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Valor (MZN)</label>
                <input type="number" step="0.01" min="0.01" required value={payForm.amount} onChange={(e) => setPayForm({ ...payForm, amount: e.target.value })} className="w-full px-3 py-2 font-mono border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Método</label>
                <select value={payForm.method} onChange={(e) => setPayForm({ ...payForm, method: e.target.value as typeof payForm.method })} className="w-full px-3 py-2 border border-slate-300 rounded-lg">
                  <option value="transferencia">Transferência bancária</option>
                  <option value="mpesa">M-Pesa</option>
                  <option value="emola">e-Mola</option>
                  <option value="mkesh">mKesh</option>
                  <option value="numerario">Numerário</option>
                  <option value="cartao">POS / Cartão</option>
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Referência</label>
                <input type="text" value={payForm.reference} onChange={(e) => setPayForm({ ...payForm, reference: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setPayDoc(null)} className="px-4 py-2 text-xs border border-slate-300 rounded-lg">Cancelar</button>
              <button type="submit" className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg">
                <CheckCircle2 className="w-3.5 h-3.5" /> Confirmar
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Printable PDF preview */}
      {printableDoc && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 p-4 flex items-center justify-center print:static print:bg-white print:p-0">
          <div className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-2xl overflow-hidden print:border-0 print:shadow-none print:max-w-none">
            <div className="px-6 py-4 border-b border-slate-200 flex items-center justify-between print:hidden">
              <h3 className="text-base font-semibold text-slate-900">
                {SALES_DOC_LABELS[printableDoc.document.doc_type]} {printableDoc.document.doc_number ?? '(Rascunho)'}
              </h3>
              <div className="flex items-center gap-2">
                <button type="button" onClick={() => window.print()} className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-brand-700 rounded-lg">
                  <Printer className="w-3.5 h-3.5" /> Imprimir / PDF
                </button>
                <button type="button" onClick={() => setPrintableDoc(null)}><X className="w-4 h-4 text-slate-500" /></button>
              </div>
            </div>
            <div className="p-6 space-y-4 text-xs">
              <div className="flex justify-between border-b border-slate-200 pb-3">
                <div>
                  <p className="font-display text-lg font-bold text-slate-900">{printableDoc.document.company_name}</p>
                  <p className="text-slate-600">NUIT: {printableDoc.document.company_nuit} · {printableDoc.document.company_address ?? ''} {printableDoc.document.company_province ?? ''}</p>
                </div>
                <div className="text-right">
                  <p className="font-semibold text-slate-900">{SALES_DOC_LABELS[printableDoc.document.doc_type]}</p>
                  <p className="font-mono font-bold text-slate-900">{printableDoc.document.doc_number ?? 'RASCUNHO'}</p>
                  <p className="text-slate-600">Emissão: {formatDateMz(String(printableDoc.document.issue_date).slice(0, 10))}</p>
                </div>
              </div>
              <div>
                <p className="text-slate-500">Cliente</p>
                <p className="font-semibold text-slate-900">{printableDoc.document.customer_name}</p>
                <p className="text-slate-600">NUIT: {printableDoc.document.customer_nuit ?? '—'}</p>
              </div>
              <table className="w-full border border-slate-200">
                <thead className="bg-slate-50 border-b border-slate-200">
                  <tr>
                    <th className="text-left px-3 py-2">Descrição</th>
                    <th className="text-right px-3 py-2">Qtd.</th>
                    <th className="text-right px-3 py-2">Preço un.</th>
                    <th className="text-right px-3 py-2">IVA %</th>
                    <th className="text-right px-3 py-2">Total</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {printableDoc.lines.map((l) => (
                    <tr key={l.id}>
                      <td className="px-3 py-2">
                        {l.description}
                        {l.exemption_reason ? <p className="text-[10px] text-slate-500">{l.exemption_reason}</p> : null}
                      </td>
                      <td className="px-3 py-2 text-right font-mono">{Number(l.quantity)}</td>
                      <td className="px-3 py-2 text-right font-mono">{formatMzn(Number(l.unit_price))}</td>
                      <td className="px-3 py-2 text-right font-mono">{Number(l.tax_rate_percent)}%</td>
                      <td className="px-3 py-2 text-right font-mono">{formatMzn(Number(l.line_total))}</td>
                    </tr>
                  ))}
                </tbody>
                <tfoot className="bg-slate-50 border-t border-slate-200 text-xs">
                  {(() => {
                    const totalDiscount = printableDoc.lines.reduce((s, l) => s + Number(l.discount_amount ?? 0), 0);
                    const vatByRate = new Map<number, number>();
                    for (const l of printableDoc.lines) {
                      const rate = Number(l.tax_rate_percent ?? 0);
                      const vat = Number(l.line_vat ?? 0);
                      if (vat > 0) {
                        vatByRate.set(rate, (vatByRate.get(rate) ?? 0) + vat);
                      }
                    }
                    const currency = printableDoc.document.currency || 'MZN';
                    const fxRate = Number(printableDoc.document.fx_rate ?? 1);
                    const formatDocVal = (v: number) =>
                      currency === 'MZN'
                        ? formatMzn(v)
                        : `${v.toLocaleString('pt-MZ', { minimumFractionDigits: 2, maximumFractionDigits: 2 })} ${currency}`;
                    const grandTotal = Number(printableDoc.document.grand_total);
                    const amountPaid = Number(printableDoc.document.amount_paid ?? 0);
                    const balance = Math.max(0, grandTotal - amountPaid);
                    return (
                      <>
                        <tr>
                          <td colSpan={4} className="px-3 py-1.5 text-right text-slate-600">Subtotal (base tributável)</td>
                          <td className="px-3 py-1.5 text-right font-mono">{formatDocVal(Number(printableDoc.document.subtotal))}</td>
                        </tr>
                        {totalDiscount > 0.005 && (
                          <tr>
                            <td colSpan={4} className="px-3 py-1.5 text-right text-slate-600">Descontos</td>
                            <td className="px-3 py-1.5 text-right font-mono">−{formatDocVal(totalDiscount)}</td>
                          </tr>
                        )}
                        {printableDoc.document.company_tax_regime === 'ispc' ? (
                          <tr>
                            <td colSpan={4} className="px-3 py-1.5 text-right text-slate-600">IVA (Regime ISPC — não sujeito)</td>
                            <td className="px-3 py-1.5 text-right font-mono">{formatDocVal(0)}</td>
                          </tr>
                        ) : vatByRate.size > 0 ? (
                          Array.from(vatByRate.entries())
                            .sort((a, b) => a[0] - b[0])
                            .map(([rate, amt]) => (
                              <tr key={rate}>
                                <td colSpan={4} className="px-3 py-1.5 text-right text-slate-600">IVA ({rate}%)</td>
                                <td className="px-3 py-1.5 text-right font-mono">{formatDocVal(amt)}</td>
                              </tr>
                            ))
                        ) : (
                          <tr>
                            <td colSpan={4} className="px-3 py-1.5 text-right text-slate-600">IVA</td>
                            <td className="px-3 py-1.5 text-right font-mono">{formatDocVal(Number(printableDoc.document.tax_total))}</td>
                          </tr>
                        )}
                        <tr className="bg-brand-50 border-t border-brand-200 font-bold text-slate-900">
                          <td colSpan={4} className="px-3 py-2 text-right">Total geral</td>
                          <td className="px-3 py-2 text-right font-mono">{formatDocVal(grandTotal)}</td>
                        </tr>
                        {currency !== 'MZN' && fxRate > 0 && (
                          <tr className="bg-slate-50 text-[11px] text-slate-600">
                            <td colSpan={4} className="px-3 py-1.5 text-right">
                              Contravalor em MZN (câmbio 1 {currency} = {fxRate} MZN)
                            </td>
                            <td className="px-3 py-1.5 text-right font-mono">
                              {formatMzn(Number(printableDoc.document.grand_total_mzn ?? grandTotal * fxRate))}
                            </td>
                          </tr>
                        )}
                        {amountPaid > 0.005 && (
                          <>
                            <tr>
                              <td colSpan={4} className="px-3 py-1.5 text-right text-emerald-700">Total pago</td>
                              <td className="px-3 py-1.5 text-right font-mono text-emerald-700">{formatDocVal(amountPaid)}</td>
                            </tr>
                            {balance > 0.01 && (
                              <tr className="font-semibold text-amber-800">
                                <td colSpan={4} className="px-3 py-1.5 text-right">Saldo em dívida</td>
                                <td className="px-3 py-1.5 text-right font-mono">{formatDocVal(balance)}</td>
                              </tr>
                            )}
                          </>
                        )}
                      </>
                    );
                  })()}
                </tfoot>
              </table>
              <p className="text-[11px] text-slate-500">
                Regime: {printableDoc.document.company_tax_regime === 'ispc' ? 'ISPC (Lei 9/2025 — sem IVA)' : 'Geral (Lei 10/2025 — IVA)'} · Documento gerado por OST Business360.
              </p>
            </div>
          </div>
        </div>
      )}

      <CalculationModal explanation={calcModal} onClose={() => setCalcModal(null)} />
    </div>
  );
}
