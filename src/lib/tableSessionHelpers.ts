import jsPDF from 'jspdf';
import autoTable from 'jspdf-autotable';
import {
  AppEnvironment,
  DeliveryAssignment,
  DiningTable,
  KitchenTicket,
  Order,
  OrderItem,
  OrderStatus,
  PaymentRecord,
  RestaurantSettings,
  TableSession,
  TableStatus,
} from '../types';
import { formatAUD, formatBrisbaneDateTime, roundMoney } from './calculations';

export const ACTIVE_KITCHEN_ORDER_STATUSES: readonly OrderStatus[] = [
  'new',
  'accepted',
  'preparing',
  'ready',
] as const;

export const TERMINAL_OR_RESOLVED_KITCHEN_ORDER_STATUSES: readonly OrderStatus[] = [
  'served',
  'collected',
  'completed',
  'out_for_delivery',
  'cancelled',
  'rejected',
  'refunded',
] as const;

export interface TableStatusStyle {
  label: string;
  dotClass: string;
  badgeClass: string;
  cardBorderClass: string;
  cardBgClass: string;
  headerBgClass: string;
}

export const TABLE_STATUS_META: Record<TableStatus, TableStatusStyle> = {
  available: {
    label: 'Available',
    dotClass: 'bg-emerald-500',
    badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200',
    cardBorderClass: 'border-emerald-300 hover:border-emerald-500',
    cardBgClass: 'bg-emerald-50/60',
    headerBgClass: 'bg-emerald-600 text-white',
  },
  occupied: {
    label: 'Occupied',
    dotClass: 'bg-red-500',
    badgeClass: 'bg-red-100 text-red-800 border-red-200',
    cardBorderClass: 'border-red-300 hover:border-red-500',
    cardBgClass: 'bg-red-50/70',
    headerBgClass: 'bg-red-600 text-white',
  },
  reserved: {
    label: 'Reserved',
    dotClass: 'bg-amber-400',
    badgeClass: 'bg-amber-100 text-amber-900 border-amber-300',
    cardBorderClass: 'border-amber-300 hover:border-amber-500',
    cardBgClass: 'bg-amber-50/70',
    headerBgClass: 'bg-amber-500 text-slate-950',
  },
  awaiting_payment: {
    label: 'Awaiting Payment',
    dotClass: 'bg-blue-500',
    badgeClass: 'bg-blue-100 text-blue-800 border-blue-200',
    cardBorderClass: 'border-blue-300 hover:border-blue-500',
    cardBgClass: 'bg-blue-50/70',
    headerBgClass: 'bg-blue-600 text-white',
  },
  requires_cleaning: {
    label: 'Requires Cleaning',
    dotClass: 'bg-purple-500',
    badgeClass: 'bg-purple-100 text-purple-800 border-purple-200',
    cardBorderClass: 'border-purple-300 hover:border-purple-500',
    cardBgClass: 'bg-purple-50/70',
    headerBgClass: 'bg-purple-600 text-white',
  },
  disabled: {
    label: 'Disabled',
    dotClass: 'bg-slate-400',
    badgeClass: 'bg-slate-200 text-slate-700 border-slate-300',
    cardBorderClass: 'border-slate-300 opacity-75',
    cardBgClass: 'bg-slate-100',
    headerBgClass: 'bg-slate-500 text-white',
  },
};

export function normalizeTableNum(raw?: string | null): string {
  if (!raw) return '';
  return raw
    .trim()
    .replace(/^table\s*/i, '')
    .replace(/^t/i, '')
    .toLowerCase();
}

export function formatTableLabel(tableNumber?: string | null): string {
  if (!tableNumber) return 'Unassigned';
  const trimmed = tableNumber.trim();
  if (/^table/i.test(trimmed)) return trimmed;
  if (/^t\d+/i.test(trimmed)) return `Table ${trimmed.slice(1)}`;
  return `Table ${trimmed}`;
}

export function isOrderCancelledOrVoid(order: Order): boolean {
  return ['cancelled', 'rejected', 'refunded'].includes(order.status);
}

/**
 * Determines whether an order is currently an active kitchen ticket requiring attention.
 * Shared by both Kitchen Display `Active Tickets` and the sidebar `Kitchen Display` notification badge.
 * Only counts `new`, `accepted`, `preparing`, and `ready` orders awaiting service.
 * Excludes served, collected, completed, out_for_delivery, cancelled, rejected, refunded, held draft,
 * and archived orders or tickets.
 */
export function isOrderActiveInKitchen(
  order: Order | null | undefined,
  kitchenTickets?: KitchenTicket[]
): boolean {
  if (!order) return false;
  if (order.held === true || order.heldStatus === 'held' || order.heldStatus === 'resumed') {
    return false;
  }
  if ((order as { archived?: boolean }).archived === true) {
    return false;
  }
  if (
    isOrderCancelledOrVoid(order) ||
    (TERMINAL_OR_RESOLVED_KITCHEN_ORDER_STATUSES as readonly string[]).includes(order.status)
  ) {
    return false;
  }
  if (!(ACTIVE_KITCHEN_ORDER_STATUSES as readonly string[]).includes(order.status)) {
    return false;
  }
  if (order.id && Array.isArray(kitchenTickets) && kitchenTickets.length > 0) {
    const linkedTicket = kitchenTickets.find(
      (k) => k.orderId === order.id || k.id === `kds_${order.id}`
    );
    if (linkedTicket && (linkedTicket as { archived?: boolean }).archived === true) {
      return false;
    }
  }
  return true;
}

/**
 * Returns the deduplicated, environment-isolated list of active kitchen orders sorted oldest-first.
 * Used identically by KDSView (`Active Tickets`) and App sidebar (`activeKdsCount`).
 */
export function getActiveKitchenOrders(
  orders: Order[],
  kitchenTickets?: KitchenTicket[],
  environment?: AppEnvironment
): Order[] {
  const uniqueById = new Map<string, Order>();
  for (const order of orders) {
    if (!order) continue;
    const key = order.id || order.orderNumber || order.idempotencyKey || '';
    if (!key) continue;
    const orderEnv: AppEnvironment = order.environment === 'test' ? 'test' : 'production';
    if (environment && orderEnv !== environment) continue;
    if (!isOrderActiveInKitchen(order, kitchenTickets)) continue;
    if (!uniqueById.has(key)) {
      uniqueById.set(key, order);
    }
  }
  return Array.from(uniqueById.values()).sort(
    (a, b) => (a.createdAt?.toMillis?.() ?? 0) - (b.createdAt?.toMillis?.() ?? 0)
  );
}

/**
 * Returns the deduplicated, environment-isolated list of active pending orders (`new`, `accepted`, `preparing`)
 * for the Orders sidebar notification badge.
 */
export function getPendingOrders(orders: Order[], environment?: AppEnvironment): Order[] {
  const uniqueById = new Map<string, Order>();
  for (const order of orders) {
    if (!order) continue;
    const key = order.id || order.orderNumber || order.idempotencyKey || '';
    if (!key) continue;
    const orderEnv: AppEnvironment = order.environment === 'test' ? 'test' : 'production';
    if (environment && orderEnv !== environment) continue;
    if (order.held === true || order.heldStatus === 'held' || order.heldStatus === 'resumed') continue;
    if ((order as { archived?: boolean }).archived === true) continue;
    if (!['new', 'accepted', 'preparing'].includes(order.status)) continue;
    if (!uniqueById.has(key)) {
      uniqueById.set(key, order);
    }
  }
  return Array.from(uniqueById.values());
}

export function isOrderUnassignedDineIn(order: Order): boolean {
  if (!order) return false;
  if (order.orderType !== 'dine_in') return false;
  if (order.held === true || order.heldStatus === 'held' || order.heldStatus === 'resumed') return false;
  if ((order as { archived?: boolean }).archived === true) return false;
  if (isOrderCancelledOrVoid(order)) return false;
  if (order.status === 'completed' && getOrderOutstanding(order) <= 0) return false;
  const hasTableId = Boolean(String(order.tableId || '').trim());
  const hasTableNum = Boolean(String(order.tableNumber || '').trim());
  return !hasTableId && (!hasTableNum || order.allocationStatus === 'unassigned');
}

/**
 * Returns the deduplicated, environment-isolated list of unassigned dine-in orders
 * for the POS Terminal and Tables & QR sidebar notification badges.
 */
export function getUnassignedDineInOrders(
  orders: Order[],
  environment?: AppEnvironment
): Order[] {
  const uniqueById = new Map<string, Order>();
  for (const order of orders) {
    if (!order) continue;
    const key = order.id || order.orderNumber || order.idempotencyKey || '';
    if (!key) continue;
    const orderEnv: AppEnvironment = order.environment === 'test' ? 'test' : 'production';
    if (environment && orderEnv !== environment) continue;
    if (!isOrderUnassignedDineIn(order)) continue;
    if (!uniqueById.has(key)) {
      uniqueById.set(key, order);
    }
  }
  return Array.from(uniqueById.values());
}

/**
 * Determines whether a delivery assignment is active, excluding deliveries whose linked parent order
 * is held, cancelled, rejected, refunded, served, collected, or completed.
 */
export function isDeliveryActive(
  delivery: DeliveryAssignment | null | undefined,
  orders: Order[] = [],
  environment?: AppEnvironment
): boolean {
  if (!delivery || !delivery.id) return false;
  const delEnv: AppEnvironment = delivery.environment === 'test' ? 'test' : 'production';
  if (environment && delEnv !== environment) return false;
  if ((delivery as { archived?: boolean }).archived === true) return false;
  if (!['unassigned', 'assigned', 'picked_up', 'out_for_delivery'].includes(delivery.status)) {
    return false;
  }
  if (delivery.orderId && orders.length > 0) {
    const parentOrder = orders.find((o) => o.id === delivery.orderId);
    if (parentOrder) {
      if (
        parentOrder.held === true ||
        parentOrder.heldStatus === 'held' ||
        parentOrder.heldStatus === 'resumed' ||
        ['completed', 'collected', 'served', 'cancelled', 'rejected', 'refunded'].includes(
          parentOrder.status
        )
      ) {
        return false;
      }
    }
  }
  return true;
}

/**
 * Returns the deduplicated, environment-isolated list of active deliveries
 * for the Delivery Dispatch and DP App sidebar notification badges.
 */
export function getActiveDeliveries(
  deliveries: DeliveryAssignment[],
  orders: Order[] = [],
  environment?: AppEnvironment
): DeliveryAssignment[] {
  const uniqueByOrderKey = new Map<string, DeliveryAssignment>();
  for (const delivery of deliveries) {
    if (!isDeliveryActive(delivery, orders, environment)) continue;
    const key = delivery.orderId || delivery.id;
    if (!uniqueByOrderKey.has(key)) {
      uniqueByOrderKey.set(key, delivery);
    }
  }
  return Array.from(uniqueByOrderKey.values());
}

export function getOrderOutstanding(order: Order): number {
  if (isOrderCancelledOrVoid(order)) return 0;
  const netExpected = roundMoney(Math.max(0, Number(order.total ?? 0)));
  const paid = roundMoney(Math.max(0, Number(order.paidAmount ?? 0)));
  const remaining = roundMoney(Math.max(0, netExpected - paid));
  return remaining <= 0.01 ? 0 : remaining;
}

export function isOrderLiveActive(order: Order, tableSessions: TableSession[] = []): boolean {
  if (order.held) return false;
  if (isOrderCancelledOrVoid(order)) return false;
  const hasBalance = getOrderOutstanding(order) > 0;
  if (hasBalance) return true;
  if (order.status === 'completed') return false;
  if (['collected', 'served'].includes(order.status)) {
    if (order.orderType !== 'dine_in') return false;
    const isClosedSession = tableSessions.some(
      (s) =>
        s.status === 'closed' &&
        (s.id === order.tableSessionId || (s.orderIds ?? []).includes(order.id))
    );
    if (isClosedSession) return false;
    const hasOpenSession = tableSessions.some(
      (s) =>
        s.status !== 'closed' &&
        (s.id === order.tableSessionId ||
          (s.orderIds ?? []).includes(order.id) ||
          (order.tableId && s.tableId === order.tableId))
    );
    if (!hasOpenSession) return false;
  }
  return true;
}

export interface TableLiveSummary {
  table: DiningTable;
  effectiveStatus: TableStatus;
  activeSession: TableSession | null;
  activeOrders: Order[];
  mergedTables: DiningTable[];
  existingSubtotal: number;
  discountsTotal: number;
  gstTotal: number;
  totalBill: number;
  paidAmount: number;
  refundedAmount: number;
  outstandingBalance: number;
  allKitchenResolved: boolean;
  hasUnservedItems: boolean;
  openedAtMs: number | null;
  occupancyMinutes: number;
  customerNames: string[];
  sources: string[];
  paymentMethods: string[];
}

/**
 * Resolves the live active session, active orders, effective status, and financial summary
 * for a table from live Firestore collections — supporting both session-linked orders AND
 * pre-existing legacy dine-in orders (e.g. orders allocated to Table 1 before table_sessions existed)
 * while strictly excluding orders from closed historical sessions.
 */
export function computeTableLiveSummary(params: {
  table: DiningTable;
  allTables: DiningTable[];
  orders: Order[];
  tableSessions: TableSession[];
  payments?: PaymentRecord[];
  nowMs?: number;
}): TableLiveSummary {
  const { table, allTables, orders, tableSessions, payments = [], nowMs = Date.now() } = params;

  const mergedTables = allTables.filter(
    (t) =>
      t.id !== table.id &&
      (t.mergedWith === table.id || (table.mergedTableIds ?? []).includes(t.id))
  );
  const relatedTableIds = new Set<string>([table.id, ...mergedTables.map((t) => t.id)]);
  const relatedTableNums = new Set<string>(
    [table.tableNumber, ...mergedTables.map((t) => t.tableNumber)]
      .map((n) => normalizeTableNum(n))
      .filter(Boolean)
  );

  // Identify closed sessions so historical closed orders NEVER leak into a new table session
  const closedSessionIds = new Set<string>(
    tableSessions.filter((s) => s.status === 'closed').map((s) => s.id)
  );
  const closedSessionOrderIds = new Set<string>(
    tableSessions
      .filter((s) => s.status === 'closed')
      .flatMap((s) => s.orderIds ?? [])
  );

  // Locate active open/awaiting_payment session for this table
  let activeSession: TableSession | null = null;
  if (table.activeSessionId) {
    activeSession =
      tableSessions.find(
        (s) => s.id === table.activeSessionId && s.status !== 'closed'
      ) ?? null;
  }
  if (!activeSession) {
    activeSession =
      tableSessions.find(
        (s) =>
          s.status !== 'closed' &&
          (s.tableId === table.id ||
            (s.mergedTableIds ?? []).includes(table.id) ||
            (table.mergedWith ? s.tableId === table.mergedWith : false))
      ) ?? null;
  }

  const sessionOrderIdSet = new Set<string>(activeSession?.orderIds ?? []);

  // Match all active dine-in orders belonging to this table's CURRENT session
  const activeOrders = orders
    .filter((order) => {
      if (order.held) return false;
      if (order.orderType !== 'dine_in') return false;
      if (isOrderCancelledOrVoid(order)) return false;

      // Never include orders belonging to an explicitly closed session
      if (
        (order.tableSessionId && closedSessionIds.has(order.tableSessionId)) ||
        closedSessionOrderIds.has(order.id)
      ) {
        return false;
      }

      // Direct session match
      if (activeSession) {
        if (order.tableSessionId === activeSession.id || sessionOrderIdSet.has(order.id)) {
          return true;
        }
        // If order explicitly belongs to ANOTHER open session, skip
        if (order.tableSessionId && order.tableSessionId !== activeSession.id) {
          return false;
        }
      }

      // Match by tableId or normalized tableNumber for non-completed orders (covers legacy orders & QR orders)
      const matchesTableId = Boolean(order.tableId && relatedTableIds.has(order.tableId));
      const matchesTableNum = Boolean(
        !order.tableId &&
          order.tableNumber &&
          relatedTableNums.has(normalizeTableNum(order.tableNumber))
      );

      if (!matchesTableId && !matchesTableNum) return false;

      // If no activeSession exists yet, only non-completed OR unpaid orders are considered active
      if (!activeSession) {
        const hasBalance = getOrderOutstanding(order) > 0;
        return order.status !== 'completed' || hasBalance;
      }

      // If activeSession exists and this order has no sessionId, include if still active/unpaid
      return order.status !== 'completed' || getOrderOutstanding(order) > 0;
    })
    .sort((a, b) => (a.createdAt?.toMillis?.() ?? 0) - (b.createdAt?.toMillis?.() ?? 0));

  // Financial aggregation using ACTUAL stored order figures (never recalculated from current menu prices)
  const existingSubtotal = roundMoney(
    activeOrders.reduce((sum, o) => sum + Number(o.subtotal ?? 0), 0)
  );
  const discountsTotal = roundMoney(
    activeOrders.reduce((sum, o) => sum + Number(o.discountAmount ?? 0), 0)
  );
  const gstTotal = roundMoney(
    activeOrders.reduce((sum, o) => sum + Number(o.gstAmount ?? 0), 0)
  );
  const totalBill = roundMoney(
    activeOrders.reduce((sum, o) => sum + Number(o.total ?? 0), 0)
  );
  const paidAmount = roundMoney(
    activeOrders.reduce((sum, o) => sum + Number(o.paidAmount ?? 0), 0)
  );
  const refundedAmount = roundMoney(
    activeOrders.reduce((sum, o) => sum + Number(o.refundedAmount ?? 0), 0)
  );
  const outstandingBalance = roundMoney(
    activeOrders.reduce((sum, o) => sum + getOrderOutstanding(o), 0)
  );

  // Kitchen resolution status
  const allKitchenResolved =
    activeOrders.length === 0 ||
    activeOrders.every((o) =>
      ['ready', 'collected', 'served', 'completed', 'cancelled', 'rejected', 'refunded'].includes(o.status)
    );
  const hasUnservedItems = activeOrders.some((o) =>
    ['new', 'accepted', 'preparing'].includes(o.status)
  );

  // Effective status derivation (no intermediate requires_cleaning state — tables transition directly to available)
  let effectiveStatus: TableStatus = table.status || 'available';
  if (table.status === 'disabled') {
    effectiveStatus = 'disabled';
  } else if (activeOrders.length > 0 || activeSession) {
    if (table.status === 'awaiting_payment' || activeSession?.status === 'awaiting_payment') {
      effectiveStatus = 'awaiting_payment';
    } else if (
      activeOrders.length > 0 &&
      allKitchenResolved &&
      outstandingBalance > 0.01 &&
      activeOrders.every((o) => ['collected', 'served', 'completed'].includes(o.status))
    ) {
      effectiveStatus = 'awaiting_payment';
    } else {
      effectiveStatus = 'occupied';
    }
  } else if (table.status === 'reserved') {
    effectiveStatus = 'reserved';
  } else if (table.mergedWith) {
    effectiveStatus = 'occupied';
  } else {
    effectiveStatus = 'available';
  }

  // Occupancy start time
  let openedAtMs: number | null = null;
  if (activeSession?.openedAt) {
    const parsed = Date.parse(activeSession.openedAt);
    if (!Number.isNaN(parsed)) openedAtMs = parsed;
  }
  if (!openedAtMs && table.occupiedAt?.toMillis) {
    openedAtMs = table.occupiedAt.toMillis();
  }
  if (!openedAtMs && activeOrders.length > 0) {
    const earliest = activeOrders
      .map((o) => o.createdAt?.toMillis?.() ?? 0)
      .filter((t) => t > 0);
    if (earliest.length > 0) openedAtMs = Math.min(...earliest);
  }

  const occupancyMinutes = openedAtMs
    ? Math.max(0, Math.floor((nowMs - openedAtMs) / 60000))
    : 0;

  const customerNames = Array.from(
    new Set(
      [
        activeSession?.customerName,
        ...activeOrders.map((o) => o.customerName),
      ]
        .map((n) => (n ?? '').trim())
        .filter(Boolean)
    )
  );

  const sources = Array.from(new Set(activeOrders.map((o) => o.source)));

  const activeOrderIdSet = new Set(activeOrders.map((o) => o.id));
  const paymentMethods = Array.from(
    new Set(
      payments
        .filter((p) => activeOrderIdSet.has(p.orderId) && p.status === 'confirmed')
        .map((p) => p.method)
    )
  );

  return {
    table,
    effectiveStatus,
    activeSession,
    activeOrders,
    mergedTables,
    existingSubtotal,
    discountsTotal,
    gstTotal,
    totalBill,
    paidAmount,
    refundedAmount,
    outstandingBalance,
    allKitchenResolved,
    hasUnservedItems,
    openedAtMs,
    occupancyMinutes,
    customerNames,
    sources,
    paymentMethods,
  };
}

export function formatOccupancyDuration(minutes: number): string {
  if (minutes < 1) return '<1m';
  const hrs = Math.floor(minutes / 60);
  const mins = minutes % 60;
  return hrs > 0 ? `${hrs}h ${mins}m` : `${mins}m`;
}

export function buildTableQrUrl(origin: string, table: DiningTable): string {
  const params = new URLSearchParams();
  params.set('view', 'storefront');
  params.set('table', table.tableNumber);
  params.set('tid', table.id);
  if (table.qrToken) {
    params.set('token', table.qrToken);
  }
  return `${origin}/?${params.toString()}`;
}

export function formatSourceLabel(source?: string): string {
  switch (source) {
    case 'pos':
      return 'POS Terminal';
    case 'website':
      return 'Website';
    case 'table_qr':
      return 'Table QR';
    case 'ubereats':
      return 'Uber Eats';
    case 'doordash':
      return 'DoorDash';
    case 'phone':
      return 'Phone';
    default:
      return (source || 'POS').toUpperCase();
  }
}

export function formatKitchenStatusLabel(status: string): string {
  switch (status) {
    case 'new':
      return 'Queued';
    case 'accepted':
      return 'Accepted';
    case 'preparing':
      return 'Preparing';
    case 'ready':
      return 'Ready';
    case 'collected':
    case 'served':
      return 'Served';
    case 'completed':
      return 'Completed';
    case 'cancelled':
      return 'Cancelled';
    default:
      return status.replace(/_/g, ' ');
  }
}

/**
 * Generates and directly downloads a clean A4 Table Bill PDF using jsPDF + jspdf-autotable.
 * Works across desktop, Safari, iPhone, iPad, Android, and iframe preview environments.
 */
export function downloadTableBillPdf(params: {
  summary: TableLiveSummary;
  publicSettings: RestaurantSettings;
  draftNewItems?: OrderItem[];
  draftNewSubtotal?: number;
  environment?: string;
}): void {
  const { summary, publicSettings, draftNewItems = [], draftNewSubtotal = 0, environment = 'production' } = params;
  const docPdf = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const pageWidth = docPdf.internal.pageSize.getWidth();

  // Branded Navy Header
  docPdf.setFillColor(15, 23, 42);
  docPdf.rect(0, 0, pageWidth, 34, 'F');
  docPdf.setFillColor(245, 158, 11);
  docPdf.rect(0, 34, pageWidth, 2, 'F');

  docPdf.setTextColor(255, 255, 255);
  docPdf.setFont('helvetica', 'bold');
  docPdf.setFontSize(16);
  docPdf.text(publicSettings.restaurantName || 'The Egg Town Brisbane', 14, 14);

  docPdf.setFont('helvetica', 'normal');
  docPdf.setFontSize(9);
  docPdf.setTextColor(226, 232, 240);
  docPdf.text(publicSettings.address || '288 Musgrave Road, Coopers Plains, QLD 4108', 14, 21);
  docPdf.text(
    `Phone: ${publicSettings.phone || '0450 519 419'}${publicSettings.abn ? `  |  ABN: ${publicSettings.abn}` : ''}`,
    14,
    27
  );

  docPdf.setFont('helvetica', 'bold');
  docPdf.setFontSize(13);
  docPdf.setTextColor(251, 191, 36);
  docPdf.text(`TABLE ${summary.table.tableNumber} BILL`, pageWidth - 14, 15, { align: 'right' });

  docPdf.setFont('helvetica', 'normal');
  docPdf.setFontSize(8.5);
  docPdf.setTextColor(226, 232, 240);
  docPdf.text(`Generated: ${formatBrisbaneDateTime(new Date())}`, pageWidth - 14, 22, { align: 'right' });
  docPdf.text(`Env: ${environment.toUpperCase()}  |  Currency: AUD`, pageWidth - 14, 27, { align: 'right' });

  // Meta bar
  let y = 44;
  docPdf.setTextColor(15, 23, 42);
  docPdf.setFont('helvetica', 'bold');
  docPdf.setFontSize(10);
  const mergedTxt =
    summary.mergedTables.length > 0
      ? ` (Merged: ${summary.mergedTables.map((t) => t.tableNumber).join(', ')})`
      : '';
  docPdf.text(
    `Table ${summary.table.tableNumber}${mergedTxt} — ${summary.table.capacity} Seats  |  Status: ${TABLE_STATUS_META[summary.effectiveStatus].label}`,
    14,
    y
  );
  y += 6;
  docPdf.setFont('helvetica', 'normal');
  docPdf.setFontSize(9);
  docPdf.setTextColor(71, 85, 105);
  const orderNums = summary.activeOrders.map((o) => `#${o.orderNumber}`).join(', ') || 'No submitted orders';
  docPdf.text(`Orders: ${orderNums}`, 14, y);
  if (summary.customerNames.length > 0) {
    y += 5;
    docPdf.text(`Guest(s): ${summary.customerNames.join(', ')}`, 14, y);
  }
  y += 6;

  // Build itemized rows from stored orders
  const rows: (string | number)[][] = [];
  for (const order of summary.activeOrders) {
    for (const item of order.items) {
      const extras = [
        item.spiceLevel && item.spiceLevel !== 'none' ? `Spice: ${item.spiceLevel}` : '',
        item.addons?.length ? `Add-ons: ${item.addons.map((a) => a.name).join(', ')}` : '',
        item.instructions ? `Note: ${item.instructions}` : '',
      ]
        .filter(Boolean)
        .join(' | ');
      rows.push([
        `#${order.orderNumber} (${formatSourceLabel(order.source)})`,
        extras ? `${item.productName}\n${extras}` : item.productName,
        formatKitchenStatusLabel(order.status),
        item.quantity,
        formatAUD(item.unitPrice),
        formatAUD(item.lineTotal),
      ]);
    }
  }

  if (draftNewItems.length > 0) {
    for (const item of draftNewItems) {
      rows.push([
        'NEW (Unsent)',
        item.productName,
        'Pending Kitchen',
        item.quantity,
        formatAUD(item.unitPrice),
        formatAUD(item.lineTotal),
      ]);
    }
  }

  autoTable(docPdf, {
    startY: y,
    head: [['Order / Source', 'Item Details', 'Kitchen', 'Qty', 'Unit Price', 'Line Total']],
    body: rows.length > 0 ? rows : [['—', 'No items on table', '—', 0, '$0.00', '$0.00']],
    theme: 'grid',
    headStyles: { fillColor: [15, 23, 42], textColor: [255, 255, 255], fontSize: 8.5, fontStyle: 'bold' },
    bodyStyles: { fontSize: 8.5, textColor: [30, 41, 59] },
    columnStyles: {
      3: { halign: 'center', cellWidth: 14 },
      4: { halign: 'right', cellWidth: 24 },
      5: { halign: 'right', cellWidth: 24, fontStyle: 'bold' },
    },
    margin: { left: 14, right: 14 },
  });

  const finalY = ((docPdf as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? y + 40) + 8;

  // Totals summary box
  const boxX = pageWidth - 96;
  const boxW = 82;
  const combinedTotal = roundMoney(summary.totalBill + draftNewSubtotal);
  const combinedOutstanding = roundMoney(summary.outstandingBalance + draftNewSubtotal);

  const summaryLines: [string, string, boolean?][] = [
    ['Existing Orders Subtotal', formatAUD(summary.existingSubtotal)],
    ...(draftNewSubtotal > 0 ? [['Unsent New Items', formatAUD(draftNewSubtotal)] as [string, string]] : []),
    ...(summary.discountsTotal > 0 ? [['Discounts & Coupons', `-${formatAUD(summary.discountsTotal)}`] as [string, string]] : []),
    ...(publicSettings.gstRegistered ? [['Included GST (10%)', formatAUD(summary.gstTotal)] as [string, string]] : []),
    ['Total Table Bill', formatAUD(combinedTotal), true],
    ['Amount Already Paid', formatAUD(summary.paidAmount)],
    ...(summary.refundedAmount > 0 ? [['Approved Refunds', formatAUD(summary.refundedAmount)] as [string, string]] : []),
    ['Outstanding Balance', formatAUD(combinedOutstanding), true],
  ];

  docPdf.setDrawColor(203, 213, 225);
  docPdf.setFillColor(248, 250, 252);
  docPdf.roundedRect(boxX, finalY, boxW, summaryLines.length * 7 + 8, 2, 2, 'FD');

  let sy = finalY + 7;
  for (const [label, val, bold] of summaryLines) {
    docPdf.setFont('helvetica', bold ? 'bold' : 'normal');
    docPdf.setFontSize(bold ? 10 : 8.5);
    docPdf.setTextColor(bold ? 15 : 71, bold ? 23 : 85, bold ? 42 : 105);
    docPdf.text(label, boxX + 4, sy);
    docPdf.text(val, boxX + boxW - 4, sy, { align: 'right' });
    sy += 7;
  }

  // Footer
  docPdf.setFont('helvetica', 'normal');
  docPdf.setFontSize(8);
  docPdf.setTextColor(100, 116, 139);
  docPdf.text(
    publicSettings.receiptConfig?.footerText || 'Thank you for dining at The Egg Town Brisbane!',
    pageWidth / 2,
    286,
    { align: 'center' }
  );

  const stamp = new Date().toISOString().slice(0, 10);
  docPdf.save(`EggTown_Table_${summary.table.tableNumber}_Bill_${stamp}.pdf`);
}
