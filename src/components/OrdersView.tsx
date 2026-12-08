import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle,
  Clock,
  CreditCard,
  Download,
  FlaskConical,
  Plus,
  Printer,
  RotateCcw,
  Search,
  UtensilsCrossed,
  Volume2,
  X,
} from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import {
  formatAUD,
  formatBrisbaneDateTime,
  generateId,
  playOrderAlertChime,
  roundMoney,
} from '../lib/calculations';
import { formatUserFriendlyError } from '../lib/firebase';
import {
  createOrderAtomic,
  issueManagerRefund,
  recordOrderPayment,
  updateOrderStatusSynced,
} from '../lib/firestoreOps';
import {
  formatSourceLabel,
  getOrderOutstanding,
  isOrderUnassignedDineIn,
} from '../lib/tableSessionHelpers';
import {
  downloadPdfDocument,
  generateOrderReceiptPdf,
} from '../lib/printPdfService';
import { Order, OrderSource, OrderStatus, OrderType, PaymentMethod } from '../types';
import { AssignTableModal } from './AssignTableModal';
import { ReceiptModal } from './ReceiptModal';

const STATUS_TRANSITIONS: Record<OrderStatus, OrderStatus[]> = {
  new: ['accepted', 'preparing', 'rejected', 'cancelled'],
  accepted: ['preparing', 'ready', 'cancelled'],
  preparing: ['ready', 'cancelled'],
  ready: ['collected', 'served', 'out_for_delivery', 'completed'],
  collected: ['completed'],
  served: ['completed'],
  out_for_delivery: ['completed'],
  completed: [],
  rejected: [],
  cancelled: [],
  refunded: [],
};

export const OrdersView: React.FC = () => {
  const {
    orders,
    products,
    recipes,
    ingredients,
    publicSettings,
    privateSettings,
    userAccount,
    isManagerOrOwner,
    environment,
    orderFilterPreset,
    setOrderFilterPreset,
    addToast,
  } = useApp();

  const mergedPrintSettings = useMemo(
    () => ({
      ...publicSettings,
      printerConfig: privateSettings?.printerConfig ?? publicSettings.printerConfig,
    }),
    [publicSettings, privateSettings]
  );

  const handleDownloadOrderPdf = async (order: Order) => {
    try {
      const format = mergedPrintSettings.printerConfig?.defaultPaperSize ?? '80mm';
      const { doc, filename } = await generateOrderReceiptPdf({
        order,
        settings: mergedPrintSettings,
        format,
        staffName: userAccount?.displayName,
      });
      const res = downloadPdfDocument(doc, filename);
      addToast(res.ok ? 'success' : 'warning', res.message);
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Failed to generate receipt PDF.');
    }
  };

  const [statusFilter, setStatusFilter] = useState<string>('all');
  const [sourceFilter, setSourceFilter] = useState<string>('all');
  const [typeFilter, setTypeFilter] = useState<string>('all');
  const [onlyUnassignedDineIn, setOnlyUnassignedDineIn] = useState(false);
  const [search, setSearch] = useState('');
  const [selectedOrder, setSelectedOrder] = useState<Order | null>(null);
  const [receiptOrder, setReceiptOrder] = useState<Order | null>(null);
  const [assigningOrder, setAssigningOrder] = useState<Order | null>(null);

  // Payment modal inside Orders
  const [payingOrder, setPayingOrder] = useState<Order | null>(null);
  const [payMethod, setPayMethod] = useState<PaymentMethod>('eftpos');
  const [payAmount, setPayAmount] = useState('');
  const [payRef, setPayRef] = useState('');
  const [submittingPayment, setSubmittingPayment] = useState(false);
  const [payIdemKey, setPayIdemKey] = useState(() => generateId('ordpay'));

  // Manager Refund Modal
  const [refundingOrder, setRefundingOrder] = useState<Order | null>(null);
  const [refundAmt, setRefundAmt] = useState('');
  const [refundReason, setRefundReason] = useState('');
  const [restoreInv, setRestoreInv] = useState(false);

  // Manual Telephone / Marketplace Entry Modal
  const [showManualModal, setShowManualModal] = useState(false);
  const [manualSource, setManualSource] = useState<OrderSource>('phone');
  const [manualType, setManualType] = useState<OrderType>('pickup');
  const [manualExtId, setManualExtId] = useState('');
  const [manualCustName, setManualCustName] = useState('');
  const [manualCustPhone, setManualCustPhone] = useState('');
  const [manualAddress, setManualAddress] = useState('');
  const [manualCommission, setManualCommission] = useState('0');
  const [manualProductId, setManualProductId] = useState('');
  const [manualQty, setManualQty] = useState(1);

  useEffect(() => {
    if (orderFilterPreset) {
      if (orderFilterPreset.status) setStatusFilter(orderFilterPreset.status);
      if (orderFilterPreset.source) setSourceFilter(orderFilterPreset.source);
      if (orderFilterPreset.orderType) setTypeFilter(orderFilterPreset.orderType);
      setOrderFilterPreset(null);
    }
  }, [orderFilterPreset, setOrderFilterPreset]);

  // Keep selectedOrder live synced
  useEffect(() => {
    if (selectedOrder) {
      const updated = orders.find((o) => o.id === selectedOrder.id);
      if (updated) setSelectedOrder(updated);
    }
  }, [orders, selectedOrder]);

  const unassignedDineInCount = useMemo(
    () => orders.filter((o) => isOrderUnassignedDineIn(o)).length,
    [orders]
  );

  const filteredOrders = useMemo(() => {
    const q = search.trim().toLowerCase();
    return orders.filter((o) => {
      if (o.held) return false;
      if (onlyUnassignedDineIn && !isOrderUnassignedDineIn(o)) return false;
      if (statusFilter !== 'all') {
        if (statusFilter === 'cancelled' && !['cancelled', 'rejected'].includes(o.status)) return false;
        else if (statusFilter === 'completed' && !['completed', 'collected', 'served'].includes(o.status)) return false;
        else if (statusFilter !== 'cancelled' && statusFilter !== 'completed' && o.status !== statusFilter) return false;
      }
      if (sourceFilter !== 'all' && o.source !== sourceFilter) return false;
      if (typeFilter !== 'all' && o.orderType !== typeFilter) return false;
      if (q) {
        const hay = `${o.orderNumber} ${o.externalOrderId || ''} ${o.customerName || ''} ${o.customerPhone || ''} ${o.tableNumber || ''}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }, [orders, statusFilter, sourceFilter, typeFilter, onlyUnassignedDineIn, search]);

  const handleStatusChange = async (order: Order, nextStatus: OrderStatus) => {
    if (!userAccount) return;
    try {
      const res = await updateOrderStatusSynced({
        order,
        nextStatus,
        actor: userAccount,
        recipes,
        ingredients,
      });
      addToast(
        'success',
        `Order #${order.orderNumber} -> ${nextStatus.replace('_', ' ')}${
          res.deductedCount > 0 ? ` (${res.deductedCount} ingredients deducted)` : ''
        }`
      );
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Status update failed.');
    }
  };

  const handleRecordPayment = async () => {
    if (!payingOrder || !userAccount || submittingPayment) return;
    setSubmittingPayment(true);
    try {
      const res = await recordOrderPayment({
        order: payingOrder,
        method: payMethod,
        amount: parseFloat(payAmount) || 0,
        reference: payRef || undefined,
        actor: userAccount,
        idempotencyKey: payIdemKey,
      });
      setPayIdemKey(generateId('ordpay'));
      if (res.tableReleased && res.releasedTableNumber) {
        addToast(
          'success',
          `Payment successful. Table ${res.releasedTableNumber} is now available.`
        );
      } else {
        addToast(
          'success',
          `Recorded ${payMethod.toUpperCase()} payment on #${payingOrder.orderNumber}.`
        );
      }
      setPayingOrder(null);
      setPayRef('');
    } catch (err) {
      addToast(
        'error',
        formatUserFriendlyError(err, 'Unable to record payment. Please check your permissions or try again.')
      );
    } finally {
      setSubmittingPayment(false);
    }
  };

  const handleApproveRefund = async () => {
    if (!refundingOrder || !userAccount) return;
    if (!refundReason.trim()) {
      addToast('warning', 'Enter a refund reason for audit log.');
      return;
    }
    try {
      await issueManagerRefund({
        order: refundingOrder,
        amount: parseFloat(refundAmt) || 0,
        method: 'refund',
        reason: refundReason.trim(),
        actor: userAccount,
        restoreInventory: restoreInv,
        recipes,
        ingredients,
      });
      addToast('success', `Refund approved on #${refundingOrder.orderNumber}.`);
      setRefundingOrder(null);
      setRefundReason('');
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Refund failed.');
    }
  };

  const handleCreateManualOrder = async () => {
    if (!userAccount) return;
    const prod = products.find((p) => p.id === (manualProductId || products[0]?.id));
    if (!prod) return;
    try {
      const isMkt = manualSource === 'ubereats' || manualSource === 'doordash';
      const unitPrice =
        manualSource === 'ubereats'
          ? prod.channelPrices?.ubereats ?? prod.price
          : manualSource === 'doordash'
          ? prod.channelPrices?.doordash ?? prod.price
          : prod.price;

      const res = await createOrderAtomic({
        environment,
        source: manualSource,
        orderType: manualType,
        externalOrderId: manualExtId.trim() || undefined,
        marketplaceCommission: isMkt ? parseFloat(manualCommission) || 0 : undefined,
        isMarketplacePrepaid: isMkt,
        items: [
          {
            lineId: generateId('line'),
            productId: prod.id,
            productName: prod.name,
            categoryName: prod.categoryName,
            quantity: manualQty,
            unitPrice,
            addons: [],
            spiceLevel: prod.spiceLevel ?? 'none',
            gstClassification: prod.gstClassification,
            lineTotal: roundMoney(unitPrice * manualQty),
          },
        ],
        deliveryFee: 0,
        deliveryAddress: manualType === 'delivery' ? manualAddress || undefined : undefined,
        gstRegistered: publicSettings.gstRegistered,
        customerName: manualCustName || undefined,
        customerPhone: manualCustPhone || undefined,
        actor: userAccount,
      });
      addToast('success', `Created ${manualSource.toUpperCase()} order #${res.orderNumber}.`);
      setShowManualModal(false);
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Manual order failed.');
    }
  };

  // Strictly isolated to TEST ENVIRONMENT ONLY
  const handleSimulateMarketplaceOrder = async (provider: 'ubereats' | 'doordash') => {
    if (environment !== 'test' || !userAccount || products.length < 2) return;
    const p1 = products[14] || products[0]; // Gotaro
    const p2 = products[31] || products[1]; // Bun
    const subtotal = roundMoney(p1.price + p2.price * 2);
    const commission = roundMoney(subtotal * 0.28);
    try {
      const res = await createOrderAtomic({
        environment: 'test',
        source: provider,
        orderType: 'delivery',
        externalOrderId: `SIM-${provider.toUpperCase()}-${String(Date.now()).slice(-4)}`,
        marketplaceCommission: commission,
        isMarketplacePrepaid: true,
        items: [
          {
            lineId: generateId('line'),
            productId: p1.id,
            productName: p1.name,
            categoryName: p1.categoryName,
            quantity: 1,
            unitPrice: p1.price,
            addons: [],
            spiceLevel: p1.spiceLevel ?? 'medium',
            gstClassification: p1.gstClassification,
            lineTotal: p1.price,
          },
          {
            lineId: generateId('line'),
            productId: p2.id,
            productName: p2.name,
            categoryName: p2.categoryName,
            quantity: 2,
            unitPrice: p2.price,
            addons: [],
            spiceLevel: 'none',
            gstClassification: p2.gstClassification,
            lineTotal: roundMoney(p2.price * 2),
          },
        ],
        deliveryFee: 0, // Marketplace controls delivery pricing
        deliveryAddress: 'Test Simulation Delivery, Sunnybank QLD 4109',
        gstRegistered: publicSettings.gstRegistered,
        customerName: `Simulated ${provider === 'ubereats' ? 'Uber Eats' : 'DoorDash'} Customer`,
        notes: 'SIMULATED TEST ENVIRONMENT MARKETPLACE ORDER',
        actor: userAccount,
      });
      addToast('info', `Simulated ${provider} test order #${res.orderNumber} created (Commission ${formatAUD(commission)}).`);
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Simulation failed.');
    }
  };

  const statusTextColor = (st: OrderStatus) => {
    if (st === 'new') return 'text-amber-700 font-bold';
    if (st === 'preparing' || st === 'accepted') return 'text-blue-700 font-semibold';
    if (st === 'ready' || st === 'out_for_delivery' || st === 'completed' || st === 'collected' || st === 'served')
      return 'text-emerald-700 font-semibold';
    return 'text-red-600 font-semibold';
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#0B162C]">Central Order Management</h1>
          <p className="text-sm text-slate-500">
            Unified queue for Counter POS, Dine-In, Pickup, Website, Uber Eats, DoorDash &amp; Phone
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={playOrderAlertChime}
            className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
          >
            <Volume2 className="h-4 w-4" />
            Test Alert Sound
          </button>
          <button
            type="button"
            onClick={() => setShowManualModal(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B162C] px-4 py-2 text-xs font-bold text-[#F5B700] hover:bg-[#132347]"
          >
            <Plus className="h-4 w-4" />
            Manual Phone / Marketplace Order
          </button>
        </div>
      </div>

      {/* Clearly Labelled Test Environment Simulator Bar */}
      {environment === 'test' && (
        <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-950">
          <div className="flex items-center gap-2">
            <FlaskConical className="h-4 w-4 text-amber-700" />
            <span>
              <strong>Test Environment Simulator:</strong> Generate clearly labelled simulated marketplace orders to verify commission &amp; KDS flows without affecting Production.
            </span>
          </div>
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={() => handleSimulateMarketplaceOrder('ubereats')}
              className="rounded-lg bg-amber-900 px-3 py-1.5 font-semibold text-white hover:bg-amber-800"
            >
              Simulate Uber Eats Order
            </button>
            <button
              type="button"
              onClick={() => handleSimulateMarketplaceOrder('doordash')}
              className="rounded-lg bg-amber-900 px-3 py-1.5 font-semibold text-white hover:bg-amber-800"
            >
              Simulate DoorDash Order
            </button>
          </div>
        </div>
      )}

      {/* Filter Bar */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:flex lg:flex-wrap items-center gap-2.5 rounded-xl border border-slate-200 bg-white p-3 sm:p-3.5">
        <div className="relative sm:col-span-2 lg:flex-1 lg:min-w-[200px]">
          <Search className="h-4 w-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search order #, external ID, customer, phone..."
            className="w-full rounded-lg border border-slate-200 pl-9 pr-3 py-2 text-xs outline-none focus:border-[#0B162C]"
          />
        </div>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value)}
          className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium bg-white"
        >
          <option value="all">All Statuses</option>
          <option value="new">New</option>
          <option value="accepted">Accepted</option>
          <option value="preparing">Preparing</option>
          <option value="ready">Ready</option>
          <option value="out_for_delivery">Out for Delivery</option>
          <option value="completed">Completed / Collected</option>
          <option value="cancelled">Cancelled / Rejected</option>
          <option value="refunded">Refunded</option>
        </select>

        <select
          value={sourceFilter}
          onChange={(e) => setSourceFilter(e.target.value)}
          className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium bg-white"
        >
          <option value="all">All Sources</option>
          <option value="pos">Counter POS</option>
          <option value="website">Website</option>
          <option value="table_qr">Table QR</option>
          <option value="ubereats">Uber Eats</option>
          <option value="doordash">DoorDash</option>
          <option value="phone">Telephone</option>
        </select>

        <select
          value={typeFilter}
          onChange={(e) => setTypeFilter(e.target.value)}
          className="rounded-lg border border-slate-200 px-3 py-2 text-xs font-medium bg-white"
        >
          <option value="all">All Service Types</option>
          <option value="dine_in">Dine-In</option>
          <option value="pickup">Pickup</option>
          <option value="delivery">Delivery</option>
        </select>

        <button
          type="button"
          onClick={() => setOnlyUnassignedDineIn((v) => !v)}
          className={`inline-flex items-center justify-center gap-1.5 rounded-lg border px-3 py-2 text-xs font-bold transition ${
            onlyUnassignedDineIn
              ? 'border-amber-600 bg-amber-500 text-slate-950'
              : unassignedDineInCount > 0
              ? 'border-amber-300 bg-amber-50 text-amber-900 hover:bg-amber-100'
              : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50'
          }`}
        >
          <AlertTriangle className="h-3.5 w-3.5" />
          Unassigned Dine-in ({unassignedDineInCount})
        </button>
      </div>

      {/* Orders Table (md+) / Mobile Cards (< md) & Detail Split */}
      <div className="grid lg:grid-cols-12 gap-4">
        <div className={`${selectedOrder ? 'lg:col-span-7' : 'lg:col-span-12'} rounded-xl border border-slate-200 bg-white overflow-hidden`}>
          {/* Mobile Card List (< md) */}
          <div className="md:hidden divide-y divide-slate-100">
            {filteredOrders.length === 0 ? (
              <div className="px-4 py-12 text-center text-xs text-slate-500">
                No orders match these filters in the {environment} environment.
              </div>
            ) : (
              filteredOrders.map((order) => (
                <div
                  key={order.id}
                  onClick={() => setSelectedOrder(order)}
                  className={`p-3.5 space-y-2 active:bg-slate-50 transition cursor-pointer ${
                    selectedOrder?.id === order.id ? 'bg-[#F5B700]/10' : ''
                  }`}
                >
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <div className="flex items-center gap-2 flex-wrap">
                        <span className="font-mono text-sm font-extrabold text-[#0B162C]">
                          #{order.orderNumber}
                        </span>
                        <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold uppercase text-slate-700">
                          {formatSourceLabel(order.source)} · {order.orderType.replace('_', ' ')}
                        </span>
                        {isOrderUnassignedDineIn(order) && (
                          <span className="rounded bg-amber-500 px-1.5 py-0.5 text-[10px] font-extrabold uppercase text-slate-950">
                            Table Unassigned
                          </span>
                        )}
                      </div>
                      <p className="text-[11px] text-slate-500 mt-0.5">
                        {formatBrisbaneDateTime(order.createdAt)}
                        {order.tableNumber ? ` · Table ${order.tableNumber}` : ''}
                      </p>
                    </div>
                    <span className="font-mono text-sm font-extrabold tabular-nums text-[#0B162C] shrink-0">
                      {formatAUD(order.total)}
                    </span>
                  </div>

                  <div className="flex items-center justify-between gap-2 text-xs">
                    <span className="text-slate-700 font-medium truncate">
                      {order.customerName || 'Walk-in'} · {order.items.length} item(s)
                    </span>
                    <div className="flex items-center gap-2 shrink-0">
                      {isOrderUnassignedDineIn(order) && (
                        <button
                          type="button"
                          onClick={(e) => {
                            e.stopPropagation();
                            setAssigningOrder(order);
                          }}
                          className="rounded-lg bg-[#0B162C] px-2.5 py-1 text-[11px] font-extrabold text-[#F5B700]"
                        >
                          Assign Table
                        </button>
                      )}
                      <span className={`uppercase text-[11px] ${statusTextColor(order.status)}`}>
                        {order.status.replace('_', ' ')}
                      </span>
                      <span className="text-slate-300">·</span>
                      <span
                        className={`uppercase text-[11px] font-semibold ${
                          order.paymentStatus === 'paid'
                            ? 'text-emerald-700'
                            : order.paymentStatus === 'refunded'
                            ? 'text-red-600'
                            : 'text-amber-700'
                        }`}
                      >
                        {order.paymentStatus.replace('_', ' ')}
                      </span>
                      <button
                        type="button"
                        onClick={(e) => {
                          e.stopPropagation();
                          setReceiptOrder(order);
                        }}
                        className="rounded-lg border border-slate-200 p-1.5 text-slate-600 active:bg-slate-100"
                        aria-label="Print Receipt"
                      >
                        <Printer className="h-3.5 w-3.5" />
                      </button>
                    </div>
                  </div>
                </div>
              ))
            )}
          </div>

          {/* Desktop / Tablet Table (md+) */}
          <div className="hidden md:block overflow-x-auto">
            <table className="w-full text-left border-collapse text-xs">
              <thead>
                <tr className="border-b border-slate-200 bg-[#F8F6F0] text-slate-600">
                  <th className="px-4 py-3 font-semibold">Order #</th>
                  <th className="px-4 py-3 font-semibold">Channel / Type</th>
                  <th className="px-4 py-3 font-semibold">Customer</th>
                  <th className="px-4 py-3 font-semibold">Order Status</th>
                  <th className="px-4 py-3 font-semibold">Payment</th>
                  <th className="px-4 py-3 font-semibold text-right">Total</th>
                  <th className="px-4 py-3 font-semibold text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100">
                {filteredOrders.length === 0 ? (
                  <tr>
                    <td colSpan={7} className="px-4 py-12 text-center text-slate-500">
                      No orders match these filters in the {environment} environment.
                    </td>
                  </tr>
                ) : (
                  filteredOrders.map((order) => (
                    <tr
                      key={order.id}
                      onClick={() => setSelectedOrder(order)}
                      className={`cursor-pointer transition hover:bg-slate-50 ${
                        selectedOrder?.id === order.id ? 'bg-[#F5B700]/10' : ''
                      }`}
                    >
                      <td className="px-4 py-3">
                        <p className="font-mono font-bold text-[#0B162C]">{order.orderNumber}</p>
                        <p className="text-[11px] text-slate-400">
                          {formatBrisbaneDateTime(order.createdAt)}
                        </p>
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-semibold uppercase text-slate-800">{formatSourceLabel(order.source)}</p>
                        <div className="flex items-center gap-1.5 flex-wrap mt-0.5">
                          <span className="text-[11px] text-slate-500 capitalize">
                            {order.orderType.replace('_', ' ')}
                            {order.tableNumber ? ` · Table ${order.tableNumber}` : ''}
                          </span>
                          {isOrderUnassignedDineIn(order) && (
                            <span className="rounded bg-amber-500 px-1.5 py-0.5 text-[10px] font-extrabold uppercase text-slate-950">
                              Unassigned
                            </span>
                          )}
                        </div>
                      </td>
                      <td className="px-4 py-3">
                        <p className="font-medium text-slate-800">{order.customerName || 'Walk-in'}</p>
                        <p className="text-[11px] text-slate-500">{order.customerPhone || order.externalOrderId || '—'}</p>
                      </td>
                      <td className="px-4 py-3">
                        <span className={`uppercase text-[11px] ${statusTextColor(order.status)}`}>
                          {order.status.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="px-4 py-3">
                        <span
                          className={`uppercase text-[11px] font-semibold ${
                            order.paymentStatus === 'paid'
                              ? 'text-emerald-700'
                              : order.paymentStatus === 'refunded'
                              ? 'text-red-600'
                              : 'text-amber-700'
                          }`}
                        >
                          {order.paymentStatus.replace('_', ' ')}
                        </span>
                      </td>
                      <td className="px-4 py-3 text-right font-mono font-bold tabular-nums text-[#0B162C]">
                        {formatAUD(order.total)}
                      </td>
                      <td className="px-4 py-3 text-right" onClick={(e) => e.stopPropagation()}>
                        <div className="inline-flex items-center gap-1.5">
                          {order.orderType === 'dine_in' &&
                            !['cancelled', 'rejected', 'refunded'].includes(order.status) &&
                            (order.status !== 'completed' || getOrderOutstanding(order) > 0) && (
                              <button
                                type="button"
                                onClick={() => setAssigningOrder(order)}
                                className={`rounded-md px-2 py-1 text-[11px] font-extrabold ${
                                  isOrderUnassignedDineIn(order)
                                    ? 'bg-amber-500 text-slate-950 hover:bg-amber-400'
                                    : 'border border-slate-200 bg-white text-slate-700 hover:bg-slate-100'
                                }`}
                                title="Assign or Change Table"
                              >
                                {isOrderUnassignedDineIn(order) ? 'Assign Table' : `T${order.tableNumber}`}
                              </button>
                            )}
                          <button
                            type="button"
                            onClick={() => setReceiptOrder(order)}
                            className="rounded-md border border-slate-200 p-1.5 text-slate-600 hover:bg-slate-100"
                            title="Print Receipt / Invoice"
                          >
                            <Printer className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>
          </div>
        </div>

        {/* Selected Order Detail: Slide-up Sheet on Mobile (< lg), Split Panel on Desktop (lg+) */}
        {selectedOrder && (
          <div
            className="fixed inset-0 z-50 bg-black/55 flex items-end sm:items-center justify-center p-0 sm:p-4 lg:static lg:z-auto lg:bg-transparent lg:block lg:p-0 lg:col-span-5"
            onClick={() => setSelectedOrder(null)}
          >
            <div
              onClick={(e) => e.stopPropagation()}
              className="w-full max-w-lg lg:max-w-none rounded-t-2xl sm:rounded-xl border border-slate-200 bg-white p-4 sm:p-5 space-y-4 self-start max-h-[88dvh] lg:max-h-none overflow-y-auto ios-scroll pb-safe shadow-2xl lg:shadow-none"
            >
              <div className="flex items-start justify-between border-b border-slate-200 pb-3">
                <div>
                  <h2 className="font-mono text-lg font-bold text-[#0B162C]">
                    #{selectedOrder.orderNumber}
                  </h2>
                  <p className="text-xs text-slate-500">
                    {selectedOrder.source.toUpperCase()} · {selectedOrder.orderType.replace('_', ' ')} ·{' '}
                    {formatBrisbaneDateTime(selectedOrder.createdAt)}
                  </p>
                  {selectedOrder.externalOrderId && (
                    <p className="text-xs font-mono text-slate-600 mt-0.5">
                      External ID: {selectedOrder.externalOrderId}
                    </p>
                  )}
                </div>
                <button
                  type="button"
                  onClick={() => setSelectedOrder(null)}
                  className="h-9 w-9 flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100"
                  aria-label="Close order details"
                >
                  <X className="h-5 w-5" />
                </button>
              </div>

            {/* Status Transitions */}
            <div className="space-y-2">
              <p className="text-xs font-semibold text-slate-500">
                Order Status: <span className={`uppercase ${statusTextColor(selectedOrder.status)}`}>{selectedOrder.status.replace('_', ' ')}</span>
              </p>
              <div className="flex flex-wrap gap-1.5">
                {STATUS_TRANSITIONS[selectedOrder.status].map((nextSt) => (
                  <button
                    key={nextSt}
                    type="button"
                    onClick={() => handleStatusChange(selectedOrder, nextSt)}
                    className={`rounded-lg px-3 py-1.5 text-xs font-bold capitalize transition ${
                      nextSt === 'cancelled' || nextSt === 'rejected'
                        ? 'border border-red-200 text-red-700 hover:bg-red-50'
                        : 'bg-[#0B162C] text-[#F5B700] hover:bg-[#132347]'
                    }`}
                  >
                    Mark {nextSt.replace('_', ' ')}
                  </button>
                ))}
              </div>
            </div>

            {/* Items */}
            <div className="border-t border-slate-200 pt-3 space-y-2">
              <p className="text-xs font-semibold text-slate-500">Items ({selectedOrder.items.length})</p>
              <div className="divide-y divide-slate-100 text-xs">
                {selectedOrder.items.map((item) => (
                  <div key={item.lineId} className="py-1.5 flex justify-between gap-2">
                    <div>
                      <span className="font-semibold">{item.quantity}x {item.productName}</span>
                      {item.spiceLevel && item.spiceLevel !== 'none' && (
                        <span className="ml-1.5 text-slate-500">({item.spiceLevel})</span>
                      )}
                      {item.instructions && (
                        <p className="text-[11px] italic text-amber-700">{item.instructions}</p>
                      )}
                    </div>
                    <span className="font-mono font-semibold">{formatAUD(item.lineTotal)}</span>
                  </div>
                ))}
              </div>
            </div>

            {/* Totals & Payment Controls */}
            <div className="border-t border-slate-200 pt-3 space-y-1 text-xs">
              <div className="flex justify-between">
                <span>Total (incl. GST {formatAUD(selectedOrder.gstAmount)})</span>
                <span className="font-mono font-bold text-sm">{formatAUD(selectedOrder.total)}</span>
              </div>
              <div className="flex justify-between text-slate-600">
                <span>Paid ({selectedOrder.paymentStatus.replace('_', ' ')})</span>
                <span className="font-mono">{formatAUD(selectedOrder.paidAmount)}</span>
              </div>
              {selectedOrder.refundedAmount > 0 && (
                <div className="flex justify-between text-red-600 font-semibold">
                  <span>Refunded</span>
                  <span className="font-mono">-{formatAUD(selectedOrder.refundedAmount)}</span>
                </div>
              )}
            </div>

            {/* Dine-In Table Allocation Box */}
            {selectedOrder.orderType === 'dine_in' && (
              <div
                className={`rounded-xl border p-3 text-xs flex flex-wrap items-center justify-between gap-2 ${
                  isOrderUnassignedDineIn(selectedOrder)
                    ? 'border-amber-300 bg-amber-50 text-amber-950'
                    : 'border-slate-200 bg-slate-50 text-slate-800'
                }`}
              >
                <div className="flex items-center gap-2">
                  <UtensilsCrossed className="h-4 w-4 shrink-0" />
                  <div>
                    <p className="font-extrabold">
                      {selectedOrder.tableNumber
                        ? `Allocated to Table ${selectedOrder.tableNumber}`
                        : 'Table Unassigned — Allocation Required'}
                    </p>
                    <p className="text-[11px] opacity-80">
                      {selectedOrder.tableSessionId
                        ? `Session ${selectedOrder.tableSessionId.slice(-8)}`
                        : 'No active table session linked yet'}
                      {selectedOrder.allocatedByName
                        ? ` · By ${selectedOrder.allocatedByName}`
                        : ''}
                    </p>
                  </div>
                </div>
                {!['cancelled', 'rejected', 'refunded'].includes(selectedOrder.status) &&
                  (selectedOrder.status !== 'completed' || getOrderOutstanding(selectedOrder) > 0) && (
                  <button
                    type="button"
                    onClick={() => setAssigningOrder(selectedOrder)}
                    className="rounded-lg bg-[#0B162C] px-3 py-1.5 text-xs font-extrabold text-[#F5B700] hover:bg-[#132347]"
                  >
                    {selectedOrder.tableNumber ? 'Change Table' : 'Assign Table'}
                  </button>
                )}
              </div>
            )}

            <div className="flex flex-wrap gap-2 pt-2 border-t border-slate-200">
              {getOrderOutstanding(selectedOrder) > 0.01 ? (
                <button
                  type="button"
                  onClick={() => {
                    setPayingOrder(selectedOrder);
                    setPayAmount(getOrderOutstanding(selectedOrder).toFixed(2));
                    setPayRef('');
                    setPayIdemKey(generateId('ordpay'));
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-3 py-2 text-xs font-bold text-white hover:bg-emerald-700"
                >
                  <CreditCard className="h-3.5 w-3.5" />
                  Record Payment ({formatAUD(getOrderOutstanding(selectedOrder))})
                </button>
              ) : (
                <span className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-50 border border-emerald-200 px-3 py-2 text-xs font-bold text-emerald-800">
                  <CheckCircle className="h-3.5 w-3.5" />
                  Paid in Full
                </span>
              )}
              {isManagerOrOwner && selectedOrder.paidAmount > selectedOrder.refundedAmount && (
                <button
                  type="button"
                  onClick={() => {
                    setRefundingOrder(selectedOrder);
                    setRefundAmt(roundMoney(selectedOrder.paidAmount - selectedOrder.refundedAmount).toFixed(2));
                  }}
                  className="inline-flex items-center gap-1.5 rounded-lg border border-red-200 bg-red-50 px-3 py-2 text-xs font-bold text-red-700 hover:bg-red-100"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Approve Refund
                </button>
              )}
              <button
                type="button"
                onClick={() => setReceiptOrder(selectedOrder)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
              >
                <Printer className="h-3.5 w-3.5" />
                Print / Receipt
              </button>
              <button
                type="button"
                onClick={() => handleDownloadOrderPdf(selectedOrder)}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B162C] px-3 py-2 text-xs font-bold text-[#F5B700] hover:bg-[#132347]"
              >
                <Download className="h-3.5 w-3.5" />
                Download PDF
              </button>
            </div>

            {/* Table Transfer History */}
            {selectedOrder.tableTransferHistory && selectedOrder.tableTransferHistory.length > 0 && (
              <div className="border-t border-slate-200 pt-3">
                <p className="text-xs font-semibold text-slate-500 mb-1.5 flex items-center gap-1.5">
                  <ArrowRightLeft className="h-3.5 w-3.5" /> Table Transfer History
                </p>
                <div className="space-y-1 text-[11px] text-slate-600">
                  {selectedOrder.tableTransferHistory.map((tr, i) => (
                    <div key={i} className="flex justify-between gap-2">
                      <span>
                        T{tr.fromTableNumber || '?'} → T{tr.toTableNumber} ({tr.transferredByName})
                        {tr.reason ? ` · ${tr.reason}` : ''}
                      </span>
                      <span className="shrink-0 font-mono text-slate-400">
                        {formatBrisbaneDateTime(tr.transferredAt)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Status History */}
            {selectedOrder.statusHistory && selectedOrder.statusHistory.length > 0 && (
              <div className="border-t border-slate-200 pt-3">
                <p className="text-xs font-semibold text-slate-500 mb-2 flex items-center gap-1.5">
                  <Clock className="h-3.5 w-3.5" /> Status History
                </p>
                <div className="space-y-1.5 max-h-40 overflow-y-auto text-[11px] text-slate-600">
                  {selectedOrder.statusHistory.map((h, i) => (
                    <div key={i} className="flex justify-between gap-2">
                      <span>
                        <strong className="uppercase">{h.status}</strong> — {h.note || h.by}
                      </span>
                      <span className="shrink-0 font-mono text-slate-400">
                        {formatBrisbaneDateTime(h.at)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
            </div>
          </div>
        )}
      </div>

      {/* Record Payment Modal */}
      {payingOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl bg-white p-5 space-y-4 shadow-2xl">
            <h3 className="font-display text-lg font-bold text-[#0B162C]">
              Record Payment · #{payingOrder.orderNumber}
            </h3>
            <select
              value={payMethod}
              onChange={(e) => setPayMethod(e.target.value as PaymentMethod)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
            >
              <option value="cash">Cash</option>
              <option value="eftpos">EFTPOS Terminal</option>
              <option value="card">Credit / Debit Card</option>
              <option value="voucher">Gift Voucher</option>
              <option value="marketplace_prepaid">Marketplace Prepaid</option>
            </select>
            <input
              type="number"
              step="0.01"
              value={payAmount}
              onChange={(e) => setPayAmount(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm font-bold"
              placeholder="Amount AUD"
            />
            <input
              type="text"
              value={payRef}
              onChange={(e) => setPayRef(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              placeholder="EFTPOS / Transaction reference (optional)"
            />
            <div className="flex justify-end gap-2">
              <button
                type="button"
                disabled={submittingPayment}
                onClick={() => setPayingOrder(null)}
                className="rounded-lg border px-4 py-2 text-sm disabled:opacity-40"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={submittingPayment}
                onClick={handleRecordPayment}
                className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 text-sm font-bold text-white disabled:opacity-50"
              >
                <CheckCircle className="h-4 w-4" />
                {submittingPayment ? 'Recording Payment...' : 'Confirm Payment'}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Manager Refund Modal */}
      {refundingOrder && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl bg-white p-5 space-y-4 shadow-2xl">
            <h3 className="font-display text-lg font-bold text-red-700">
              Manager Refund Approval · #{refundingOrder.orderNumber}
            </h3>
            <input
              type="number"
              step="0.01"
              value={refundAmt}
              onChange={(e) => setRefundAmt(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm font-bold"
              placeholder="Refund Amount AUD"
            />
            <input
              type="text"
              value={refundReason}
              onChange={(e) => setRefundReason(e.target.value)}
              className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              placeholder="Reason for refund (required)"
            />
            <label className="flex items-center gap-2 text-xs text-slate-700">
              <input type="checkbox" checked={restoreInv} onChange={(e) => setRestoreInv(e.target.checked)} />
              Restore deducted recipe ingredients to inventory (if unused)
            </label>
            <div className="flex justify-end gap-2">
              <button type="button" onClick={() => setRefundingOrder(null)} className="rounded-lg border px-4 py-2 text-sm">
                Cancel
              </button>
              <button
                type="button"
                onClick={handleApproveRefund}
                className="rounded-lg bg-red-600 px-4 py-2 text-sm font-bold text-white"
              >
                Approve Refund
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Manual Phone / Marketplace Order Modal */}
      {showManualModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-xl bg-white p-5 space-y-3 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-[#0B162C]">
                Manual Phone / Marketplace Order
              </h3>
              <button type="button" onClick={() => setShowManualModal(false)}>
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <select
                value={manualSource}
                onChange={(e) => setManualSource(e.target.value as OrderSource)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
              >
                <option value="phone">Telephone Order</option>
                <option value="ubereats">Uber Eats (Manual)</option>
                <option value="doordash">DoorDash (Manual)</option>
              </select>
              <select
                value={manualType}
                onChange={(e) => setManualType(e.target.value as OrderType)}
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
              >
                <option value="pickup">Pickup</option>
                <option value="delivery">Delivery</option>
              </select>
            </div>
            {(manualSource === 'ubereats' || manualSource === 'doordash') && (
              <div className="grid grid-cols-2 gap-2">
                <input
                  type="text"
                  value={manualExtId}
                  onChange={(e) => setManualExtId(e.target.value)}
                  placeholder="External Order ID"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
                <input
                  type="number"
                  step="0.01"
                  value={manualCommission}
                  onChange={(e) => setManualCommission(e.target.value)}
                  placeholder="Commission ($ AUD)"
                  className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
                />
              </div>
            )}
            <div className="grid grid-cols-2 gap-2">
              <input
                type="text"
                value={manualCustName}
                onChange={(e) => setManualCustName(e.target.value)}
                placeholder="Customer Name"
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
              <input
                type="tel"
                value={manualCustPhone}
                onChange={(e) => setManualCustPhone(e.target.value)}
                placeholder="Phone"
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            </div>
            {manualType === 'delivery' && (
              <input
                type="text"
                value={manualAddress}
                onChange={(e) => setManualAddress(e.target.value)}
                placeholder="Delivery Address"
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-xs"
              />
            )}
            <div className="grid grid-cols-3 gap-2">
              <select
                value={manualProductId || products[0]?.id || ''}
                onChange={(e) => setManualProductId(e.target.value)}
                className="col-span-2 rounded-lg border border-slate-300 px-3 py-2 text-xs"
              >
                {products.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.name} ({formatAUD(p.price)})
                  </option>
                ))}
              </select>
              <input
                type="number"
                min="1"
                value={manualQty}
                onChange={(e) => setManualQty(Math.max(1, parseInt(e.target.value, 10) || 1))}
                className="rounded-lg border border-slate-300 px-3 py-2 text-xs font-mono"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button type="button" onClick={() => setShowManualModal(false)} className="rounded-lg border px-4 py-2 text-xs">
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCreateManualOrder}
                className="rounded-lg bg-[#0B162C] px-4 py-2 text-xs font-bold text-[#F5B700]"
              >
                Create &amp; Send to KDS
              </button>
            </div>
          </div>
        </div>
      )}

      {receiptOrder && (
        <ReceiptModal
          order={receiptOrder}
          settings={mergedPrintSettings}
          environment={environment}
          staffName={userAccount?.displayName}
          onClose={() => setReceiptOrder(null)}
        />
      )}

      {assigningOrder && (
        <AssignTableModal
          order={assigningOrder}
          onClose={() => setAssigningOrder(null)}
        />
      )}
    </div>
  );
};
