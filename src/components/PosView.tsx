import { useCallback, useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import {
  ArrowDownCircle,
  ArrowUpCircle,
  Banknote,
  Barcode,
  CheckCircle2,
  ClipboardList,
  CreditCard,
  Lock,
  Minus,
  Monitor,
  Pencil,
  Plus,
  Printer,
  Receipt,
  RefreshCw,
  Search,
  ShoppingCart,
  Trash2,
  Unlock,
  X,
} from 'lucide-react';
import { SALES_DOC_LABELS, type SalesDocType, type TaxCode } from '../../shared/commercialSchemas.ts';
import {
  POS_PAYMENT_METHODS,
  POS_PAYMENT_METHOD_LABELS,
  calculatePosCheckoutSummary,
  calculateShiftExpectedCash,
  type PosDocType,
  type PosPaymentMethod,
} from '../../shared/posSchemas.ts';
import type { SessionContext } from '../../shared/types.ts';
import { formatDateMz, formatMzn } from '../../shared/mozambiqueTaxEngine.ts';
import { apiRequest } from '../lib/api.ts';
import { EmptyState, LoadingRows, SectionHeader, StateBanner } from './ui.tsx';

type PosTab = 'balcao' | 'turnos' | 'caixas';

interface PosRegisterRow {
  id: string;
  code: string;
  name: string;
  warehouse_id: string | null;
  warehouse_name: string | null;
  treasury_account_id: string | null;
  treasury_account_name: string | null;
  default_doc_type: PosDocType;
  is_active?: boolean;
  open_shift_id: string | null;
}

interface PosCatalogItem {
  id: string;
  code: string;
  barcode: string | null;
  category: string | null;
  name: string;
  item_kind: 'produto' | 'servico';
  unit: string;
  unit_price: string;
  tax_code: TaxCode;
  exemption_reason: string | null;
  track_stock: boolean;
  min_stock: string;
  qty_on_hand: string;
}

interface CustomerOption {
  id: string;
  code: string;
  name: string;
  nuit: string | null;
}

interface WarehouseOption {
  id: string;
  code: string;
  name: string;
}

interface CartLine {
  item_id: string;
  code: string;
  description: string;
  quantity: number;
  unit_price: number;
  discount_percent: number;
  tax_code: TaxCode;
  exemption_reason: string | null;
  price_includes_vat: boolean;
}

interface PaymentEntry {
  id: string;
  method: PosPaymentMethod;
  amount: string;
  reference: string;
}

interface ShiftReport {
  reportType: 'X' | 'Z';
  shift: {
    id: string;
    register_id: string;
    register_code: string;
    register_name: string;
    opened_by_name: string | null;
    closed_by_name: string | null;
    status: 'open' | 'closed';
    opening_float: string;
    expected_cash: number;
    counted_cash: number | null;
    cash_variance: number | null;
    total_sales: number;
    sales_count: number;
    opened_at: string;
    closed_at: string | null;
  };
  paymentBreakdown: Array<{ method: PosPaymentMethod; label: string; total: number; count: number }>;
  taxBreakdown: Array<{ rate: number; base: number; vat: number; total: number }>;
  taxTotal: number;
  cashSummary: {
    openingFloat: number;
    cashSalesTotal: number;
    cashAdditions: number;
    cashDrops: number;
    expectedCash: number;
    countedCash: number | null;
    variance: number | null;
  };
  cashMovements: Array<{
    id: string;
    movement_type: 'reforco' | 'sangria';
    amount: string;
    reason: string;
    created_by_name: string | null;
    created_at: string;
  }>;
  sales: Array<{
    id: string;
    doc_number: string | null;
    doc_type: SalesDocType;
    created_at: string;
    grand_total: string;
    customer_name: string;
    status: string;
  }>;
}

interface ShiftListRow {
  id: string;
  register_code: string;
  register_name: string;
  opened_by_name: string | null;
  closed_by_name: string | null;
  status: 'open' | 'closed';
  opening_float: string;
  expected_cash: string;
  counted_cash: string | null;
  cash_variance: string | null;
  total_sales: string;
  sales_count: number;
  opened_at: string;
  closed_at: string | null;
}

interface ThermalReceiptData {
  document: {
    id: string;
    doc_type: SalesDocType;
    doc_number: string | null;
    issue_date: string;
    created_at: string;
    company_tax_regime: 'geral' | 'ispc';
    company_name: string;
    company_nuit: string;
    company_address: string | null;
    company_province: string | null;
    company_phone: string | null;
    customer_name: string;
    customer_nuit: string | null;
    register_code: string | null;
    register_name: string | null;
    operator_name: string | null;
    subtotal: string;
    tax_total: string;
    grand_total: string;
  };
  lines: Array<{
    id: string;
    description: string;
    quantity: string;
    unit_price: string;
    discount_amount: string;
    tax_rate_percent: string;
    line_total: string;
  }>;
  payments: Array<{ id: string; amount: string; method: PosPaymentMethod; reference: string | null }>;
  verificationCode: string;
  qrDataUrl: string;
}

function formatDateTimeMz(iso: string): string {
  try {
    return new Intl.DateTimeFormat('pt-MZ', {
      timeZone: 'Africa/Maputo',
      day: '2-digit',
      month: '2-digit',
      year: 'numeric',
      hour: '2-digit',
      minute: '2-digit',
    }).format(new Date(iso));
  } catch {
    return formatDateMz(iso.slice(0, 10));
  }
}

export function PosView({ session }: { session: SessionContext }) {
  const perms = session.permissions?.pos;
  const isIspc = session.company?.tax_regime === 'ispc';
  const companyRegime: 'geral' | 'ispc' = isIspc ? 'ispc' : 'geral';

  const [activeTab, setActiveTab] = useState<PosTab>('balcao');
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ tone: 'success' | 'error' | 'warning' | 'info'; text: string } | null>(null);

  const [registers, setRegisters] = useState<PosRegisterRow[]>([]);
  const [selectedRegisterId, setSelectedRegisterId] = useState<string>('');
  const [currentShift, setCurrentShift] = useState<ShiftReport | null>(null);
  const [shiftsHistory, setShiftsHistory] = useState<ShiftListRow[]>([]);
  const [catalog, setCatalog] = useState<PosCatalogItem[]>([]);
  const [customers, setCustomers] = useState<CustomerOption[]>([]);
  const [warehouses, setWarehouses] = useState<WarehouseOption[]>([]);

  const [search, setSearch] = useState('');
  const [selectedCategory, setSelectedCategory] = useState<string>('TODAS');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  const [docType, setDocType] = useState<PosDocType>('factura_recibo');
  const [selectedCustomerId, setSelectedCustomerId] = useState<string>('');
  const [cart, setCart] = useState<CartLine[]>([]);

  // Modais
  const [openShiftFloat, setOpenShiftFloat] = useState('0');
  const [showOpenShiftModal, setShowOpenShiftModal] = useState(false);
  const [showMovementModal, setShowMovementModal] = useState<'reforco' | 'sangria' | null>(null);
  const [movementForm, setMovementForm] = useState({ amount: '', reason: '' });
  const [showCloseShiftModal, setShowCloseShiftModal] = useState(false);
  const [closeCountedCash, setCloseCountedCash] = useState('');
  const [closeNotes, setCloseNotes] = useState('');

  const [showPayModal, setShowPayModal] = useState(false);
  const [paymentEntries, setPaymentEntries] = useState<PaymentEntry[]>([]);
  const [saleNotes, setSaleNotes] = useState('');

  const [receiptModal, setReceiptModal] = useState<{ receipt: ThermalReceiptData; changeDue?: number } | null>(null);
  const [reportModal, setReportModal] = useState<ShiftReport | null>(null);

  const [regForm, setRegForm] = useState({
    code: '',
    name: '',
    warehouse_id: '',
    default_doc_type: 'factura_recibo' as PosDocType,
  });
  const [editingRegister, setEditingRegister] = useState<PosRegisterRow | null>(null);
  const [editRegForm, setEditRegForm] = useState({
    code: '',
    name: '',
    warehouse_id: '',
    default_doc_type: 'factura_recibo' as PosDocType,
    is_active: true,
  });

  const activeRegisters = useMemo(
    () => registers.filter((r) => r.is_active !== false),
    [registers]
  );

  const selectedRegister = useMemo(
    () => activeRegisters.find((r) => r.id === selectedRegisterId) ?? activeRegisters[0] ?? null,
    [activeRegisters, selectedRegisterId]
  );

  const loadPosData = useCallback(async (regIdOverride?: string) => {
    setLoading(true);
    try {
      const regList = await apiRequest<PosRegisterRow[]>('/api/pos/registers?include_inactive=1');
      setRegisters(regList);
      const activeList = regList.filter((r) => r.is_active !== false);

      const targetRegId = regIdOverride && activeList.some((r) => r.id === regIdOverride)
        ? regIdOverride
        : activeList.some((r) => r.id === selectedRegisterId)
          ? selectedRegisterId
          : activeList[0]?.id || '';
      if (targetRegId !== selectedRegisterId) {
        setSelectedRegisterId(targetRegId);
      }

      const targetReg = activeList.find((r) => r.id === targetRegId) ?? activeList[0] ?? null;
      if (targetReg) {
        setDocType(targetReg.default_doc_type);
      }

      const whParam = targetReg?.warehouse_id ? `?warehouse_id=${targetReg.warehouse_id}` : '';
      const shiftParam = targetReg ? `?register_id=${targetReg.id}` : '';

      const [catRes, shiftRes, shiftsRes] = await Promise.all([
        apiRequest<{ items: PosCatalogItem[] }>(`/api/pos/catalog${whParam}`),
        apiRequest<ShiftReport | null>(`/api/pos/shifts/current${shiftParam}`),
        apiRequest<ShiftListRow[]>('/api/pos/shifts'),
      ]);

      setCatalog(catRes.items);
      setCurrentShift(shiftRes);
      setShiftsHistory(shiftsRes);

      if (session.permissions?.vendas?.can_view) {
        const custRes = await apiRequest<CustomerOption[]>('/api/sales/customers').catch(() => []);
        setCustomers(custRes);
      }
      if (session.permissions?.compras?.can_view) {
        const stockRes = await apiRequest<{ warehouses: WarehouseOption[] }>('/api/stock/overview').catch(() => ({
          warehouses: [],
        }));
        setWarehouses(stockRes.warehouses);
        if (stockRes.warehouses.length > 0) {
          setRegForm((prev) => (prev.warehouse_id ? prev : { ...prev, warehouse_id: stockRes.warehouses[0].id }));
        }
      }
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao carregar dados do POS.' });
    } finally {
      setLoading(false);
    }
  }, [selectedRegisterId, session.permissions?.compras?.can_view, session.permissions?.vendas?.can_view]);

  useEffect(() => {
    void loadPosData();
  }, [loadPosData]);

  const categories = useMemo(() => {
    const set = new Set<string>();
    for (const item of catalog) {
      if (item.category?.trim()) set.add(item.category.trim());
    }
    return ['TODAS', ...Array.from(set).sort((a, b) => a.localeCompare(b))];
  }, [catalog]);

  const filteredCatalog = useMemo(() => {
    const q = search.trim().toLowerCase();
    return catalog.filter((item) => {
      if (selectedCategory !== 'TODAS' && (item.category?.trim() || '') !== selectedCategory) return false;
      if (!q) return true;
      return (
        item.name.toLowerCase().includes(q) ||
        item.code.toLowerCase().includes(q) ||
        (item.barcode?.toLowerCase().includes(q) ?? false) ||
        (item.category?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [catalog, search, selectedCategory]);

  const checkoutPreview = useMemo(
    () =>
      calculatePosCheckoutSummary(
        cart.map((l) => ({
          description: l.description,
          quantity: l.quantity,
          unitPrice: l.unit_price,
          discountPercent: l.discount_percent,
          taxCode: l.tax_code,
          exemptionReason: l.exemption_reason,
          priceIncludesVat: l.price_includes_vat,
        })),
        paymentEntries.map((p) => ({
          method: p.method,
          amount: Number(p.amount) || 0,
          reference: p.reference,
        })),
        companyRegime
      ),
    [cart, paymentEntries, companyRegime]
  );

  function addItemToCart(item: PosCatalogItem) {
    setCart((prev) => {
      const idx = prev.findIndex((x) => x.item_id === item.id);
      if (idx >= 0) {
        return prev.map((x, i) => (i === idx ? { ...x, quantity: Math.round((x.quantity + 1) * 1000) / 1000 } : x));
      }
      return [
        ...prev,
        {
          item_id: item.id,
          code: item.code,
          description: item.name,
          quantity: 1,
          unit_price: Number(item.unit_price),
          discount_percent: 0,
          tax_code: isIspc ? 'ispc_nao_sujeito' : item.tax_code,
          exemption_reason: item.exemption_reason,
          price_includes_vat: true,
        },
      ];
    });
  }

  function handleSearchKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key !== 'Enter') return;
    const q = search.trim().toLowerCase();
    if (!q) return;
    const exact = catalog.find(
      (i) => (i.barcode && i.barcode.toLowerCase() === q) || i.code.toLowerCase() === q
    );
    if (exact) {
      e.preventDefault();
      addItemToCart(exact);
      setSearch('');
      setMessage(null);
    } else if (filteredCatalog.length === 1) {
      e.preventDefault();
      addItemToCart(filteredCatalog[0]);
      setSearch('');
      setMessage(null);
    }
  }

  function openPaymentModal() {
    if (!currentShift) {
      setMessage({ tone: 'warning', text: 'Abra um turno de caixa antes de finalizar vendas.' });
      setShowOpenShiftModal(true);
      return;
    }
    if (cart.length === 0) return;
    const preview = calculatePosCheckoutSummary(
      cart.map((l) => ({
        description: l.description,
        quantity: l.quantity,
        unitPrice: l.unit_price,
        discountPercent: l.discount_percent,
        taxCode: l.tax_code,
        exemptionReason: l.exemption_reason,
        priceIncludesVat: l.price_includes_vat,
      })),
      [],
      companyRegime
    );
    setPaymentEntries([
      { id: crypto.randomUUID(), method: 'numerario', amount: preview.grandTotal.toFixed(2), reference: '' },
    ]);
    setSaleNotes('');
    setShowPayModal(true);
  }

  async function handleCreateRegister(e: FormEvent) {
    e.preventDefault();
    setBusy(true);
    setMessage(null);
    try {
      const created = await apiRequest<PosRegisterRow>('/api/pos/registers', {
        method: 'POST',
        body: JSON.stringify({
          code: regForm.code,
          name: regForm.name,
          warehouse_id: regForm.warehouse_id || null,
          default_doc_type: regForm.default_doc_type,
        }),
      });
      setRegForm({ code: '', name: '', warehouse_id: regForm.warehouse_id, default_doc_type: 'factura_recibo' });
      setMessage({ tone: 'success', text: `Caixa ${created.code} — ${created.name} criada.` });
      await loadPosData(created.id);
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao criar caixa POS.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleUpdateRegister(e: FormEvent) {
    e.preventDefault();
    if (!editingRegister) return;
    setBusy(true);
    setMessage(null);
    try {
      await apiRequest(`/api/pos/registers/${editingRegister.id}`, {
        method: 'PATCH',
        body: JSON.stringify({
          code: editRegForm.code,
          name: editRegForm.name,
          warehouse_id: editRegForm.warehouse_id || null,
          default_doc_type: editRegForm.default_doc_type,
          is_active: editRegForm.is_active,
        }),
      });
      setEditingRegister(null);
      setMessage({ tone: 'success', text: 'Caixa POS actualizada.' });
      await loadPosData();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao actualizar caixa POS.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleToggleRegisterActive(reg: PosRegisterRow) {
    setBusy(true);
    setMessage(null);
    const nextActive = reg.is_active === false;
    try {
      await apiRequest(`/api/pos/registers/${reg.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ is_active: nextActive }),
      });
      setMessage({ tone: 'success', text: nextActive ? `Caixa ${reg.code} reactivada.` : `Caixa ${reg.code} desactivada.` });
      await loadPosData();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao alterar estado da caixa.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleOpenShift(e: FormEvent) {
    e.preventDefault();
    if (!selectedRegister) return;
    setBusy(true);
    setMessage(null);
    try {
      const report = await apiRequest<ShiftReport>('/api/pos/shifts/open', {
        method: 'POST',
        body: JSON.stringify({
          register_id: selectedRegister.id,
          opening_float: Number(openShiftFloat) || 0,
        }),
      });
      setCurrentShift(report);
      setShowOpenShiftModal(false);
      setOpenShiftFloat('0');
      setMessage({ tone: 'success', text: `Turno aberto em ${selectedRegister.name}.` });
      await loadPosData(selectedRegister.id);
      searchInputRef.current?.focus();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao abrir turno.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleCashMovement(e: FormEvent) {
    e.preventDefault();
    if (!currentShift || !showMovementModal) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await apiRequest<{ report: ShiftReport }>(`/api/pos/shifts/${currentShift.shift.id}/cash-movement`, {
        method: 'POST',
        body: JSON.stringify({
          movement_type: showMovementModal,
          amount: Number(movementForm.amount),
          reason: movementForm.reason,
        }),
      });
      setCurrentShift(res.report);
      setMessage({
        tone: 'success',
        text: showMovementModal === 'reforco' ? 'Reforço de caixa registado.' : 'Sangria de caixa registada.',
      });
      setShowMovementModal(null);
      setMovementForm({ amount: '', reason: '' });
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao registar movimento.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleCloseShift(e: FormEvent) {
    e.preventDefault();
    if (!currentShift) return;
    setBusy(true);
    setMessage(null);
    try {
      const report = await apiRequest<ShiftReport>(`/api/pos/shifts/${currentShift.shift.id}/close`, {
        method: 'POST',
        body: JSON.stringify({
          counted_cash: Number(closeCountedCash) || 0,
          notes: closeNotes || null,
        }),
      });
      setShowCloseShiftModal(false);
      setCloseCountedCash('');
      setCloseNotes('');
      setCurrentShift(null);
      setReportModal(report);
      setMessage({ tone: 'success', text: 'Turno encerrado com relatório Z.' });
      await loadPosData(selectedRegister?.id);
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao fechar turno.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleConfirmCheckout(e: FormEvent) {
    e.preventDefault();
    if (!currentShift || !checkoutPreview.isValidPayment) return;
    setBusy(true);
    setMessage(null);
    try {
      const res = await apiRequest<{ receipt: ThermalReceiptData; changeDue: number }>('/api/pos/checkout', {
        method: 'POST',
        body: JSON.stringify({
          shift_id: currentShift.shift.id,
          doc_type: docType,
          customer_id: selectedCustomerId || null,
          notes: saleNotes || null,
          lines: cart.map((l) => ({
            item_id: l.item_id,
            description: l.description,
            quantity: l.quantity,
            unit_price: l.unit_price,
            discount_percent: l.discount_percent,
            tax_code: l.tax_code,
            exemption_reason: l.exemption_reason,
            price_includes_vat: l.price_includes_vat,
          })),
          payments: paymentEntries.map((p) => ({
            method: p.method,
            amount: Number(p.amount) || 0,
            reference: p.reference || null,
          })),
        }),
      });
      setShowPayModal(false);
      setCart([]);
      setReceiptModal({ receipt: res.receipt, changeDue: res.changeDue });
      setMessage({
        tone: 'success',
        text: `Venda ${res.receipt.document.doc_number} emitida! Troco: ${formatMzn(res.changeDue)}.`,
      });
      await loadPosData(selectedRegister?.id);
      searchInputRef.current?.focus();
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao concluir venda.' });
    } finally {
      setBusy(false);
    }
  }

  async function handleOpenReceipt(documentId: string) {
    try {
      const receipt = await apiRequest<ThermalReceiptData>(`/api/pos/receipt/${documentId}`);
      setReceiptModal({ receipt });
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao carregar talão.' });
    }
  }

  async function handleOpenShiftReport(shiftId: string) {
    try {
      const report = await apiRequest<ShiftReport>(`/api/pos/shifts/${shiftId}/report`);
      setReportModal(report);
    } catch (err) {
      setMessage({ tone: 'error', text: err instanceof Error ? err.message : 'Erro ao abrir relatório do turno.' });
    }
  }

  const closeVariancePreview = useMemo(() => {
    if (!currentShift) return null;
    const num = Number(closeCountedCash);
    if (closeCountedCash === '' || Number.isNaN(num)) return null;
    return calculateShiftExpectedCash({
      openingFloat: currentShift.cashSummary.openingFloat,
      cashSalesTotal: currentShift.cashSummary.cashSalesTotal,
      cashAdditions: currentShift.cashSummary.cashAdditions,
      cashDrops: currentShift.cashSummary.cashDrops,
      countedCash: num,
    }).cashVariance;
  }, [currentShift, closeCountedCash]);

  const tabs: Array<{ key: PosTab; label: string; icon: typeof Monitor }> = [
    { key: 'balcao', label: 'Balcão de venda', icon: ShoppingCart },
    { key: 'turnos', label: 'Turnos e Fecho X/Z', icon: ClipboardList },
    { key: 'caixas', label: 'Caixas POS', icon: Monitor },
  ];

  return (
    <div className="space-y-6">
      <div className="print:hidden space-y-5">
        <SectionHeader
          title="POS — Ponto de venda"
          subtitle={
            isIspc
              ? 'Terminal de balcão (Regime ISPC sem IVA), leitura de código de barras, pagamento misto, talão 80mm e fecho X/Z.'
              : 'Terminal de balcão (Regime Geral com IVA), leitura de código de barras, pagamento misto, talão 80mm e fecho X/Z.'
          }
          action={
            <button
              type="button"
              onClick={() => void loadPosData(selectedRegister?.id)}
              className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 min-h-[38px]"
            >
              <RefreshCw className="w-3.5 h-3.5" />
              Actualizar
            </button>
          }
        />

        <div className="flex flex-wrap gap-1 border-b border-slate-200">
          {tabs.map((t) => {
            const Icon = t.icon;
            const active = activeTab === t.key;
            return (
              <button
                key={t.key}
                type="button"
                onClick={() => setActiveTab(t.key)}
                className={`inline-flex items-center gap-2 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors min-h-[44px] ${
                  active ? 'border-brand-700 text-brand-800' : 'border-transparent text-slate-600 hover:text-slate-900'
                }`}
              >
                <Icon className="w-4 h-4" />
                {t.label}
              </button>
            );
          })}
        </div>

        {message && <StateBanner tone={message.tone} message={message.text} onDismiss={() => setMessage(null)} />}

        {loading ? (
          <LoadingRows rows={4} />
        ) : (
          <>
            {/* BALCÃO DE VENDA */}
            {activeTab === 'balcao' && (
              <>
                {activeRegisters.length === 0 ? (
                  <EmptyState
                    title="Nenhuma caixa POS activa"
                    description="Crie ou reactive uma caixa POS (ex.: CAIXA01 — Balcão Principal) para começar a vender."
                    action={
                      <button
                        type="button"
                        onClick={() => setActiveTab('caixas')}
                        className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[40px]"
                      >
                        Configurar caixa POS
                      </button>
                    }
                  />
                ) : (
                  <div className="space-y-4">
                    {/* Barra de controlo da caixa / turno */}
                    <div className="bg-white border border-slate-200 rounded-xl p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
                      <div className="flex flex-wrap items-center gap-3">
                        <div className="flex items-center gap-2">
                          <Monitor className="w-4 h-4 text-slate-500" />
                          <select
                            value={selectedRegister?.id ?? ''}
                            onChange={(e) => {
                              setSelectedRegisterId(e.target.value);
                              void loadPosData(e.target.value);
                            }}
                            className="px-3 py-1.5 text-sm font-medium border border-slate-300 rounded-lg min-h-[38px]"
                          >
                            {activeRegisters.map((r) => (
                              <option key={r.id} value={r.id}>
                                {r.code} — {r.name} {r.open_shift_id ? '(Aberta)' : '(Fechada)'}
                              </option>
                            ))}
                          </select>
                        </div>

                        {currentShift ? (
                          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs">
                            <span className="font-semibold text-emerald-700">Turno aberto</span>
                            <span className="text-slate-600">
                              Fundo: <strong className="font-mono">{formatMzn(currentShift.cashSummary.openingFloat)}</strong>
                            </span>
                            <span className="text-slate-600">
                              Em caixa: <strong className="font-mono text-slate-900">{formatMzn(currentShift.cashSummary.expectedCash)}</strong>
                            </span>
                            <span className="text-slate-600">
                              Vendas ({currentShift.shift.sales_count}): <strong className="font-mono text-brand-800">{formatMzn(currentShift.shift.total_sales)}</strong>
                            </span>
                          </div>
                        ) : (
                          <span className="text-xs font-medium text-amber-700">Nenhum turno aberto nesta caixa</span>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {currentShift ? (
                          <>
                            {perms?.can_edit && (
                              <>
                                <button
                                  type="button"
                                  onClick={() => setShowMovementModal('reforco')}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 min-h-[36px]"
                                >
                                  <ArrowUpCircle className="w-3.5 h-3.5 text-emerald-700" />
                                  Reforço
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setShowMovementModal('sangria')}
                                  className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 min-h-[36px]"
                                >
                                  <ArrowDownCircle className="w-3.5 h-3.5 text-amber-700" />
                                  Sangria
                                </button>
                              </>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleOpenShiftReport(currentShift.shift.id)}
                              className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-slate-700 border border-slate-300 rounded-lg hover:bg-slate-50 min-h-[36px]"
                            >
                              <Receipt className="w-3.5 h-3.5" />
                              Relatório X
                            </button>
                            {perms?.can_approve && (
                              <button
                                type="button"
                                onClick={() => {
                                  setCloseCountedCash(currentShift.cashSummary.expectedCash.toFixed(2));
                                  setShowCloseShiftModal(true);
                                }}
                                className="inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white bg-slate-800 rounded-lg hover:bg-slate-900 min-h-[36px]"
                              >
                                <Lock className="w-3.5 h-3.5" />
                                Fechar turno (Z)
                              </button>
                            )}
                          </>
                        ) : (
                          perms?.can_create && (
                            <button
                              type="button"
                              onClick={() => setShowOpenShiftModal(true)}
                              className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[38px]"
                            >
                              <Unlock className="w-3.5 h-3.5" />
                              Abrir turno
                            </button>
                          )
                        )}
                      </div>
                    </div>

                    {/* Grid principal: Catálogo (esquerda) + Carrinho (direita) */}
                    <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start">
                      {/* Catálogo e pesquisa por código de barras */}
                      <div className="lg:col-span-7 space-y-4">
                        <div className="bg-white border border-slate-200 rounded-xl p-4 space-y-3">
                          <div className="relative">
                            <Barcode className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                            <input
                              ref={searchInputRef}
                              type="search"
                              value={search}
                              onChange={(e) => setSearch(e.target.value)}
                              onKeyDown={handleSearchKeyDown}
                              placeholder="Ler código de barras, código ou pesquisar artigo (Enter adiciona)..."
                              className="w-full pl-9 pr-3 py-2.5 text-sm border border-slate-300 rounded-lg focus:border-brand-700 outline-none min-h-[44px]"
                            />
                          </div>

                          {categories.length > 1 && (
                            <div className="flex flex-wrap gap-1.5">
                              {categories.map((cat) => (
                                <button
                                  key={cat}
                                  type="button"
                                  onClick={() => setSelectedCategory(cat)}
                                  className={`px-3 py-1.5 text-xs font-medium rounded-lg border transition-colors min-h-[32px] ${
                                    selectedCategory === cat
                                      ? 'bg-brand-700 text-white border-brand-700'
                                      : 'bg-slate-50 text-slate-700 border-slate-200 hover:bg-slate-100'
                                  }`}
                                >
                                  {cat === 'TODAS' ? 'Todas categorias' : cat}
                                </button>
                              ))}
                            </div>
                          )}
                        </div>

                        {filteredCatalog.length === 0 ? (
                          <div className="bg-white border border-slate-200 rounded-xl p-8 text-center text-sm text-slate-500">
                            <Search className="w-6 h-6 text-slate-300 mx-auto mb-2" />
                            Nenhum artigo encontrado. Adicione produtos no separador Catálogo em Vendas.
                          </div>
                        ) : (
                          <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                            {filteredCatalog.map((item) => {
                              const qty = Number(item.qty_on_hand);
                              const lowStock = item.track_stock && qty <= Number(item.min_stock);
                              return (
                                <button
                                  key={item.id}
                                  type="button"
                                  onClick={() => addItemToCart(item)}
                                  className="text-left bg-white border border-slate-200 hover:border-brand-600 rounded-xl p-3.5 transition-colors flex flex-col justify-between min-h-[116px] active:scale-[0.99]"
                                >
                                  <div>
                                    <div className="flex items-start justify-between gap-2">
                                      <span className="font-mono text-[10px] text-slate-500">{item.code}</span>
                                      {item.track_stock && (
                                        <span className={`font-mono text-[10px] font-medium ${lowStock ? 'text-amber-700' : 'text-slate-500'}`}>
                                          Stock: {qty}
                                        </span>
                                      )}
                                    </div>
                                    <p className="mt-1 text-sm font-semibold text-slate-900 line-clamp-2">{item.name}</p>
                                    {item.category && <p className="mt-0.5 text-[11px] text-slate-500 truncate">{item.category}</p>}
                                  </div>
                                  <div className="mt-3 pt-2 border-t border-slate-100 flex items-center justify-between">
                                    <span className="font-mono text-sm font-bold text-brand-800">{formatMzn(Number(item.unit_price))}</span>
                                    <span className="text-[10px] text-slate-500">/{item.unit}</span>
                                  </div>
                                </button>
                              );
                            })}
                          </div>
                        )}
                      </div>

                      {/* Carrinho de venda */}
                      <div className="lg:col-span-5 bg-white border border-slate-200 rounded-xl overflow-hidden flex flex-col lg:sticky lg:top-20">
                        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between gap-2 bg-slate-50">
                          <h3 className="text-sm font-semibold text-slate-900 inline-flex items-center gap-2">
                            <ShoppingCart className="w-4 h-4 text-brand-700" />
                            Carrinho ({cart.reduce((s, x) => s + x.quantity, 0)})
                          </h3>
                          <div className="flex items-center gap-1">
                            <button
                              type="button"
                              onClick={() => setDocType('factura_recibo')}
                              className={`px-2.5 py-1 text-[11px] font-semibold rounded border ${
                                docType === 'factura_recibo'
                                  ? 'bg-brand-700 text-white border-brand-700'
                                  : 'bg-white text-slate-700 border-slate-300'
                              }`}
                            >
                              FR
                            </button>
                            <button
                              type="button"
                              onClick={() => setDocType('talao_venda')}
                              className={`px-2.5 py-1 text-[11px] font-semibold rounded border ${
                                docType === 'talao_venda'
                                  ? 'bg-brand-700 text-white border-brand-700'
                                  : 'bg-white text-slate-700 border-slate-300'
                              }`}
                            >
                              Talão
                            </button>
                          </div>
                        </div>

                        <div className="p-3 border-b border-slate-100">
                          <select
                            value={selectedCustomerId}
                            onChange={(e) => setSelectedCustomerId(e.target.value)}
                            className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg min-h-[36px]"
                          >
                            <option value="">Consumidor Final (venda de balcão)</option>
                            {customers.map((c) => (
                              <option key={c.id} value={c.id}>
                                {c.name} {c.nuit ? `· NUIT ${c.nuit}` : ''}
                              </option>
                            ))}
                          </select>
                        </div>

                        <div className="divide-y divide-slate-100 max-h-[340px] overflow-y-auto">
                          {cart.length === 0 ? (
                            <div className="p-8 text-center text-xs text-slate-500">
                              Toque num artigo ou leia um código de barras para iniciar a venda.
                            </div>
                          ) : (
                            cart.map((line, idx) => (
                              <div key={line.item_id} className="p-3 space-y-2">
                                <div className="flex items-start justify-between gap-2">
                                  <div className="min-w-0">
                                    <p className="text-xs font-semibold text-slate-900 truncate">{line.description}</p>
                                    <p className="text-[11px] text-slate-500 font-mono">
                                      {formatMzn(line.unit_price)} · {line.tax_code === 'normal_16' ? 'IVA 16%' : line.tax_code === 'reduzida_5' ? 'IVA 5%' : '0%'}
                                    </p>
                                  </div>
                                  <button
                                    type="button"
                                    onClick={() => setCart((p) => p.filter((_, i) => i !== idx))}
                                    className="p-1 text-slate-400 hover:text-red-700"
                                    aria-label="Remover artigo"
                                  >
                                    <Trash2 className="w-3.5 h-3.5" />
                                  </button>
                                </div>
                                <div className="flex items-center justify-between gap-2">
                                  <div className="flex items-center gap-1">
                                    <button
                                      type="button"
                                      onClick={() =>
                                        setCart((p) =>
                                          p
                                            .map((x, i) => (i === idx ? { ...x, quantity: Math.max(0, x.quantity - 1) } : x))
                                            .filter((x) => x.quantity > 0)
                                        )
                                      }
                                      className="w-7 h-7 flex items-center justify-center rounded border border-slate-300 text-slate-700 hover:bg-slate-50"
                                    >
                                      <Minus className="w-3 h-3" />
                                    </button>
                                    <input
                                      type="number"
                                      step="0.1"
                                      min="0.1"
                                      value={line.quantity}
                                      onChange={(e) => {
                                        const v = Number(e.target.value);
                                        if (v > 0) setCart((p) => p.map((x, i) => (i === idx ? { ...x, quantity: v } : x)));
                                      }}
                                      className="w-12 text-center text-xs font-mono border border-slate-300 rounded h-7"
                                    />
                                    <button
                                      type="button"
                                      onClick={() => setCart((p) => p.map((x, i) => (i === idx ? { ...x, quantity: x.quantity + 1 } : x)))}
                                      className="w-7 h-7 flex items-center justify-center rounded border border-slate-300 text-slate-700 hover:bg-slate-50"
                                    >
                                      <Plus className="w-3 h-3" />
                                    </button>
                                  </div>
                                  <label className="flex items-center gap-1 text-[10px] text-slate-500">
                                    Desc.%
                                    <input
                                      type="number"
                                      min="0"
                                      max="100"
                                      step="1"
                                      value={line.discount_percent}
                                      onChange={(e) => {
                                        const v = Math.min(100, Math.max(0, Number(e.target.value) || 0));
                                        setCart((p) => p.map((x, i) => (i === idx ? { ...x, discount_percent: v } : x)));
                                      }}
                                      className="w-12 text-right font-mono border border-slate-300 rounded px-1 h-7 text-xs text-slate-900"
                                    />
                                  </label>
                                  <span className="font-mono text-xs font-semibold text-slate-900 tabular-nums">
                                    {formatMzn(checkoutPreview.lines[idx]?.lineTotal ?? 0)}
                                  </span>
                                </div>
                              </div>
                            ))
                          )}
                        </div>

                        <div className="p-4 border-t border-slate-200 bg-slate-50 space-y-2">
                          <div className="flex justify-between text-xs text-slate-600">
                            <span>Subtotal sem IVA</span>
                            <span className="font-mono">{formatMzn(checkoutPreview.subtotal)}</span>
                          </div>
                          {checkoutPreview.discountTotal > 0 && (
                            <div className="flex justify-between text-xs text-emerald-700">
                              <span>Descontos</span>
                              <span className="font-mono">−{formatMzn(checkoutPreview.discountTotal)}</span>
                            </div>
                          )}
                          <div className="flex justify-between text-xs text-slate-600">
                            <span>{isIspc ? 'IVA (Regime ISPC)' : 'IVA incluído'}</span>
                            <span className="font-mono">{formatMzn(checkoutPreview.taxTotal)}</span>
                          </div>
                          <div className="pt-2 border-t border-slate-200 flex justify-between items-baseline">
                            <span className="text-sm font-semibold text-slate-900">Total a pagar</span>
                            <span className="font-mono text-xl font-bold text-slate-900 tabular-nums">
                              {formatMzn(checkoutPreview.grandTotal)}
                            </span>
                          </div>

                          <div className="pt-2 flex gap-2">
                            {cart.length > 0 && (
                              <button
                                type="button"
                                onClick={() => setCart([])}
                                className="px-3 py-2.5 text-xs font-medium text-slate-600 border border-slate-300 bg-white rounded-lg hover:bg-slate-50 min-h-[44px]"
                              >
                                Limpar
                              </button>
                            )}
                            <button
                              type="button"
                              disabled={cart.length === 0 || !perms?.can_create}
                              onClick={openPaymentModal}
                              className="flex-1 inline-flex items-center justify-center gap-2 px-4 py-2.5 text-sm font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 disabled:opacity-50 min-h-[44px]"
                            >
                              <Banknote className="w-4 h-4" />
                              Cobrar {cart.length > 0 ? formatMzn(checkoutPreview.grandTotal) : ''}
                            </button>
                          </div>
                        </div>
                      </div>
                    </div>

                    {/* Últimas vendas do turno actual */}
                    {currentShift && currentShift.sales.length > 0 && (
                      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
                        <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between">
                          <h3 className="text-sm font-semibold text-slate-900">
                            Vendas deste turno ({currentShift.sales.length})
                          </h3>
                        </div>
                        <div className="overflow-x-auto">
                          <table className="w-full text-xs">
                            <thead className="bg-slate-50 border-b border-slate-200 text-slate-600">
                              <tr>
                                <th className="text-left px-4 py-2.5 font-semibold">Número</th>
                                <th className="text-left px-4 py-2.5 font-semibold">Cliente</th>
                                <th className="text-left px-4 py-2.5 font-semibold">Hora</th>
                                <th className="text-right px-4 py-2.5 font-semibold">Total</th>
                                <th className="text-right px-4 py-2.5 font-semibold">Talão</th>
                              </tr>
                            </thead>
                            <tbody className="divide-y divide-slate-100">
                              {currentShift.sales.map((s) => (
                                <tr key={s.id}>
                                  <td className="px-4 py-2.5 font-mono font-semibold text-slate-900">{s.doc_number ?? '—'}</td>
                                  <td className="px-4 py-2.5 text-slate-700">{s.customer_name}</td>
                                  <td className="px-4 py-2.5 text-slate-500">{formatDateTimeMz(s.created_at)}</td>
                                  <td className="px-4 py-2.5 text-right font-mono font-semibold">{formatMzn(Number(s.grand_total))}</td>
                                  <td className="px-4 py-2.5 text-right">
                                    <button
                                      type="button"
                                      onClick={() => void handleOpenReceipt(s.id)}
                                      className="inline-flex items-center gap-1 font-semibold text-brand-700 hover:underline"
                                    >
                                      <Printer className="w-3.5 h-3.5" /> Talão 80mm
                                    </button>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      </div>
                    )}
                  </div>
                )}
              </>
            )}

            {/* TURNOS E FECHOS X/Z */}
            {activeTab === 'turnos' && (
              <div className="space-y-4">
                {shiftsHistory.length === 0 ? (
                  <EmptyState title="Sem turnos registados" description="Abra o primeiro turno no balcão de venda para gerar relatórios X e Z." />
                ) : (
                  <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                        <tr>
                          <th className="text-left px-4 py-3 font-semibold">Caixa</th>
                          <th className="text-left px-4 py-3 font-semibold">Abertura</th>
                          <th className="text-left px-4 py-3 font-semibold">Estado</th>
                          <th className="text-right px-4 py-3 font-semibold">Vendas</th>
                          <th className="text-right px-4 py-3 font-semibold">Total</th>
                          <th className="text-right px-4 py-3 font-semibold">Diferença</th>
                          <th className="text-right px-4 py-3 font-semibold">Relatório</th>
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {shiftsHistory.map((s) => (
                          <tr key={s.id}>
                            <td className="px-4 py-3">
                              <p className="text-xs font-semibold text-slate-900">{s.register_code} — {s.register_name}</p>
                              <p className="text-[11px] text-slate-500">{s.opened_by_name ?? '—'}</p>
                            </td>
                            <td className="px-4 py-3 text-xs text-slate-600">{formatDateTimeMz(s.opened_at)}</td>
                            <td className="px-4 py-3 text-xs font-medium">
                              {s.status === 'open' ? <span className="text-emerald-700">Aberto</span> : <span className="text-slate-600">Fechado</span>}
                            </td>
                            <td className="px-4 py-3 text-right font-mono text-xs">{s.sales_count}</td>
                            <td className="px-4 py-3 text-right font-mono text-xs font-semibold">{formatMzn(Number(s.total_sales))}</td>
                            <td className={`px-4 py-3 text-right font-mono text-xs ${Number(s.cash_variance ?? 0) < 0 ? 'text-red-700' : 'text-slate-600'}`}>
                              {s.cash_variance === null ? '—' : formatMzn(Number(s.cash_variance))}
                            </td>
                            <td className="px-4 py-3 text-right">
                              <button
                                type="button"
                                onClick={() => void handleOpenShiftReport(s.id)}
                                className="text-xs font-semibold text-brand-700 hover:underline"
                              >
                                Ver {s.status === 'closed' ? 'Z' : 'X'}
                              </button>
                            </td>
                          </tr>
                        ))}
                      </tbody>
                    </table>
                  </div>
                )}
              </div>
            )}

            {/* CAIXAS POS */}
            {activeTab === 'caixas' && (
              <div className="space-y-5">
                {perms?.can_create && (
                  <form onSubmit={(e) => void handleCreateRegister(e)} className="bg-white border border-slate-200 rounded-xl p-5 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3 items-end">
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Código</label>
                      <input
                        type="text"
                        required
                        value={regForm.code}
                        onChange={(e) => setRegForm({ ...regForm, code: e.target.value })}
                        placeholder="CAIXA01"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]"
                      />
                    </div>
                    <div className="lg:col-span-2">
                      <label className="block text-xs font-medium text-slate-700 mb-1">Nome do ponto de venda</label>
                      <input
                        type="text"
                        required
                        value={regForm.name}
                        onChange={(e) => setRegForm({ ...regForm, name: e.target.value })}
                        placeholder="Balcão Principal"
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]"
                      />
                    </div>
                    <div>
                      <label className="block text-xs font-medium text-slate-700 mb-1">Documento padrão</label>
                      <select
                        value={regForm.default_doc_type}
                        onChange={(e) => setRegForm({ ...regForm, default_doc_type: e.target.value as PosDocType })}
                        className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]"
                      >
                        <option value="factura_recibo">Factura-recibo</option>
                        <option value="talao_venda">Talão de venda</option>
                      </select>
                    </div>
                    {warehouses.length > 0 && (
                      <div className="lg:col-span-2">
                        <label className="block text-xs font-medium text-slate-700 mb-1">Armazém de baixa de stock</label>
                        <select
                          value={regForm.warehouse_id}
                          onChange={(e) => setRegForm({ ...regForm, warehouse_id: e.target.value })}
                          className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]"
                        >
                          {warehouses.map((w) => (
                            <option key={w.id} value={w.id}>{w.code} — {w.name}</option>
                          ))}
                        </select>
                      </div>
                    )}
                    <button
                      type="submit"
                      disabled={busy}
                      className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 min-h-[40px]"
                    >
                      Criar caixa
                    </button>
                  </form>
                )}

                {registers.length === 0 ? (
                  <EmptyState title="Sem caixas registadas" description="Crie uma ou mais caixas POS associadas ao seu armazém." />
                ) : (
                  <div className="bg-white border border-slate-200 rounded-xl overflow-x-auto">
                    <table className="w-full text-sm">
                      <thead className="bg-slate-50 border-b border-slate-200 text-xs text-slate-600">
                        <tr>
                          <th className="text-left px-4 py-3 font-semibold">Código</th>
                          <th className="text-left px-4 py-3 font-semibold">Nome</th>
                          <th className="text-left px-4 py-3 font-semibold">Armazém</th>
                          <th className="text-left px-4 py-3 font-semibold">Documento padrão</th>
                          <th className="text-left px-4 py-3 font-semibold">Estado</th>
                          {perms?.can_edit && <th className="text-right px-4 py-3 font-semibold">Acções</th>}
                        </tr>
                      </thead>
                      <tbody className="divide-y divide-slate-100">
                        {registers.map((r) => (
                          <tr key={r.id} className={r.is_active === false ? 'opacity-60' : ''}>
                            <td className="px-4 py-3 font-mono text-xs font-semibold">{r.code}</td>
                            <td className="px-4 py-3 font-medium text-slate-900">{r.name}</td>
                            <td className="px-4 py-3 text-xs text-slate-600">{r.warehouse_name ?? 'Padrão'}</td>
                            <td className="px-4 py-3 text-xs text-slate-600">{SALES_DOC_LABELS[r.default_doc_type]}</td>
                            <td className="px-4 py-3 text-xs font-medium">
                              {r.is_active === false ? (
                                <span className="text-slate-500">Inactiva</span>
                              ) : r.open_shift_id ? (
                                <span className="text-emerald-700">Turno aberto</span>
                              ) : (
                                <span className="text-slate-600">Activa (Fechada)</span>
                              )}
                            </td>
                            {perms?.can_edit && (
                              <td className="px-4 py-3 text-right text-xs space-x-3 whitespace-nowrap">
                                <button
                                  type="button"
                                  onClick={() => {
                                    setEditingRegister(r);
                                    setEditRegForm({
                                      code: r.code,
                                      name: r.name,
                                      warehouse_id: r.warehouse_id ?? '',
                                      default_doc_type: r.default_doc_type,
                                      is_active: r.is_active !== false,
                                    });
                                  }}
                                  className="inline-flex items-center gap-1 font-medium text-brand-700 hover:underline"
                                >
                                  <Pencil className="w-3 h-3" /> Editar
                                </button>
                                <button
                                  type="button"
                                  disabled={busy}
                                  onClick={() => void handleToggleRegisterActive(r)}
                                  className="font-medium text-slate-600 hover:underline"
                                >
                                  {r.is_active === false ? 'Reactivar' : 'Desactivar'}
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
          </>
        )}
      </div>

      {/* Modal Editar Caixa POS */}
      {editingRegister && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4 print:hidden">
          <form onSubmit={(e) => void handleUpdateRegister(e)} className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Editar caixa — {editingRegister.code}</h3>
              <button type="button" onClick={() => setEditingRegister(null)}><X className="w-4 h-4 text-slate-500" /></button>
            </div>
            <div className="grid grid-cols-3 gap-3">
              <label className="block text-xs font-medium text-slate-700">
                Código
                <input required value={editRegForm.code} onChange={(e) => setEditRegForm({ ...editRegForm, code: e.target.value })} className="mt-1 w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[40px]" />
              </label>
              <label className="col-span-2 block text-xs font-medium text-slate-700">
                Documento padrão
                <select value={editRegForm.default_doc_type} onChange={(e) => setEditRegForm({ ...editRegForm, default_doc_type: e.target.value as PosDocType })} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                  <option value="factura_recibo">Factura-recibo</option>
                  <option value="talao_venda">Talão de venda</option>
                </select>
              </label>
            </div>
            <label className="block text-xs font-medium text-slate-700">
              Nome do ponto de venda
              <input required value={editRegForm.name} onChange={(e) => setEditRegForm({ ...editRegForm, name: e.target.value })} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]" />
            </label>
            {warehouses.length > 0 && (
              <label className="block text-xs font-medium text-slate-700">
                Armazém de baixa de stock
                <select value={editRegForm.warehouse_id} onChange={(e) => setEditRegForm({ ...editRegForm, warehouse_id: e.target.value })} className="mt-1 w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]">
                  {warehouses.map((w) => (
                    <option key={w.id} value={w.id}>{w.code} — {w.name}</option>
                  ))}
                </select>
              </label>
            )}
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input type="checkbox" checked={editRegForm.is_active} onChange={(e) => setEditRegForm({ ...editRegForm, is_active: e.target.checked })} />
              Caixa activa
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setEditingRegister(null)} className="px-4 py-2 text-xs border border-slate-300 rounded-lg">Cancelar</button>
              <button type="submit" disabled={busy} className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg">Guardar alterações</button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Abrir Turno */}
      {showOpenShiftModal && selectedRegister && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4 print:hidden">
          <form onSubmit={(e) => void handleOpenShift(e)} className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-sm p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Abrir turno — {selectedRegister.name}</h3>
              <button type="button" onClick={() => setShowOpenShiftModal(false)}><X className="w-4 h-4 text-slate-500" /></button>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Fundo de maneio inicial (MZN)</label>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                value={openShiftFloat}
                onChange={(e) => setOpenShiftFloat(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[42px]"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowOpenShiftModal(false)} className="px-4 py-2 text-xs border border-slate-300 rounded-lg">Cancelar</button>
              <button type="submit" disabled={busy} className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg">Abrir turno</button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Reforço / Sangria */}
      {showMovementModal && currentShift && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4 print:hidden">
          <form onSubmit={(e) => void handleCashMovement(e)} className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-sm p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">
                {showMovementModal === 'reforco' ? 'Reforço de caixa' : 'Sangria (retirada de numerário)'}
              </h3>
              <button type="button" onClick={() => setShowMovementModal(null)}><X className="w-4 h-4 text-slate-500" /></button>
            </div>
            <div className="space-y-3">
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Valor (MZN)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={movementForm.amount}
                  onChange={(e) => setMovementForm({ ...movementForm, amount: e.target.value })}
                  className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[42px]"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 mb-1">Motivo</label>
                <input
                  type="text"
                  required
                  value={movementForm.reason}
                  onChange={(e) => setMovementForm({ ...movementForm, reason: e.target.value })}
                  placeholder={showMovementModal === 'reforco' ? 'Trocos do cofre' : 'Depósito bancário / cofre'}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[42px]"
                />
              </div>
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowMovementModal(null)} className="px-4 py-2 text-xs border border-slate-300 rounded-lg">Cancelar</button>
              <button type="submit" disabled={busy} className="px-4 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg">Registar</button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Fecho de Turno (Relatório Z) */}
      {showCloseShiftModal && currentShift && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4 print:hidden">
          <form onSubmit={(e) => void handleCloseShift(e)} className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-md p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900">Fechar turno (Relatório Z)</h3>
              <button type="button" onClick={() => setShowCloseShiftModal(false)}><X className="w-4 h-4 text-slate-500" /></button>
            </div>
            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 space-y-1 text-xs">
              <div className="flex justify-between"><span>Fundo inicial</span><span className="font-mono">{formatMzn(currentShift.cashSummary.openingFloat)}</span></div>
              <div className="flex justify-between"><span>Vendas em numerário</span><span className="font-mono">{formatMzn(currentShift.cashSummary.cashSalesTotal)}</span></div>
              <div className="flex justify-between"><span>Reforços</span><span className="font-mono">+{formatMzn(currentShift.cashSummary.cashAdditions)}</span></div>
              <div className="flex justify-between"><span>Sangrias</span><span className="font-mono">−{formatMzn(currentShift.cashSummary.cashDrops)}</span></div>
              <div className="flex justify-between font-semibold text-slate-900 pt-1 border-t border-slate-200">
                <span>Numerário esperado em caixa</span>
                <span className="font-mono">{formatMzn(currentShift.cashSummary.expectedCash)}</span>
              </div>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Numerário contado fisicamente (MZN)</label>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                value={closeCountedCash}
                onChange={(e) => setCloseCountedCash(e.target.value)}
                className="w-full px-3 py-2 text-sm font-mono border border-slate-300 rounded-lg min-h-[42px]"
              />
              {closeVariancePreview !== null && (
                <p className={`mt-1 text-xs font-medium font-mono ${closeVariancePreview < -0.01 ? 'text-red-700' : closeVariancePreview > 0.01 ? 'text-emerald-700' : 'text-slate-600'}`}>
                  Diferença (quebra/sobra): {formatMzn(closeVariancePreview)}
                </p>
              )}
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 mb-1">Observações (opcional)</label>
              <input
                type="text"
                value={closeNotes}
                onChange={(e) => setCloseNotes(e.target.value)}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg min-h-[40px]"
              />
            </div>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setShowCloseShiftModal(false)} className="px-4 py-2 text-xs border border-slate-300 rounded-lg">Cancelar</button>
              <button type="submit" disabled={busy} className="px-4 py-2 text-xs font-semibold text-white bg-slate-900 rounded-lg">Confirmar fecho Z</button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Pagamento Misto (Split Payment) */}
      {showPayModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/40 flex items-center justify-center p-4 print:hidden">
          <form onSubmit={(e) => void handleConfirmCheckout(e)} className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-lg p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900 inline-flex items-center gap-2">
                <CreditCard className="w-4 h-4 text-brand-700" />
                Pagamento — {SALES_DOC_LABELS[docType]}
              </h3>
              <button type="button" onClick={() => setShowPayModal(false)}><X className="w-4 h-4 text-slate-500" /></button>
            </div>

            <div className="bg-slate-50 border border-slate-200 rounded-lg p-3 flex items-center justify-between">
              <span className="text-xs text-slate-600">Total a cobrar</span>
              <span className="font-mono text-2xl font-bold text-slate-900">{formatMzn(checkoutPreview.grandTotal)}</span>
            </div>

            <div className="space-y-2.5 max-h-60 overflow-y-auto">
              {paymentEntries.map((entry, idx) => (
                <div key={entry.id} className="grid grid-cols-12 gap-2 items-end">
                  <div className="col-span-4">
                    <label className="block text-[10px] text-slate-500 mb-1">Meio</label>
                    <select
                      value={entry.method}
                      onChange={(e) =>
                        setPaymentEntries((prev) =>
                          prev.map((x, i) => (i === idx ? { ...x, method: e.target.value as PosPaymentMethod } : x))
                        )
                      }
                      className="w-full px-2 py-2 text-xs border border-slate-300 rounded-lg min-h-[38px]"
                    >
                      {POS_PAYMENT_METHODS.map((m) => (
                        <option key={m} value={m}>{POS_PAYMENT_METHOD_LABELS[m]}</option>
                      ))}
                    </select>
                  </div>
                  <div className="col-span-4">
                    <label className="block text-[10px] text-slate-500 mb-1">Valor (MZN)</label>
                    <input
                      type="number"
                      step="0.01"
                      min="0.01"
                      required
                      value={entry.amount}
                      onChange={(e) =>
                        setPaymentEntries((prev) => prev.map((x, i) => (i === idx ? { ...x, amount: e.target.value } : x)))
                      }
                      className="w-full px-2.5 py-2 text-xs font-mono border border-slate-300 rounded-lg min-h-[38px]"
                    />
                  </div>
                  <div className="col-span-3">
                    <label className="block text-[10px] text-slate-500 mb-1">Referência</label>
                    <input
                      type="text"
                      value={entry.reference}
                      onChange={(e) =>
                        setPaymentEntries((prev) => prev.map((x, i) => (i === idx ? { ...x, reference: e.target.value } : x)))
                      }
                      placeholder={entry.method === 'numerario' ? '—' : 'Ref. tx'}
                      className="w-full px-2 py-2 text-xs border border-slate-300 rounded-lg min-h-[38px]"
                    />
                  </div>
                  <div className="col-span-1 flex justify-end">
                    {paymentEntries.length > 1 && (
                      <button
                        type="button"
                        onClick={() => setPaymentEntries((prev) => prev.filter((_, i) => i !== idx))}
                        className="p-2 text-slate-400 hover:text-red-700"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>
              ))}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                onClick={() =>
                  setPaymentEntries((prev) => [
                    ...prev,
                    {
                      id: crypto.randomUUID(),
                      method: 'mpesa',
                      amount: Math.max(0, checkoutPreview.remainingBalance).toFixed(2),
                      reference: '',
                    },
                  ])
                }
                className="inline-flex items-center gap-1 text-xs font-semibold text-brand-700 hover:underline"
              >
                <Plus className="w-3.5 h-3.5" /> Adicionar outro meio (pagamento misto)
              </button>
              <div className="flex gap-1">
                {[100, 500, 1000].map((note) => (
                  <button
                    key={note}
                    type="button"
                    onClick={() =>
                      setPaymentEntries((prev) =>
                        prev.map((x, i) =>
                          i === 0 ? { ...x, method: 'numerario', amount: ((Number(x.amount) || 0) + note).toFixed(2) } : x
                        )
                      )
                    }
                    className="px-2 py-1 text-[11px] font-mono border border-slate-300 rounded hover:bg-slate-50"
                  >
                    +{note}
                  </button>
                ))}
              </div>
            </div>

            <div className="border-t border-slate-200 pt-3 space-y-1 text-xs">
              <div className="flex justify-between">
                <span className="text-slate-600">Total entregue</span>
                <span className="font-mono font-semibold">{formatMzn(checkoutPreview.totalTendered)}</span>
              </div>
              {checkoutPreview.isValidPayment ? (
                <div className="flex justify-between text-emerald-700 font-semibold text-sm">
                  <span>Troco a devolver</span>
                  <span className="font-mono">{formatMzn(checkoutPreview.changeDue)}</span>
                </div>
              ) : (
                <p className="text-xs text-red-700 font-medium">{checkoutPreview.validationError}</p>
              )}
            </div>

            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowPayModal(false)} className="px-4 py-2 text-xs border border-slate-300 rounded-lg min-h-[40px]">Cancelar</button>
              <button
                type="submit"
                disabled={busy || !checkoutPreview.isValidPayment}
                className="inline-flex items-center gap-1.5 px-5 py-2 text-xs font-semibold text-white bg-brand-700 rounded-lg hover:bg-brand-800 disabled:opacity-50 min-h-[40px]"
              >
                <CheckCircle2 className="w-4 h-4" />
                {busy ? 'A emitir...' : 'Confirmar e imprimir'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Modal Talão Térmico 80mm com QR */}
      {receiptModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 p-4 flex items-center justify-center print:static print:bg-white print:p-0">
          <div className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-sm overflow-hidden print:border-0 print:shadow-none print:max-w-[80mm]">
            <div className="px-4 py-3 border-b border-slate-200 flex items-center justify-between print:hidden">
              <h3 className="text-sm font-semibold text-slate-900">Talão 80mm — {receiptModal.receipt.document.doc_number}</h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-brand-700 rounded-lg"
                >
                  <Printer className="w-3.5 h-3.5" /> Imprimir
                </button>
                <button type="button" onClick={() => setReceiptModal(null)}><X className="w-4 h-4 text-slate-500" /></button>
              </div>
            </div>

            <div className="p-5 font-mono text-[11px] text-slate-900 space-y-3 leading-snug max-h-[80vh] overflow-y-auto print:max-h-none">
              <div className="text-center border-b border-dashed border-slate-400 pb-2.5">
                <p className="font-bold text-sm">{receiptModal.receipt.document.company_name}</p>
                <p>NUIT: {receiptModal.receipt.document.company_nuit}</p>
                {receiptModal.receipt.document.company_address && <p>{receiptModal.receipt.document.company_address}</p>}
                {receiptModal.receipt.document.company_phone && <p>Tel: {receiptModal.receipt.document.company_phone}</p>}
              </div>

              <div className="space-y-0.5 border-b border-dashed border-slate-400 pb-2">
                <p className="font-bold">{SALES_DOC_LABELS[receiptModal.receipt.document.doc_type]}</p>
                <p>N.º: {receiptModal.receipt.document.doc_number}</p>
                <p>Data: {formatDateTimeMz(receiptModal.receipt.document.created_at)}</p>
                <p>Cliente: {receiptModal.receipt.document.customer_name}</p>
                {receiptModal.receipt.document.customer_nuit && <p>NUIT Cli: {receiptModal.receipt.document.customer_nuit}</p>}
                {receiptModal.receipt.document.register_code && (
                  <p>Caixa: {receiptModal.receipt.document.register_code} · Op: {receiptModal.receipt.document.operator_name ?? '—'}</p>
                )}
              </div>

              <div className="space-y-1.5 border-b border-dashed border-slate-400 pb-2">
                {receiptModal.receipt.lines.map((l) => (
                  <div key={l.id}>
                    <p className="font-medium">{l.description}</p>
                    <div className="flex justify-between text-[10px] text-slate-700">
                      <span>
                        {Number(l.quantity)} x {formatMzn(Number(l.unit_price))}
                        {Number(l.discount_amount) > 0 ? ` (−${formatMzn(Number(l.discount_amount))})` : ''}
                        {` [${Number(l.tax_rate_percent)}%]`}
                      </span>
                      <span className="font-semibold text-slate-900">{formatMzn(Number(l.line_total))}</span>
                    </div>
                  </div>
                ))}
              </div>

              <div className="space-y-0.5 border-b border-dashed border-slate-400 pb-2">
                <div className="flex justify-between"><span>Base líquida</span><span>{formatMzn(Number(receiptModal.receipt.document.subtotal))}</span></div>
                <div className="flex justify-between"><span>IVA</span><span>{formatMzn(Number(receiptModal.receipt.document.tax_total))}</span></div>
                <div className="flex justify-between font-bold text-sm pt-1">
                  <span>TOTAL</span>
                  <span>{formatMzn(Number(receiptModal.receipt.document.grand_total))}</span>
                </div>
              </div>

              <div className="space-y-0.5 border-b border-dashed border-slate-400 pb-2">
                <p className="font-semibold">Pagamentos:</p>
                {receiptModal.receipt.payments.map((p) => (
                  <div key={p.id} className="flex justify-between">
                    <span>{POS_PAYMENT_METHOD_LABELS[p.method] ?? p.method}</span>
                    <span>{formatMzn(Number(p.amount))}</span>
                  </div>
                ))}
                {receiptModal.changeDue !== undefined && receiptModal.changeDue > 0 && (
                  <div className="flex justify-between font-semibold">
                    <span>Troco</span>
                    <span>{formatMzn(receiptModal.changeDue)}</span>
                  </div>
                )}
              </div>

              <div className="flex flex-col items-center text-center space-y-1 pt-1">
                <img src={receiptModal.receipt.qrDataUrl} alt="QR de verificação do talão" className="w-28 h-28" />
                <p className="text-[10px]">Código: {receiptModal.receipt.verificationCode}</p>
                <p className="text-[9px] text-slate-600">
                  {receiptModal.receipt.document.company_tax_regime === 'ispc'
                    ? 'Regime ISPC — Sem IVA (Lei 9/2025)'
                    : 'Regime Geral — IVA (Lei 10/2025)'}
                </p>
                <p className="text-[9px] text-slate-500">OST Business360 · Obrigado pela preferência!</p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Modal Relatório X / Z */}
      {reportModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/50 p-4 flex items-center justify-center print:static print:bg-white print:p-0">
          <div className="bg-white rounded-xl border border-slate-200 shadow-xl w-full max-w-lg overflow-hidden print:border-0 print:shadow-none">
            <div className="px-5 py-3 border-b border-slate-200 flex items-center justify-between print:hidden">
              <h3 className="text-sm font-semibold text-slate-900">
                Relatório {reportModal.reportType} — {reportModal.shift.register_code} ({reportModal.shift.status === 'closed' ? 'Fecho definitivo' : 'Leitura parcial'})
              </h3>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => window.print()}
                  className="inline-flex items-center gap-1 px-3 py-1.5 text-xs font-semibold text-white bg-brand-700 rounded-lg"
                >
                  <Printer className="w-3.5 h-3.5" /> Imprimir
                </button>
                <button type="button" onClick={() => setReportModal(null)}><X className="w-4 h-4 text-slate-500" /></button>
              </div>
            </div>

            <div className="p-5 text-xs space-y-4 max-h-[80vh] overflow-y-auto print:max-h-none">
              <div className="border-b border-slate-200 pb-3 flex justify-between">
                <div>
                  <p className="font-bold text-sm text-slate-900">Relatório de Caixa ({reportModal.reportType})</p>
                  <p className="text-slate-600">{reportModal.shift.register_code} — {reportModal.shift.register_name}</p>
                  <p className="text-slate-500">Operador: {reportModal.shift.opened_by_name ?? '—'}</p>
                </div>
                <div className="text-right text-slate-600">
                  <p>Abertura: {formatDateTimeMz(reportModal.shift.opened_at)}</p>
                  {reportModal.shift.closed_at && <p>Fecho: {formatDateTimeMz(reportModal.shift.closed_at)}</p>}
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <p className="text-slate-500">Total de vendas ({reportModal.shift.sales_count})</p>
                  <p className="font-mono text-base font-bold text-slate-900">{formatMzn(reportModal.shift.total_sales)}</p>
                </div>
                <div className="bg-slate-50 border border-slate-200 rounded-lg p-3">
                  <p className="text-slate-500">Total IVA</p>
                  <p className="font-mono text-base font-bold text-slate-900">{formatMzn(reportModal.taxTotal)}</p>
                </div>
              </div>

              <div>
                <p className="font-semibold text-slate-900 mb-1.5">Resumo por meio de pagamento</p>
                {reportModal.paymentBreakdown.length === 0 ? (
                  <p className="text-slate-500">Sem pagamentos registados neste turno.</p>
                ) : (
                  <div className="divide-y divide-slate-100 border border-slate-200 rounded-lg">
                    {reportModal.paymentBreakdown.map((p) => (
                      <div key={p.method} className="px-3 py-2 flex justify-between">
                        <span>{p.label} ({p.count})</span>
                        <span className="font-mono font-semibold">{formatMzn(p.total)}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div>
                <p className="font-semibold text-slate-900 mb-1.5">Conferência de numerário</p>
                <div className="border border-slate-200 rounded-lg p-3 space-y-1">
                  <div className="flex justify-between"><span>Fundo inicial</span><span className="font-mono">{formatMzn(reportModal.cashSummary.openingFloat)}</span></div>
                  <div className="flex justify-between"><span>Vendas em numerário</span><span className="font-mono">{formatMzn(reportModal.cashSummary.cashSalesTotal)}</span></div>
                  <div className="flex justify-between"><span>Reforços</span><span className="font-mono">+{formatMzn(reportModal.cashSummary.cashAdditions)}</span></div>
                  <div className="flex justify-between"><span>Sangrias</span><span className="font-mono">−{formatMzn(reportModal.cashSummary.cashDrops)}</span></div>
                  <div className="flex justify-between font-semibold border-t border-slate-200 pt-1">
                    <span>Esperado em caixa</span><span className="font-mono">{formatMzn(reportModal.cashSummary.expectedCash)}</span>
                  </div>
                  {reportModal.cashSummary.countedCash !== null && (
                    <>
                      <div className="flex justify-between"><span>Contado</span><span className="font-mono">{formatMzn(reportModal.cashSummary.countedCash)}</span></div>
                      <div className={`flex justify-between font-semibold ${(reportModal.cashSummary.variance ?? 0) < 0 ? 'text-red-700' : 'text-emerald-700'}`}>
                        <span>Diferença</span><span className="font-mono">{formatMzn(reportModal.cashSummary.variance ?? 0)}</span>
                      </div>
                    </>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
