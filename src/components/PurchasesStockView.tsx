import { useCallback, useEffect, useState, type FormEvent } from 'react';
import {
  CalendarClock,
  CheckCircle2,
  ClipboardList,
  PackageCheck,
  PieChart,
  Printer,
  RotateCcw,
  ScrollText,
  ShoppingBag,
  Truck,
  Upload,
  X,
} from 'lucide-react';
import {
  PURCHASE_DOC_LABELS,
  PURCHASE_DOC_TYPES,
  STOCK_MOVEMENT_LABELS,
  TAX_CODES,
  TAX_CODE_LABELS,
  type PurchaseDocType,
  type StockMovementType,
  type TaxCode,
} from '../../shared/commercialSchemas.ts';
import { calculateInventoryVariance } from '../../shared/erpCoreEngine.ts';
import type { CalculationExplanation, SessionContext } from '../../shared/types.ts';
import { formatDateMz, formatMzn } from '../../shared/mozambiqueTaxEngine.ts';
import { apiRequest } from '../lib/api.ts';
import { CalculationModal, EmptyState, LoadingRows, SectionHeader, StateBanner } from './ui.tsx';

export type PurchasesTab = 'documentos' | 'encomendas' | 'fornecedores' | 'conta_corrente' | 'orcamentos' | 'stock' | 'lotes' | 'inventario';

interface SupplierStatementData {
  supplier: { id: string; code: string; name: string; nuit: string | null };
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

interface SupplierRow {
  id: string;
  code: string;
  name: string;
  nuit: string | null;
  email?: string | null;
  phone?: string | null;
  is_vat_registered: boolean;
  is_unregistered_individual: boolean;
  default_wht_rate: string;
  is_active?: boolean;
}

interface CatalogItemRow {
  id: string;
  code: string;
  name: string;
  item_kind: 'produto' | 'servico';
  unit: string;
  cost_price: string;
  track_stock: boolean;
  min_stock: string;
}

interface PurchaseDocRow {
  id: string;
  doc_type: PurchaseDocType;
  supplier_name: string;
  supplier_doc_number: string | null;
  category: string;
  status: 'draft' | 'approved' | 'paid';
  issue_date: string;
  subtotal: string;
  deductible_vat: string;
  wht_rate_percent: string;
  wht_amount: string;
  net_payable: string;
  attachment_name: string | null;
  warnings_json: string[];
  explanation_json: Record<string, unknown>;
}

interface BudgetRow {
  id: string;
  category: string;
  period_year: number;
  monthly_limit: string;
  spent_year: string;
}

interface StockOverview {
  warehouses: Array<{ id: string; code: string; name: string; is_default: boolean }>;
  balances: Array<{
    id: string;
    warehouse_name: string;
    item_code: string;
    item_name: string;
    unit: string;
    qty_on_hand: string;
    avg_unit_cost: string;
    min_stock: string;
  }>;
  movements: Array<{
    id: string;
    movement_type: StockMovementType;
    warehouse_name: string;
    item_code: string;
    item_name: string;
    quantity: string;
    avg_cost_after: string;
    reference: string | null;
    created_at: string;
  }>;
}

interface PurchaseOrderRow {
  id: string;
  order_number: string;
  supplier_name: string;
  warehouse_name: string | null;
  order_date: string;
  expected_date: string | null;
  status: 'draft' | 'approved' | 'partial_received' | 'received' | 'invoiced';
  grand_total: string;
  lines: Array<{
    id: string;
    item_id: string | null;
    description: string;
    qty_ordered: string;
    qty_received: string;
    unit_price: string;
  }>;
}

interface StockLotRow {
  id: string;
  item_code: string;
  item_name: string;
  warehouse_name: string;
  unit: string;
  lot_number: string;
  expiry_date: string | null;
  qty_on_hand: string;
  unit_cost: string;
}

interface InventoryRow {
  id: string;
  inventory_number: string;
  warehouse_name: string;
  inventory_date: string;
  status: 'draft' | 'posted';
  line_count: number;
  total_variance_value: string;
}

interface InventoryDetail {
  inventory: { id: string; inventory_number: string; warehouse_name: string; inventory_date: string; status: 'draft' | 'posted'; total_variance_value: string };
  lines: Array<{
    id: string;
    item_code: string;
    item_name: string;
    unit: string;
    expected_qty: string;
    counted_qty: string | null;
    unit_cost: string;
    variance_qty: string;
    variance_value: string;
  }>;
}

export function PurchasesStockView({
  session,
  activeTab,
  onTabChange,
}: {
  session: SessionContext;
  activeTab: PurchasesTab;
  onTabChange: (tab: PurchasesTab) => void;
}) {
  const perms = session.permissions?.compras;
  const [loading, setLoading] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error' | 'warning' | 'info'; text: string } | null>(null);
  const [calcModal, setCalcModal] = useState<CalculationExplanation | null>(null);

  const [suppliers, setSuppliers] = useState<SupplierRow[]>([]);
  const [items, setItems] = useState<CatalogItemRow[]>([]);
  const [docs, setDocs] = useState<PurchaseDocRow[]>([]);
  const [budgets, setBudgets] = useState<BudgetRow[]>([]);
  const [stock, setStock] = useState<StockOverview | null>(null);
  const [statementSupplierId, setStatementSupplierId] = useState('');
  const [statement, setStatement] = useState<SupplierStatementData | null>(null);

  const [supForm, setSupForm] = useState({
    code: '', name: '', nuit: '', is_vat_registered: true, is_unregistered_individual: false, default_wht_rate: '0',
  });
  const [editingSupId, setEditingSupId] = useState<string | null>(null);
  const [docForm, setDocForm] = useState({
    doc_type: 'factura_compra' as PurchaseDocType,
    supplier_id: '',
    supplier_doc_number: '',
    category: 'Operacional',
    issue_date: new Date().toISOString().slice(0, 10),
    has_import_declaration: false,
    wht_rate_percent: '0',
    description: '',
    item_id: '',
    quantity: '1',
    unit_price: '',
    tax_code: 'normal_16' as TaxCode,
  });
  const [budgetForm, setBudgetForm] = useState({
    category: '', period_year: String(new Date().getFullYear()), monthly_limit: '',
  });
  const [whForm, setWhForm] = useState({ code: '', name: '', is_default: true });
  const [editingWhId, setEditingWhId] = useState<string | null>(null);
  const [movForm, setMovForm] = useState({
    movement_type: 'entrada' as 'entrada' | 'saida' | 'transferencia' | 'contagem',
    warehouse_id: '',
    target_warehouse_id: '',
    item_id: '',
    quantity: '',
    unit_cost: '',
    reference: '',
  });

  const [orders, setOrders] = useState<PurchaseOrderRow[]>([]);
  const [lots, setLots] = useState<StockLotRow[]>([]);
  const [inventories, setInventories] = useState<InventoryRow[]>([]);
  const [activeInventory, setActiveInventory] = useState<InventoryDetail | null>(null);
  const [countDrafts, setCountDrafts] = useState<Record<string, string>>({});

  const [returnDoc, setReturnDoc] = useState<PurchaseDocRow | null>(null);
  const [returnForm, setReturnForm] = useState({
    issue_date: new Date().toISOString().slice(0, 10),
    reason: '',
    restore_stock_out: true,
  });

  const [poForm, setPoForm] = useState({
    supplier_id: '',
    order_date: new Date().toISOString().slice(0, 10),
    expected_date: '',
    item_id: '',
    description: '',
    qty_ordered: '1',
    unit_price: '',
    tax_code: 'normal_16' as TaxCode,
  });
  const [receiveOrder, setReceiveOrder] = useState<PurchaseOrderRow | null>(null);
  const [receiveDraft, setReceiveDraft] = useState<Record<string, { qty: string; lot: string; expiry: string }>>({});

  const [lotForm, setLotForm] = useState({
    warehouse_id: '',
    item_id: '',
    lot_number: '',
    expiry_date: '',
    qty_on_hand: '',
    unit_cost: '0',
  });
  const [invForm, setInvForm] = useState({
    warehouse_id: '',
    inventory_date: new Date().toISOString().slice(0, 10),
    notes: '',
  });

  const loadAll = useCallback(async () => {
    setLoading(true);
    try {
      const [supData, itemData, docData, budData, stockData] = await Promise.all([
        apiRequest<SupplierRow[]>('/api/purchases/suppliers'),
        apiRequest<CatalogItemRow[]>('/api/catalog/items'),
        apiRequest<PurchaseDocRow[]>('/api/purchases/documents'),
        apiRequest<BudgetRow[]>('/api/purchases/budgets'),
        apiRequest<StockOverview>('/api/stock/overview'),
      ]);
      setSuppliers(supData);
      setItems(itemData);
      setDocs(docData);
      setBudgets(budData);
      setStock(stockData);
      if (supData.length > 0) {
        setDocForm((p) => (p.supplier_id ? p : { ...p, supplier_id: supData[0].id }));
        setPoForm((p) => (p.supplier_id ? p : { ...p, supplier_id: supData[0].id }));
        setStatementSupplierId((prev) => prev || supData[0].id);
      }
      if (stockData.warehouses.length > 0) {
        const wid = stockData.warehouses[0].id;
        setMovForm((p) => (p.warehouse_id ? p : { ...p, warehouse_id: wid }));
        setLotForm((p) => (p.warehouse_id ? p : { ...p, warehouse_id: wid }));
        setInvForm((p) => (p.warehouse_id ? p : { ...p, warehouse_id: wid }));
      }
      if (itemData.length > 0) {
        setMovForm((p) => (p.item_id ? p : { ...p, item_id: itemData[0].id }));
        setLotForm((p) => (p.item_id ? p : { ...p, item_id: itemData[0].id }));
      }
      if (activeTab === 'conta_corrente') {
        const targetSid = statementSupplierId || supData[0]?.id;
        if (targetSid) {
          setStatement(await apiRequest<SupplierStatementData>(`/api/purchases/suppliers/${targetSid}/statement`));
        } else {
          setStatement(null);
        }
      }
      if (activeTab === 'encomendas') {
        setOrders(await apiRequest<PurchaseOrderRow[]>('/api/purchases/orders'));
      }
      if (activeTab === 'lotes') {
        setLots(await apiRequest<StockLotRow[]>('/api/stock/lots'));
      }
      if (activeTab === 'inventario') {
        setInventories(await apiRequest<InventoryRow[]>('/api/stock/inventories'));
      }
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao carregar compras e stock.' });
    } finally {
      setLoading(false);
    }
  }, [activeTab, statementSupplierId]);

  useEffect(() => {
    void loadAll();
  }, [loadAll]);

  async function handleCreateSupplier(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      const payload = { ...supForm, default_wht_rate: Number(supForm.default_wht_rate) || 0 };
      if (editingSupId) {
        await apiRequest(`/api/purchases/suppliers/${editingSupId}`, {
          method: 'PATCH',
          body: JSON.stringify(payload),
        });
        setMessage({ tone: 'success', text: 'Fornecedor actualizado.' });
      } else {
        await apiRequest('/api/purchases/suppliers', {
          method: 'POST',
          body: JSON.stringify(payload),
        });
        setMessage({ tone: 'success', text: 'Fornecedor registado.' });
      }
      setEditingSupId(null);
      setSupForm({ code: '', name: '', nuit: '', is_vat_registered: true, is_unregistered_individual: false, default_wht_rate: '0' });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao guardar fornecedor.' });
    }
  }

  async function handleToggleSupplierActive(s: SupplierRow) {
    setMessage(null);
    try {
      const next = s.is_active === false ? true : false;
      await apiRequest(`/api/purchases/suppliers/${s.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: next }),
      });
      setMessage({ tone: 'success', text: next ? 'Fornecedor reactivado.' : 'Fornecedor desactivado.' });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao actualizar fornecedor.' });
    }
  }

  async function handleCreatePurchase(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      await apiRequest('/api/purchases/documents', {
        method: 'POST',
        body: JSON.stringify({
          doc_type: docForm.doc_type,
          supplier_id: docForm.supplier_id,
          supplier_doc_number: docForm.supplier_doc_number || null,
          category: docForm.category,
          issue_date: docForm.issue_date,
          has_import_declaration: docForm.has_import_declaration,
          wht_rate_percent: Number(docForm.wht_rate_percent) || 0,
          lines: [
            {
              item_id: docForm.item_id || null,
              description: docForm.description,
              quantity: Number(docForm.quantity),
              unit_price: Number(docForm.unit_price),
              discount_amount: 0,
              tax_code: docForm.doc_type === 'auto_factura_ispc' ? 'ispc_nao_sujeito' : docForm.tax_code,
              price_includes_vat: false,
            },
          ],
        }),
      });
      setDocForm({ ...docForm, supplier_doc_number: '', description: '', unit_price: '', item_id: '' });
      setMessage({ tone: 'success', text: 'Documento de compra registado em rascunho. Aprove para actualizar stock e orçamentos.' });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao registar compra.' });
    }
  }

  async function handleUploadAttachment(docId: string, file: File | null) {
    if (!file) return;
    setMessage(null);
    const fd = new FormData();
    fd.append('file', file);
    try {
      await apiRequest(`/api/purchases/documents/${docId}/attachment`, { method: 'POST', body: fd });
      setMessage({ tone: 'success', text: 'Comprovativo anexado ao documento.' });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao enviar anexo.' });
    }
  }

  async function handleApproveDoc(id: string) {
    setMessage(null);
    try {
      const r = await apiRequest<{ singleUserOverride?: boolean }>(`/api/purchases/documents/${id}/approve`, { method: 'POST' });
      setMessage({
        tone: 'success',
        text: r.singleUserOverride
          ? 'Compra aprovada (excepção de utilizador único auditada) e stock actualizado.'
          : 'Compra aprovada e stock actualizado.',
      });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao aprovar compra.' });
    }
  }

  async function handleMarkPaid(id: string) {
    setMessage(null);
    try {
      await apiRequest(`/api/purchases/documents/${id}/mark-paid`, { method: 'POST' });
      setMessage({ tone: 'success', text: 'Pagamento ao fornecedor registado.' });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao marcar como paga.' });
    }
  }

  async function handleSaveBudget(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      await apiRequest('/api/purchases/budgets', {
        method: 'POST',
        body: JSON.stringify({
          category: budgetForm.category,
          period_year: Number(budgetForm.period_year),
          monthly_limit: Number(budgetForm.monthly_limit),
        }),
      });
      setBudgetForm({ ...budgetForm, category: '', monthly_limit: '' });
      setMessage({ tone: 'success', text: 'Orçamento gravado.' });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao gravar orçamento.' });
    }
  }

  async function handleCreateWarehouse(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      if (editingWhId) {
        await apiRequest(`/api/stock/warehouses/${editingWhId}`, { method: 'PATCH', body: JSON.stringify(whForm) });
        setMessage({ tone: 'success', text: 'Armazém actualizado.' });
      } else {
        await apiRequest('/api/stock/warehouses', { method: 'POST', body: JSON.stringify(whForm) });
        setMessage({ tone: 'success', text: 'Armazém criado.' });
      }
      setEditingWhId(null);
      setWhForm({ code: '', name: '', is_default: false });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao guardar armazém.' });
    }
  }

  async function handleSetDefaultWarehouse(wh: StockOverview['warehouses'][number]) {
    setMessage(null);
    try {
      await apiRequest(`/api/stock/warehouses/${wh.id}`, { method: 'PATCH', body: JSON.stringify({ is_default: true }) });
      setMessage({ tone: 'success', text: `${wh.name} definido como armazém principal.` });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao definir armazém principal.' });
    }
  }

  async function handleCreateMovement(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      await apiRequest('/api/stock/movements', {
        method: 'POST',
        body: JSON.stringify({
          movement_type: movForm.movement_type,
          warehouse_id: movForm.warehouse_id,
          target_warehouse_id: movForm.movement_type === 'transferencia' ? movForm.target_warehouse_id : null,
          item_id: movForm.item_id,
          quantity: Number(movForm.quantity),
          unit_cost: movForm.unit_cost ? Number(movForm.unit_cost) : null,
          reference: movForm.reference || null,
        }),
      });
      setMovForm({ ...movForm, quantity: '', unit_cost: '', reference: '' });
      setMessage({ tone: 'success', text: 'Movimento de stock registado e custo médio actualizado.' });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao movimentar stock.' });
    }
  }

  async function handleReturnPurchase(e: FormEvent) {
    e.preventDefault();
    if (!returnDoc) return;
    setMessage(null);
    try {
      await apiRequest(`/api/purchases/documents/${returnDoc.id}/return`, {
        method: 'POST',
        body: JSON.stringify(returnForm),
      });
      setReturnDoc(null);
      setReturnForm({ ...returnForm, reason: '' });
      setMessage({ tone: 'success', text: 'Devolução de compra / nota de crédito de fornecedor registada.' });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao registar devolução.' });
    }
  }

  async function handleCreatePO(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      await apiRequest('/api/purchases/orders', {
        method: 'POST',
        body: JSON.stringify({
          supplier_id: poForm.supplier_id,
          order_date: poForm.order_date,
          expected_date: poForm.expected_date || null,
          lines: [
            {
              item_id: poForm.item_id || null,
              description: poForm.description,
              qty_ordered: Number(poForm.qty_ordered),
              unit_price: Number(poForm.unit_price),
              tax_code: poForm.tax_code,
            },
          ],
        }),
      });
      setPoForm({ ...poForm, item_id: '', description: '', qty_ordered: '1', unit_price: '', expected_date: '' });
      setMessage({ tone: 'success', text: 'Encomenda a fornecedor criada em rascunho.' });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao criar encomenda.' });
    }
  }

  async function handleApprovePO(id: string) {
    setMessage(null);
    try {
      await apiRequest(`/api/purchases/orders/${id}/approve`, { method: 'POST' });
      setMessage({ tone: 'success', text: 'Encomenda aprovada e pronta para recepção.' });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao aprovar encomenda.' });
    }
  }

  function openReceiveModal(ord: PurchaseOrderRow) {
    const next: Record<string, { qty: string; lot: string; expiry: string }> = {};
    for (const l of ord.lines) {
      const rem = Math.max(0, Number(l.qty_ordered) - Number(l.qty_received));
      next[l.id] = { qty: rem > 0 ? String(rem) : '0', lot: '', expiry: '' };
    }
    setReceiveDraft(next);
    setReceiveOrder(ord);
  }

  async function handleReceivePO(e: FormEvent) {
    e.preventDefault();
    if (!receiveOrder) return;
    setMessage(null);
    try {
      const itemsPayload = receiveOrder.lines
        .map((l) => ({
          line_id: l.id,
          qty_to_receive: Number(receiveDraft[l.id]?.qty ?? 0),
          lot_number: receiveDraft[l.id]?.lot?.trim() || null,
          expiry_date: receiveDraft[l.id]?.expiry || null,
        }))
        .filter((x) => x.qty_to_receive > 0);
      await apiRequest(`/api/purchases/orders/${receiveOrder.id}/receive`, {
        method: 'POST',
        body: JSON.stringify({ items: itemsPayload }),
      });
      setReceiveOrder(null);
      setMessage({ tone: 'success', text: 'Recepção de mercadoria registada e stock actualizado.' });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao recepcionar encomenda.' });
    }
  }

  async function handleConvertPO(id: string) {
    setMessage(null);
    try {
      await apiRequest(`/api/purchases/orders/${id}/convert-invoice`, { method: 'POST' });
      setMessage({ tone: 'success', text: 'Encomenda convertida em rascunho de factura de compra.' });
      onTabChange('documentos');
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao converter encomenda.' });
    }
  }

  async function handleCreateLot(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      await apiRequest('/api/stock/lots', {
        method: 'POST',
        body: JSON.stringify({
          warehouse_id: lotForm.warehouse_id,
          item_id: lotForm.item_id,
          lot_number: lotForm.lot_number.toUpperCase(),
          expiry_date: lotForm.expiry_date || null,
          qty_on_hand: Number(lotForm.qty_on_hand),
          unit_cost: Number(lotForm.unit_cost) || 0,
        }),
      });
      setLotForm({ ...lotForm, lot_number: '', expiry_date: '', qty_on_hand: '' });
      setMessage({ tone: 'success', text: 'Lote registado.' });
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao registar lote.' });
    }
  }

  async function handleCreateInventory(e: FormEvent) {
    e.preventDefault();
    setMessage(null);
    try {
      const created = await apiRequest<{ id: string }>('/api/stock/inventories', {
        method: 'POST',
        body: JSON.stringify({
          warehouse_id: invForm.warehouse_id,
          inventory_date: invForm.inventory_date,
          notes: invForm.notes || null,
        }),
      });
      setInvForm({ ...invForm, notes: '' });
      setMessage({ tone: 'success', text: 'Sessão de inventário físico criada com os saldos actuais.' });
      await loadAll();
      await handleOpenInventory(created.id);
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao iniciar inventário.' });
    }
  }

  async function handleOpenInventory(id: string) {
    try {
      const det = await apiRequest<InventoryDetail>(`/api/stock/inventories/${id}`);
      setActiveInventory(det);
      const next: Record<string, string> = {};
      for (const l of det.lines) {
        next[l.id] = l.counted_qty !== null ? String(Number(l.counted_qty)) : '';
      }
      setCountDrafts(next);
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao abrir sessão de inventário.' });
    }
  }

  async function handleSaveInventoryCounts() {
    if (!activeInventory) return;
    setMessage(null);
    try {
      const lines = activeInventory.lines
        .filter((l) => countDrafts[l.id] !== undefined && countDrafts[l.id] !== '')
        .map((l) => ({ line_id: l.id, counted_qty: Number(countDrafts[l.id]) }));
      await apiRequest(`/api/stock/inventories/${activeInventory.inventory.id}/lines`, {
        method: 'PUT',
        body: JSON.stringify({ lines }),
      });
      setMessage({ tone: 'success', text: 'Contagens guardadas e quebras/sobras recalculadas.' });
      await handleOpenInventory(activeInventory.inventory.id);
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao guardar contagens.' });
    }
  }

  async function handlePostInventory() {
    if (!activeInventory) return;
    setMessage(null);
    try {
      const r = await apiRequest<{ adjustments: number }>(`/api/stock/inventories/${activeInventory.inventory.id}/post`, {
        method: 'POST',
      });
      setMessage({ tone: 'success', text: `Inventário confirmado: ${r.adjustments} acerto(s) aplicado(s) ao stock e contabilidade.` });
      await handleOpenInventory(activeInventory.inventory.id);
      await loadAll();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao confirmar acerto.' });
    }
  }

  const tabs: Array<{ key: PurchasesTab; label: string; icon: typeof ShoppingBag }> = [
    { key: 'documentos', label: 'Compras e despesas', icon: ShoppingBag },
    { key: 'encomendas', label: 'Encomendas', icon: ClipboardList },
    { key: 'fornecedores', label: 'Fornecedores', icon: Truck },
    { key: 'conta_corrente', label: 'Conta corrente', icon: ScrollText },
    { key: 'orcamentos', label: 'Orçamentos', icon: PieChart },
    { key: 'stock', label: 'Stock e armazéns', icon: PackageCheck },
    { key: 'lotes', label: 'Lotes e validades', icon: CalendarClock },
    { key: 'inventario', label: 'Inventário', icon: ClipboardList },
  ];

  return (
    <div className="space-y-6">
      <SectionHeader
        title="Compras, despesas e stock"
        subtitle="IVA dedutível (Lei 10/2025), retenções na fonte (10%/20%), auto-factura ISPC (5%) e stock com custo médio ponderado."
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
          {perms?.can_create && (
            <form onSubmit={(e) => void handleCreatePurchase(e)} className="bg-white border border-slate-200 rounded-xl p-5 space-y-4">
              <h3 className="text-sm font-semibold text-slate-900">Registar compra ou despesa</h3>
              {suppliers.length === 0 ? (
                <p className="text-xs text-amber-800">Registe primeiro pelo menos um fornecedor no separador Fornecedores.</p>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Tipo</label>
                    <select value={docForm.doc_type} onChange={(e) => setDocForm({ ...docForm, doc_type: e.target.value as PurchaseDocType })} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                      {PURCHASE_DOC_TYPES.map((t) => <option key={t} value={t}>{PURCHASE_DOC_LABELS[t]}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Fornecedor</label>
                    <select value={docForm.supplier_id} onChange={(e) => setDocForm({ ...docForm, supplier_id: e.target.value })} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                      {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">N.º factura forn.</label>
                    <input type="text" value={docForm.supplier_doc_number} onChange={(e) => setDocForm({ ...docForm, supplier_doc_number: e.target.value })} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Categoria orçamento</label>
                    <input type="text" required value={docForm.category} onChange={(e) => setDocForm({ ...docForm, category: e.target.value })} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Artigo (opcional p/ stock)</label>
                    <select
                      value={docForm.item_id}
                      onChange={(e) => {
                        const it = items.find((x) => x.id === e.target.value);
                        setDocForm({ ...docForm, item_id: e.target.value, description: it ? it.name : docForm.description });
                      }}
                      className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]"
                    >
                      <option value="">Sem ligação a stock</option>
                      {items.map((i) => <option key={i.id} value={i.id}>{i.code} · {i.name}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Descrição</label>
                    <input type="text" required value={docForm.description} onChange={(e) => setDocForm({ ...docForm, description: e.target.value })} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Qtd.</label>
                    <input type="number" step="0.01" min="0.01" required value={docForm.quantity} onChange={(e) => setDocForm({ ...docForm, quantity: e.target.value })} className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Valor unitário (MZN)</label>
                    <input type="number" step="0.01" min="0" required value={docForm.unit_price} onChange={(e) => setDocForm({ ...docForm, unit_price: e.target.value })} className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">IVA do documento</label>
                    <select value={docForm.tax_code} onChange={(e) => setDocForm({ ...docForm, tax_code: e.target.value as TaxCode })} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                      {TAX_CODES.map((tc) => <option key={tc} value={tc}>{TAX_CODE_LABELS[tc]}</option>)}
                    </select>
                  </div>
                  <div>
                    <label className="block text-xs font-medium text-slate-700 mb-1">Retenção (%) — 0/5/10/20</label>
                    <input type="number" step="0.5" min="0" max="35" value={docForm.wht_rate_percent} onChange={(e) => setDocForm({ ...docForm, wht_rate_percent: e.target.value })} className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
                  </div>
                  <label className="flex items-center gap-2 text-xs text-slate-700 min-h-[40px]">
                    <input type="checkbox" checked={docForm.has_import_declaration} onChange={(e) => setDocForm({ ...docForm, has_import_declaration: e.target.checked })} />
                    Despacho de importação
                  </label>
                  <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[40px]">
                    Guardar compra
                  </button>
                </div>
              )}
            </form>
          )}

          {loading ? (
            <LoadingRows rows={4} />
          ) : docs.length === 0 ? (
            <EmptyState title="Sem compras ou despesas registadas" description="Adicione facturas de compra, despesas ou auto-facturas ISPC acima." />
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="text-left px-4 py-3 font-semibold">Fornecedor / Doc.</th>
                    <th className="text-left px-4 py-3 font-semibold">Data</th>
                    <th className="text-right px-4 py-3 font-semibold">IVA ded.</th>
                    <th className="text-right px-4 py-3 font-semibold">Retenção</th>
                    <th className="text-right px-4 py-3 font-semibold">Líquido pagar</th>
                    <th className="text-left px-4 py-3 font-semibold">Estado</th>
                    <th className="text-right px-4 py-3 font-semibold">Acções</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {docs.map((d) => (
                    <tr key={d.id}>
                      <td className="px-4 py-3">
                        <p className="font-medium text-slate-900">{d.supplier_name}</p>
                        <p className="text-xs text-slate-500">
                          {PURCHASE_DOC_LABELS[d.doc_type]} {d.supplier_doc_number ? `· ${d.supplier_doc_number}` : ''} · {d.category}
                        </p>
                      </td>
                      <td className="px-4 py-3 text-xs text-slate-600 whitespace-nowrap">{formatDateMz(String(d.issue_date).slice(0, 10))}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">{formatMzn(Number(d.deductible_vat))}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">{formatMzn(Number(d.wht_amount))} ({Number(d.wht_rate_percent)}%)</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold text-slate-900">{formatMzn(Number(d.net_payable))}</td>
                      <td className="px-4 py-3 text-xs">{d.status === 'paid' ? 'Paga' : d.status === 'approved' ? 'Aprovada' : 'Rascunho'}</td>
                      <td className="px-4 py-3 text-right whitespace-nowrap space-x-2 text-xs">
                        {perms?.can_edit && (
                          <label className="inline-flex items-center gap-1 text-slate-600 hover:text-slate-900 cursor-pointer">
                            <Upload className="w-3.5 h-3.5" />
                            <span>{d.attachment_name ? 'Trocar' : 'Anexo'}</span>
                            <input type="file" accept=".pdf,.png,.jpg,.jpeg,.webp" className="hidden" onChange={(e) => void handleUploadAttachment(d.id, e.target.files?.[0] ?? null)} />
                          </label>
                        )}
                        {d.status === 'draft' && perms?.can_approve && (
                          <button type="button" onClick={() => void handleApproveDoc(d.id)} className="font-semibold text-emerald-700 hover:underline">Aprovar</button>
                        )}
                        {d.status === 'approved' && perms?.can_approve && (
                          <button type="button" onClick={() => void handleMarkPaid(d.id)} className="font-semibold text-brand-700 hover:underline">Marcar paga</button>
                        )}
                        {['approved', 'paid'].includes(d.status) && d.doc_type !== 'devolucao_compra' && perms?.can_approve && (
                          <button
                            type="button"
                            onClick={() => {
                              setReturnDoc(d);
                              setReturnForm({ issue_date: new Date().toISOString().slice(0, 10), reason: '', restore_stock_out: true });
                            }}
                            className="inline-flex items-center gap-0.5 text-amber-800 hover:underline"
                          >
                            <RotateCcw className="w-3 h-3" /> Devolver
                          </button>
                        )}
                        <button type="button" onClick={() => setCalcModal(d.explanation_json as unknown as CalculationExplanation)} className="text-slate-600 hover:underline">Cálculo</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB ENCOMENDAS A FORNECEDOR */}
      {activeTab === 'encomendas' && (
        <div className="space-y-6">
          {perms?.can_create && (
            <form onSubmit={(e) => void handleCreatePO(e)} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3 items-end">
              <select value={poForm.supplier_id} onChange={(e) => setPoForm({ ...poForm, supplier_id: e.target.value })} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                {suppliers.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
              </select>
              <input type="date" required value={poForm.order_date} onChange={(e) => setPoForm({ ...poForm, order_date: e.target.value })} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
              <input type="date" value={poForm.expected_date} onChange={(e) => setPoForm({ ...poForm, expected_date: e.target.value })} title="Previsão de entrega" className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
              <select
                value={poForm.item_id}
                onChange={(e) => {
                  const it = items.find((x) => x.id === e.target.value);
                  setPoForm({ ...poForm, item_id: e.target.value, description: it ? it.name : poForm.description, unit_price: it ? String(Number(it.cost_price)) : poForm.unit_price });
                }}
                className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]"
              >
                <option value="">Artigo (opcional)</option>
                {items.map((i) => <option key={i.id} value={i.id}>{i.code} · {i.name}</option>)}
              </select>
              <input type="text" required value={poForm.description} onChange={(e) => setPoForm({ ...poForm, description: e.target.value })} placeholder="Descrição do artigo" className="lg:col-span-2 px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
              <input type="number" step="0.01" min="0.01" required value={poForm.qty_ordered} onChange={(e) => setPoForm({ ...poForm, qty_ordered: e.target.value })} placeholder="Qtd." className="px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
              <input type="number" step="0.01" min="0" required value={poForm.unit_price} onChange={(e) => setPoForm({ ...poForm, unit_price: e.target.value })} placeholder="Preço un. (MZN)" className="px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
              <div className="sm:col-span-2 lg:col-span-4 flex justify-end">
                <button type="submit" disabled={suppliers.length === 0} className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg min-h-[40px] disabled:opacity-50">Criar encomenda</button>
              </div>
            </form>
          )}
          {orders.length === 0 ? (
            <EmptyState title="Sem encomendas a fornecedores" description="Crie encomendas, acompanhe recepções parciais ou totais (com lote/validade) e converta em factura." />
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="text-left px-4 py-3 font-semibold">N.º / Data</th>
                    <th className="text-left px-4 py-3 font-semibold">Fornecedor</th>
                    <th className="text-right px-4 py-3 font-semibold">Total</th>
                    <th className="text-left px-4 py-3 font-semibold">Estado</th>
                    <th className="text-right px-4 py-3 font-semibold">Acções</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {orders.map((o) => (
                    <tr key={o.id}>
                      <td className="px-4 py-3"><p className="font-mono text-xs font-semibold">{o.order_number}</p><p className="text-xs text-slate-500">{formatDateMz(String(o.order_date).slice(0, 10))}</p></td>
                      <td className="px-4 py-3">{o.supplier_name}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums font-semibold">{formatMzn(Number(o.grand_total))}</td>
                      <td className="px-4 py-3 text-xs">
                        {o.status === 'draft' ? 'Rascunho' : o.status === 'approved' ? 'Aprovada' : o.status === 'partial_received' ? 'Recebida parcial' : o.status === 'received' ? 'Recebida total' : 'Facturada'}
                      </td>
                      <td className="px-4 py-3 text-right space-x-2 text-xs whitespace-nowrap">
                        {o.status === 'draft' && perms?.can_approve && (
                          <button type="button" onClick={() => void handleApprovePO(o.id)} className="font-semibold text-emerald-700 hover:underline">Aprovar</button>
                        )}
                        {['approved', 'partial_received'].includes(o.status) && perms?.can_approve && (
                          <button type="button" onClick={() => openReceiveModal(o)} className="font-semibold text-brand-700 hover:underline">Recepcionar</button>
                        )}
                        {['approved', 'partial_received', 'received'].includes(o.status) && perms?.can_create && (
                          <button type="button" onClick={() => void handleConvertPO(o.id)} className="text-slate-700 hover:underline">Converter factura</button>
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

      {/* TAB FORNECEDORES */}
      {activeTab === 'fornecedores' && (
        <div className="space-y-6">
          {(perms?.can_create || editingSupId) && (
            <form onSubmit={(e) => void handleCreateSupplier(e)} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Código</label>
                <input type="text" required value={supForm.code} onChange={(e) => setSupForm({ ...supForm, code: e.target.value })} placeholder="FOR01" className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
              </div>
              <div className="lg:col-span-2">
                <label className="block text-xs font-medium text-slate-700 mb-1">Nome</label>
                <input type="text" required value={supForm.name} onChange={(e) => setSupForm({ ...supForm, name: e.target.value })} className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">NUIT</label>
                <input type="text" maxLength={9} value={supForm.nuit} onChange={(e) => setSupForm({ ...supForm, nuit: e.target.value })} className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-700 min-h-[40px]">
                <input type="checkbox" checked={supForm.is_vat_registered} onChange={(e) => setSupForm({ ...supForm, is_vat_registered: e.target.checked })} />
                Inscrito no IVA
              </label>
              <div className="flex gap-2">
                <button type="submit" className="flex-1 px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[40px]">
                  {editingSupId ? 'Guardar' : 'Adicionar'}
                </button>
                {editingSupId && (
                  <button
                    type="button"
                    onClick={() => {
                      setEditingSupId(null);
                      setSupForm({ code: '', name: '', nuit: '', is_vat_registered: true, is_unregistered_individual: false, default_wht_rate: '0' });
                    }}
                    className="px-3 py-2 text-xs border border-slate-300 rounded-lg min-h-[40px]"
                  >
                    Cancelar
                  </button>
                )}
              </div>
            </form>
          )}
          {suppliers.length === 0 ? (
            <EmptyState title="Sem fornecedores" description="Adicione fornecedores indicando se estão inscritos no IVA." />
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="text-left px-4 py-3 font-semibold">Código</th>
                    <th className="text-left px-4 py-3 font-semibold">Nome</th>
                    <th className="text-left px-4 py-3 font-semibold">NUIT</th>
                    <th className="text-left px-4 py-3 font-semibold">Enquadramento IVA</th>
                    <th className="text-left px-4 py-3 font-semibold">Estado</th>
                    {perms?.can_edit && <th className="text-right px-4 py-3 font-semibold">Acções</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {suppliers.map((s) => (
                    <tr key={s.id} className={s.is_active === false ? 'opacity-60' : ''}>
                      <td className="px-4 py-3 font-mono text-xs">{s.code}</td>
                      <td className="px-4 py-3 font-medium text-slate-900">{s.name}</td>
                      <td className="px-4 py-3 font-mono text-xs">{s.nuit ?? '—'}</td>
                      <td className="px-4 py-3 text-xs">{s.is_vat_registered ? 'Inscrito no IVA' : 'Não inscrito (IVA não dedutível)'}</td>
                      <td className="px-4 py-3 text-xs">{s.is_active === false ? 'Inactivo' : 'Activo'}</td>
                      {perms?.can_edit && (
                        <td className="px-4 py-3 text-right whitespace-nowrap space-x-2 text-xs">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingSupId(s.id);
                              setSupForm({
                                code: s.code,
                                name: s.name,
                                nuit: s.nuit ?? '',
                                is_vat_registered: s.is_vat_registered,
                                is_unregistered_individual: s.is_unregistered_individual,
                                default_wht_rate: String(Number(s.default_wht_rate ?? 0)),
                              });
                            }}
                            className="font-medium text-brand-700 hover:underline"
                          >
                            Editar
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleToggleSupplierActive(s)}
                            className="text-slate-600 hover:underline"
                          >
                            {s.is_active === false ? 'Reactivar' : 'Desactivar'}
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

      {/* TAB CONTA CORRENTE FORNECEDOR */}
      {activeTab === 'conta_corrente' && (
        <div className="space-y-5">
          {suppliers.length === 0 ? (
            <EmptyState title="Sem fornecedores registados" description="Registe fornecedores para consultar o extracto de conta corrente." />
          ) : (
            <>
              <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 print:hidden">
                <div className="flex items-center gap-3">
                  <label className="text-xs font-medium text-slate-700">Fornecedor:</label>
                  <select
                    value={statementSupplierId}
                    onChange={(e) => setStatementSupplierId(e.target.value)}
                    className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]"
                  >
                    {suppliers.map((s) => (
                      <option key={s.id} value={s.id}>{s.code} — {s.name}</option>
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
                      <p className="text-xs text-slate-500">Total pago (Crédito)</p>
                      <p className="mt-1 font-mono text-lg font-semibold text-emerald-700">{formatMzn(statement.totalCredit)}</p>
                    </div>
                    <div className="bg-white border border-slate-200 rounded-xl p-4">
                      <p className="text-xs text-slate-500">Saldo corrente a pagar</p>
                      <p className={`mt-1 font-mono text-lg font-bold ${statement.currentBalance > 0.01 ? 'text-amber-700' : 'text-slate-900'}`}>
                        {formatMzn(statement.currentBalance)}
                      </p>
                    </div>
                  </div>

                  {statement.lines.length === 0 ? (
                    <EmptyState title="Sem movimentos" description="Este fornecedor ainda não possui compras aprovadas ou pagamentos." />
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

      {/* TAB ORCAMENTOS */}
      {activeTab === 'orcamentos' && (
        <div className="space-y-6">
          {perms?.can_create && (
            <form onSubmit={(e) => void handleSaveBudget(e)} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Categoria</label>
                <input type="text" required value={budgetForm.category} onChange={(e) => setBudgetForm({ ...budgetForm, category: e.target.value })} placeholder="Combustível, TI..." className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Ano</label>
                <input type="number" value={budgetForm.period_year} onChange={(e) => setBudgetForm({ ...budgetForm, period_year: e.target.value })} className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Limite mensal (MZN)</label>
                <input type="number" step="0.01" min="0" required value={budgetForm.monthly_limit} onChange={(e) => setBudgetForm({ ...budgetForm, monthly_limit: e.target.value })} className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
              </div>
              <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg min-h-[40px]">Gravar limite</button>
            </form>
          )}
          {budgets.length === 0 ? (
            <EmptyState title="Sem orçamentos definidos" description="Defina tectos mensais por categoria para acompanhar despesas aprovadas." />
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="text-left px-4 py-3 font-semibold">Categoria</th>
                    <th className="text-right px-4 py-3 font-semibold">Limite anual (12×)</th>
                    <th className="text-right px-4 py-3 font-semibold">Executado</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {budgets.map((b) => (
                    <tr key={b.id}>
                      <td className="px-4 py-3 font-medium text-slate-900">{b.category} ({b.period_year})</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{formatMzn(Number(b.monthly_limit) * 12)}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{formatMzn(Number(b.spent_year))}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB STOCK */}
      {activeTab === 'stock' && stock && (
        <div className="space-y-6">
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Valor total em stock (custo médio)</p>
              <p className="mt-1 font-mono tabular-nums text-lg font-bold text-slate-900">
                {formatMzn(stock.balances.reduce((acc, b) => acc + Number(b.qty_on_hand) * Number(b.avg_unit_cost), 0))}
              </p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">Registos de saldo</p>
              <p className="mt-1 font-mono tabular-nums text-lg font-semibold text-slate-900">{stock.balances.length}</p>
            </div>
            <div className="bg-white border border-slate-200 rounded-xl p-4">
              <p className="text-xs text-slate-500">No stock mínimo ou abaixo</p>
              <p className={`mt-1 font-mono tabular-nums text-lg font-semibold ${stock.balances.some((b) => Number(b.qty_on_hand) <= Number(b.min_stock)) ? 'text-amber-700' : 'text-emerald-700'}`}>
                {stock.balances.filter((b) => Number(b.qty_on_hand) <= Number(b.min_stock)).length}
              </p>
            </div>
          </div>

          {(perms?.can_create || editingWhId) && (
            <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
              <form onSubmit={(e) => void handleCreateWarehouse(e)} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <h3 className="text-sm font-semibold text-slate-900">{editingWhId ? 'Editar armazém' : 'Novo armazém'}</h3>
                <div className="grid grid-cols-2 gap-3">
                  <input type="text" required value={whForm.code} onChange={(e) => setWhForm({ ...whForm, code: e.target.value })} placeholder="ARM01" className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                  <input type="text" required value={whForm.name} onChange={(e) => setWhForm({ ...whForm, name: e.target.value })} placeholder="Armazém Maputo" className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
                </div>
                <label className="flex items-center gap-2 text-xs text-slate-700">
                  <input type="checkbox" checked={whForm.is_default} onChange={(e) => setWhForm({ ...whForm, is_default: e.target.checked })} />
                  Armazém principal por defeito
                </label>
                <div className="flex gap-2">
                  <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg min-h-[40px]">
                    {editingWhId ? 'Guardar alterações' : 'Criar armazém'}
                  </button>
                  {editingWhId && (
                    <button
                      type="button"
                      onClick={() => {
                        setEditingWhId(null);
                        setWhForm({ code: '', name: '', is_default: false });
                      }}
                      className="px-3 py-2 text-xs border border-slate-300 rounded-lg min-h-[40px]"
                    >
                      Cancelar
                    </button>
                  )}
                </div>
              </form>

              <form onSubmit={(e) => void handleCreateMovement(e)} className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
                <h3 className="text-sm font-semibold text-slate-900">Movimento manual / contagem</h3>
                {stock.warehouses.length === 0 || items.length === 0 ? (
                  <p className="text-xs text-slate-600">Crie um armazém e um artigo no catálogo (Vendas &gt; Produtos e serviços).</p>
                ) : (
                  <div className="grid grid-cols-2 gap-2.5 text-xs">
                    <select value={movForm.movement_type} onChange={(e) => setMovForm({ ...movForm, movement_type: e.target.value as typeof movForm.movement_type })} className="px-2.5 py-2 border border-slate-300 rounded-lg min-h-[38px]">
                      <option value="entrada">Entrada</option>
                      <option value="saida">Saída</option>
                      <option value="transferencia">Transferência</option>
                      <option value="contagem">Contagem física</option>
                    </select>
                    <select value={movForm.item_id} onChange={(e) => setMovForm({ ...movForm, item_id: e.target.value })} className="px-2.5 py-2 border border-slate-300 rounded-lg min-h-[38px]">
                      {items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
                    </select>
                    <select value={movForm.warehouse_id} onChange={(e) => setMovForm({ ...movForm, warehouse_id: e.target.value })} className="px-2.5 py-2 border border-slate-300 rounded-lg min-h-[38px]">
                      {stock.warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                    </select>
                    {movForm.movement_type === 'transferencia' ? (
                      <select value={movForm.target_warehouse_id} onChange={(e) => setMovForm({ ...movForm, target_warehouse_id: e.target.value })} className="px-2.5 py-2 border border-slate-300 rounded-lg min-h-[38px]">
                        <option value="">Destino...</option>
                        {stock.warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
                      </select>
                    ) : (
                      <input type="number" step="0.01" placeholder="Custo un. (MZN)" value={movForm.unit_cost} onChange={(e) => setMovForm({ ...movForm, unit_cost: e.target.value })} className="px-2.5 py-2 font-mono border border-slate-300 rounded-lg min-h-[38px]" />
                    )}
                    <input type="number" step="0.001" required placeholder="Quantidade" value={movForm.quantity} onChange={(e) => setMovForm({ ...movForm, quantity: e.target.value })} className="px-2.5 py-2 font-mono border border-slate-300 rounded-lg min-h-[38px]" />
                    <button type="submit" className="inline-flex items-center justify-center gap-1 px-3 py-2 font-semibold text-white bg-brand-700 rounded-lg min-h-[38px]">
                      <CheckCircle2 className="w-3.5 h-3.5" /> Registar
                    </button>
                  </div>
                )}
              </form>
            </div>
          )}

          {stock.warehouses.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
              <div className="px-4 py-3 border-b border-slate-200 text-xs font-semibold text-slate-700">Armazéns configurados ({stock.warehouses.length})</div>
              <table className="w-full text-xs">
                <tbody className="divide-y divide-slate-100">
                  {stock.warehouses.map((w) => (
                    <tr key={w.id}>
                      <td className="px-4 py-2.5 font-mono text-slate-600">{w.code}</td>
                      <td className="px-4 py-2.5 font-medium text-slate-900">{w.name}</td>
                      <td className="px-4 py-2.5 text-slate-600">{w.is_default ? 'Principal' : 'Secundário'}</td>
                      {perms?.can_edit && (
                        <td className="px-4 py-2.5 text-right space-x-2 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() => {
                              setEditingWhId(w.id);
                              setWhForm({ code: w.code, name: w.name, is_default: w.is_default });
                            }}
                            className="text-brand-700 font-medium hover:underline"
                          >
                            Editar
                          </button>
                          {!w.is_default && (
                            <button
                              type="button"
                              onClick={() => void handleSetDefaultWarehouse(w)}
                              className="text-slate-600 hover:underline"
                            >
                              Definir principal
                            </button>
                          )}
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {stock.balances.length === 0 ? (
            <EmptyState title="Sem saldos de stock" description="Os saldos são actualizados automaticamente nas vendas/compras ou por entradas manuais." />
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="text-left px-4 py-3 font-semibold">Artigo</th>
                    <th className="text-left px-4 py-3 font-semibold">Armazém</th>
                    <th className="text-right px-4 py-3 font-semibold">Quantidade</th>
                    <th className="text-right px-4 py-3 font-semibold">Custo médio</th>
                    <th className="text-right px-4 py-3 font-semibold">Valor stock</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {stock.balances.map((b) => {
                    const low = Number(b.qty_on_hand) <= Number(b.min_stock);
                    return (
                      <tr key={b.id}>
                        <td className="px-4 py-3">
                          <p className="font-medium text-slate-900">{b.item_name}</p>
                          <p className="text-xs text-slate-500">{b.item_code} · Mín.: {Number(b.min_stock)} {b.unit}</p>
                        </td>
                        <td className="px-4 py-3 text-xs text-slate-600">{b.warehouse_name}</td>
                        <td className={`px-4 py-3 text-right font-mono tabular-nums font-semibold ${low ? 'text-amber-700' : 'text-slate-900'}`}>
                          {Number(b.qty_on_hand)} {b.unit}
                        </td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums text-slate-700">{formatMzn(Number(b.avg_unit_cost))}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums">{formatMzn(Number(b.qty_on_hand) * Number(b.avg_unit_cost))}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {stock.movements.length > 0 && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
              <div className="px-4 py-3 border-b border-slate-200 text-xs font-semibold text-slate-700">Últimos movimentos de stock</div>
              <table className="w-full text-xs">
                <tbody className="divide-y divide-slate-100">
                  {stock.movements.slice(0, 15).map((m) => (
                    <tr key={m.id}>
                      <td className="px-4 py-2.5 text-slate-600">{STOCK_MOVEMENT_LABELS[m.movement_type]}</td>
                      <td className="px-4 py-2.5 font-medium text-slate-900">{m.item_name}</td>
                      <td className="px-4 py-2.5 text-slate-500">{m.warehouse_name}</td>
                      <td className="px-4 py-2.5 text-right font-mono tabular-nums">{Number(m.quantity) > 0 ? `+${Number(m.quantity)}` : Number(m.quantity)}</td>
                      <td className="px-4 py-2.5 text-right text-slate-500">{m.reference ?? '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}

      {/* TAB LOTES E VALIDADES */}
      {activeTab === 'lotes' && (
        <div className="space-y-6">
          {perms?.can_create && stock && stock.warehouses.length > 0 && items.length > 0 && (
            <form onSubmit={(e) => void handleCreateLot(e)} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-3 items-end">
              <select value={lotForm.warehouse_id} onChange={(e) => setLotForm({ ...lotForm, warehouse_id: e.target.value })} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                {stock.warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </select>
              <select value={lotForm.item_id} onChange={(e) => setLotForm({ ...lotForm, item_id: e.target.value })} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                {items.map((i) => <option key={i.id} value={i.id}>{i.name}</option>)}
              </select>
              <input type="text" required value={lotForm.lot_number} onChange={(e) => setLotForm({ ...lotForm, lot_number: e.target.value.toUpperCase() })} placeholder="N.º lote" className="px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
              <input type="date" value={lotForm.expiry_date} onChange={(e) => setLotForm({ ...lotForm, expiry_date: e.target.value })} title="Prazo de validade" className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
              <input type="number" step="0.001" min="0" required value={lotForm.qty_on_hand} onChange={(e) => setLotForm({ ...lotForm, qty_on_hand: e.target.value })} placeholder="Qtd." className="px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
              <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg min-h-[40px]">Registar lote</button>
            </form>
          )}
          {lots.length === 0 ? (
            <EmptyState title="Sem lotes registados" description="Registe lotes manualmente ou indique o n.º de lote e validade ao recepcionar encomendas." />
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="text-left px-4 py-3 font-semibold">Lote</th>
                    <th className="text-left px-4 py-3 font-semibold">Artigo / Armazém</th>
                    <th className="text-left px-4 py-3 font-semibold">Validade</th>
                    <th className="text-right px-4 py-3 font-semibold">Qtd.</th>
                    <th className="text-left px-4 py-3 font-semibold">Alerta</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {lots.map((l) => {
                    const expMs = l.expiry_date ? Date.parse(`${String(l.expiry_date).slice(0, 10)}T00:00:00Z`) : null;
                    const daysLeft = expMs ? Math.floor((expMs - Date.now()) / 86_400_000) : null;
                    const isExpired = daysLeft !== null && daysLeft < 0 && Number(l.qty_on_hand) > 0;
                    const isSoon = daysLeft !== null && daysLeft >= 0 && daysLeft <= 30 && Number(l.qty_on_hand) > 0;
                    return (
                      <tr key={l.id}>
                        <td className="px-4 py-3 font-mono text-xs font-semibold">{l.lot_number}</td>
                        <td className="px-4 py-3"><p className="font-medium text-slate-900">{l.item_name}</p><p className="text-xs text-slate-500">{l.warehouse_name}</p></td>
                        <td className="px-4 py-3 text-xs font-mono">{l.expiry_date ? formatDateMz(String(l.expiry_date).slice(0, 10)) : 'Sem validade'}</td>
                        <td className="px-4 py-3 text-right font-mono tabular-nums">{Number(l.qty_on_hand)} {l.unit}</td>
                        <td className="px-4 py-3 text-xs font-semibold">
                          {isExpired ? <span className="text-red-700">Expirado</span> : isSoon ? <span className="text-amber-700">Expira em {daysLeft}d</span> : <span className="text-emerald-700">OK</span>}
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

      {/* TAB INVENTARIO FISICO */}
      {activeTab === 'inventario' && (
        <div className="space-y-6">
          {perms?.can_create && stock && stock.warehouses.length > 0 && (
            <form onSubmit={(e) => void handleCreateInventory(e)} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
              <select value={invForm.warehouse_id} onChange={(e) => setInvForm({ ...invForm, warehouse_id: e.target.value })} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                {stock.warehouses.map((w) => <option key={w.id} value={w.id}>{w.name}</option>)}
              </select>
              <input type="date" required value={invForm.inventory_date} onChange={(e) => setInvForm({ ...invForm, inventory_date: e.target.value })} className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
              <input type="text" value={invForm.notes} onChange={(e) => setInvForm({ ...invForm, notes: e.target.value })} placeholder="Notas da contagem" className="px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
              <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg min-h-[40px]">Iniciar inventário</button>
            </form>
          )}

          {inventories.length === 0 ? (
            <EmptyState title="Sem sessões de inventário físico" description="Inicie uma contagem por armazém para apurar quebras/sobras e lançar o acerto contabilístico." />
          ) : (
            <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                  <tr>
                    <th className="text-left px-4 py-3 font-semibold">N.º / Data</th>
                    <th className="text-left px-4 py-3 font-semibold">Armazém</th>
                    <th className="text-right px-4 py-3 font-semibold">Artigos</th>
                    <th className="text-right px-4 py-3 font-semibold">Diferença (MZN)</th>
                    <th className="text-left px-4 py-3 font-semibold">Estado</th>
                    <th className="text-right px-4 py-3 font-semibold">Acção</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {inventories.map((inv) => (
                    <tr key={inv.id}>
                      <td className="px-4 py-3 font-mono text-xs font-semibold">{inv.inventory_number} · {formatDateMz(String(inv.inventory_date).slice(0, 10))}</td>
                      <td className="px-4 py-3">{inv.warehouse_name}</td>
                      <td className="px-4 py-3 text-right font-mono">{inv.line_count}</td>
                      <td className="px-4 py-3 text-right font-mono tabular-nums">{formatMzn(Number(inv.total_variance_value))}</td>
                      <td className="px-4 py-3 text-xs">{inv.status === 'posted' ? 'Confirmado' : 'Em contagem'}</td>
                      <td className="px-4 py-3 text-right text-xs">
                        <button type="button" onClick={() => void handleOpenInventory(inv.id)} className="font-semibold text-brand-700 hover:underline">Abrir contagem</button>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {activeInventory && (
            <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
              <div className="px-5 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h3 className="text-sm font-semibold text-slate-900">{activeInventory.inventory.inventory_number} · {activeInventory.inventory.warehouse_name}</h3>
                  <p className="text-xs text-slate-500">Estado: {activeInventory.inventory.status === 'posted' ? 'Confirmado (acerto aplicado)' : 'Em contagem'}</p>
                </div>
                {activeInventory.inventory.status === 'draft' && (
                  <div className="flex gap-2">
                    {perms?.can_edit && (
                      <button type="button" onClick={() => void handleSaveInventoryCounts()} className="px-3 py-1.5 text-xs font-semibold text-slate-800 border border-slate-300 rounded-lg bg-white hover:bg-slate-100">Guardar contagens</button>
                    )}
                    {perms?.can_approve && (
                      <button type="button" onClick={() => void handlePostInventory()} className="px-3 py-1.5 text-xs font-semibold text-white bg-emerald-700 rounded-lg hover:bg-emerald-800">Confirmar acerto</button>
                    )}
                  </div>
                )}
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-sm">
                  <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                    <tr>
                      <th className="text-left px-4 py-2.5 font-semibold">Artigo</th>
                      <th className="text-right px-4 py-2.5 font-semibold">Stock sistema</th>
                      <th className="text-right px-4 py-2.5 font-semibold">Contagem física</th>
                      <th className="text-right px-4 py-2.5 font-semibold">Diferença</th>
                      <th className="text-right px-4 py-2.5 font-semibold">Valor (MZN)</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {activeInventory.lines.map((l) => {
                      const raw = countDrafts[l.id];
                      const counted = raw !== undefined && raw !== '' ? Number(raw) : null;
                      const calc = calculateInventoryVariance(Number(l.expected_qty), counted, Number(l.unit_cost));
                      return (
                        <tr key={l.id}>
                          <td className="px-4 py-2.5"><span className="font-mono text-xs mr-2">{l.item_code}</span>{l.item_name}</td>
                          <td className="px-4 py-2.5 text-right font-mono">{Number(l.expected_qty)} {l.unit}</td>
                          <td className="px-4 py-2.5 text-right">
                            {activeInventory.inventory.status === 'draft' ? (
                              <input
                                type="number"
                                step="0.001"
                                min="0"
                                value={countDrafts[l.id] ?? ''}
                                onChange={(e) => setCountDrafts((p) => ({ ...p, [l.id]: e.target.value }))}
                                placeholder="—"
                                className="w-28 px-2 py-1 text-right font-mono text-xs border border-slate-300 rounded"
                              />
                            ) : (
                              <span className="font-mono">{l.counted_qty !== null ? Number(l.counted_qty) : '—'}</span>
                            )}
                          </td>
                          <td className={`px-4 py-2.5 text-right font-mono text-xs font-semibold ${calc.kind === 'quebra' ? 'text-red-700' : calc.kind === 'sobra' ? 'text-emerald-700' : 'text-slate-500'}`}>
                            {calc.kind === 'pendente' ? '—' : `${calc.varianceQty > 0 ? '+' : ''}${calc.varianceQty}`}
                          </td>
                          <td className="px-4 py-2.5 text-right font-mono text-xs">{calc.kind === 'pendente' ? '—' : formatMzn(calc.varianceValue)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </div>
      )}

      {/* Modal Devolução de Compra */}
      {returnDoc && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4 print:hidden">
          <form onSubmit={(e) => void handleReturnPurchase(e)} className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Devolução / NC fornecedor</h3>
              <button type="button" onClick={() => setReturnDoc(null)}><X className="w-4 h-4 text-slate-500" /></button>
            </div>
            <p className="text-xs text-slate-600">{returnDoc.supplier_name} · {returnDoc.supplier_doc_number ?? 'Sem n.º'} · {formatMzn(Number(returnDoc.net_payable))}</p>
            <div className="space-y-3 text-sm">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Data</label>
                <input type="date" required value={returnForm.issue_date} onChange={(e) => setReturnForm({ ...returnForm, issue_date: e.target.value })} className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Motivo da devolução</label>
                <input type="text" required minLength={3} value={returnForm.reason} onChange={(e) => setReturnForm({ ...returnForm, reason: e.target.value })} placeholder="Ex.: Artigo danificado, divergência de quantidade" className="w-full px-3 py-2 border border-slate-300 rounded-lg" />
              </div>
              <label className="flex items-center gap-2 text-xs text-slate-700">
                <input type="checkbox" checked={returnForm.restore_stock_out} onChange={(e) => setReturnForm({ ...returnForm, restore_stock_out: e.target.checked })} />
                Dar saída automática da mercadoria em stock
              </label>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setReturnDoc(null)} className="px-4 py-2 text-xs border border-slate-300 rounded-lg">Cancelar</button>
              <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-amber-700 rounded-lg">Confirmar devolução</button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Recepção de Encomenda */}
      {receiveOrder && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4 print:hidden">
          <form onSubmit={(e) => void handleReceivePO(e)} className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-2xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Recepcionar {receiveOrder.order_number}</h3>
              <button type="button" onClick={() => setReceiveOrder(null)}><X className="w-4 h-4 text-slate-500" /></button>
            </div>
            <div className="space-y-3 max-h-80 overflow-y-auto">
              {receiveOrder.lines.map((l) => {
                const rem = Math.max(0, Number(l.qty_ordered) - Number(l.qty_received));
                const cur = receiveDraft[l.id] ?? { qty: '0', lot: '', expiry: '' };
                return (
                  <div key={l.id} className="border border-slate-200 rounded-lg p-3 grid grid-cols-1 sm:grid-cols-12 gap-2 items-end text-xs">
                    <div className="sm:col-span-5">
                      <p className="font-medium text-slate-900">{l.description}</p>
                      <p className="text-slate-500">Encomendado: {Number(l.qty_ordered)} · Pendente: {rem}</p>
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[10px] text-slate-500 mb-0.5">Receber</label>
                      <input type="number" step="0.001" min="0" max={rem} value={cur.qty} onChange={(e) => setReceiveDraft((p) => ({ ...p, [l.id]: { ...cur, qty: e.target.value } }))} className="w-full px-2 py-1.5 font-mono border border-slate-300 rounded" />
                    </div>
                    <div className="sm:col-span-2">
                      <label className="block text-[10px] text-slate-500 mb-0.5">Lote (opc.)</label>
                      <input type="text" value={cur.lot} onChange={(e) => setReceiveDraft((p) => ({ ...p, [l.id]: { ...cur, lot: e.target.value.toUpperCase() } }))} className="w-full px-2 py-1.5 font-mono border border-slate-300 rounded" />
                    </div>
                    <div className="sm:col-span-3">
                      <label className="block text-[10px] text-slate-500 mb-0.5">Validade (opc.)</label>
                      <input type="date" value={cur.expiry} onChange={(e) => setReceiveDraft((p) => ({ ...p, [l.id]: { ...cur, expiry: e.target.value } }))} className="w-full px-2 py-1.5 border border-slate-300 rounded" />
                    </div>
                  </div>
                );
              })}
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setReceiveOrder(null)} className="px-4 py-2 text-xs border border-slate-300 rounded-lg">Cancelar</button>
              <button type="submit" className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg">Confirmar recepção</button>
            </div>
          </form>
        </div>
      )}

      <CalculationModal explanation={calcModal} onClose={() => setCalcModal(null)} />
    </div>
  );
}
