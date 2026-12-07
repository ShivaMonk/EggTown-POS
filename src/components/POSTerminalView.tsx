import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Banknote,
  Check,
  CheckCircle2,
  ChevronDown,
  ChevronUp,
  Clock,
  CreditCard,
  FileDown,
  Flame,
  GitMerge,
  History,
  Layers,
  Loader2,
  Lock,
  Maximize2,
  Minimize2,
  Minus,
  MoreHorizontal,
  PanelLeftClose,
  PanelLeftOpen,
  PauseCircle,
  PlayCircle,
  Plus,
  Printer,
  Receipt,
  RotateCcw,
  Search,
  Send,
  ShoppingCart,
  SlidersHorizontal,
  Sparkles,
  Split,
  Tag,
  Trash2,
  Truck,
  User,
  Users,
  Utensils,
  X,
} from 'lucide-react';
import { collection, onSnapshot, query, where } from 'firebase/firestore';
import { useApp } from '../contexts/AppContext';
import {
  calculateOrderTotals,
  evaluateCoupon,
  formatAUD,
  generateId,
  roundMoney,
} from '../lib/calculations';
import { db, formatUserFriendlyError } from '../lib/firebase';
import {
  addItemsToTableSessionAtomic,
  cancelHeldOrderAtomic,
  createOrderAtomic,
  deleteHeldOrderAtomic,
  deleteMultipleHeldOrdersAtomic,
  markTableCleanedAtomic,
  recordOrderPaymentsAtomic,
  resumeHeldOrderAtomic,
  submitResumedOrderAtomic,
  updateHeldOrderDraftAtomic,
} from '../lib/firestoreOps';
import { isActiveHeldOrder } from '../lib/heldOrderHelpers';
import {
  buildOrderPrintHtml,
  downloadPdfDocument,
  generateTableBillPdf,
  markAutoPrinted,
  printDocumentHtml,
  shouldAutoPrint,
} from '../lib/printPdfService';
import {
  computeTableLiveSummary,
  formatOccupancyDuration,
  formatSourceLabel,
  getOrderOutstanding,
  isOrderCancelledOrVoid,
  isOrderUnassignedDineIn,
  TABLE_STATUS_META,
  TableLiveSummary,
} from '../lib/tableSessionHelpers';
import {
  DiningTable,
  MenuProduct,
  Order,
  OrderItem,
  OrderType,
  PaymentMethod,
  SelectedAddon,
  SpiceLevel,
} from '../types';
import { AssignTableModal } from './AssignTableModal';
import { ExpandedTableOrderModal, getKitchenStatusBadge } from './ExpandedTableOrderModal';
import { BulkDeleteResult, HeldOrdersManager } from './HeldOrdersManager';
import {
  POSActiveTablesTab,
  POSLiveOrdersTab,
  POSUnassignedDineInTab,
  PosWorkspaceTab,
} from './POSWorkspacePanels';
import { ReceiptModal } from './ReceiptModal';
import {
  CloseTableModal,
  MergeTablesModal,
  TableOrderHistoryModal,
  TablePaymentModal,
  TransferTableModal,
} from './TableActionModals';

interface SplitPaymentRow {
  id: string;
  method: PaymentMethod;
  amount: number;
  cashReceived?: number;
  reference?: string;
}

interface POSTerminalViewProps {
  sidebarCollapsed?: boolean;
  onToggleSidebar?: () => void;
  isFullscreen?: boolean;
  onToggleFullscreen?: () => void;
}

export const POSTerminalView: React.FC<POSTerminalViewProps> = ({
  sidebarCollapsed = false,
  onToggleSidebar,
  isFullscreen = false,
  onToggleFullscreen,
}) => {
  const {
    categories,
    products,
    modifiers,
    tables,
    tableSessions,
    payments,
    coupons,
    orders,
    kitchenTickets,
    publicSettings,
    privateSettings,
    userAccount,
    environment,
    addToast,
    activeTableForPos,
    setActiveTableForPos,
    posInitialTab,
    setPosInitialTab,
    unassignedDineInCount,
    setActiveSection,
  } = useApp();

  const mergedPrintSettings = useMemo(
    () => ({ ...publicSettings, printerConfig: privateSettings.printerConfig }),
    [publicSettings, privateSettings.printerConfig]
  );

  const productImageMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of products) {
      if (p.imageUrl) map.set(p.id, p.imageUrl);
    }
    return map;
  }, [products]);

  const [workspaceTab, setWorkspaceTab] = useState<PosWorkspaceTab>('new_order');
  const [selectedCategoryId, setSelectedCategoryId] = useState<string>('all');
  const [searchQuery, setSearchQuery] = useState('');
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  // Cart & Order State (for New Order OR unsent New Items on an occupied table)
  const [cart, setCart] = useState<OrderItem[]>([]);
  const [draftCartsByKey, setDraftCartsByKey] = useState<Record<string, OrderItem[]>>({});
  const [orderType, setOrderType] = useState<OrderType>('pickup');
  const [selectedTableId, setSelectedTableId] = useState<string>('');
  const [customerName, setCustomerName] = useState('');
  const [customerPhone, setCustomerPhone] = useState('');
  const [customerEmail, setCustomerEmail] = useState('');
  const [orderNotes, setOrderNotes] = useState('');
  const [resumedOrderId, setResumedOrderId] = useState<string | null>(null);
  const [resumedOrderNumber, setResumedOrderNumber] = useState<string | null>(null);
  const [pendingResumeOrder, setPendingResumeOrder] = useState<{
    order: Order;
    openPaymentImmediately: boolean;
  } | null>(null);
  const [confirmDiscardResumed, setConfirmDiscardResumed] = useState(false);
  const [showCustomerDetails, setShowCustomerDetails] = useState(false);
  const [showDiscountRow, setShowDiscountRow] = useState(false);
  const [showMoreTableActions, setShowMoreTableActions] = useState(false);
  const [expandedTableModal, setExpandedTableModal] = useState(false);

  // Real-time dedicated Firestore listener for selected table session orders
  const [liveTableOrdersOverride, setLiveTableOrdersOverride] = useState<Order[] | null>(null);
  const [tableLoading, setTableLoading] = useState(false);
  const [tableSyncError, setTableSyncError] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Quick-add tactile visual feedback
  const [recentlyAddedId, setRecentlyAddedId] = useState<string | null>(null);

  // Delivery manual / Google Maps calculator
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [manualDistanceKm, setManualDistanceKm] = useState('');
  const [deliveryFee, setDeliveryFee] = useState(0);
  const [deliveryBreakdown, setDeliveryBreakdown] = useState('');
  const [deliveryError, setDeliveryError] = useState('');

  // Discounts & Coupons
  const [couponInput, setCouponInput] = useState('');
  const [appliedCouponCode, setAppliedCouponCode] = useState('');
  const [manualDiscount, setManualDiscount] = useState(0);

  // Customization Modal (supports adding new custom item OR editing an existing cart line)
  const [customizingProduct, setCustomizingProduct] = useState<MenuProduct | null>(null);
  const [editingLineId, setEditingLineId] = useState<string | null>(null);
  const [customSpice, setCustomSpice] = useState<SpiceLevel>('medium');
  const [customAddons, setCustomAddons] = useState<SelectedAddon[]>([]);
  const [customInstructions, setCustomInstructions] = useState('');
  const [customQty, setCustomQty] = useState(1);

  // Payment & Split Bill Modal (for fresh orders)
  const [showPaymentModal, setShowPaymentModal] = useState(false);
  const [splitWays, setSplitWays] = useState(1);
  const [splitPayments, setSplitPayments] = useState<SplitPaymentRow[]>([]);
  const [activePayMethod, setActivePayMethod] = useState<PaymentMethod>('cash');
  const [activePayAmount, setActivePayAmount] = useState('');
  const [cashReceivedInput, setCashReceivedInput] = useState('');
  const [paymentRefInput, setPaymentRefInput] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [idempotencyKey, setIdempotencyKey] = useState(() => generateId('pos'));

  // Held Orders Drawer, Mobile/Portrait Tablet Order Sheet & Receipt Modals
  const [showHeldModal, setShowHeldModal] = useState(false);
  const [mobileTicketOpen, setMobileTicketOpen] = useState(false);
  const [receiptOrder, setReceiptOrder] = useState<Order | null>(null);
  const [receiptTableModal, setReceiptTableModal] = useState<{
    summary: TableLiveSummary;
    draftNewItems: OrderItem[];
    draftNewSubtotal: number;
  } | null>(null);

  // Table Action Modals & Assign Table Modal
  const [assigningOrder, setAssigningOrder] = useState<Order | null>(null);
  const [tablePaymentModal, setTablePaymentModal] = useState<{
    summary: TableLiveSummary;
    split?: boolean;
  } | null>(null);
  const [transferModalSummary, setTransferModalSummary] = useState<TableLiveSummary | null>(null);
  const [mergeModalSummary, setMergeModalSummary] = useState<TableLiveSummary | null>(null);
  const [closeModalSummary, setCloseModalSummary] = useState<TableLiveSummary | null>(null);
  const [historyModalSummary, setHistoryModalSummary] = useState<TableLiveSummary | null>(null);

  // Tick occupancy duration every 30s
  useEffect(() => {
    const id = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => window.clearInterval(id);
  }, []);

  // Draft key helper so unsent items NEVER bleed across tables when switching
  const getDraftKey = (mode: OrderType, tId: string) =>
    mode === 'dine_in' && tId ? `table:${tId}` : `mode:${mode}`;

  const switchTableSafely = (nextTableId: string, forceDineIn = true) => {
    const prevKey = getDraftKey(orderType, selectedTableId);
    const nextMode: OrderType = forceDineIn ? 'dine_in' : orderType;
    const nextKey = getDraftKey(nextMode, nextTableId);

    if (prevKey !== nextKey) {
      if (cart.length > 0) {
        setDraftCartsByKey((prev) => ({ ...prev, [prevKey]: cart }));
        const prevTable = tables.find((t) => t.id === selectedTableId);
        if (orderType === 'dine_in' && prevTable) {
          addToast(
            'info',
            `Preserved ${cart.length} unsent draft item(s) for Table ${prevTable.tableNumber}.`
          );
        }
      } else {
        setDraftCartsByKey((prev) => {
          if (!(prevKey in prev)) return prev;
          const copy = { ...prev };
          delete copy[prevKey];
          return copy;
        });
      }
      const restoredDraft = draftCartsByKey[nextKey] ?? [];
      setCart(restoredDraft);
      setManualDiscount(0);
      setAppliedCouponCode('');
      setCouponInput('');
      setOrderNotes('');
      setIdempotencyKey(generateId('pos'));
    }

    if (forceDineIn) setOrderType('dine_in');
    setSelectedTableId(nextTableId);
    // Keep customer details collapsed by default when selecting a table to maximize visible food items
    setShowCustomerDetails(false);
    setShowMoreTableActions(false);
    setWorkspaceTab('new_order');
  };

  const handleOrderTypeChange = (nextMode: OrderType) => {
    const prevKey = getDraftKey(orderType, selectedTableId);
    const nextKey = getDraftKey(nextMode, nextMode === 'dine_in' ? selectedTableId : '');
    if (prevKey !== nextKey) {
      if (cart.length > 0) {
        setDraftCartsByKey((prev) => ({ ...prev, [prevKey]: cart }));
      }
      setCart(draftCartsByKey[nextKey] ?? []);
    }
    setOrderType(nextMode);
  };

  useEffect(() => {
    if (activeTableForPos) {
      switchTableSafely(activeTableForPos.id, true);
      setActiveTableForPos(null);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTableForPos]);

  useEffect(() => {
    if (posInitialTab) {
      setWorkspaceTab(posInitialTab);
      setPosInitialTab(null);
    }
  }, [posInitialTab, setPosInitialTab]);

  // Dedicated real-time Firestore listener when a Dine-In table is selected (properly unsubscribes on table switch)
  useEffect(() => {
    if (orderType !== 'dine_in' || !selectedTableId) {
      setLiveTableOrdersOverride(null);
      setTableLoading(false);
      setTableSyncError('');
      return;
    }

    setTableLoading(true);
    setTableSyncError('');
    const q = query(
      collection(db, 'orders'),
      where('environment', '==', environment),
      where('orderType', '==', 'dine_in')
    );

    const unsub = onSnapshot(
      q,
      (snap) => {
        const fetched = snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Order, 'id'>) }));
        setLiveTableOrdersOverride(fetched);
        setTableLoading(false);
        setTableSyncError('');
      },
      (err) => {
        console.warn('POS live table listener error:', err);
        setTableLoading(false);
        setTableSyncError('Live sync issue while fetching table orders — showing cached session data.');
      }
    );

    return () => {
      unsub();
    };
  }, [orderType, selectedTableId, environment]);

  // Escape key exits full-screen POS mode cleanly
  useEffect(() => {
    if (!isFullscreen || !onToggleFullscreen) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !showPaymentModal && !customizingProduct && !showHeldModal && !receiptOrder) {
        onToggleFullscreen();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isFullscreen, onToggleFullscreen, showPaymentModal, customizingProduct, showHeldModal, receiptOrder]);

  // Ensure delivery details stay expanded when Delivery is selected; keep collapsed for occupied tables
  useEffect(() => {
    if (orderType === 'delivery') {
      setShowCustomerDetails(true);
    } else if (orderType === 'dine_in') {
      setShowCustomerDetails(false);
    }
  }, [orderType]);

  const effectiveOrdersForTables = useMemo(() => {
    if (!liveTableOrdersOverride) return orders;
    const byId = new Map<string, Order>();
    for (const o of orders) byId.set(o.id, o);
    for (const o of liveTableOrdersOverride) byId.set(o.id, o);
    return Array.from(byId.values());
  }, [orders, liveTableOrdersOverride]);

  const sortedTableSummaries = useMemo(() => {
    return [...tables]
      .sort((a, b) => a.tableNumber.localeCompare(b.tableNumber, undefined, { numeric: true }))
      .map((t) =>
        computeTableLiveSummary({
          table: t,
          allTables: tables,
          orders: effectiveOrdersForTables,
          tableSessions,
          payments,
          nowMs,
        })
      );
  }, [tables, effectiveOrdersForTables, tableSessions, payments, nowMs]);

  const selectedTableSummary = useMemo<TableLiveSummary | null>(() => {
    if (orderType !== 'dine_in' || !selectedTableId) return null;
    return sortedTableSummaries.find((s) => s.table.id === selectedTableId) ?? null;
  }, [orderType, selectedTableId, sortedTableSummaries]);

  const isOccupiedTableMode = Boolean(
    selectedTableSummary &&
      (selectedTableSummary.activeOrders.length > 0 || selectedTableSummary.activeSession)
  );

  const occupiedTablesCount = useMemo(
    () =>
      sortedTableSummaries.filter(
        (s) => s.activeOrders.length > 0 || Boolean(s.activeSession)
      ).length,
    [sortedTableSummaries]
  );

  const unassignedDineInOrders = useMemo(
    () => orders.filter((o) => isOrderUnassignedDineIn(o)),
    [orders]
  );

  const liveActiveOrdersCount = useMemo(
    () =>
      orders.filter(
        (o) =>
          !o.held &&
          !isOrderCancelledOrVoid(o) &&
          (o.status !== 'completed' || getOrderOutstanding(o) > 0)
      ).length,
    [orders]
  );

  const heldOrders = useMemo(
    () => orders.filter((o) => isActiveHeldOrder(o)),
    [orders]
  );

  // Live per-category counts for category tabs: All Menu (38), Starter (8), etc.
  const categoryCounts = useMemo(() => {
    const map = new Map<string, number>();
    for (const p of products) {
      map.set(p.categoryId, (map.get(p.categoryId) ?? 0) + 1);
    }
    return map;
  }, [products]);

  // Estimated next sequential order number preview for cashier reference
  const displayOrderNumber = useMemo(() => {
    if (resumedOrderNumber) return `#${resumedOrderNumber}`;
    let maxNum = 1000;
    for (const o of orders) {
      const match = String(o.orderNumber || '').match(/(\d+)/);
      if (match) {
        const parsed = parseInt(match[1], 10);
        if (Number.isFinite(parsed) && parsed > maxNum) maxNum = parsed;
      }
    }
    return `Next #ET-${maxNum + 1}`;
  }, [orders, resumedOrderNumber]);

  const filteredProducts = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    return products.filter((p) => {
      if (selectedCategoryId !== 'all' && p.categoryId !== selectedCategoryId) return false;
      if (
        q &&
        !p.name.toLowerCase().includes(q) &&
        !p.categoryName.toLowerCase().includes(q) &&
        !(p.description || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [products, selectedCategoryId, searchQuery]);

  // Fast O(1) lookup for quantity in cart per product
  const productQtyMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const item of cart) {
      map.set(item.productId, (map.get(item.productId) ?? 0) + item.quantity);
    }
    return map;
  }, [cart]);

  const totals = useMemo(() => {
    return calculateOrderTotals({
      items: cart,
      discountAmount: manualDiscount,
      deliveryFee: orderType === 'delivery' ? deliveryFee : 0,
      gstRegistered: publicSettings.gstRegistered,
    });
  }, [cart, manualDiscount, orderType, deliveryFee, publicSettings.gstRegistered]);

  const totalTendered = useMemo(
    () => roundMoney(splitPayments.reduce((s, p) => s + p.amount, 0)),
    [splitPayments]
  );
  const remainingDue = useMemo(
    () => roundMoney(Math.max(0, totals.total - totalTendered)),
    [totals.total, totalTendered]
  );

  const flashAddedFeedback = (productId: string) => {
    setRecentlyAddedId(productId);
    window.setTimeout(() => {
      setRecentlyAddedId((curr) => (curr === productId ? null : curr));
    }, 450);
  };

  const quickAddProduct = (product: MenuProduct) => {
    if (!product.available) {
      addToast('warning', `${product.name} is currently Sold Out.`);
      return;
    }
    const price = product.channelPrices?.pos ?? product.price;
    const existingIdx = cart.findIndex(
      (i) =>
        i.productId === product.id &&
        i.addons.length === 0 &&
        !i.instructions &&
        i.spiceLevel === (product.spiceLevel ?? 'none')
    );
    if (existingIdx >= 0) {
      setCart((prev) =>
        prev.map((item, idx) =>
          idx === existingIdx
            ? {
                ...item,
                quantity: item.quantity + 1,
                lineTotal: roundMoney((item.quantity + 1) * item.unitPrice),
              }
            : item
        )
      );
    } else {
      setCart((prev) => [
        ...prev,
        {
          lineId: generateId('line'),
          productId: product.id,
          productName: product.name,
          categoryName: product.categoryName,
          quantity: 1,
          unitPrice: price,
          addons: [],
          spiceLevel: product.spiceLevel ?? 'none',
          allergens: product.allergens,
          allergensVerified: product.allergensVerified,
          gstClassification: product.gstClassification,
          lineTotal: roundMoney(price),
        },
      ]);
    }
    flashAddedFeedback(product.id);
  };

  const decrementProductQuick = (productId: string) => {
    setCart((prev) => {
      // Decrement the last matching line for this product
      for (let i = prev.length - 1; i >= 0; i--) {
        if (prev[i].productId === productId) {
          const target = prev[i];
          if (target.quantity <= 1) {
            return prev.filter((_, idx) => idx !== i);
          }
          return prev.map((item, idx) =>
            idx === i
              ? {
                  ...item,
                  quantity: item.quantity - 1,
                  lineTotal: roundMoney((item.quantity - 1) * item.unitPrice),
                }
              : item
          );
        }
      }
      return prev;
    });
  };

  const openCustomize = (product: MenuProduct) => {
    if (!product.available) {
      addToast('warning', `${product.name} is currently Sold Out.`);
      return;
    }
    setEditingLineId(null);
    setCustomizingProduct(product);
    setCustomSpice(product.spiceLevel ?? (product.supportsSpiceSelection ? 'medium' : 'none'));
    setCustomAddons([]);
    setCustomInstructions('');
    setCustomQty(1);
  };

  const openEditCartItem = (item: OrderItem) => {
    const matchedProduct = products.find((p) => p.id === item.productId);
    if (!matchedProduct) {
      addToast('info', 'Menu product details unavailable for customisation.');
      return;
    }
    setEditingLineId(item.lineId);
    setCustomizingProduct(matchedProduct);
    setCustomSpice(item.spiceLevel ?? (matchedProduct.supportsSpiceSelection ? 'medium' : 'none'));
    setCustomAddons(item.addons || []);
    setCustomInstructions(item.instructions || '');
    setCustomQty(item.quantity);
  };

  const confirmCustomItem = () => {
    if (!customizingProduct) return;
    const basePrice = customizingProduct.channelPrices?.pos ?? customizingProduct.price;
    const addonsSum = customAddons.reduce((s, a) => s + a.price, 0);
    const unitTotal = roundMoney(basePrice + addonsSum);

    if (editingLineId) {
      setCart((prev) =>
        prev.map((item) =>
          item.lineId === editingLineId
            ? {
                ...item,
                quantity: customQty,
                unitPrice: unitTotal,
                addons: customAddons,
                spiceLevel: customSpice,
                instructions: customInstructions.trim() || undefined,
                lineTotal: roundMoney(unitTotal * customQty),
              }
            : item
        )
      );
      addToast('success', `Updated ${customizingProduct.name}`);
    } else {
      setCart((prev) => [
        ...prev,
        {
          lineId: generateId('line'),
          productId: customizingProduct.id,
          productName: customizingProduct.name,
          categoryName: customizingProduct.categoryName,
          quantity: customQty,
          unitPrice: unitTotal,
          addons: customAddons,
          spiceLevel: customSpice,
          instructions: customInstructions.trim() || undefined,
          allergens: customizingProduct.allergens,
          allergensVerified: customizingProduct.allergensVerified,
          gstClassification: customizingProduct.gstClassification,
          lineTotal: roundMoney(unitTotal * customQty),
        },
      ]);
      flashAddedFeedback(customizingProduct.id);
    }

    setCustomizingProduct(null);
    setEditingLineId(null);
  };

  const updateCartQty = (lineId: string, delta: number) => {
    setCart((prev) =>
      prev
        .map((item) => {
          if (item.lineId !== lineId) return item;
          const nextQty = item.quantity + delta;
          if (nextQty <= 0) return null;
          return {
            ...item,
            quantity: nextQty,
            lineTotal: roundMoney(nextQty * item.unitPrice),
          };
        })
        .filter((x): x is OrderItem => Boolean(x))
    );
  };

  const calculatePosDelivery = async () => {
    setDeliveryError('');
    setDeliveryBreakdown('');
    try {
      const distNum = parseFloat(manualDistanceKm);
      const res = await fetch('/api/delivery/calculate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          destinationAddress: deliveryAddress,
          subtotal: totals.subtotal,
          source: 'pos',
          mode: Number.isFinite(distNum) ? 'pos_manual' : 'live',
          manualDistanceKm: Number.isFinite(distNum) ? distNum : undefined,
          rules: publicSettings.deliveryConfig,
        }),
      });
      const data = await res.json();
      if (!data.eligible) {
        setDeliveryError(data.error || 'Delivery address outside range.');
        setDeliveryFee(0);
        return;
      }
      setDeliveryFee(Number(data.fee ?? 0));
      setDeliveryBreakdown(data.breakdown || `Calculated (${data.distanceKm} km)`);
      if (data.distanceKm != null) setManualDistanceKm(String(data.distanceKm));
    } catch {
      setDeliveryError('Could not reach delivery calculation server.');
    }
  };

  const handleApplyCoupon = () => {
    const code = couponInput.trim().toUpperCase();
    if (!code) return;
    const match = coupons.find((c) => c.code.toUpperCase() === code);
    if (!match) {
      addToast('error', `Coupon "${code}" not found.`);
      return;
    }
    const check = evaluateCoupon(match, totals.subtotal, deliveryFee, 'pos');
    if (!check.valid) {
      addToast('error', check.reason || 'Coupon invalid.');
      return;
    }
    setAppliedCouponCode(match.code);
    if (check.freeDelivery) setDeliveryFee(0);
    setManualDiscount(check.discount);
    addToast('success', `Coupon ${match.code} applied.`);
  };

  // Clear Order strictly clears ONLY unsent draft items — NEVER deletes existing confirmed orders!
  // If a resumed held draft is currently loaded, optionally deletes that unsubmitted draft from Firestore.
  const resetCart = async (opts?: { discardResumedFromFirestore?: boolean }) => {
    const activeResumedId = resumedOrderId;
    const activeResumedNumber = resumedOrderNumber;
    const key = getDraftKey(orderType, selectedTableId);

    setCart([]);
    setDraftCartsByKey((prev) => {
      if (!(key in prev)) return prev;
      const copy = { ...prev };
      delete copy[key];
      return copy;
    });
    if (!isOccupiedTableMode) {
      setCustomerName('');
      setCustomerPhone('');
      setCustomerEmail('');
    }
    setOrderNotes('');
    setDeliveryAddress('');
    setManualDistanceKm('');
    setDeliveryFee(0);
    setDeliveryBreakdown('');
    setDeliveryError('');
    setCouponInput('');
    setAppliedCouponCode('');
    setManualDiscount(0);
    setSplitPayments([]);
    setSplitWays(1);
    setResumedOrderId(null);
    setResumedOrderNumber(null);
    setIdempotencyKey(generateId('pos'));

    if (opts?.discardResumedFromFirestore && activeResumedId && userAccount) {
      const targetOrder = orders.find((o) => o.id === activeResumedId);
      if (targetOrder && targetOrder.held && targetOrder.status === 'new') {
        try {
          await deleteHeldOrderAtomic({
            order: targetOrder,
            actor: userAccount,
            kitchenTickets,
            tables,
            allOrders: orders,
            tableSessions,
            reason: 'Cleared resumed held draft from POS cart',
          });
          addToast(
            'info',
            `Removed held draft #${activeResumedNumber || targetOrder.orderNumber} from Firestore.`
          );
        } catch (err) {
          addToast(
            'warning',
            formatUserFriendlyError(err, 'Cart cleared, but draft could not be deleted from database.')
          );
        }
      }
    }
  };

  const handleCancelHeldOrder = async (order: Order) => {
    if (!userAccount) return;
    try {
      const { releasedTableNumber } = await cancelHeldOrderAtomic({
        order,
        actor: userAccount,
        kitchenTickets,
        tables,
        allOrders: orders,
        tableSessions,
        reason: 'Cancelled held draft from Held Orders manager',
      });
      if (resumedOrderId === order.id) {
        await resetCart({ discardResumedFromFirestore: false });
      }
      addToast(
        'success',
        `Held draft #${order.orderNumber} cancelled.${
          releasedTableNumber ? ` Table ${releasedTableNumber} reservation released.` : ''
        }`
      );
    } catch (err) {
      addToast(
        'error',
        formatUserFriendlyError(err, 'Unable to cancel held order. Please check your permissions.')
      );
    }
  };

  const handleDeleteHeldOrder = async (order: Order) => {
    if (!userAccount) return;
    try {
      const { releasedTableNumber } = await deleteHeldOrderAtomic({
        order,
        actor: userAccount,
        kitchenTickets,
        tables,
        allOrders: orders,
        tableSessions,
        reason: 'Deleted held order from Held Orders manager',
      });
      if (resumedOrderId === order.id) {
        await resetCart({ discardResumedFromFirestore: false });
      }
      addToast(
        'success',
        `Held order #${order.orderNumber} removed permanently.${
          releasedTableNumber ? ` Table ${releasedTableNumber} reservation released.` : ''
        }`
      );
    } catch (err) {
      addToast(
        'error',
        formatUserFriendlyError(err, 'Unable to remove held order. Please check your permissions.')
      );
    }
  };

  const handleDeleteManyHeldOrders = async (
    targetOrders: Order[],
    reason: string
  ): Promise<BulkDeleteResult> => {
    if (!userAccount) {
      return { deletedIds: [], deletedNumbers: [], skipped: [] };
    }
    const result = await deleteMultipleHeldOrdersAtomic({
      orders: targetOrders,
      actor: userAccount,
      kitchenTickets,
      tables,
      allOrders: orders,
      tableSessions,
      reason,
    });
    if (resumedOrderId && result.deletedIds.includes(resumedOrderId)) {
      await resetCart({ discardResumedFromFirestore: false });
    }
    if (result.deletedIds.length > 0) {
      addToast(
        'success',
        `Removed ${result.deletedIds.length} held order draft${result.deletedIds.length === 1 ? '' : 's'}.`
      );
    }
    if (result.skipped.length > 0) {
      addToast(
        'warning',
        `${result.skipped.length} record(s) were protected and could not be deleted.`
      );
    }
    return result;
  };

  const applyResumeOrderToCart = async (
    ho: Order,
    openPaymentImmediately = false
  ) => {
    if (!userAccount) return;
    setSubmitting(true);
    try {
      await resumeHeldOrderAtomic({ order: ho, actor: userAccount });
      setCart(ho.items);
      setOrderType(ho.orderType);
      setSelectedTableId(ho.orderType === 'dine_in' && ho.tableId ? ho.tableId : '');
      setCustomerName(ho.customerName || '');
      setCustomerPhone(ho.customerPhone || '');
      setCustomerEmail(ho.customerEmail || '');
      setDeliveryAddress(ho.deliveryAddress || '');
      setManualDistanceKm(ho.deliveryDistanceKm != null ? String(ho.deliveryDistanceKm) : '');
      setDeliveryFee(ho.deliveryFee || 0);
      setManualDiscount(ho.discountAmount || 0);
      setAppliedCouponCode(ho.couponCode || '');
      setCouponInput(ho.couponCode || '');
      setOrderNotes(ho.notes || '');
      setResumedOrderId(ho.id);
      setResumedOrderNumber(ho.orderNumber);
      setIdempotencyKey(generateId('pos'));
      setShowHeldModal(false);
      setWorkspaceTab('new_order');

      if (openPaymentImmediately) {
        if (ho.orderType === 'delivery' && !(ho.deliveryAddress || '').trim()) {
          setShowCustomerDetails(true);
          setMobileTicketOpen(true);
          addToast(
            'warning',
            `Loaded #${ho.orderNumber}. Enter a delivery address before completing payment.`
          );
        } else {
          const expectedTotal = roundMoney(ho.total);
          setSplitPayments([]);
          setActivePayMethod('cash');
          setActivePayAmount(expectedTotal.toFixed(2));
          setCashReceivedInput(expectedTotal.toFixed(2));
          setPaymentRefInput('');
          setShowPaymentModal(true);
          addToast(
            'info',
            `Ready to complete held order #${ho.orderNumber} (${formatAUD(expectedTotal)}).`
          );
        }
      } else {
        setMobileTicketOpen(true);
        addToast('info', `Resumed held order #${ho.orderNumber} into cart.`);
      }
    } catch (err) {
      addToast(
        'error',
        formatUserFriendlyError(err, 'Unable to resume held order.')
      );
    } finally {
      setSubmitting(false);
    }
  };

  const requestResumeOrder = (ho: Order, openPaymentImmediately = false) => {
    if (cart.length > 0 && resumedOrderId !== ho.id) {
      setPendingResumeOrder({ order: ho, openPaymentImmediately });
      return;
    }
    void applyResumeOrderToCart(ho, openPaymentImmediately);
  };

  const triggerAutoPrintIfEnabled = async (
    orderObj: Order,
    kind: 'kot' | 'receipt',
    itemsOverride?: OrderItem[]
  ) => {
    const cfg = privateSettings.printerConfig;
    if (!cfg || cfg.manualPrintMode) return;
    if (kind === 'kot' && !cfg.autoPrintKitchenTicket) return;
    if (kind === 'receipt' && !cfg.autoPrintCustomerReceipt) return;
    const dedupeKey = `${orderObj.id}_${kind}`;
    if (!shouldAutoPrint(dedupeKey)) return;
    markAutoPrinted(dedupeKey);
    const format = kind === 'kot' ? 'kot' : (cfg.defaultPaperSize || '80mm');
    const html = buildOrderPrintHtml({
      order: orderObj,
      settings: mergedPrintSettings,
      format,
      staffName: userAccount?.displayName,
      itemsOverride,
    });
    await printDocumentHtml({
      htmlBody: html,
      paperSize: format,
      title: kind === 'kot' ? `KOT #${orderObj.orderNumber}` : `Receipt #${orderObj.orderNumber}`,
      marginMm: cfg.printableMarginMm ?? 3,
      copies: kind === 'kot' ? cfg.kitchenTicketCopies || 1 : cfg.receiptCopies || 1,
      localBridgeUrl: cfg.localBridgeUrl,
    });
  };

  // Send ONLY newly added items to kitchen for an occupied table session
  const handleSendNewItemsToKitchen = async () => {
    if (!selectedTableSummary || !userAccount || cart.length === 0 || submitting) return;
    setSubmitting(true);
    try {
      const sentItems = [...cart];
      const res = await addItemsToTableSessionAtomic({
        environment,
        table: selectedTableSummary.table,
        existingSession: selectedTableSummary.activeSession,
        existingActiveOrders: selectedTableSummary.activeOrders,
        newItems: sentItems,
        discountAmount: manualDiscount,
        couponCode: appliedCouponCode || undefined,
        gstRegistered: publicSettings.gstRegistered,
        notes: orderNotes || undefined,
        customerName: customerName || undefined,
        customerPhone: customerPhone || undefined,
        customerEmail: customerEmail || undefined,
        actor: userAccount,
        idempotencyKey,
      });
      addToast(
        'success',
        `Sent ${sentItems.length} new item(s) (#${res.orderNumber}) to Kitchen for Table ${selectedTableSummary.table.tableNumber}.`
      );
      void triggerAutoPrintIfEnabled(
        {
          id: res.orderId,
          orderNumber: res.orderNumber,
          environment,
          source: 'pos',
          orderType: 'dine_in',
          status: 'new',
          paymentStatus: 'unpaid',
          tableId: selectedTableSummary.table.id,
          tableNumber: selectedTableSummary.table.tableNumber,
          customerName: customerName || undefined,
          deliveryFee: 0,
          items: sentItems,
          subtotal: totals.subtotal,
          discountAmount: totals.discountAmount,
          gstAmount: totals.gstAmount,
          total: totals.total,
          paidAmount: 0,
          refundedAmount: 0,
          notes: orderNotes || undefined,
          idempotencyKey,
        },
        'kot',
        sentItems
      );
      await resetCart({ discardResumedFromFirestore: false });
    } catch (err) {
      addToast('error', formatUserFriendlyError(err, 'Failed to send additional items.'));
    } finally {
      setSubmitting(false);
    }
  };

  const handlePrintConsolidatedTableBill = (summary: TableLiveSummary) => {
    setReceiptTableModal({
      summary,
      draftNewItems: cart,
      draftNewSubtotal: totals.subtotal,
    });
  };

  const handleDownloadConsolidatedTableBillPdf = async (summary: TableLiveSummary) => {
    try {
      const { doc: pdfDoc, filename } = await generateTableBillPdf({
        summary,
        settings: mergedPrintSettings,
        format: (privateSettings.printerConfig?.defaultPaperSize === '58mm'
          ? '58mm'
          : privateSettings.printerConfig?.defaultPaperSize === 'a4'
          ? 'a4'
          : '80mm'),
        draftNewItems: cart,
        draftNewSubtotal: totals.subtotal,
        environment,
        staffName: userAccount?.displayName,
      });
      const outcome = downloadPdfDocument(pdfDoc, filename);
      if (outcome.ok) {
        addToast('success', `Downloaded ${filename}`);
      } else {
        addToast('warning', outcome.message);
      }
    } catch (err) {
      addToast('error', formatUserFriendlyError(err, 'Failed to generate table bill PDF.'));
    }
  };

  const handleMarkTableCleaned = async (table: DiningTable) => {
    if (!userAccount) return;
    try {
      await markTableCleanedAtomic({ table, actor: userAccount, environment });
      addToast('success', `Table ${table.tableNumber} marked as cleaned and available.`);
    } catch (err) {
      addToast('error', formatUserFriendlyError(err, 'Could not update table status.'));
    }
  };

  const handleProceedTablePayment = async (splitMode = false) => {
    if (!selectedTableSummary || !userAccount) return;
    // If cashier has unsent new items in cart, submit them to the table session first so they are included in the bill!
    if (cart.length > 0) {
      await handleSendNewItemsToKitchen();
      return;
    }
    setTablePaymentModal({ summary: selectedTableSummary, split: splitMode });
  };

  const handleHoldOrder = async () => {
    if (cart.length === 0 || !userAccount) return;
    setSubmitting(true);
    try {
      const table = tables.find((t) => t.id === selectedTableId);
      if (resumedOrderId && resumedOrderNumber) {
        await updateHeldOrderDraftAtomic({
          orderId: resumedOrderId,
          orderNumber: resumedOrderNumber,
          environment,
          orderType,
          items: cart,
          discountAmount: manualDiscount,
          couponCode: appliedCouponCode || undefined,
          deliveryFee: orderType === 'delivery' ? deliveryFee : 0,
          deliveryAddress: orderType === 'delivery' ? deliveryAddress : undefined,
          deliveryDistanceKm:
            orderType === 'delivery' && manualDistanceKm ? Number(manualDistanceKm) : undefined,
          gstRegistered: publicSettings.gstRegistered,
          tableId: orderType === 'dine_in' ? table?.id : undefined,
          tableNumber: orderType === 'dine_in' ? table?.tableNumber : undefined,
          customerName: customerName || undefined,
          customerPhone: customerPhone || undefined,
          customerEmail: customerEmail || undefined,
          notes: orderNotes || undefined,
          actor: userAccount,
        });
        addToast('info', `Updated held order #${resumedOrderNumber} in Held Orders.`);
      } else {
        const res = await createOrderAtomic({
          environment,
          source: 'pos',
          orderType,
          items: cart,
          discountAmount: manualDiscount,
          couponCode: appliedCouponCode || undefined,
          deliveryFee: orderType === 'delivery' ? deliveryFee : 0,
          deliveryAddress: orderType === 'delivery' ? deliveryAddress : undefined,
          deliveryDistanceKm:
            orderType === 'delivery' && manualDistanceKm ? Number(manualDistanceKm) : undefined,
          gstRegistered: publicSettings.gstRegistered,
          tableId: orderType === 'dine_in' ? table?.id : undefined,
          tableNumber: orderType === 'dine_in' ? table?.tableNumber : undefined,
          customerName: customerName || undefined,
          customerPhone: customerPhone || undefined,
          customerEmail: customerEmail || undefined,
          notes: orderNotes || undefined,
          held: true,
          idempotencyKey,
          actor: userAccount,
        });
        addToast('info', `Order #${res.orderNumber} placed on hold.`);
      }
      await resetCart({ discardResumedFromFirestore: false });
      setMobileTicketOpen(false);
    } catch (err) {
      addToast('error', formatUserFriendlyError(err, 'Failed to place order on hold.'));
    } finally {
      setSubmitting(false);
    }
  };

  const openPaymentFlow = () => {
    if (cart.length === 0) {
      addToast('warning', 'Add at least one menu item first.');
      return;
    }
    if (orderType === 'delivery' && !deliveryAddress.trim()) {
      setShowCustomerDetails(true);
      addToast('warning', 'Enter a delivery address before checkout.');
      return;
    }
    setSplitPayments([]);
    setActivePayMethod('cash');
    setActivePayAmount(totals.total.toFixed(2));
    setCashReceivedInput(totals.total.toFixed(2));
    setPaymentRefInput('');
    setShowPaymentModal(true);
  };

  const addSplitTender = () => {
    const amt = roundMoney(parseFloat(activePayAmount));
    if (!Number.isFinite(amt) || amt <= 0) return;
    const capped = Math.min(amt, remainingDue);
    if (capped <= 0) return;

    const cashRec =
      activePayMethod === 'cash'
        ? roundMoney(parseFloat(cashReceivedInput) || capped)
        : undefined;

    setSplitPayments((prev) => [
      ...prev,
      {
        id: generateId('sp'),
        method: activePayMethod,
        amount: capped,
        cashReceived: cashRec,
        reference: paymentRefInput.trim() || undefined,
      },
    ]);
    const nextRem = roundMoney(Math.max(0, remainingDue - capped));
    setActivePayAmount(nextRem.toFixed(2));
    setCashReceivedInput(nextRem.toFixed(2));
    setPaymentRefInput('');
  };

  const finalizeOrder = async (payLater = false) => {
    if (submitting || !userAccount) return;
    setSubmitting(true);
    try {
      const table = tables.find((t) => t.id === selectedTableId);
      const created =
        resumedOrderId && resumedOrderNumber
          ? await submitResumedOrderAtomic({
              orderId: resumedOrderId,
              orderNumber: resumedOrderNumber,
              environment,
              orderType,
              items: cart,
              discountAmount: manualDiscount,
              couponCode: appliedCouponCode || undefined,
              deliveryFee: orderType === 'delivery' ? deliveryFee : 0,
              deliveryAddress: orderType === 'delivery' ? deliveryAddress : undefined,
              deliveryDistanceKm:
                orderType === 'delivery' && manualDistanceKm ? Number(manualDistanceKm) : undefined,
              gstRegistered: publicSettings.gstRegistered,
              tableId: orderType === 'dine_in' ? table?.id : undefined,
              tableNumber: orderType === 'dine_in' ? table?.tableNumber : undefined,
              customerName: customerName || undefined,
              customerPhone: customerPhone || undefined,
              customerEmail: customerEmail || undefined,
              notes: orderNotes || undefined,
              actor: userAccount,
            })
          : await createOrderAtomic({
              environment,
              source: 'pos',
              orderType,
              items: cart,
              discountAmount: manualDiscount,
              couponCode: appliedCouponCode || undefined,
              deliveryFee: orderType === 'delivery' ? deliveryFee : 0,
              deliveryAddress: orderType === 'delivery' ? deliveryAddress : undefined,
              deliveryDistanceKm:
                orderType === 'delivery' && manualDistanceKm ? Number(manualDistanceKm) : undefined,
              gstRegistered: publicSettings.gstRegistered,
              tableId: orderType === 'dine_in' ? table?.id : undefined,
              tableNumber: orderType === 'dine_in' ? table?.tableNumber : undefined,
              customerName: customerName || undefined,
              customerPhone: customerPhone || undefined,
              customerEmail: customerEmail || undefined,
              notes: orderNotes || undefined,
              held: false,
              idempotencyKey,
              actor: userAccount,
            });

      const { orderId, orderNumber, total } = created;

      const tendersToProcess: SplitPaymentRow[] = payLater
        ? []
        : splitPayments.length > 0
        ? splitPayments
        : [
            {
              id: generateId('sp'),
              method: activePayMethod,
              amount: total,
              cashReceived:
                activePayMethod === 'cash'
                  ? roundMoney(parseFloat(cashReceivedInput) || total)
                  : undefined,
              reference: paymentRefInput.trim() || undefined,
            },
          ];

      let runningPaid = 0;
      const baseOrderObj: Order = {
        id: orderId,
        orderNumber,
        environment,
        source: 'pos',
        orderType,
        status: 'new',
        paymentStatus: 'unpaid',
        tableId: table?.id,
        tableNumber: table?.tableNumber,
        customerName: customerName || undefined,
        customerPhone: customerPhone || undefined,
        customerEmail: customerEmail || undefined,
        deliveryAddress: orderType === 'delivery' ? deliveryAddress : undefined,
        deliveryDistanceKm:
          orderType === 'delivery' && manualDistanceKm ? Number(manualDistanceKm) : undefined,
        deliveryFee: totals.deliveryFee,
        items: cart,
        subtotal: totals.subtotal,
        discountAmount: totals.discountAmount,
        couponCode: appliedCouponCode || undefined,
        gstAmount: totals.gstAmount,
        total,
        paidAmount: 0,
        refundedAmount: 0,
        notes: orderNotes || undefined,
        idempotencyKey,
        statusHistory: [],
      };

      if (tendersToProcess.length > 0) {
        const payRes = await recordOrderPaymentsAtomic({
          order: baseOrderObj,
          tenders: tendersToProcess.map((tender) => ({
            method: tender.method,
            amount: tender.amount,
            cashReceived: tender.cashReceived,
            reference: tender.reference,
          })),
          actor: userAccount,
          idempotencyKey,
        });
        runningPaid = payRes.totalApplied;
      }

      const finalOrderForReceipt: Order = {
        ...baseOrderObj,
        paidAmount: runningPaid,
        paymentStatus:
          runningPaid >= roundMoney(total - 0.01)
            ? 'paid'
            : runningPaid > 0
            ? 'partially_paid'
            : 'unpaid',
      };

      setShowPaymentModal(false);
      setMobileTicketOpen(false);
      setReceiptOrder(finalOrderForReceipt);
      addToast('success', `Order #${orderNumber} confirmed and sent to Kitchen Display!`);
      void triggerAutoPrintIfEnabled(finalOrderForReceipt, 'kot');
      if (!payLater) {
        void triggerAutoPrintIfEnabled(finalOrderForReceipt, 'receipt');
      }
      await resetCart({ discardResumedFromFirestore: false });
    } catch (err) {
      addToast('error', formatUserFriendlyError(err, 'Checkout failed. Please try again.'));
    } finally {
      setSubmitting(false);
    }
  };

  const handleToggleFullscreen = () => {
    if (!onToggleFullscreen) return;
    onToggleFullscreen();
    // Attempt native fullscreen where allowed (silently ignored in sandboxed iframes)
    try {
      if (!isFullscreen && document.documentElement.requestFullscreen) {
        document.documentElement.requestFullscreen().catch(() => {});
      } else if (isFullscreen && document.fullscreenElement && document.exitFullscreen) {
        document.exitFullscreen().catch(() => {});
      }
    } catch {
      // Viewport fullscreen mode already handled by React shell
    }
  };

  const cashChangePreview = useMemo(() => {
    const target = parseFloat(activePayAmount) || remainingDue;
    const rec = parseFloat(cashReceivedInput) || 0;
    return roundMoney(Math.max(0, rec - target));
  }, [activePayAmount, remainingDue, cashReceivedInput]);

  const totalTicketItems = useMemo(
    () => cart.reduce((s, i) => s + i.quantity, 0),
    [cart]
  );

  const existingTableItemsCount = useMemo(() => {
    if (!selectedTableSummary) return 0;
    return selectedTableSummary.activeOrders.reduce(
      (sum, o) => sum + o.items.reduce((s, i) => s + i.quantity, 0),
      0
    );
  }, [selectedTableSummary]);

  const combinedBillTotal = useMemo(() => {
    if (!isOccupiedTableMode || !selectedTableSummary) return totals.total;
    return roundMoney(selectedTableSummary.totalBill + totals.total);
  }, [isOccupiedTableMode, selectedTableSummary, totals.total]);

  const combinedOutstanding = useMemo(() => {
    if (!isOccupiedTableMode || !selectedTableSummary) return totals.total;
    return roundMoney(selectedTableSummary.outstandingBalance + totals.total);
  }, [isOccupiedTableMode, selectedTableSummary, totals.total]);

  const customPreviewTotal = useMemo(() => {
    if (!customizingProduct) return 0;
    const base = customizingProduct.channelPrices?.pos ?? customizingProduct.price;
    const addonsSum = customAddons.reduce((s, a) => s + a.price, 0);
    return roundMoney((base + addonsSum) * customQty);
  }, [customizingProduct, customAddons, customQty]);

  return (
    <div className="flex-1 min-h-0 flex flex-col gap-3">
      {/* ====================================================================
          TOP POS WORKSPACE NAVIGATION TABS (5 Operational Modules)
         ==================================================================== */}
      <div className="shrink-0 flex items-center gap-1.5 overflow-x-auto no-scrollbar ios-scroll rounded-2xl bg-[#0D1729] p-1.5 shadow-xs border border-slate-800">
        {([
          { id: 'new_order', label: 'New Order', count: null as number | null, urgent: false },
          { id: 'live_orders', label: 'Live Orders', count: liveActiveOrdersCount, urgent: false },
          {
            id: 'unassigned_dine_in',
            label: 'Unassigned Dine-in',
            count: unassignedDineInCount,
            urgent: unassignedDineInCount > 0,
          },
          { id: 'active_tables', label: 'Active Tables', count: occupiedTablesCount, urgent: false },
          {
            id: 'held_orders',
            label: 'Held Orders',
            count: heldOrders.length > 0 ? heldOrders.length : null,
            urgent: false,
          },
        ] as const).map((tab) => {
          const active = workspaceTab === tab.id;
          return (
            <button
              key={tab.id}
              type="button"
              onClick={() => setWorkspaceTab(tab.id)}
              className={`min-h-[42px] px-3.5 py-2 rounded-xl text-xs sm:text-sm font-extrabold inline-flex items-center gap-2 whitespace-nowrap shrink-0 transition ${
                active
                  ? 'bg-[#FFC107] text-[#0D1729] shadow-xs'
                  : tab.urgent
                  ? 'bg-red-600/20 text-red-200 border border-red-400/50 hover:bg-red-600/30'
                  : 'text-slate-200 hover:bg-white/10 hover:text-white'
              }`}
            >
              <span>{tab.label}</span>
              {tab.count !== null && (
                <span
                  className={`min-w-[22px] h-5 px-1.5 rounded-full font-mono text-[11px] font-black inline-flex items-center justify-center tabular-nums ${
                    tab.urgent
                      ? 'bg-red-500 text-white animate-pulse'
                      : active
                      ? 'bg-[#0D1729] text-[#FFC107]'
                      : 'bg-white/15 text-white'
                  }`}
                >
                  {tab.count}
                </span>
              )}
            </button>
          );
        })}
      </div>

      {/* NON-NEW-ORDER WORKSPACE TABS */}
      {workspaceTab === 'live_orders' && (
        <POSLiveOrdersTab
          orders={orders}
          tables={tables}
          onAssignTable={(o) => setAssigningOrder(o)}
          onOpenTableInPos={(tId) => switchTableSafely(tId, true)}
          onPrintReceipt={(o) => setReceiptOrder(o)}
        />
      )}

      {workspaceTab === 'unassigned_dine_in' && (
        <POSUnassignedDineInTab
          unassignedOrders={unassignedDineInOrders}
          onAssignTable={(o) => setAssigningOrder(o)}
          onPrintReceipt={(o) => setReceiptOrder(o)}
        />
      )}

      {workspaceTab === 'active_tables' && (
        <POSActiveTablesTab
          summaries={sortedTableSummaries}
          onOpenTableInPos={(tId) => switchTableSafely(tId, true)}
          onCollectPayment={(s) => setTablePaymentModal({ summary: s, split: false })}
          onTransferTable={(s) => setTransferModalSummary(s)}
          onCloseTable={(s) => setCloseModalSummary(s)}
          onMarkCleaned={handleMarkTableCleaned}
        />
      )}

      {workspaceTab === 'held_orders' && (
        <HeldOrdersManager
          variant="panel"
          heldOrders={heldOrders}
          kitchenTickets={kitchenTickets}
          onResume={(ho) => requestResumeOrder(ho, false)}
          onCompleteDirect={(ho) => requestResumeOrder(ho, true)}
          onCancelOne={handleCancelHeldOrder}
          onDeleteOne={handleDeleteHeldOrder}
          onDeleteMany={handleDeleteManyHeldOrders}
        />
      )}

      {/* NEW ORDER / ACTIVE TABLE SPLIT SCREEN */}
      {workspaceTab === 'new_order' && (
      <div className="flex-1 min-h-0 flex flex-col lg:flex-row gap-3 lg:gap-4">
      {/* ====================================================================
          CENTRE SECTION: Search, Held Orders, Category Nav & Scrollable Grid
         ==================================================================== */}
      <section className="flex-1 min-w-0 lg:min-h-0 flex flex-col rounded-2xl border border-slate-200/90 bg-white shadow-xs">
        {/* Sticky Search + Controls + Touchscreen Category Bar */}
        <div
          className={`shrink-0 border-b border-slate-200 bg-[#FFF8ED] rounded-t-2xl p-3 sm:p-3.5 space-y-3 z-20 ${
            isFullscreen ? 'sticky top-0 lg:static' : 'sticky top-14 sm:top-16 lg:static'
          }`}
        >
          {/* Row 1: Sidebar / Search / Held Orders / Full-Screen POS */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Desktop Quick Sidebar Collapse Toggle */}
            {!isFullscreen && onToggleSidebar && (
              <button
                type="button"
                onClick={onToggleSidebar}
                className="hidden lg:inline-flex items-center justify-center h-11 w-11 shrink-0 rounded-xl border border-slate-300 bg-white text-[#0D1729] hover:bg-slate-50 transition"
                title={sidebarCollapsed ? 'Expand navigation sidebar' : 'Collapse navigation sidebar'}
                aria-label={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
              >
                {sidebarCollapsed ? (
                  <PanelLeftOpen className="h-5 w-5" />
                ) : (
                  <PanelLeftClose className="h-5 w-5" />
                )}
              </button>
            )}

            {/* Product Search Input */}
            <div className="relative flex-1 min-w-[180px]">
              <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                ref={searchInputRef}
                type="text"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                placeholder={`Search all ${products.length} menu items...`}
                aria-label="Search POS menu items"
                className="w-full min-h-[44px] rounded-xl border border-slate-300 bg-white pl-10 pr-10 py-2.5 text-sm font-medium text-[#0D1729] placeholder:text-slate-400 outline-none focus:border-[#0D1729] focus:ring-2 focus:ring-[#FFC107]/40"
              />
              {searchQuery && (
                <button
                  type="button"
                  onClick={() => setSearchQuery('')}
                  aria-label="Clear search"
                  className="absolute right-2 top-1/2 -translate-y-1/2 h-8 w-8 rounded-lg flex items-center justify-center text-slate-400 hover:bg-slate-100 hover:text-[#0D1729]"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            {/* Held Orders Button (badge hidden when count === 0) */}
            <button
              type="button"
              onClick={() => setShowHeldModal(true)}
              className="inline-flex items-center justify-center gap-2 min-h-[44px] rounded-xl border border-slate-300 bg-white px-3.5 py-2 text-xs sm:text-sm font-bold text-[#0D1729] hover:bg-slate-50 whitespace-nowrap shrink-0 transition"
            >
              <PlayCircle className="h-4 w-4 text-[#0D1729]" />
              <span>Held</span>
              {heldOrders.length > 0 && (
                <span className="min-w-[22px] h-5 px-1.5 rounded-md font-mono text-xs font-extrabold inline-flex items-center justify-center tabular-nums bg-[#FFC107] text-[#0D1729]">
                  {heldOrders.length}
                </span>
              )}
            </button>

            {/* Full-Screen POS Toggle */}
            {onToggleFullscreen && (
              <button
                type="button"
                onClick={handleToggleFullscreen}
                className={`inline-flex items-center justify-center gap-1.5 min-h-[44px] rounded-xl px-3.5 py-2 text-xs sm:text-sm font-bold whitespace-nowrap shrink-0 transition ${
                  isFullscreen
                    ? 'bg-[#0D1729] text-[#FFC107] hover:bg-[#132347]'
                    : 'border border-slate-300 bg-white text-[#0D1729] hover:bg-slate-50'
                }`}
                title={isFullscreen ? 'Exit Full-Screen POS Mode' : 'Enter Full-Screen POS Mode'}
              >
                {isFullscreen ? (
                  <>
                    <Minimize2 className="h-4 w-4" />
                    <span className="hidden sm:inline">Exit Full Screen</span>
                  </>
                ) : (
                  <>
                    <Maximize2 className="h-4 w-4" />
                    <span className="hidden sm:inline">Full Screen</span>
                  </>
                )}
              </button>
            )}
          </div>

          {/* Row 2: Large Touchscreen Category Navigation Buttons */}
          <div
            role="tablist"
            aria-label="POS menu categories"
            className="flex items-center gap-2 overflow-x-auto no-scrollbar ios-scroll pb-0.5"
          >
            <button
              type="button"
              role="tab"
              aria-selected={selectedCategoryId === 'all'}
              onClick={() => setSelectedCategoryId('all')}
              className={`min-h-[44px] rounded-xl px-4 py-2 text-xs sm:text-sm font-bold transition whitespace-nowrap shrink-0 flex items-center gap-2 ${
                selectedCategoryId === 'all'
                  ? 'bg-[#0D1729] text-[#FFC107] shadow-xs'
                  : 'bg-white border border-slate-200 text-[#0D1729] hover:border-[#0D1729]/40 hover:bg-slate-50'
              }`}
            >
              <span>All Menu</span>
              <span
                className={`rounded-md px-1.5 py-0.5 font-mono text-[11px] font-extrabold tabular-nums ${
                  selectedCategoryId === 'all'
                    ? 'bg-[#FFC107] text-[#0D1729]'
                    : 'bg-[#FFF8ED] text-[#0D1729]'
                }`}
              >
                {products.length}
              </span>
            </button>

            {categories.map((cat) => {
              const count = categoryCounts.get(cat.id) ?? 0;
              const isActive = selectedCategoryId === cat.id;
              return (
                <button
                  key={cat.id}
                  type="button"
                  role="tab"
                  aria-selected={isActive}
                  onClick={() => setSelectedCategoryId(cat.id)}
                  className={`min-h-[44px] rounded-xl px-4 py-2 text-xs sm:text-sm font-bold transition whitespace-nowrap shrink-0 flex items-center gap-2 ${
                    isActive
                      ? 'bg-[#0D1729] text-[#FFC107] shadow-xs'
                      : 'bg-white border border-slate-200 text-[#0D1729] hover:border-[#0D1729]/40 hover:bg-slate-50'
                  }`}
                >
                  <span>{cat.name}</span>
                  <span
                    className={`rounded-md px-1.5 py-0.5 font-mono text-[11px] font-extrabold tabular-nums ${
                      isActive
                        ? 'bg-[#FFC107] text-[#0D1729]'
                        : 'bg-[#FFF8ED] text-[#0D1729]'
                    }`}
                  >
                    {count}
                  </span>
                </button>
              );
            })}
          </div>
        </div>

        {/* Independently Scrollable Product Grid Viewport
            CRITICAL: Scroll container is a block/container-query wrapper around a SEPARATE CSS Grid child.
            Never combine `flex-1 overflow-y-auto` and `grid` on the same node, which compresses grid rows. */}
        <div className="@container flex-1 min-h-0 lg:overflow-y-auto ios-scroll p-3 sm:p-4 bg-[#FFF8ED]/55 rounded-b-2xl">
          {filteredProducts.length === 0 ? (
            <div className="py-16 px-6 text-center bg-white rounded-2xl border border-dashed border-slate-300">
              <Utensils className="h-9 w-9 mx-auto text-slate-300 mb-2" />
              <p className="font-display text-base font-bold text-[#0D1729]">No matching menu items</p>
              <p className="text-sm text-slate-500 mt-1">
                Try a different search term or switch back to All Menu.
              </p>
              <button
                type="button"
                onClick={() => {
                  setSearchQuery('');
                  setSelectedCategoryId('all');
                }}
                className="mt-4 min-h-[44px] rounded-xl bg-[#FFC107] px-5 py-2.5 text-sm font-bold text-[#0D1729] hover:bg-[#F59E0B]"
              >
                Show All {products.length} Items
              </button>
            </div>
          ) : (
            <div className="grid grid-cols-2 @[520px]:grid-cols-3 @[740px]:grid-cols-4 gap-3 sm:gap-3.5 items-stretch">
              {filteredProducts.map((product) => {
                const posPrice = product.channelPrices?.pos ?? product.price;
                const qtyInTicket = productQtyMap.get(product.id) ?? 0;
                const isJustAdded = recentlyAddedId === product.id;
                const isSpicy = Boolean(product.isHot || product.spiceLevel === 'hot');

                return (
                  <article
                    key={product.id}
                    className={`flex flex-col min-h-[240px] shrink-0 rounded-2xl border bg-white transition-shadow ${
                      !product.available
                        ? 'border-slate-200 bg-slate-50/90 opacity-75'
                        : isJustAdded
                        ? 'border-[#FFC107] ring-2 ring-[#FFC107] shadow-md'
                        : qtyInTicket > 0
                        ? 'border-[#0D1729] ring-2 ring-[#FFC107]/80 shadow-sm'
                        : 'border-slate-200 hover:border-[#0D1729]/50 hover:shadow-md'
                    }`}
                  >
                    {/* Entire Upper Card Clickable for Instant Quick Ordering */}
                    <button
                      type="button"
                      onClick={() => quickAddProduct(product)}
                      disabled={!product.available}
                      className="group flex flex-col flex-1 text-left focus:outline-none disabled:cursor-not-allowed"
                    >
                      {/* Fixed 4:3 Food Photograph — shrink-0 prevents vertical compression */}
                      <div className="relative aspect-[4/3] w-full shrink-0 overflow-hidden rounded-t-2xl bg-[#FFF8ED]">
                        {product.imageUrl ? (
                          <img
                            src={product.imageUrl}
                            alt={product.imageAlt || product.name}
                            loading="lazy"
                            decoding="async"
                            referrerPolicy="no-referrer"
                            className="h-full w-full object-cover"
                          />
                        ) : (
                          <div className="h-full w-full flex items-center justify-center bg-[#FFF8ED] text-[#0D1729]/30">
                            <Utensils className="h-8 w-8" />
                          </div>
                        )}

                        {/* Subtle top scrim for crisp badge contrast */}
                        <div className="pointer-events-none absolute inset-x-0 top-0 h-12 bg-gradient-to-b from-[#0D1729]/65 to-transparent" />

                        {/* Category Badge */}
                        <span className="absolute top-2 left-2 rounded-md bg-[#0D1729]/90 px-2 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[#FFC107] max-w-[66%] truncate shadow-xs">
                          {product.categoryName}
                        </span>

                        {/* Top-Right Indicators: Spicy + Selected Quantity */}
                        <div className="absolute top-2 right-2 flex items-center gap-1">
                          {isSpicy && (
                            <span
                              className="inline-flex items-center gap-0.5 rounded-md bg-[#B91C1C] px-1.5 py-0.5 text-[10px] font-bold text-white shadow-xs"
                              title="Spicy dish"
                            >
                              <Flame className="h-3 w-3 fill-current" />
                              <span className="hidden sm:inline">Spicy</span>
                            </span>
                          )}
                          {qtyInTicket > 0 && (
                            <span className="rounded-md bg-[#FFC107] px-2 py-0.5 font-mono text-xs font-black text-[#0D1729] tabular-nums shadow-sm border border-[#0D1729]/15">
                              ×{qtyInTicket}
                            </span>
                          )}
                        </div>

                        {/* Brief tactile added confirmation pill */}
                        {isJustAdded && (
                          <div className="pointer-events-none absolute inset-x-2 bottom-2 flex justify-center">
                            <span className="inline-flex items-center gap-1 rounded-lg bg-[#0D1729]/95 px-2.5 py-1 text-[11px] font-extrabold text-[#FFC107] shadow-md">
                              <Check className="h-3.5 w-3.5" /> Added to Order
                            </span>
                          </div>
                        )}

                        {/* Sold Out Overlay */}
                        {!product.available && (
                          <div className="absolute inset-0 bg-[#0D1729]/60 flex items-center justify-center p-2">
                            <span className="rounded-lg bg-white px-3 py-1 text-xs font-extrabold uppercase tracking-wider text-[#B91C1C] shadow">
                              Sold Out
                            </span>
                          </div>
                        )}
                      </div>

                      {/* Product Title, Price & Availability */}
                      <div className="p-2.5 sm:p-3 flex-1 flex flex-col justify-between gap-2">
                        <h3 className="font-display text-[13px] sm:text-[15px] font-bold text-[#0D1729] leading-snug line-clamp-2 min-h-[2.45rem]">
                          {product.name}
                        </h3>

                        <div className="flex items-center justify-between gap-1.5 pt-0.5">
                          <span className="font-mono text-base sm:text-[17px] font-extrabold text-[#0D1729] tabular-nums">
                            {formatAUD(posPrice)}
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 text-[11px] font-bold whitespace-nowrap ${
                              product.available ? 'text-emerald-700' : 'text-[#B91C1C]'
                            }`}
                          >
                            <span
                              className={`h-1.5 w-1.5 rounded-full shrink-0 ${
                                product.available ? 'bg-emerald-500' : 'bg-[#B91C1C]'
                              }`}
                            />
                            {product.available ? 'Available' : 'Sold Out'}
                          </span>
                        </div>
                      </div>
                    </button>

                    {/* Bottom Touchscreen Action Controls (min 44px height) */}
                    <div className="px-2.5 pb-2.5 pt-0.5 flex items-center gap-1.5 shrink-0">
                      {!product.available ? (
                        <button
                          type="button"
                          disabled
                          className="w-full min-h-[44px] rounded-xl bg-slate-200 text-slate-500 text-xs font-bold cursor-not-allowed"
                        >
                          Unavailable
                        </button>
                      ) : qtyInTicket === 0 ? (
                        <>
                          <button
                            type="button"
                            onClick={() => quickAddProduct(product)}
                            className="flex-1 min-h-[44px] rounded-xl bg-[#FFC107] hover:bg-[#F59E0B] active:bg-[#E0A800] text-[#0D1729] text-xs sm:text-sm font-extrabold inline-flex items-center justify-center gap-1.5 shadow-xs transition-colors"
                          >
                            <Plus className="h-4 w-4 stroke-[2.5]" />
                            <span>Add</span>
                          </button>
                          <button
                            type="button"
                            onClick={() => openCustomize(product)}
                            title="Customise spice & add-ons"
                            aria-label={`Customise ${product.name}`}
                            className="h-11 w-11 shrink-0 rounded-xl border border-slate-200 bg-[#FFF8ED] text-[#0D1729] hover:border-[#0D1729] hover:bg-[#FFC107]/25 flex items-center justify-center transition-colors"
                          >
                            <SlidersHorizontal className="h-4 w-4" />
                          </button>
                        </>
                      ) : (
                        <>
                          <div className="flex-1 min-h-[44px] flex items-center justify-between rounded-xl border-2 border-[#0D1729] bg-[#FFF8ED] px-1">
                            <button
                              type="button"
                              onClick={() => decrementProductQuick(product.id)}
                              aria-label={`Remove one ${product.name}`}
                              className="h-9 w-9 rounded-lg bg-white text-[#0D1729] hover:bg-slate-100 active:bg-slate-200 flex items-center justify-center border border-slate-200"
                            >
                              <Minus className="h-4 w-4 stroke-[2.5]" />
                            </button>
                            <span className="font-mono text-sm font-black text-[#0D1729] tabular-nums px-1">
                              {qtyInTicket}
                            </span>
                            <button
                              type="button"
                              onClick={() => quickAddProduct(product)}
                              aria-label={`Add one more ${product.name}`}
                              className="h-9 w-9 rounded-lg bg-[#FFC107] text-[#0D1729] hover:bg-[#F59E0B] flex items-center justify-center"
                            >
                              <Plus className="h-4 w-4 stroke-[2.5]" />
                            </button>
                          </div>
                          <button
                            type="button"
                            onClick={() => openCustomize(product)}
                            title="Customise spice & add-ons"
                            aria-label={`Customise ${product.name}`}
                            className="h-11 w-11 shrink-0 rounded-xl border border-slate-200 bg-white text-[#0D1729] hover:border-[#0D1729] hover:bg-[#FFF8ED] flex items-center justify-center transition-colors"
                          >
                            <SlidersHorizontal className="h-4 w-4" />
                          </button>
                        </>
                      )}
                    </div>
                  </article>
                );
              })}
            </div>
          )}
        </div>
      </section>

      {/* ====================================================================
          MOBILE & PORTRAIT IPAD STICKY EXPANDABLE ORDER LAUNCH BAR (< lg)
         ==================================================================== */}
      <div
        className={`lg:hidden fixed inset-x-3 z-30 ${
          isFullscreen
            ? 'bottom-[calc(0.75rem+env(safe-area-inset-bottom))]'
            : 'bottom-[calc(4.4rem+env(safe-area-inset-bottom))]'
        }`}
      >
        <button
          type="button"
          onClick={() => setMobileTicketOpen(true)}
          className="w-full min-h-[56px] flex items-center justify-between gap-3 rounded-2xl bg-[#0D1729] px-4 py-3 text-white shadow-xl border-2 border-[#FFC107]/60 active:scale-[0.99] transition"
        >
          <span className="flex items-center gap-3 min-w-0">
            <span className="h-8 min-w-[32px] px-2 rounded-xl bg-[#FFC107] text-[#0D1729] font-mono text-sm font-black flex items-center justify-center tabular-nums">
              {isOccupiedTableMode ? existingTableItemsCount + totalTicketItems : totalTicketItems}
            </span>
            <span className="text-left min-w-0">
              <span className="block font-display text-sm font-bold truncate">
                {isOccupiedTableMode && selectedTableSummary
                  ? `Table ${selectedTableSummary.table.tableNumber} Active Bill`
                  : totalTicketItems === 0
                  ? 'Current Order'
                  : 'View Order & Proceed to Payment'}
              </span>
              <span className="block text-[11px] text-slate-300 truncate">
                {isOccupiedTableMode && selectedTableSummary
                  ? `${selectedTableSummary.activeOrders.length} active order(s) · Due ${formatAUD(combinedOutstanding)}`
                  : `${displayOrderNumber} · ${orderType === 'dine_in' ? 'Dine-In' : orderType === 'delivery' ? 'Delivery' : 'Pickup'}`}
              </span>
            </span>
          </span>
          <span className="font-mono text-base font-extrabold text-[#FFC107] tabular-nums shrink-0">
            {formatAUD(combinedBillTotal)}
          </span>
        </button>
      </div>

      {/* ====================================================================
          RIGHT SECTION: Sticky Current Order Panel (Desktop & Landscape iPad)
                         Expandable Full-Screen Sheet (Portrait iPad & Mobile)
         ==================================================================== */}
      <aside
        aria-label="Current POS order"
        className={`${
          mobileTicketOpen
            ? 'fixed inset-0 z-50 flex flex-col bg-white h-[100dvh] pt-safe pb-safe'
            : 'hidden'
        } lg:static lg:z-auto lg:flex lg:w-[430px] xl:w-[460px] 2xl:w-[475px] lg:h-full lg:min-h-0 shrink-0 flex-col lg:rounded-2xl lg:border lg:border-slate-200/90 bg-white lg:shadow-xs overflow-hidden`}
      >
        {/* COMPACT COMBINED HEADER: Order / Table Session + Order Type Tabs */}
        <div className="px-3.5 py-2.5 border-b border-slate-200 bg-[#0D1729] text-white space-y-2 shrink-0">
          <div className="flex items-start justify-between gap-2">
            <div className="flex items-start gap-2 min-w-0 flex-1">
              <div className="h-8 w-8 mt-0.5 rounded-lg bg-[#FFC107] text-[#0D1729] flex items-center justify-center shrink-0">
                {isOccupiedTableMode ? (
                  <Utensils className="h-4 w-4 stroke-[2.5]" />
                ) : (
                  <ShoppingCart className="h-4 w-4 stroke-[2.5]" />
                )}
              </div>
              <div className="min-w-0 flex-1">
                {isOccupiedTableMode && selectedTableSummary ? (
                  <>
                    <div className="flex items-center gap-1.5 flex-wrap">
                      <h2 className="font-display text-sm sm:text-base font-extrabold leading-tight">
                        Table {selectedTableSummary.table.tableNumber}
                        {selectedTableSummary.mergedTables.length > 0
                          ? ` + ${selectedTableSummary.mergedTables.map((m) => m.tableNumber).join(', ')}`
                          : ''}
                      </h2>
                      <span
                        className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-extrabold uppercase ${
                          TABLE_STATUS_META[selectedTableSummary.effectiveStatus].badgeClass
                        }`}
                      >
                        <span
                          className={`h-1.5 w-1.5 rounded-full ${
                            TABLE_STATUS_META[selectedTableSummary.effectiveStatus].dotClass
                          }`}
                        />
                        {TABLE_STATUS_META[selectedTableSummary.effectiveStatus].label}
                      </span>
                      {combinedOutstanding <= 0.01 && selectedTableSummary.totalBill > 0 ? (
                        <span className="inline-flex items-center gap-0.5 rounded-full bg-emerald-500 px-2 py-0.5 text-[10px] font-extrabold text-white">
                          <CheckCircle2 className="h-3 w-3" /> Paid
                        </span>
                      ) : selectedTableSummary.paidAmount > 0 ? (
                        <span className="rounded-full bg-amber-400/20 border border-amber-300/40 px-2 py-0.5 text-[10px] font-extrabold text-[#FFC107]">
                          Partial
                        </span>
                      ) : (
                        <span className="rounded-full bg-red-500/20 border border-red-400/40 px-2 py-0.5 text-[10px] font-extrabold text-red-200">
                          Unpaid
                        </span>
                      )}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-[11px] text-slate-300">
                      <span className="inline-flex items-center gap-1">
                        <Users className="h-3 w-3 text-[#FFC107]" />
                        {selectedTableSummary.table.capacity} seats
                      </span>
                      {selectedTableSummary.openedAtMs && (
                        <span className="inline-flex items-center gap-1">
                          <Clock className="h-3 w-3 text-[#FFC107]" />
                          {formatOccupancyDuration(selectedTableSummary.occupancyMinutes)}
                        </span>
                      )}
                      <span className="font-mono text-[#FFC107] truncate">
                        {selectedTableSummary.activeOrders.map((o) => `#${o.orderNumber}`).join(', ')}
                      </span>
                      {selectedTableSummary.sources.map((src) => (
                        <span
                          key={src}
                          className="rounded bg-white/10 px-1.5 py-0.2 text-[10px] font-bold text-slate-200"
                        >
                          {formatSourceLabel(src)}
                        </span>
                      ))}
                    </div>
                  </>
                ) : (
                  <>
                    <h2 className="font-display text-sm sm:text-base font-bold leading-tight truncate">
                      Current Order ({totalTicketItems})
                    </h2>
                    <p className="font-mono text-[11px] text-[#FFC107] truncate">
                      {displayOrderNumber}
                      {selectedTableSummary
                        ? ` · Table ${selectedTableSummary.table.tableNumber} (${TABLE_STATUS_META[selectedTableSummary.effectiveStatus].label})`
                        : ''}
                    </p>
                  </>
                )}
              </div>
            </div>

            <div className="flex items-center gap-1.5 shrink-0">
              {isOccupiedTableMode && selectedTableSummary && (
                <button
                  type="button"
                  onClick={() => setExpandedTableModal(true)}
                  className="h-8 px-2.5 rounded-lg bg-white/10 hover:bg-white/20 text-[#FFC107] text-[11px] font-extrabold inline-flex items-center gap-1 transition"
                  title="Expand Full Order View"
                >
                  <Maximize2 className="h-3.5 w-3.5" />
                  <span className="hidden sm:inline">Expand</span>
                </button>
              )}
              <button
                type="button"
                onClick={() => setMobileTicketOpen(false)}
                className="lg:hidden h-9 w-9 rounded-xl bg-white/10 flex items-center justify-center text-white hover:bg-white/20"
                aria-label="Close order panel"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
          </div>

          {/* Dine-In / Pickup / Delivery Selector */}
          <div className="grid grid-cols-3 gap-1 rounded-xl bg-[#162544] p-1">
            {([
              ['dine_in', 'Dine-In', Utensils],
              ['pickup', 'Pickup', ShoppingCart],
              ['delivery', 'Delivery', Truck],
            ] as const).map(([type, label, Icon]) => (
              <button
                key={type}
                type="button"
                onClick={() => handleOrderTypeChange(type)}
                className={`min-h-[38px] flex items-center justify-center gap-1.5 rounded-lg text-xs font-extrabold transition ${
                  orderType === type
                    ? 'bg-[#FFC107] text-[#0D1729] shadow-xs'
                    : 'text-slate-300 hover:text-white'
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{label}</span>
              </button>
            ))}
          </div>
        </div>

        {/* Resumed Held Order Banner (direct Complete / Re-Hold / Remove from Hold) */}
        {resumedOrderId && resumedOrderNumber && !isOccupiedTableMode && (
          <div className="shrink-0 bg-amber-50 border-b border-amber-300 px-3.5 py-2 flex flex-wrap items-center justify-between gap-2 text-xs">
            <div className="min-w-0">
              <span className="font-mono font-black text-[#0D1729]">
                Resumed Draft #{resumedOrderNumber}
              </span>
              <span className="block text-[11px] text-amber-900">
                Complete checkout, re-hold changes, or remove draft permanently.
              </span>
            </div>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={submitting || cart.length === 0}
                onClick={openPaymentFlow}
                className="rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white px-2.5 py-1.5 text-[11px] font-extrabold disabled:opacity-40"
              >
                Complete &amp; Pay
              </button>
              <button
                type="button"
                disabled={submitting}
                onClick={() => setConfirmDiscardResumed(true)}
                className="rounded-lg border border-red-200 bg-white hover:bg-red-50 text-red-700 px-2.5 py-1.5 text-[11px] font-extrabold disabled:opacity-40"
              >
                Remove from Hold
              </button>
            </div>
          </div>
        )}

        {/* Compact Table Switcher + Collapsible Customer / Delivery Details */}
        <div className="border-b border-slate-200 bg-[#FFF8ED] shrink-0">
          {orderType === 'dine_in' && (
            <div className="px-3.5 pt-2 pb-1.5 flex items-center gap-2">
              <select
                value={selectedTableId}
                onChange={(e) => switchTableSafely(e.target.value, true)}
                aria-label="Select dining table"
                className="flex-1 min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-bold text-[#0D1729]"
              >
                <option value="">Select Table (Walk-in / Optional)</option>
                {sortedTableSummaries.map((s) => {
                  const stLabel = TABLE_STATUS_META[s.effectiveStatus].label;
                  const draftCount = (draftCartsByKey[`table:${s.table.id}`] ?? []).length;
                  return (
                    <option
                      key={s.table.id}
                      value={s.table.id}
                      disabled={s.effectiveStatus === 'disabled'}
                    >
                      Table {s.table.tableNumber} ({s.table.capacity} seats · {stLabel}
                      {s.activeOrders.length > 0
                        ? ` · ${s.activeOrders.length} order · ${formatAUD(s.totalBill)}`
                        : ''}
                      {draftCount > 0 ? ` · ${draftCount} draft` : ''})
                    </option>
                  );
                })}
              </select>
              {selectedTableSummary?.effectiveStatus === 'requires_cleaning' && (
                <button
                  type="button"
                  onClick={() => handleMarkTableCleaned(selectedTableSummary.table)}
                  className="min-h-[38px] rounded-lg bg-purple-600 hover:bg-purple-700 text-white px-2.5 text-[11px] font-extrabold inline-flex items-center gap-1 shrink-0"
                  title="Mark Table as Cleaned"
                >
                  <Sparkles className="h-3.5 w-3.5" /> Clean
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowCustomerDetails((v) => !v)}
                className="min-h-[38px] rounded-lg border border-slate-300 bg-white hover:bg-slate-50 px-2.5 text-[11px] font-bold text-[#0D1729] inline-flex items-center gap-1 shrink-0"
                title="Toggle customer details"
              >
                <User className="h-3.5 w-3.5" />
                {showCustomerDetails ? <ChevronUp className="h-3.5 w-3.5" /> : <ChevronDown className="h-3.5 w-3.5" />}
              </button>
            </div>
          )}

          {orderType !== 'dine_in' && (
            <button
              type="button"
              onClick={() => setShowCustomerDetails((v) => !v)}
              className="w-full min-h-[36px] px-3.5 py-1.5 flex items-center justify-between text-xs font-bold text-[#0D1729] hover:bg-[#FFC107]/15 transition-colors"
            >
              <span className="flex items-center gap-2 truncate">
                <User className="h-3.5 w-3.5 text-[#0D1729] shrink-0" />
                <span className="truncate">
                  {customerName
                    ? `${customerName}${customerPhone ? ` · ${customerPhone}` : ''}`
                    : orderType === 'delivery'
                    ? 'Customer & Delivery Address'
                    : 'Customer Details (Optional)'}
                </span>
              </span>
              {showCustomerDetails ? (
                <ChevronUp className="h-4 w-4 shrink-0 text-slate-500" />
              ) : (
                <ChevronDown className="h-4 w-4 shrink-0 text-slate-500" />
              )}
            </button>
          )}

          {tableLoading && (
            <div className="mx-3.5 mb-2 flex items-center gap-2 rounded-lg bg-blue-50 border border-blue-200 px-2.5 py-1 text-[11px] font-semibold text-blue-800">
              <Loader2 className="h-3 w-3 animate-spin shrink-0" />
              Syncing active orders for Table {selectedTableSummary?.table.tableNumber}...
            </div>
          )}
          {tableSyncError && (
            <div className="mx-3.5 mb-2 flex items-center gap-2 rounded-lg bg-red-50 border border-red-200 px-2.5 py-1 text-[11px] font-semibold text-red-700">
              <AlertTriangle className="h-3 w-3 shrink-0" />
              {tableSyncError}
            </div>
          )}

          {showCustomerDetails && (
            <div className="px-3.5 pb-2.5 pt-1 space-y-2 text-xs">
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={customerName}
                  onChange={(e) => setCustomerName(e.target.value)}
                  placeholder="Customer name"
                  className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-[#0D1729]"
                />
                <input
                  type="tel"
                  value={customerPhone}
                  onChange={(e) => setCustomerPhone(e.target.value)}
                  placeholder="Phone number"
                  className="min-h-[38px] rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs outline-none focus:border-[#0D1729]"
                />
              </div>

              {orderType === 'delivery' && (
                <div className="space-y-1.5 rounded-xl border border-slate-200 bg-white p-2.5">
                  <input
                    type="text"
                    value={deliveryAddress}
                    onChange={(e) => setDeliveryAddress(e.target.value)}
                    placeholder="Delivery street address, suburb, QLD"
                    className="w-full min-h-[36px] rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs outline-none focus:border-[#0D1729]"
                  />
                  <div className="flex items-center gap-2">
                    <input
                      type="number"
                      step="0.1"
                      min="0"
                      value={manualDistanceKm}
                      onChange={(e) => setManualDistanceKm(e.target.value)}
                      placeholder="Driving km (optional)"
                      className="flex-1 min-h-[36px] rounded-lg border border-slate-300 px-2.5 py-1.5 text-xs tabular-nums"
                    />
                    <button
                      type="button"
                      onClick={calculatePosDelivery}
                      className="min-h-[36px] rounded-lg bg-[#0D1729] px-3 py-1.5 text-xs font-bold text-[#FFC107] hover:bg-[#162544] whitespace-nowrap"
                    >
                      Calc Fee
                    </button>
                  </div>
                  {deliveryBreakdown && (
                    <p className="text-[11px] font-medium text-emerald-700">{deliveryBreakdown}</p>
                  )}
                  {deliveryError && (
                    <p className="text-[11px] font-medium text-red-600">{deliveryError}</p>
                  )}
                </div>
              )}
            </div>
          )}
        </div>

        {/* PRIMARY SCROLLABLE AREA: Prominent Existing Ordered Items + New Items */}
        <div className="flex-1 min-h-[220px] overflow-y-auto ios-scroll px-3.5 py-3 space-y-3 bg-white">
          {/* SECTION 1: EXISTING ORDERED ITEMS (When Occupied Table is Selected) */}
          {isOccupiedTableMode && selectedTableSummary && (
            <div className="space-y-2.5">
              <div className="flex items-center justify-between">
                <span className="inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-[#0D1729]">
                  <Layers className="h-3.5 w-3.5 text-amber-600" />
                  Existing Ordered Items ({existingTableItemsCount})
                </span>
                <button
                  type="button"
                  onClick={() => setExpandedTableModal(true)}
                  className="text-[11px] font-bold text-[#0D1729] hover:text-amber-700 underline underline-offset-2"
                >
                  Full View
                </button>
              </div>

              <div className="space-y-2.5">
                {selectedTableSummary.activeOrders.map((existingOrder) => {
                  const orderDue = getOrderOutstanding(existingOrder);
                  const orderKBadge = getKitchenStatusBadge(existingOrder.status);
                  return (
                    <div
                      key={existingOrder.id}
                      className="rounded-xl border border-slate-200 bg-slate-50/70 overflow-hidden shadow-2xs"
                    >
                      <div className="px-3 py-1.5 bg-slate-100/90 border-b border-slate-200 flex flex-wrap items-center justify-between gap-1.5">
                        <div className="flex items-center gap-1.5 flex-wrap">
                          <span className="font-mono text-xs font-black text-[#0D1729]">
                            #{existingOrder.orderNumber}
                          </span>
                          <span className="rounded bg-white border border-slate-200 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                            {formatSourceLabel(existingOrder.source)}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                          <span
                            className={`rounded-full border px-2 py-0.5 text-[10px] font-extrabold uppercase ${orderKBadge.badgeClass}`}
                          >
                            {orderKBadge.label}
                          </span>
                          <span
                            className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold ${
                              orderDue <= 0.01
                                ? 'bg-emerald-100 text-emerald-800'
                                : 'bg-amber-100 text-amber-900'
                            }`}
                          >
                            {orderDue <= 0.01 ? 'PAID' : `DUE ${formatAUD(orderDue)}`}
                          </span>
                        </div>
                      </div>

                      <div className="divide-y divide-slate-200/70 bg-white">
                        {existingOrder.items.map((item) => {
                          const thumb = productImageMap.get(item.productId);
                          const itemBadge = item.completed
                            ? getKitchenStatusBadge('ready')
                            : orderKBadge;
                          return (
                            <div
                              key={item.lineId}
                              className="px-3 py-2.5 min-h-[72px] flex items-center gap-2.5"
                            >
                              {thumb ? (
                                <img
                                  src={thumb}
                                  alt={item.productName}
                                  className="h-11 w-11 rounded-lg object-cover border border-slate-200 shrink-0"
                                />
                              ) : (
                                <div className="h-11 w-11 rounded-lg bg-[#FFF8ED] border border-amber-200 flex items-center justify-center font-mono text-xs font-black text-[#0D1729] shrink-0">
                                  {item.quantity}×
                                </div>
                              )}
                              <div className="min-w-0 flex-1">
                                <div className="flex items-start justify-between gap-2">
                                  <p className="font-display text-[13px] font-extrabold text-[#0D1729] leading-snug">
                                    <span className="font-mono text-amber-700 mr-1">
                                      {item.quantity}×
                                    </span>
                                    {item.productName}
                                  </p>
                                  <span className="font-mono text-sm font-black text-[#0D1729] shrink-0 tabular-nums">
                                    {formatAUD(item.lineTotal)}
                                  </span>
                                </div>
                                <div className="mt-1 flex flex-wrap items-center gap-1.5 text-[11px] text-slate-500">
                                  <span className="font-mono">{formatAUD(item.unitPrice)} ea</span>
                                  {item.spiceLevel && item.spiceLevel !== 'none' && (
                                    <span className="rounded bg-amber-50 border border-amber-200 px-1.5 py-0.2 text-[10px] font-bold uppercase text-amber-900">
                                      {item.spiceLevel}
                                    </span>
                                  )}
                                  <span
                                    className={`rounded-full border px-1.5 py-0.2 text-[10px] font-bold ${itemBadge.badgeClass}`}
                                  >
                                    {itemBadge.label}
                                  </span>
                                </div>
                                {item.addons?.length > 0 && (
                                  <p className="text-[11px] text-slate-600 mt-0.5">
                                    + {item.addons.map((a) => a.name).join(', ')}
                                  </p>
                                )}
                                {item.instructions && (
                                  <p className="text-[11px] italic text-amber-800 mt-0.5">
                                    Note: {item.instructions}
                                  </p>
                                )}
                              </div>
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  );
                })}
              </div>
            </div>
          )}

          {/* SECTION 2: NEW ITEMS (Unsent Additional Items OR Fresh Order Cart) */}
          <div className="space-y-2">
            {isOccupiedTableMode && (
              <div className="flex items-center justify-between pt-2 border-t border-dashed border-amber-300">
                <span className="inline-flex items-center gap-1.5 text-xs font-black uppercase tracking-wider text-amber-800">
                  <Plus className="h-3.5 w-3.5" />
                  New Items — Not Yet Sent ({totalTicketItems})
                </span>
                {cart.length > 0 && (
                  <button
                    type="button"
                    onClick={() => void resetCart({ discardResumedFromFirestore: false })}
                    className="text-[11px] font-bold text-red-600 hover:underline"
                  >
                    Clear New
                  </button>
                )}
              </div>
            )}

            {cart.length === 0 ? (
              isOccupiedTableMode ? (
                <div className="rounded-xl border border-dashed border-amber-300 bg-amber-50/40 px-3 py-2.5 text-center text-xs text-slate-600">
                  Tap any menu card on the left to add more dishes to{' '}
                  <strong>Table {selectedTableSummary?.table.tableNumber}</strong>.
                </div>
              ) : (
                <div className="h-full min-h-[180px] flex flex-col items-center justify-center text-center text-slate-400 py-8 px-4">
                  <div className="h-12 w-12 rounded-2xl bg-[#FFF8ED] flex items-center justify-center mb-2.5">
                    <ShoppingCart className="h-6 w-6 text-[#0D1729]/40" />
                  </div>
                  <p className="font-display text-sm font-bold text-[#0D1729]">No items added yet</p>
                  <p className="text-xs text-slate-500 mt-1">
                    Tap any menu card on the left for instant ordering.
                  </p>
                </div>
              )
            ) : (
              <div
                className={`divide-y divide-slate-100 ${
                  isOccupiedTableMode
                    ? 'rounded-xl border-2 border-[#FFC107] bg-amber-50/30 px-3'
                    : ''
                }`}
              >
                {cart.map((item) => (
                  <div key={item.lineId} className="py-2.5 space-y-2">
                    <div className="flex items-start justify-between gap-2">
                      <div className="min-w-0 flex-1">
                        <p className="font-display text-sm font-bold text-[#0D1729] leading-snug">
                          {item.productName}
                        </p>
                        <p className="text-[11px] text-slate-500 mt-0.5">
                          {formatAUD(item.unitPrice)} each
                          {item.spiceLevel && item.spiceLevel !== 'none'
                            ? ` · ${item.spiceLevel} spice`
                            : ''}
                        </p>
                        {item.addons.length > 0 && (
                          <p className="text-[11px] text-slate-600">
                            + {item.addons.map((a) => a.name).join(', ')}
                          </p>
                        )}
                        {item.instructions && (
                          <p className="text-[11px] italic text-amber-800">
                            Note: {item.instructions}
                          </p>
                        )}
                      </div>
                      <span className="font-mono text-sm font-extrabold text-[#0D1729] tabular-nums shrink-0">
                        {formatAUD(item.lineTotal)}
                      </span>
                    </div>

                    {/* Line Item Touchscreen Controls: Qty, Customise, Remove */}
                    <div className="flex items-center justify-between gap-2">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => updateCartQty(item.lineId, -1)}
                          aria-label={`Decrease ${item.productName}`}
                          className="h-9 w-9 flex items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-[#0D1729] hover:bg-slate-200"
                        >
                          <Minus className="h-3.5 w-3.5" />
                        </button>
                        <span className="w-7 text-center font-mono text-sm font-extrabold text-[#0D1729] tabular-nums">
                          {item.quantity}
                        </span>
                        <button
                          type="button"
                          onClick={() => updateCartQty(item.lineId, 1)}
                          aria-label={`Increase ${item.productName}`}
                          className="h-9 w-9 flex items-center justify-center rounded-lg border border-slate-200 bg-slate-50 text-[#0D1729] hover:bg-slate-200"
                        >
                          <Plus className="h-3.5 w-3.5" />
                        </button>
                      </div>

                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => openEditCartItem(item)}
                          className="h-9 px-2.5 rounded-lg border border-slate-200 bg-[#FFF8ED] text-[11px] font-bold text-[#0D1729] hover:bg-[#FFC107]/30 inline-flex items-center gap-1"
                        >
                          <SlidersHorizontal className="h-3.5 w-3.5" />
                          Customise
                        </button>
                        <button
                          type="button"
                          onClick={() => setCart((p) => p.filter((x) => x.lineId !== item.lineId))}
                          aria-label={`Remove ${item.productName}`}
                          className="h-9 w-9 rounded-lg border border-slate-200 text-slate-400 hover:border-red-200 hover:bg-red-50 hover:text-red-600 flex items-center justify-center"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>

        {/* COMPACT STICKY FOOTER: Billing Summary + Streamlined Actions */}
        <div className="border-t border-slate-200 bg-[#FFF8ED] px-3.5 py-2.5 space-y-2 shrink-0">
          {/* Expandable Discount / Coupon / Kitchen Notes */}
          {showDiscountRow && (
            <div className="space-y-1.5 pb-1.5 border-b border-amber-200/80">
              <div className="grid grid-cols-2 gap-1.5">
                <div className="flex items-center gap-1">
                  <input
                    type="text"
                    value={couponInput}
                    onChange={(e) => setCouponInput(e.target.value)}
                    placeholder="Coupon code"
                    className="w-full min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs uppercase"
                  />
                  <button
                    type="button"
                    onClick={handleApplyCoupon}
                    className="h-[36px] w-[36px] shrink-0 rounded-lg border border-slate-300 bg-white flex items-center justify-center hover:bg-slate-100"
                    title="Apply Coupon"
                  >
                    <Tag className="h-3.5 w-3.5 text-[#0D1729]" />
                  </button>
                </div>
                <input
                  type="number"
                  min="0"
                  step="0.5"
                  value={manualDiscount || ''}
                  onChange={(e) => setManualDiscount(Math.max(0, parseFloat(e.target.value) || 0))}
                  placeholder="Discount ($)"
                  className="min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs tabular-nums"
                />
              </div>
              <input
                type="text"
                value={orderNotes}
                onChange={(e) => setOrderNotes(e.target.value)}
                placeholder="Kitchen / order notes..."
                className="w-full min-h-[36px] rounded-lg border border-slate-300 bg-white px-2.5 py-1 text-xs"
              />
            </div>
          )}

          {/* Compact Billing Summary (hides zero optional rows) */}
          {isOccupiedTableMode && selectedTableSummary ? (
            <div className="space-y-1 text-xs">
              <div className="flex items-center justify-between text-slate-600">
                <span>
                  Total Bill
                  {totals.subtotal > 0 ? ` (incl. +${formatAUD(totals.subtotal)} new)` : ''}
                </span>
                <span className="font-mono font-bold text-[#0D1729] tabular-nums">
                  {formatAUD(combinedBillTotal)}
                </span>
              </div>
              {roundMoney(selectedTableSummary.discountsTotal + totals.discountAmount) > 0 && (
                <div className="flex justify-between text-emerald-700 font-semibold">
                  <span>Discounts</span>
                  <span className="font-mono tabular-nums">
                    -{formatAUD(roundMoney(selectedTableSummary.discountsTotal + totals.discountAmount))}
                  </span>
                </div>
              )}
              {selectedTableSummary.paidAmount > 0 && (
                <div className="flex justify-between text-emerald-700 font-semibold">
                  <span>Paid</span>
                  <span className="font-mono tabular-nums">
                    -{formatAUD(selectedTableSummary.paidAmount)}
                  </span>
                </div>
              )}
              {selectedTableSummary.refundedAmount > 0 && (
                <div className="flex justify-between text-slate-600">
                  <span>Refunded</span>
                  <span className="font-mono tabular-nums">
                    {formatAUD(selectedTableSummary.refundedAmount)}
                  </span>
                </div>
              )}
              <div className="flex items-center justify-between pt-1 border-t border-slate-300">
                <span className="text-sm font-black text-[#0D1729]">Outstanding</span>
                {combinedOutstanding <= 0.01 && selectedTableSummary.totalBill > 0 ? (
                  <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 border border-emerald-300 px-2.5 py-0.5 text-xs font-extrabold text-emerald-800">
                    <CheckCircle2 className="h-3.5 w-3.5" /> Fully Paid
                  </span>
                ) : (
                  <span className="font-mono text-lg font-black text-red-700 tabular-nums">
                    {formatAUD(combinedOutstanding)}
                  </span>
                )}
              </div>
            </div>
          ) : (
            <div className="space-y-1 text-xs">
              <div className="flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setShowDiscountRow((v) => !v)}
                  className="text-[11px] font-bold text-[#0D1729] inline-flex items-center gap-1 hover:underline"
                >
                  <Tag className="h-3 w-3" />
                  {showDiscountRow ? 'Hide Discount & Notes' : 'Discount / Coupon / Notes'}
                  {(totals.discountAmount > 0 || orderNotes) && (
                    <span className="rounded bg-[#FFC107] px-1 py-0.2 text-[10px] font-extrabold">
                      Active
                    </span>
                  )}
                </button>
                <span className="text-slate-600 font-mono">
                  Sub {formatAUD(totals.subtotal)}
                </span>
              </div>
              {totals.discountAmount > 0 && (
                <div className="flex justify-between text-emerald-700 font-semibold">
                  <span>Discount{appliedCouponCode ? ` (${appliedCouponCode})` : ''}</span>
                  <span className="font-mono tabular-nums">-{formatAUD(totals.discountAmount)}</span>
                </div>
              )}
              {orderType === 'delivery' && totals.deliveryFee > 0 && (
                <div className="flex justify-between text-slate-600">
                  <span>Delivery Charge</span>
                  <span className="font-mono font-semibold tabular-nums">
                    {formatAUD(totals.deliveryFee)}
                  </span>
                </div>
              )}
              <div className="flex justify-between items-baseline text-base font-extrabold text-[#0D1729] pt-1 border-t border-slate-300">
                <span>
                  Total{' '}
                  {publicSettings.gstRegistered && (
                    <span className="text-[10px] font-normal text-slate-500">
                      (incl. GST {formatAUD(totals.gstAmount)})
                    </span>
                  )}
                </span>
                <span className="font-mono tabular-nums">{formatAUD(totals.total)}</span>
              </div>
            </div>
          )}

          {/* Action Buttons — Streamlined Occupied Table Toolbar vs Fresh Order Actions */}
          {isOccupiedTableMode && selectedTableSummary ? (
            <div className="space-y-2">
              {/* Streamlined 3-Button Secondary Row: Add Items, Print Bill, More Actions */}
              <div className="grid grid-cols-3 gap-1.5 relative">
                <button
                  type="button"
                  onClick={() => {
                    setMobileTicketOpen(false);
                    searchInputRef.current?.focus();
                  }}
                  className="min-h-[38px] rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-2 py-1.5 text-xs font-bold text-[#0D1729] inline-flex items-center justify-center gap-1"
                >
                  <Plus className="h-3.5 w-3.5" />
                  <span>Add Items</span>
                </button>
                <button
                  type="button"
                  onClick={() => handlePrintConsolidatedTableBill(selectedTableSummary)}
                  className="min-h-[38px] rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-2 py-1.5 text-xs font-bold text-[#0D1729] inline-flex items-center justify-center gap-1"
                >
                  <Printer className="h-3.5 w-3.5" />
                  <span>Print Bill</span>
                </button>
                <button
                  type="button"
                  onClick={() => setShowMoreTableActions((v) => !v)}
                  className={`min-h-[38px] rounded-xl border px-2 py-1.5 text-xs font-bold inline-flex items-center justify-center gap-1 transition ${
                    showMoreTableActions
                      ? 'border-[#0D1729] bg-[#0D1729] text-[#FFC107]'
                      : 'border-slate-300 bg-white hover:bg-slate-50 text-[#0D1729]'
                  }`}
                >
                  <MoreHorizontal className="h-3.5 w-3.5" />
                  <span>More</span>
                </button>

                {/* More Actions Popover */}
                {showMoreTableActions && (
                  <div className="absolute right-0 bottom-full mb-2 w-56 rounded-2xl border border-slate-200 bg-white shadow-xl py-1.5 z-30 text-xs">
                    {[
                      {
                        label: 'Expand Complete Order',
                        icon: Maximize2,
                        onClick: () => setExpandedTableModal(true),
                      },
                      {
                        label: 'Download Bill PDF',
                        icon: FileDown,
                        onClick: () => handleDownloadConsolidatedTableBillPdf(selectedTableSummary),
                      },
                      {
                        label: 'Split Bill',
                        icon: Split,
                        disabled: selectedTableSummary.outstandingBalance <= 0.01,
                        onClick: () => void handleProceedTablePayment(true),
                      },
                      {
                        label: 'Apply Discount / Notes',
                        icon: Tag,
                        onClick: () => setShowDiscountRow((v) => !v),
                      },
                      {
                        label: 'Order History',
                        icon: History,
                        onClick: () => setHistoryModalSummary(selectedTableSummary),
                      },
                      {
                        label: 'Transfer Table',
                        icon: ArrowRightLeft,
                        onClick: () => setTransferModalSummary(selectedTableSummary),
                      },
                      {
                        label: 'Merge Tables',
                        icon: GitMerge,
                        onClick: () => setMergeModalSummary(selectedTableSummary),
                      },
                      {
                        label: showCustomerDetails ? 'Hide Guest Details' : 'Guest Details',
                        icon: User,
                        onClick: () => setShowCustomerDetails((v) => !v),
                      },
                    ].map((item) => {
                      const Icon = item.icon;
                      return (
                        <button
                          key={item.label}
                          type="button"
                          disabled={item.disabled}
                          onClick={() => {
                            setShowMoreTableActions(false);
                            item.onClick();
                          }}
                          className="w-full px-3.5 py-2.5 text-left font-bold text-[#0D1729] hover:bg-[#FFF8ED] flex items-center gap-2.5 disabled:opacity-40"
                        >
                          <Icon className="h-3.5 w-3.5 text-slate-600 shrink-0" />
                          <span>{item.label}</span>
                        </button>
                      );
                    })}
                  </div>
                )}
              </div>

              {/* Single Smart Primary CTA + Close Table */}
              {cart.length > 0 ? (
                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={handleSendNewItemsToKitchen}
                    className="col-span-2 min-h-[46px] flex items-center justify-center gap-1.5 rounded-xl bg-[#0D1729] hover:bg-[#162544] text-[#FFC107] px-3 py-2 text-xs font-extrabold shadow-xs disabled:opacity-40"
                  >
                    <Send className="h-4 w-4" />
                    {submitting ? 'Sending...' : `Send ${totalTicketItems} New Item(s)`}
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void resetCart({ discardResumedFromFirestore: false })}
                    className="min-h-[46px] flex items-center justify-center gap-1 rounded-xl border border-red-200 bg-white text-red-700 hover:bg-red-50 px-2 text-xs font-bold"
                  >
                    <RotateCcw className="h-3.5 w-3.5" />
                    Clear
                  </button>
                </div>
              ) : combinedOutstanding > 0.01 ? (
                <div className="grid grid-cols-3 gap-1.5">
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => void handleProceedTablePayment(false)}
                    className="col-span-2 min-h-[46px] flex items-center justify-center gap-1.5 rounded-xl bg-[#FFC107] hover:bg-[#F59E0B] text-[#0D1729] px-3 py-2 text-xs sm:text-sm font-extrabold shadow-xs disabled:opacity-40"
                  >
                    <Receipt className="h-4 w-4" />
                    <span>Pay {formatAUD(selectedTableSummary.outstandingBalance)}</span>
                  </button>
                  <button
                    type="button"
                    disabled={submitting}
                    onClick={() => setCloseModalSummary(selectedTableSummary)}
                    className="min-h-[46px] flex items-center justify-center gap-1 rounded-xl bg-purple-600 hover:bg-purple-700 text-white px-2.5 py-2 text-xs font-extrabold shadow-xs disabled:opacity-40"
                  >
                    <Lock className="h-3.5 w-3.5" />
                    <span>Close</span>
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => setCloseModalSummary(selectedTableSummary)}
                  className="w-full min-h-[46px] flex items-center justify-center gap-1.5 rounded-xl bg-purple-600 hover:bg-purple-700 text-white px-4 py-2 text-sm font-extrabold shadow-xs disabled:opacity-40"
                >
                  <Lock className="h-4 w-4" />
                  <span>Close Table (Fully Paid)</span>
                </button>
              )}
            </div>
          ) : (
            /* Primary Touchscreen Order Actions for Fresh / Resumed Orders */
            <div className="space-y-1.5">
              <div className="grid grid-cols-2 gap-1.5">
                <button
                  type="button"
                  disabled={cart.length === 0 || submitting}
                  onClick={handleHoldOrder}
                  className="min-h-[40px] flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-[#0D1729] hover:bg-slate-100 disabled:opacity-40 transition"
                >
                  <PauseCircle className="h-4 w-4" />
                  {resumedOrderId ? 'Re-Hold Draft' : 'Hold Order'}
                </button>
                <button
                  type="button"
                  disabled={cart.length === 0 || submitting}
                  onClick={() => {
                    if (resumedOrderId) {
                      setConfirmDiscardResumed(true);
                    } else {
                      void resetCart({ discardResumedFromFirestore: false });
                    }
                  }}
                  className="min-h-[40px] flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-xs font-bold text-red-700 hover:bg-red-50 hover:border-red-200 disabled:opacity-40 transition"
                >
                  <RotateCcw className="h-4 w-4" />
                  {resumedOrderId ? 'Clear & Delete Draft' : 'Clear Order'}
                </button>
              </div>

              <button
                type="button"
                disabled={cart.length === 0 || submitting}
                onClick={openPaymentFlow}
                className="w-full min-h-[46px] flex items-center justify-center gap-2 rounded-xl bg-[#FFC107] hover:bg-[#F59E0B] active:bg-[#E0A800] px-4 py-2.5 text-sm font-extrabold text-[#0D1729] shadow-sm disabled:opacity-40 transition"
              >
                <Receipt className="h-4 w-4 stroke-[2.5]" />
                <span>Proceed to Payment ({formatAUD(totals.total)})</span>
              </button>
            </div>
          )}
        </div>
      </aside>
      </div>
      )}

      {/* ====================================================================
          ITEM CUSTOMISATION MODAL (Add New or Edit Existing Cart Item)
         ==================================================================== */}
      {customizingProduct && (
        <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/60 p-0 sm:p-4">
          <div className="w-full max-w-md rounded-t-2xl sm:rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden max-h-[90dvh] flex flex-col pb-safe">
            <div className="flex items-center justify-between bg-[#0D1729] px-5 py-4 text-white shrink-0">
              <div className="min-w-0 pr-2">
                <h3 className="font-display text-lg font-bold truncate">{customizingProduct.name}</h3>
                <p className="text-xs text-[#FFC107] font-mono">
                  Base {formatAUD(customizingProduct.channelPrices?.pos ?? customizingProduct.price)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => {
                  setCustomizingProduct(null);
                  setEditingLineId(null);
                }}
                className="h-10 w-10 rounded-xl flex items-center justify-center hover:bg-white/10 shrink-0"
                aria-label="Close customisation modal"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto ios-scroll">
              {customizingProduct.supportsSpiceSelection && (
                <div>
                  <label className="text-xs font-bold text-[#0D1729] block mb-2">Spice Level</label>
                  <div className="grid grid-cols-3 gap-2">
                    {(['mild', 'medium', 'hot'] as const).map((level) => (
                      <button
                        key={level}
                        type="button"
                        onClick={() => setCustomSpice(level)}
                        className={`min-h-[44px] rounded-xl py-2.5 text-xs font-bold capitalize border transition ${
                          customSpice === level
                            ? 'bg-[#0D1729] text-[#FFC107] border-[#0D1729]'
                            : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                        }`}
                      >
                        {level}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <label className="text-xs font-bold text-[#0D1729] block mb-2">Add-ons</label>
                <div className="grid grid-cols-2 gap-2">
                  {modifiers
                    .filter((m) => m.available)
                    .map((mod) => {
                      const active = customAddons.some((a) => a.id === mod.id);
                      return (
                        <button
                          key={mod.id}
                          type="button"
                          onClick={() =>
                            setCustomAddons((prev) =>
                              active
                                ? prev.filter((a) => a.id !== mod.id)
                                : [...prev, { id: mod.id, name: mod.name, price: mod.price }]
                            )
                          }
                          className={`min-h-[44px] flex items-center justify-between gap-2 rounded-xl border px-3 py-2 text-xs font-bold transition ${
                            active
                              ? 'border-[#0D1729] bg-[#FFC107]/25 text-[#0D1729]'
                              : 'border-slate-200 bg-white text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <span className="truncate">{mod.name}</span>
                          <span className="font-mono shrink-0">+{formatAUD(mod.price)}</span>
                        </button>
                      );
                    })}
                </div>
              </div>

              <div>
                <label className="text-xs font-bold text-[#0D1729] block mb-1.5">
                  Special Cooking Instructions
                </label>
                <input
                  type="text"
                  value={customInstructions}
                  onChange={(e) => setCustomInstructions(e.target.value)}
                  placeholder="e.g. No onion, extra butter, well done..."
                  className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-sm"
                />
              </div>

              <div className="flex items-center justify-between gap-3 pt-2 border-t border-slate-100">
                <div className="flex items-center gap-2">
                  <button
                    type="button"
                    onClick={() => setCustomQty((q) => Math.max(1, q - 1))}
                    className="h-11 w-11 rounded-xl border border-slate-300 flex items-center justify-center hover:bg-slate-100"
                    aria-label="Decrease quantity"
                  >
                    <Minus className="h-4 w-4" />
                  </button>
                  <span className="w-8 text-center font-mono text-base font-extrabold tabular-nums">
                    {customQty}
                  </span>
                  <button
                    type="button"
                    onClick={() => setCustomQty((q) => q + 1)}
                    className="h-11 w-11 rounded-xl border border-slate-300 flex items-center justify-center hover:bg-slate-100"
                    aria-label="Increase quantity"
                  >
                    <Plus className="h-4 w-4" />
                  </button>
                </div>

                <button
                  type="button"
                  onClick={confirmCustomItem}
                  className="flex-1 min-h-[46px] rounded-xl bg-[#FFC107] px-5 py-2.5 text-sm font-extrabold text-[#0D1729] hover:bg-[#F59E0B]"
                >
                  {editingLineId ? 'Update Item' : 'Add to Order'} ({formatAUD(customPreviewTotal)})
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ====================================================================
          PAYMENT, CASH CHANGE & SPLIT BILL MODAL
         ==================================================================== */}
      {showPaymentModal && (
        <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/65 p-0 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-xl rounded-t-2xl sm:rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden max-h-[92dvh] flex flex-col pb-safe">
            <div className="flex items-center justify-between bg-[#0D1729] px-4 sm:px-5 py-3.5 sm:py-4 text-white shrink-0">
              <div>
                <h3 className="font-display text-base sm:text-lg font-bold">Checkout &amp; Payment</h3>
                <p className="text-xs text-slate-300">
                  Total: <strong className="text-[#FFC107] font-mono">{formatAUD(totals.total)}</strong> · Due:{' '}
                  <strong className="font-mono">{formatAUD(remainingDue)}</strong>
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowPaymentModal(false)}
                className="h-10 w-10 rounded-xl flex items-center justify-center hover:bg-white/10"
                aria-label="Close payment modal"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-4 sm:p-5 space-y-4 overflow-y-auto ios-scroll">
              {/* Split Bill Helper */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#FFF8ED] border border-slate-200 px-3 py-2.5 text-xs">
                <span className="flex items-center gap-2 font-bold text-[#0D1729]">
                  <Split className="h-4 w-4 text-[#0D1729]" />
                  Split Bill Evenly
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                  {[1, 2, 3, 4].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => {
                        setSplitWays(n);
                        const perPerson = roundMoney(totals.total / n);
                        setActivePayAmount(Math.min(perPerson, remainingDue).toFixed(2));
                      }}
                      className={`min-h-[36px] rounded-lg px-3 py-1.5 font-bold ${
                        splitWays === n
                          ? 'bg-[#0D1729] text-[#FFC107]'
                          : 'bg-white border border-slate-300 text-slate-700'
                      }`}
                    >
                      {n === 1 ? 'Full' : `÷${n}`}
                    </button>
                  ))}
                  {splitWays > 1 && (
                    <span className="ml-1 font-mono font-bold text-[#0D1729]">
                      {formatAUD(roundMoney(totals.total / splitWays))} each
                    </span>
                  )}
                </div>
              </div>

              {/* Payment Method Buttons */}
              <div className="grid grid-cols-3 sm:grid-cols-5 gap-2">
                {([
                  ['cash', 'Cash', Banknote],
                  ['eftpos', 'EFTPOS', CreditCard],
                  ['card', 'Card', CreditCard],
                  ['online_stripe', 'Online', CreditCard],
                  ['voucher', 'Voucher', Tag],
                ] as const).map(([method, label, Icon]) => (
                  <button
                    key={method}
                    type="button"
                    onClick={() => setActivePayMethod(method)}
                    className={`min-h-[56px] flex flex-col items-center justify-center gap-1 rounded-xl border py-2.5 text-xs font-bold transition ${
                      activePayMethod === method
                        ? 'bg-[#0D1729] text-[#FFC107] border-[#0D1729]'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    {label}
                  </button>
                ))}
              </div>

              {/* Amount + Cash Received / Terminal Ref */}
              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-slate-600 block mb-1">
                    Tender Amount (AUD)
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    value={activePayAmount}
                    onChange={(e) => setActivePayAmount(e.target.value)}
                    className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 font-mono text-sm font-bold"
                  />
                </div>

                {activePayMethod === 'cash' ? (
                  <div>
                    <label className="text-xs font-semibold text-slate-600 block mb-1">
                      Cash Received (Change:{' '}
                      <strong className="text-emerald-700">{formatAUD(cashChangePreview)}</strong>)
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      min="0"
                      value={cashReceivedInput}
                      onChange={(e) => setCashReceivedInput(e.target.value)}
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 font-mono text-sm font-bold"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="text-xs font-semibold text-slate-600 block mb-1">
                      EFTPOS / Transaction Reference
                    </label>
                    <input
                      type="text"
                      value={paymentRefInput}
                      onChange={(e) => setPaymentRefInput(e.target.value)}
                      placeholder="Terminal ref or voucher code"
                      className="w-full min-h-[44px] rounded-xl border border-slate-300 px-3 py-2 text-sm"
                    />
                  </div>
                )}
              </div>

              {activePayMethod === 'cash' && (
                <div className="flex flex-wrap items-center gap-2">
                  <span className="text-xs text-slate-500">Quick cash:</span>
                  {[10, 20, 50, 100].map((bill) => (
                    <button
                      key={bill}
                      type="button"
                      onClick={() => setCashReceivedInput(bill.toFixed(2))}
                      className="min-h-[38px] rounded-lg border border-slate-300 bg-slate-50 px-3.5 py-1 font-mono text-xs font-bold hover:bg-slate-200"
                    >
                      ${bill}
                    </button>
                  ))}
                  <button
                    type="button"
                    onClick={() => setCashReceivedInput(remainingDue.toFixed(2))}
                    className="min-h-[38px] rounded-lg border border-slate-300 bg-slate-50 px-3.5 py-1 text-xs font-semibold hover:bg-slate-200"
                  >
                    Exact
                  </button>
                </div>
              )}

              {/* Add Partial Payment for Split Tender */}
              <div className="flex justify-end">
                <button
                  type="button"
                  onClick={addSplitTender}
                  disabled={remainingDue <= 0}
                  className="min-h-[40px] rounded-xl border border-[#0D1729] px-4 py-2 text-xs font-bold text-[#0D1729] hover:bg-[#0D1729]/5 disabled:opacity-40"
                >
                  + Add to Split Payments
                </button>
              </div>

              {splitPayments.length > 0 && (
                <div className="rounded-xl border border-slate-200 divide-y divide-slate-100 text-xs">
                  {splitPayments.map((sp) => (
                    <div key={sp.id} className="flex items-center justify-between px-3 py-2.5">
                      <span className="font-semibold uppercase">
                        {sp.method} {sp.reference ? `(${sp.reference})` : ''}
                      </span>
                      <div className="flex items-center gap-3">
                        <span className="font-mono font-bold">{formatAUD(sp.amount)}</span>
                        <button
                          type="button"
                          onClick={() => setSplitPayments((p) => p.filter((x) => x.id !== sp.id))}
                          className="text-red-500 hover:underline"
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2.5 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => finalizeOrder(true)}
                  className="min-h-[48px] rounded-xl border border-slate-300 bg-white py-3 text-sm font-bold text-slate-700 hover:bg-slate-50"
                >
                  Send Unpaid (Pay Later)
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => finalizeOrder(false)}
                  className="min-h-[48px] rounded-xl bg-emerald-600 py-3 text-sm font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
                >
                  {submitting ? 'Processing...' : 'Confirm Payment & Print'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ====================================================================
          HELD ORDERS MANAGER MODAL
         ==================================================================== */}
      {showHeldModal && (
        <HeldOrdersManager
          variant="modal"
          heldOrders={heldOrders}
          kitchenTickets={kitchenTickets}
          onClose={() => setShowHeldModal(false)}
          onResume={(ho) => requestResumeOrder(ho, false)}
          onCompleteDirect={(ho) => requestResumeOrder(ho, true)}
          onCancelOne={handleCancelHeldOrder}
          onDeleteOne={handleDeleteHeldOrder}
          onDeleteMany={handleDeleteManyHeldOrders}
        />
      )}

      {/* ====================================================================
          RESUME CART CONFLICT MODAL
         ==================================================================== */}
      {pendingResumeOrder && (
        <div className="fixed inset-0 z-[75] flex items-center justify-center bg-slate-950/75 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden">
            <div className="bg-[#0D1729] text-white px-5 py-4 flex items-center justify-between">
              <h4 className="font-display text-base font-extrabold">
                Active Cart Has {cart.length} Item(s)
              </h4>
              <button
                type="button"
                onClick={() => setPendingResumeOrder(null)}
                className="rounded-lg p-1 hover:bg-white/10"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="p-5 space-y-3 text-xs text-slate-700">
              <p>
                You are about to load held order{' '}
                <strong className="font-mono text-[#0D1729]">
                  #{pendingResumeOrder.order.orderNumber}
                </strong>
                . What would you like to do with the items currently in your cart?
              </p>
              <div className="flex flex-col gap-2 pt-2">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={async () => {
                    const target = pendingResumeOrder;
                    setPendingResumeOrder(null);
                    await handleHoldOrder();
                    await applyResumeOrderToCart(target.order, target.openPaymentImmediately);
                  }}
                  className="min-h-[42px] rounded-xl bg-[#FFC107] hover:bg-[#F59E0B] text-[#0D1729] px-4 py-2 font-extrabold"
                >
                  Save Current Cart to Hold &amp; Load #{pendingResumeOrder.order.orderNumber}
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={async () => {
                    const target = pendingResumeOrder;
                    setPendingResumeOrder(null);
                    await applyResumeOrderToCart(target.order, target.openPaymentImmediately);
                  }}
                  className="min-h-[42px] rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 px-4 py-2 font-extrabold"
                >
                  Replace Current Cart
                </button>
                <button
                  type="button"
                  onClick={() => setPendingResumeOrder(null)}
                  className="min-h-[40px] rounded-xl border border-slate-300 bg-white hover:bg-slate-50 text-slate-700 px-4 py-2 font-bold"
                >
                  Cancel
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ====================================================================
          REMOVE RESUMED HELD DRAFT CONFIRMATION MODAL
         ==================================================================== */}
      {confirmDiscardResumed && resumedOrderNumber && (
        <div className="fixed inset-0 z-[75] flex items-center justify-center bg-slate-950/75 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden">
            <div className="bg-red-600 text-white px-5 py-4 flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 shrink-0" />
              <h4 className="font-display text-base font-extrabold">
                Remove Held Order #{resumedOrderNumber}
              </h4>
            </div>
            <div className="p-5 space-y-3 text-sm text-slate-700">
              <p className="font-bold text-[#0D1729]">
                Are you sure you want to delete this held order?
              </p>
              <p className="text-xs text-slate-500">
                This permanently removes the unsubmitted draft from Firestore and clears the cart. Confirmed orders, kitchen tickets, and paid transactions are never affected.
              </p>
              <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
                <button
                  type="button"
                  onClick={() => setConfirmDiscardResumed(false)}
                  className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
                >
                  Cancel
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    setConfirmDiscardResumed(false);
                    await resetCart({ discardResumedFromFirestore: true });
                  }}
                  className="rounded-xl bg-red-600 hover:bg-red-700 text-white px-4 py-2 text-xs font-extrabold"
                >
                  Confirm Delete Draft
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* ====================================================================
          EXPANDED COMPLETE TABLE ORDER VIEW MODAL
         ==================================================================== */}
      {expandedTableModal && selectedTableSummary && (
        <ExpandedTableOrderModal
          summary={selectedTableSummary}
          products={products}
          payments={payments}
          draftNewItems={cart}
          draftNewTotal={totals.total}
          gstRegistered={publicSettings.gstRegistered}
          onClose={() => setExpandedTableModal(false)}
          onPrintBill={() => handlePrintConsolidatedTableBill(selectedTableSummary)}
          onDownloadPdf={() => handleDownloadConsolidatedTableBillPdf(selectedTableSummary)}
          onProceedPayment={() => void handleProceedTablePayment(false)}
          onCloseTable={() => setCloseModalSummary(selectedTableSummary)}
        />
      )}

      {/* ====================================================================
          RECEIPT & TABLE BILL MODALS (Centralized Print, PDF, Email, Reprint)
         ==================================================================== */}
      {receiptOrder && (
        <ReceiptModal
          order={receiptOrder}
          settings={mergedPrintSettings}
          environment={environment}
          staffName={userAccount?.displayName}
          initialMode={
            (privateSettings.printerConfig?.defaultPaperSize as '80mm' | '58mm' | 'a4' | 'kot') ||
            publicSettings.receiptConfig?.paperWidth ||
            '80mm'
          }
          onClose={() => setReceiptOrder(null)}
        />
      )}

      {receiptTableModal && (
        <ReceiptModal
          tableSummary={receiptTableModal.summary}
          draftNewItems={receiptTableModal.draftNewItems}
          draftNewSubtotal={receiptTableModal.draftNewSubtotal}
          settings={mergedPrintSettings}
          environment={environment}
          staffName={userAccount?.displayName}
          initialMode={
            privateSettings.printerConfig?.defaultPaperSize === '58mm'
              ? '58mm'
              : privateSettings.printerConfig?.defaultPaperSize === 'a4'
              ? 'a4'
              : '80mm'
          }
          onClose={() => setReceiptTableModal(null)}
        />
      )}

      {/* ====================================================================
          ASSIGN TABLE & TABLE SESSION ACTION MODALS
         ==================================================================== */}
      {assigningOrder && (
        <AssignTableModal
          order={assigningOrder}
          onClose={() => setAssigningOrder(null)}
          onAssigned={(tableId) => {
            switchTableSafely(tableId, true);
          }}
        />
      )}

      {tablePaymentModal && (
        <TablePaymentModal
          summary={tablePaymentModal.summary}
          initialSplitMode={Boolean(tablePaymentModal.split)}
          onClose={() => setTablePaymentModal(null)}
        />
      )}

      {transferModalSummary && (
        <TransferTableModal
          sourceSummary={transferModalSummary}
          onClose={() => setTransferModalSummary(null)}
          onTransferred={(newTableId) => switchTableSafely(newTableId, true)}
        />
      )}

      {mergeModalSummary && (
        <MergeTablesModal
          primarySummary={mergeModalSummary}
          onClose={() => setMergeModalSummary(null)}
        />
      )}

      {closeModalSummary && (
        <CloseTableModal
          summary={closeModalSummary}
          onClose={() => setCloseModalSummary(null)}
          onClosed={() => {
            void resetCart({ discardResumedFromFirestore: false });
          }}
        />
      )}

      {historyModalSummary && (
        <TableOrderHistoryModal
          summary={historyModalSummary}
          onClose={() => setHistoryModalSummary(null)}
          onManageInOrders={() => setActiveSection('orders')}
        />
      )}
    </div>
  );
};
