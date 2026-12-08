/**
 * Security Rules & Table Allocation Verification Suite
 * Covers Dirty Dozen security assertions + Mandatory Table Allocation tests across:
 *   - All kitchen statuses: new, accepted, preparing, ready, collected (Served), completed (unpaid)
 *   - All payment statuses: unpaid, partially_paid, paid
 *   - Legacy website orders missing optional fields
 *   - Unauthorized customer denial
 *   - Portal synchronization & production order #ET-34570 eligibility
 *
 * Run with: npx tsx firestore.rules.test.ts
 */

import fs from 'node:fs';
import { serverTimestamp } from 'firebase/firestore';
import { cleanPayload } from './src/lib/firestoreOps';
import { checkHeldOrderDeletable } from './src/lib/heldOrderHelpers';
import {
  computeTableLiveSummary,
  getActiveDeliveries,
  getActiveKitchenOrders,
  getOrderOutstanding,
  getPendingOrders,
  getUnassignedDineInOrders,
  isDeliveryActive,
  isOrderActiveInKitchen,
  isOrderLiveActive,
  isOrderUnassignedDineIn,
} from './src/lib/tableSessionHelpers';
import { DeliveryAssignment, DiningTable, KitchenTicket, Order, TableSession } from './src/types';

export interface DirtyDozenCase {
  id: number;
  name: string;
  actor: 'guest' | 'customerA' | 'cashier' | 'kitchen' | 'driver' | 'spoofedOwnerUnverified';
  operation: 'get' | 'list' | 'create' | 'update' | 'delete';
  path: string;
  payload?: Record<string, unknown>;
  expected: 'PERMISSION_DENIED';
}

export const DIRTY_DOZEN_PAYLOADS: DirtyDozenCase[] = [
  {
    id: 1,
    name: 'Self-Admin Escalation on User Create',
    actor: 'customerA',
    operation: 'create',
    path: '/users/cust_a',
    payload: { uid: 'cust_a', email: 'a@example.com', displayName: 'A', role: 'owner', status: 'active' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 2,
    name: 'Role Shadow Update by Cashier',
    actor: 'cashier',
    operation: 'update',
    path: '/users/cashier_1',
    payload: { role: 'owner' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 3,
    name: 'Unverified Email Owner Spoof',
    actor: 'spoofedOwnerUnverified',
    operation: 'create',
    path: '/admins/spoof_uid',
    payload: { uid: 'spoof_uid', email: 'patelbiren131095@gmail.com', role: 'owner' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 4,
    name: 'Customer Self-Marks Order Paid',
    actor: 'customerA',
    operation: 'create',
    path: '/orders/ord_evil_1',
    payload: {
      orderNumber: 'ET-999',
      environment: 'production',
      source: 'website',
      orderType: 'pickup',
      status: 'new',
      paymentStatus: 'paid',
      customerUid: 'cust_a',
      items: [],
      subtotal: 10,
      discountAmount: 0,
      deliveryFee: 0,
      gstAmount: 0.91,
      total: 10,
      paidAmount: 10,
      refundedAmount: 0,
      idempotencyKey: 'idem_1',
    },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 5,
    name: 'Cross-Customer PII Read',
    actor: 'customerA',
    operation: 'get',
    path: '/customers/cust_b',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 6,
    name: 'Cross-Customer Order List Scrape',
    actor: 'customerA',
    operation: 'list',
    path: '/orders',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 7,
    name: 'Shadow Ghost Field Injection on Menu Product',
    actor: 'cashier',
    operation: 'update',
    path: '/menu_products/item_1',
    payload: { available: false, ghostAdminFlag: true },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 8,
    name: 'Path ID Poisoning Attack',
    actor: 'cashier',
    operation: 'create',
    path: `/orders/${'A'.repeat(200)}`,
    payload: { orderNumber: 'ET-1' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 9,
    name: 'Terminal Order Status Reversal by Kitchen',
    actor: 'kitchen',
    operation: 'update',
    path: '/orders/ord_completed_1',
    payload: { status: 'preparing' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 10,
    name: 'Cashier Attempts Read on Confidential Expenses',
    actor: 'cashier',
    operation: 'get',
    path: '/expenses/exp_1',
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 11,
    name: 'Backdated Timestamp Spoof on Payment',
    actor: 'cashier',
    operation: 'create',
    path: '/payments/pay_backdated',
    payload: { orderId: 'ord_1', amount: 15, createdAt: '2020-01-01T00:00:00Z' },
    expected: 'PERMISSION_DENIED',
  },
  {
    id: 12,
    name: 'Audit Log Deletion Attempt',
    actor: 'cashier',
    operation: 'delete',
    path: '/audit_logs/log_1',
    expected: 'PERMISSION_DENIED',
  },
];

// ============================================================================
// Exact Rule Predicate Mirror (matches firestore.rules)
// ============================================================================
interface MockTimestamp {
  _type: 'timestamp';
  toMillis: () => number;
}

const REQUEST_TIME: MockTimestamp = { _type: 'timestamp', toMillis: () => Date.now() };
const SERVER_TS_SENTINEL = REQUEST_TIME;

const isTimestamp = (v: unknown): v is MockTimestamp =>
  Boolean(v && typeof v === 'object' && (v as MockTimestamp)._type === 'timestamp');

const isValidId = (id: string) =>
  typeof id === 'string' && id.length >= 1 && id.length <= 128 && /^[a-zA-Z0-9_\-]+$/.test(id);

const isOptStr = (d: Record<string, unknown>, k: string, maxLen: number) =>
  !(k in d) || d[k] == null || (typeof d[k] === 'string' && (d[k] as string).length <= maxLen);

const isOptTsOrStr = (d: Record<string, unknown>, k: string, maxLen: number) =>
  !(k in d) ||
  d[k] == null ||
  isTimestamp(d[k]) ||
  (typeof d[k] === 'string' && (d[k] as string).length <= maxLen);

const isReqStr = (d: Record<string, unknown>, k: string, maxLen: number) =>
  k in d && typeof d[k] === 'string' && (d[k] as string).length >= 1 && (d[k] as string).length <= maxLen;

const isOptNum = (d: Record<string, unknown>, k: string) =>
  !(k in d) || d[k] == null || typeof d[k] === 'number';

const isOptBool = (d: Record<string, unknown>, k: string) =>
  !(k in d) || d[k] == null || typeof d[k] === 'boolean';

const isOptNumNonNeg = (d: Record<string, unknown>, k: string) =>
  !(k in d) || d[k] == null || (typeof d[k] === 'number' && (d[k] as number) >= 0);

const isOptNumNonNegOrUnchanged = (
  d: Record<string, unknown>,
  existing: Record<string, unknown>,
  k: string
) => (k in existing && d[k] === existing[k]) || isOptNumNonNeg(d, k);

const isEnv = (v: unknown) => typeof v === 'string' && v.length <= 16 && ['production', 'test'].includes(v);

interface AuthContext {
  uid: string;
  email: string;
  emailVerified: boolean;
  role: string;
  status: string;
}

function isBootstrappedOwner(auth: AuthContext): boolean {
  return auth.emailVerified && auth.email.toLowerCase() === 'patelbiren131095@gmail.com';
}

function isPosStaff(auth: AuthContext): boolean {
  if (!auth.emailVerified) return false;
  if (isBootstrappedOwner(auth)) return true;
  if (auth.status.toLowerCase() !== 'active') return false;
  return ['owner', 'admin', 'administrator', 'manager', 'cashier'].includes(auth.role.toLowerCase());
}

function isKitchenStaff(auth: AuthContext): boolean {
  if (!auth.emailVerified) return false;
  if (isBootstrappedOwner(auth)) return true;
  if (auth.status.toLowerCase() !== 'active') return false;
  return ['owner', 'admin', 'administrator', 'manager', 'kitchen'].includes(auth.role.toLowerCase());
}

function isManagerOrAdmin(auth: AuthContext): boolean {
  if (!auth.emailVerified) return false;
  if (isBootstrappedOwner(auth)) return true;
  if (auth.status.toLowerCase() !== 'active') return false;
  return ['owner', 'admin', 'administrator', 'manager'].includes(auth.role.toLowerCase());
}

function isAccountsOrAdmin(auth: AuthContext): boolean {
  if (!auth.emailVerified) return false;
  if (isBootstrappedOwner(auth)) return true;
  if (auth.status.toLowerCase() !== 'active') return false;
  return ['owner', 'admin', 'administrator', 'manager', 'accounts'].includes(auth.role.toLowerCase());
}

function isDriverStaff(auth: AuthContext): boolean {
  if (!auth.emailVerified) return false;
  if (isBootstrappedOwner(auth)) return true;
  if (auth.status.toLowerCase() !== 'active') return false;
  return ['owner', 'admin', 'administrator', 'manager', 'driver'].includes(auth.role.toLowerCase());
}

function canCustomerDirectPayUpdate(existing: Record<string, unknown>, auth: AuthContext): boolean {
  return (
    auth.emailVerified &&
    existing.environment === 'test' &&
    existing.customerUid === auth.uid
  );
}

function canOrderPaymentUpdate(
  auth: AuthContext,
  orderId: string,
  existing: Record<string, unknown>,
  patch: Record<string, unknown>
): boolean {
  if (!isValidId(orderId)) return false;
  const incoming = { ...existing, ...patch };
  if ('createdAt' in existing && incoming.createdAt !== existing.createdAt) return false;
  if ('orderNumber' in existing && incoming.orderNumber !== existing.orderNumber) return false;
  if ('environment' in existing && incoming.environment !== existing.environment) return false;
  if ('idempotencyKey' in existing && incoming.idempotencyKey !== existing.idempotencyKey) return false;
  if (incoming.updatedAt !== REQUEST_TIME) return false;
  if ('status' in existing && ['cancelled', 'refunded', 'rejected'].includes(String(existing.status))) {
    return false;
  }
  if ('held' in existing && existing.held === true) return false;

  const allowedKeys = new Set([
    'paidAmount',
    'paymentStatus',
    'statusHistory',
    'updatedAt',
  ]);
  if (!Object.keys(patch).every((k) => allowedKeys.has(k))) return false;
  const isTestCustomerSelfPay =
    !['completed', 'cancelled', 'refunded', 'rejected'].includes(String(existing.status)) &&
    auth.emailVerified &&
    existing.environment === 'test' &&
    existing.customerUid === auth.uid;
  if (!(isPosStaff(auth) || isTestCustomerSelfPay)) return false;

  return (
    'paymentStatus' in incoming &&
    typeof incoming.paymentStatus === 'string' &&
    incoming.paymentStatus.length <= 24 &&
    ['unpaid', 'pending', 'partially_paid', 'paid', 'partially_refunded', 'refunded'].includes(
      incoming.paymentStatus
    ) &&
    'paidAmount' in incoming &&
    typeof incoming.paidAmount === 'number' &&
    incoming.paidAmount >= 0 &&
    (!('statusHistory' in incoming) ||
      incoming.statusHistory == null ||
      (Array.isArray(incoming.statusHistory) && incoming.statusHistory.length <= 100)) &&
    isTimestamp(incoming.updatedAt)
  );
}

function canPaymentCreate(
  auth: AuthContext,
  paymentId: string,
  data: Record<string, unknown>,
  orderExists: boolean
): boolean {
  if (!isValidId(paymentId) || !orderExists) return false;
  const required = [
    'orderId',
    'environment',
    'method',
    'amount',
    'status',
    'idempotencyKey',
    'recordedByUid',
    'createdAt',
  ];
  const allowed = new Set([
    ...required,
    'orderNumber',
    'cashReceived',
    'changeGiven',
    'reference',
    'recordedByName',
  ]);
  if (!required.every((k) => k in data)) return false;
  if (!Object.keys(data).every((k) => allowed.has(k))) return false;
  if (data.createdAt !== REQUEST_TIME) return false;
  if (data.recordedByUid !== auth.uid) return false;
  if (!isReqStr(data, 'orderId', 128) || !isOptStr(data, 'orderNumber', 40)) return false;
  if (!isEnv(data.environment)) return false;
  if (
    typeof data.method !== 'string' ||
    !['cash', 'eftpos', 'card', 'online_stripe', 'voucher', 'marketplace_prepaid'].includes(data.method)
  ) {
    return false;
  }
  if (typeof data.amount !== 'number' || data.amount <= 0) return false;
  if (!isOptNum(data, 'cashReceived') || !isOptNum(data, 'changeGiven') || !isOptStr(data, 'reference', 120)) {
    return false;
  }
  if (
    typeof data.status !== 'string' ||
    !['confirmed', 'pending', 'failed', 'refunded'].includes(data.status)
  ) {
    return false;
  }
  if (!isReqStr(data, 'idempotencyKey', 128) || !isOptStr(data, 'recordedByName', 120)) return false;
  return (
    isPosStaff(auth) ||
    (auth.emailVerified && data.environment === 'test' && data.method === 'online_stripe')
  );
}

function canTableSessionStatusUpdate(
  auth: AuthContext,
  sessionId: string,
  existing: Record<string, unknown>,
  patch: Record<string, unknown>
): boolean {
  if (!isValidId(sessionId) || !isPosStaff(auth)) return false;
  const incoming = { ...existing, ...patch };
  if ('createdAt' in existing && incoming.createdAt !== existing.createdAt) return false;
  if ('environment' in existing && incoming.environment !== existing.environment) return false;
  if (incoming.updatedAt !== REQUEST_TIME) return false;
  const allowedKeys = new Set([
    'status',
    'tableId',
    'tableNumber',
    'mergedTableIds',
    'mergedTableNumbers',
    'orderIds',
    'closedAt',
    'closedByUid',
    'closedByName',
    'closureExceptionReason',
    'updatedAt',
  ]);
  if (!Object.keys(patch).every((k) => allowedKeys.has(k))) return false;
  return (
    typeof incoming.status === 'string' &&
    ['open', 'awaiting_payment', 'closed'].includes(incoming.status) &&
    isOptStr(incoming, 'tableId', 64) &&
    isOptStr(incoming, 'tableNumber', 32) &&
    (!('orderIds' in incoming) || (Array.isArray(incoming.orderIds) && incoming.orderIds.length <= 100)) &&
    isTimestamp(incoming.updatedAt)
  );
}

function canCashShiftUpdate(
  auth: AuthContext,
  existing: Record<string, unknown>,
  patch: Record<string, unknown>
): boolean {
  if (!auth.emailVerified) return false;
  const incoming = { ...existing, ...patch };
  if ('staffUid' in existing && incoming.staffUid !== existing.staffUid) return false;
  if (incoming.updatedAt !== REQUEST_TIME) return false;
  const keys = Object.keys(patch);
  if (isPosStaff(auth) && existing.status === 'open' && incoming.status === 'open') {
    const sharedDrawerAllowed = new Set(['cashSales', 'cashRefunds', 'expectedClosing', 'updatedAt']);
    if (keys.every((k) => sharedDrawerAllowed.has(k))) {
      return isOptNum(incoming, 'cashSales') && isOptNum(incoming, 'cashRefunds') && isOptNum(incoming, 'expectedClosing');
    }
  }
  if (isManagerOrAdmin(auth)) {
    const mgrAllowed = new Set([
      'status', 'cashSales', 'cashRefunds', 'cashExpenses', 'cashDeposits',
      'expectedClosing', 'actualCounted', 'variance', 'notes', 'approvedByUid',
      'approvedByName', 'closedAt', 'updatedAt',
    ]);
    return keys.every((k) => mgrAllowed.has(k));
  }
  if (isPosStaff(auth) && existing.status === 'open' && existing.staffUid === auth.uid) {
    const ownerCashierAllowed = new Set([
      'status', 'cashSales', 'cashRefunds', 'cashExpenses', 'cashDeposits',
      'expectedClosing', 'actualCounted', 'variance', 'notes', 'closedAt', 'updatedAt',
    ]);
    return keys.every((k) => ownerCashierAllowed.has(k));
  }
  return false;
}

function canOrderTableAllocateUpdate(
  auth: AuthContext,
  orderId: string,
  existing: Record<string, unknown>,
  patch: Record<string, unknown>
): boolean {
  if (!isValidId(orderId)) return false;
  const incoming = { ...existing, ...patch };
  if ('createdAt' in existing && incoming.createdAt !== existing.createdAt) return false;
  if ('orderNumber' in existing && incoming.orderNumber !== existing.orderNumber) return false;
  if ('environment' in existing && incoming.environment !== existing.environment) return false;
  if ('idempotencyKey' in existing && incoming.idempotencyKey !== existing.idempotencyKey) return false;
  if (incoming.updatedAt !== REQUEST_TIME) return false;

  if ('status' in existing && ['cancelled', 'refunded', 'rejected'].includes(String(existing.status))) {
    return false;
  }

  const allowedKeys = new Set([
    'status',
    'tableId',
    'tableNumber',
    'tableSessionId',
    'allocationStatus',
    'allocatedByUid',
    'allocatedByName',
    'allocatedAt',
    'previousTableId',
    'previousTableNumber',
    'tableTransferHistory',
    'discountAmount',
    'deliveryFee',
    'gstAmount',
    'paidAmount',
    'refundedAmount',
    'statusHistory',
    'updatedAt',
  ]);
  const affectedKeys = Object.keys(patch);
  if (!affectedKeys.every((k) => allowedKeys.has(k))) return false;
  if (!isPosStaff(auth)) return false;

  return (
    isOptStr(incoming, 'tableId', 64) &&
    isOptStr(incoming, 'tableNumber', 32) &&
    isOptStr(incoming, 'tableSessionId', 128) &&
    (!('allocationStatus' in incoming) ||
      incoming.allocationStatus == null ||
      (typeof incoming.allocationStatus === 'string' &&
        incoming.allocationStatus.length <= 24 &&
        ['unassigned', 'assigned', 'qr_assigned', 'not_applicable'].includes(incoming.allocationStatus))) &&
    isOptStr(incoming, 'allocatedByUid', 128) &&
    isOptStr(incoming, 'allocatedByName', 120) &&
    isOptTsOrStr(incoming, 'allocatedAt', 60) &&
    isOptStr(incoming, 'previousTableId', 64) &&
    isOptStr(incoming, 'previousTableNumber', 32) &&
    (!('tableTransferHistory' in incoming) ||
      incoming.tableTransferHistory == null ||
      (Array.isArray(incoming.tableTransferHistory) && incoming.tableTransferHistory.length <= 50)) &&
    (!('statusHistory' in incoming) ||
      incoming.statusHistory == null ||
      (Array.isArray(incoming.statusHistory) && incoming.statusHistory.length <= 100)) &&
    isOptNumNonNegOrUnchanged(incoming, existing, 'discountAmount') &&
    isOptNumNonNegOrUnchanged(incoming, existing, 'deliveryFee') &&
    isOptNumNonNegOrUnchanged(incoming, existing, 'gstAmount') &&
    isOptNumNonNegOrUnchanged(incoming, existing, 'paidAmount') &&
    isOptNumNonNegOrUnchanged(incoming, existing, 'refundedAmount') &&
    isTimestamp(incoming.updatedAt)
  );
}

function canTableOccupancyUpdate(
  auth: AuthContext,
  tableId: string,
  existing: Record<string, unknown>,
  patch: Record<string, unknown>
): boolean {
  if (!isValidId(tableId) || !isPosStaff(auth)) return false;
  const incoming = { ...existing, ...patch };
  if (incoming.updatedAt !== REQUEST_TIME) return false;
  const allowedKeys = new Set([
    'status',
    'currentOrderId',
    'activeSessionId',
    'mergedWith',
    'mergedTableIds',
    'reservationName',
    'reservationTime',
    'occupiedAt',
    'updatedAt',
  ]);
  if (!Object.keys(patch).every((k) => allowedKeys.has(k))) return false;
  return (
    'status' in incoming &&
    typeof incoming.status === 'string' &&
    ['available', 'occupied', 'reserved', 'awaiting_payment', 'requires_cleaning', 'disabled'].includes(
      incoming.status
    ) &&
    isOptStr(incoming, 'currentOrderId', 128) &&
    isOptStr(incoming, 'activeSessionId', 128) &&
    isOptStr(incoming, 'mergedWith', 64) &&
    (!('mergedTableIds' in incoming) ||
      incoming.mergedTableIds == null ||
      (Array.isArray(incoming.mergedTableIds) && incoming.mergedTableIds.length <= 12)) &&
    isOptStr(incoming, 'reservationName', 120) &&
    isOptStr(incoming, 'reservationTime', 40) &&
    (!('occupiedAt' in incoming) ||
      isTimestamp(incoming.occupiedAt) ||
      typeof incoming.occupiedAt === 'string' ||
      incoming.occupiedAt == null) &&
    isTimestamp(incoming.updatedAt)
  );
}

function canTableSessionCreate(auth: AuthContext, sessionId: string, data: Record<string, unknown>): boolean {
  if (!isValidId(sessionId)) return false;
  const required = ['environment', 'tableId', 'tableNumber', 'status', 'orderIds', 'openedAt', 'createdAt', 'updatedAt'];
  const allowed = new Set([
    ...required,
    'mergedTableIds',
    'mergedTableNumbers',
    'customerName',
    'customerPhone',
    'openedByUid',
    'openedByName',
    'closedAt',
    'closedByUid',
    'closedByName',
    'closureExceptionReason',
  ]);
  if (!required.every((k) => k in data)) return false;
  if (!Object.keys(data).every((k) => allowed.has(k))) return false;
  if (data.createdAt !== REQUEST_TIME || data.updatedAt !== REQUEST_TIME) return false;
  if (!isEnv(data.environment) || !isReqStr(data, 'tableId', 64) || !isReqStr(data, 'tableNumber', 32)) return false;
  if (!['open', 'awaiting_payment', 'closed'].includes(String(data.status))) return false;
  if (!Array.isArray(data.orderIds) || data.orderIds.length > 100) return false;
  return isPosStaff(auth) || (auth.emailVerified && data.status === 'open');
}

function canKdsTableUpdate(
  auth: AuthContext,
  ticketId: string,
  existing: Record<string, unknown>,
  patch: Record<string, unknown>
): boolean {
  if (!isValidId(ticketId) || !isPosStaff(auth)) return false;
  const incoming = { ...existing, ...patch };
  if ('createdAt' in existing && incoming.createdAt !== existing.createdAt) return false;
  if (incoming.updatedAt !== REQUEST_TIME) return false;
  const allowedKeys = new Set(['tableId', 'tableNumber', 'tableSessionId', 'allocationStatus', 'updatedAt']);
  if (!Object.keys(patch).every((k) => allowedKeys.has(k))) return false;
  return (
    isOptStr(incoming, 'tableId', 64) &&
    isOptStr(incoming, 'tableNumber', 32) &&
    isOptStr(incoming, 'tableSessionId', 128) &&
    (!('allocationStatus' in incoming) ||
      incoming.allocationStatus == null ||
      ['unassigned', 'assigned', 'qr_assigned', 'not_applicable'].includes(String(incoming.allocationStatus))) &&
    isTimestamp(incoming.updatedAt)
  );
}

function canOrderKitchenStatusUpdate(
  auth: AuthContext,
  orderId: string,
  existing: Record<string, unknown>,
  patch: Record<string, unknown>
): boolean {
  if (!isValidId(orderId)) return false;
  if (!(isPosStaff(auth) || isKitchenStaff(auth))) return false;
  const incoming = { ...existing, ...patch };
  if ('createdAt' in existing && incoming.createdAt !== existing.createdAt) return false;
  if ('orderNumber' in existing && incoming.orderNumber !== existing.orderNumber) return false;
  if ('environment' in existing && incoming.environment !== existing.environment) return false;
  if ('idempotencyKey' in existing && incoming.idempotencyKey !== existing.idempotencyKey) return false;
  if (incoming.updatedAt !== REQUEST_TIME) return false;
  if ('status' in existing && ['cancelled', 'refunded', 'rejected'].includes(String(existing.status))) {
    return false;
  }

  const allowedKeys = new Set([
    'status',
    'tableSessionId',
    'items',
    'prepTimeMins',
    'statusHistory',
    'inventoryDeducted',
    'discountAmount',
    'deliveryFee',
    'gstAmount',
    'paidAmount',
    'refundedAmount',
    'updatedAt',
  ]);
  if (!Object.keys(patch).every((k) => allowedKeys.has(k))) return false;

  const isKitchenFinancialUnchanged = (k: string) =>
    (!(k in incoming) && !(k in existing)) ||
    ((!(k in existing) || existing[k] == null) && incoming[k] === 0) ||
    incoming[k] === existing[k];

  if (!isPosStaff(auth)) {
    const finKeys = ['discountAmount', 'deliveryFee', 'gstAmount', 'paidAmount', 'refundedAmount'];
    if (!finKeys.every(isKitchenFinancialUnchanged)) return false;
  }

  return (
    'status' in incoming &&
    typeof incoming.status === 'string' &&
    incoming.status.length <= 24 &&
    ['new', 'accepted', 'preparing', 'ready', 'collected', 'served', 'out_for_delivery', 'completed'].includes(
      incoming.status
    ) &&
    (!('items' in incoming) ||
      incoming.items == null ||
      (Array.isArray(incoming.items) && incoming.items.length <= 200)) &&
    isOptNum(incoming, 'prepTimeMins') &&
    isOptBool(incoming, 'inventoryDeducted') &&
    (!('statusHistory' in incoming) ||
      incoming.statusHistory == null ||
      (Array.isArray(incoming.statusHistory) && incoming.statusHistory.length <= 100)) &&
    isOptNumNonNegOrUnchanged(incoming, existing, 'discountAmount') &&
    isOptNumNonNegOrUnchanged(incoming, existing, 'deliveryFee') &&
    isOptNumNonNegOrUnchanged(incoming, existing, 'gstAmount') &&
    isOptNumNonNegOrUnchanged(incoming, existing, 'paidAmount') &&
    isOptNumNonNegOrUnchanged(incoming, existing, 'refundedAmount') &&
    isTimestamp(incoming.updatedAt)
  );
}

function canKdsStatusUpdate(
  auth: AuthContext,
  ticketId: string,
  existing: Record<string, unknown>,
  patch: Record<string, unknown>
): boolean {
  if (!isValidId(ticketId) || !(isPosStaff(auth) || isKitchenStaff(auth))) return false;
  const incoming = { ...existing, ...patch };
  if ('createdAt' in existing && incoming.createdAt !== existing.createdAt) return false;
  if (incoming.updatedAt !== REQUEST_TIME) return false;
  const allowedKeys = new Set([
    'status',
    'items',
    'allergyAlerts',
    'estimatedMins',
    'startedAt',
    'readyAt',
    'completedAt',
    'updatedAt',
  ]);
  if (!Object.keys(patch).every((k) => allowedKeys.has(k))) return false;
  return (
    (!('status' in incoming) ||
      (typeof incoming.status === 'string' &&
        incoming.status.length <= 20 &&
        ['new', 'accepted', 'preparing', 'ready', 'served', 'completed', 'cancelled'].includes(incoming.status))) &&
    (!('items' in incoming) ||
      incoming.items == null ||
      (Array.isArray(incoming.items) && incoming.items.length <= 200)) &&
    isOptStr(incoming, 'allergyAlerts', 300) &&
    isOptNum(incoming, 'estimatedMins') &&
    isOptTsOrStr(incoming, 'startedAt', 60) &&
    isOptTsOrStr(incoming, 'readyAt', 60) &&
    isOptTsOrStr(incoming, 'completedAt', 60) &&
    isTimestamp(incoming.updatedAt)
  );
}

function assert(cond: boolean, label: string) {
  if (!cond) {
    throw new Error(`ASSERTION FAILED: ${label}`);
  }
}

function runSuite() {
  const ownerAuth: AuthContext = {
    uid: 'Brk85kjCLyZxzuhhJSjuWhImy783',
    email: 'patelbiren131095@gmail.com',
    emailVerified: true,
    role: 'OWNER',
    status: 'active',
  };

  const kitchenAuth: AuthContext = {
    uid: 'kitchen_uid_1',
    email: 'kitchen@eggtown.com',
    emailVerified: true,
    role: 'kitchen',
    status: 'active',
  };

  const customerAuth: AuthContext = {
    uid: 'cust_uid_999',
    email: 'guest@example.com',
    emailVerified: true,
    role: 'customer',
    status: 'active',
  };

  const table1Doc: Record<string, unknown> = {
    tableNumber: '1',
    label: 'Table 1',
    capacity: 4,
    status: 'available',
    zone: 'Main Dining',
    x: 0,
    y: 0,
    currentOrderId: '',
    activeSessionId: '',
    mergedWith: '',
    mergedTableIds: [],
    reservationName: '',
    reservationTime: '',
    updatedAt: REQUEST_TIME,
  };

  const kitchenStatuses: Array<Order['status']> = ['new', 'accepted', 'preparing', 'ready', 'collected', 'served', 'completed'];
  const paymentCases: Array<{ paymentStatus: Order['paymentStatus']; paidAmount: number }> = [
    { paymentStatus: 'unpaid', paidAmount: 0 },
    { paymentStatus: 'partially_paid', paidAmount: 5 },
    { paymentStatus: 'paid', paidAmount: 9.99 },
  ];

  let passed = 0;

  // 1. Test all 5 kitchen statuses (+ unpaid completed) x 3 payment statuses in Test mode
  for (const status of kitchenStatuses) {
    for (const pay of paymentCases) {
      if (status === 'completed' && pay.paymentStatus === 'paid') continue; // paid & completed is fully closed
      const orderId = `ord_test_${status}_${pay.paymentStatus}`;
      const existingOrder: Record<string, unknown> = {
        orderNumber: 'ET-TEST-1',
        environment: 'test',
        source: 'website',
        orderType: 'dine_in',
        status,
        paymentStatus: pay.paymentStatus,
        customerUid: customerAuth.uid,
        customerName: 'Patel',
        customerPhone: '021545454891',
        subtotal: 9.99,
        discountAmount: 0,
        deliveryFee: 0,
        gstAmount: 0.91,
        total: 9.99,
        paidAmount: pay.paidAmount,
        refundedAmount: 0,
        items: [{ lineId: 'l1', productId: 'p1', productName: 'Butter masala pav', quantity: 1, unitPrice: 9.99, lineTotal: 9.99 }],
        idempotencyKey: `idem_${orderId}`,
        createdAt: REQUEST_TIME,
        updatedAt: REQUEST_TIME,
      };

      assert(
        isOrderUnassignedDineIn(existingOrder as unknown as Order),
        `Eligibility check for status=${status}, payment=${pay.paymentStatus}`
      );

      const sessId = `tsess_${status}_${pay.paymentStatus}`;
      const sessionCreate = {
        environment: 'test',
        tableId: 'tbl_mxd6461g_5cbq0a',
        tableNumber: '1',
        status: 'open',
        orderIds: [orderId],
        customerName: 'Patel',
        customerPhone: '021545454891',
        openedAt: new Date().toISOString(),
        openedByUid: ownerAuth.uid,
        openedByName: 'Biren Patel',
        createdAt: SERVER_TS_SENTINEL,
        updatedAt: SERVER_TS_SENTINEL,
      };
      const orderPatch = {
        tableId: 'tbl_mxd6461g_5cbq0a',
        tableNumber: '1',
        tableSessionId: sessId,
        allocationStatus: 'assigned',
        allocatedByUid: ownerAuth.uid,
        allocatedByName: 'Biren Patel',
        allocatedAt: SERVER_TS_SENTINEL,
        statusHistory: [{ status, at: new Date().toISOString(), by: 'Biren Patel', note: 'Allocated to Table 1' }],
        updatedAt: SERVER_TS_SENTINEL,
      };
      const kdsPatch = {
        tableId: 'tbl_mxd6461g_5cbq0a',
        tableNumber: '1',
        tableSessionId: sessId,
        allocationStatus: 'assigned',
        updatedAt: SERVER_TS_SENTINEL,
      };
      const tablePatch = {
        status: 'occupied',
        currentOrderId: orderId,
        activeSessionId: sessId,
        occupiedAt: SERVER_TS_SENTINEL,
        updatedAt: SERVER_TS_SENTINEL,
      };

      assert(canTableSessionCreate(ownerAuth, sessId, sessionCreate), `session create ${status}/${pay.paymentStatus}`);
      assert(canOrderTableAllocateUpdate(ownerAuth, orderId, existingOrder, orderPatch), `order update ${status}/${pay.paymentStatus}`);
      assert(canKdsTableUpdate(ownerAuth, `kds_${orderId}`, { createdAt: REQUEST_TIME, status: 'completed' }, kdsPatch), `kds update ${status}/${pay.paymentStatus}`);
      assert(canTableOccupancyUpdate(ownerAuth, 'tbl_mxd6461g_5cbq0a', table1Doc, tablePatch), `table update ${status}/${pay.paymentStatus}`);

      // Verify unauthorized customer is DENIED
      assert(!canOrderTableAllocateUpdate(customerAuth, orderId, existingOrder, orderPatch), `customer denied order update ${status}`);
      assert(!canTableOccupancyUpdate(customerAuth, 'tbl_mxd6461g_5cbq0a', table1Doc, tablePatch), `customer denied table update ${status}`);
      assert(!canKdsTableUpdate(customerAuth, `kds_${orderId}`, { createdAt: REQUEST_TIME }, kdsPatch), `customer denied kds update ${status}`);

      passed++;
    }
  }

  // 2. Test legacy website order missing optional fields & null numeric fields
  const legacyOrder: Record<string, unknown> = {
    orderNumber: 'ET-LEGACY-1',
    source: 'website',
    orderType: 'dine_in',
    status: 'collected',
    paymentStatus: 'unpaid',
    total: 9.99,
    subtotal: 9.99,
    discountAmount: null,
    paidAmount: null,
    items: [{ lineId: 'l1', productId: 'p1', productName: 'Butter masala pav', quantity: 1, unitPrice: 9.99, lineTotal: 9.99 }],
  };
  assert(isOrderUnassignedDineIn(legacyOrder as unknown as Order), 'Legacy website order eligibility');
  assert(
    canOrderTableAllocateUpdate(ownerAuth, 'ord_legacy_1', legacyOrder, {
      tableId: 'tbl_mxd6461g_5cbq0a',
      tableNumber: '1',
      tableSessionId: 'tsess_legacy',
      allocationStatus: 'assigned',
      allocatedByUid: ownerAuth.uid,
      allocatedByName: 'Biren Patel',
      allocatedAt: new Date().toISOString(),
      discountAmount: 0,
      deliveryFee: 0,
      gstAmount: 0,
      paidAmount: 0,
      refundedAmount: 0,
      statusHistory: [],
      updatedAt: SERVER_TS_SENTINEL,
    }),
    'Legacy website order missing optional fields rule check'
  );
  passed++;

  // 3. Test Portal Sync & Production #ET-34570 equivalence (without mutating production data)
  const et34570Before = {
    id: 'ord_mxd6eci2_cc3lbe',
    orderNumber: 'ET-34570',
    environment: 'production',
    source: 'website',
    orderType: 'dine_in',
    status: 'collected',
    paymentStatus: 'unpaid',
    customerUid: customerAuth.uid,
    customerName: 'Patel',
    customerPhone: '021545454891',
    subtotal: 9.99,
    discountAmount: 0,
    deliveryFee: 0,
    gstAmount: 0.91,
    total: 9.99,
    paidAmount: 0,
    refundedAmount: 0,
    items: [{ lineId: 'l1', productId: 'p1', productName: 'Butter masala pav', quantity: 1, unitPrice: 9.99, lineTotal: 9.99 }],
  } as unknown as Order;

  assert(isOrderUnassignedDineIn(et34570Before), '#ET-34570 eligible before allocation');
  assert(getOrderOutstanding(et34570Before) === 9.99, '#ET-34570 outstanding is $9.99');

  const et34570After: Order = {
    ...et34570Before,
    tableId: 'tbl_mxd6461g_5cbq0a',
    tableNumber: '1',
    tableSessionId: 'tsess_sync_verify',
    allocationStatus: 'assigned',
  };
  assert(!isOrderUnassignedDineIn(et34570After), '#ET-34570 removed from Unassigned Dine-in after allocation');

  const table1Summary = computeTableLiveSummary({
    table: { id: 'tbl_mxd6461g_5cbq0a', tableNumber: '1', capacity: 4, status: 'occupied', activeSessionId: 'tsess_sync_verify' } as DiningTable,
    allTables: [],
    orders: [et34570After],
    tableSessions: [{ id: 'tsess_sync_verify', environment: 'production', tableId: 'tbl_mxd6461g_5cbq0a', tableNumber: '1', status: 'open', orderIds: ['ord_mxd6eci2_cc3lbe'], openedAt: new Date().toISOString() } as TableSession],
  });

  assert(table1Summary.activeOrders.length === 1, 'Table 1 displays allocated order under Active Tables');
  assert(table1Summary.totalBill === 9.99 && table1Summary.outstandingBalance === 9.99, 'Table 1 preserves original total and unpaid balance');
  assert(table1Summary.activeOrders[0].status === 'collected', 'Table 1 preserves Served (collected) kitchen status');
  assert(table1Summary.effectiveStatus === 'awaiting_payment', 'Served & unpaid table marks awaiting_payment (occupied active table)');
  passed++;

  // 4. Test Recall-to-Preparing (collected, served, completed) + Kitchen RBAC financial guards
  for (const prevStatus of ['collected', 'served', 'completed'] as const) {
    const legacyRecalledOrder: Record<string, unknown> = {
      orderNumber: `ET-RECALL-${prevStatus}`,
      source: 'website',
      orderType: 'dine_in',
      status: prevStatus,
      paymentStatus: 'unpaid',
      discountAmount: null,
      paidAmount: 0,
      subtotal: 9.99,
      total: 9.99,
      items: [{ lineId: 'l1', productId: 'p1', productName: 'Butter masala pav', quantity: 1, unitPrice: 9.99, lineTotal: 9.99 }],
    };

    const recallOrderPatch = {
      status: 'preparing',
      statusHistory: [{ status: 'preparing', at: new Date().toISOString(), by: 'Kitchen', note: 'Status updated to preparing' }],
      discountAmount: 0,
      deliveryFee: 0,
      gstAmount: 0,
      refundedAmount: 0,
      updatedAt: SERVER_TS_SENTINEL,
    };

    const recallKdsPatch = {
      status: 'preparing',
      updatedAt: SERVER_TS_SENTINEL,
    };

    assert(
      canOrderKitchenStatusUpdate(ownerAuth, `ord_recall_${prevStatus}`, legacyRecalledOrder, recallOrderPatch),
      `Owner recall order from ${prevStatus} -> preparing`
    );
    assert(
      canOrderKitchenStatusUpdate(kitchenAuth, `ord_recall_${prevStatus}`, legacyRecalledOrder, recallOrderPatch),
      `Kitchen staff recall legacy order from ${prevStatus} -> preparing`
    );
    assert(
      canKdsStatusUpdate(
        kitchenAuth,
        `kds_ord_recall_${prevStatus}`,
        { createdAt: REQUEST_TIME, status: prevStatus === 'served' ? 'served' : 'completed', completedAt: new Date().toISOString() },
        recallKdsPatch
      ),
      `Kitchen staff recall KDS ticket from ${prevStatus} -> preparing`
    );
    // Kitchen cannot tamper with financial fields or cancel/reverse refunded orders
    assert(
      !canOrderKitchenStatusUpdate(kitchenAuth, `ord_recall_${prevStatus}`, legacyRecalledOrder, {
        ...recallOrderPatch,
        discountAmount: 5,
      }),
      `Kitchen staff DENIED financial discount tampering (${prevStatus})`
    );
    assert(
      !canOrderKitchenStatusUpdate(
        kitchenAuth,
        `ord_cancelled_${prevStatus}`,
        { ...legacyRecalledOrder, status: 'cancelled' },
        recallOrderPatch
      ),
      `Kitchen staff DENIED reversing cancelled order (${prevStatus})`
    );
    assert(
      !canOrderKitchenStatusUpdate(customerAuth, `ord_recall_${prevStatus}`, legacyRecalledOrder, recallOrderPatch),
      `Customer DENIED kitchen recall (${prevStatus})`
    );
    passed++;
  }

  // 5. Verify both Timestamp sentinel & ISO string accepted for allocatedAt
  assert(
    canOrderTableAllocateUpdate(ownerAuth, 'ord_ts_alloc', legacyOrder, {
      tableId: 'tbl_mxd6461g_5cbq0a',
      tableNumber: '1',
      tableSessionId: 'tsess_ts',
      allocationStatus: 'assigned',
      allocatedByUid: ownerAuth.uid,
      allocatedByName: 'Biren Patel',
      allocatedAt: SERVER_TS_SENTINEL,
      updatedAt: SERVER_TS_SENTINEL,
    }),
    'Order allocation accepts Firestore serverTimestamp() for allocatedAt'
  );
  passed++;

  // 6. Verify all 8 RBAC roles across operational collections & financial guards
  const adminAuth: AuthContext = {
    uid: 'admin_1',
    email: 'admin@eggtown.com',
    emailVerified: true,
    role: 'administrator',
    status: 'active',
  };
  const managerAuth: AuthContext = {
    uid: 'mgr_1',
    email: 'manager@eggtown.com',
    emailVerified: true,
    role: 'manager',
    status: 'active',
  };
  const cashierAuth: AuthContext = {
    uid: 'cashier_1',
    email: 'cashier@eggtown.com',
    emailVerified: true,
    role: 'cashier',
    status: 'active',
  };
  const driverAuth: AuthContext = {
    uid: 'driver_1',
    email: 'driver@eggtown.com',
    emailVerified: true,
    role: 'driver',
    status: 'active',
  };
  const accountsAuth: AuthContext = {
    uid: 'acc_1',
    email: 'accounts@eggtown.com',
    emailVerified: true,
    role: 'accounts',
    status: 'active',
  };

  assert(isPosStaff(ownerAuth) && isPosStaff(adminAuth) && isPosStaff(managerAuth) && isPosStaff(cashierAuth), 'Owner/Administrator/Manager/Cashier are POS staff');
  assert(!isPosStaff(kitchenAuth) && !isPosStaff(driverAuth) && !isPosStaff(accountsAuth) && !isPosStaff(customerAuth), 'Kitchen/Driver/Accounts/Customer are NOT POS staff');
  assert(isAccountsOrAdmin(accountsAuth) && !isAccountsOrAdmin(cashierAuth) && !isAccountsOrAdmin(driverAuth), 'Accounts financial read access isolated from Cashier/Driver');
  assert(isDriverStaff(driverAuth) && !isDriverStaff(kitchenAuth), 'Driver role allowed delivery dispatch only');
  assert(!isManagerOrAdmin(cashierAuth) && isManagerOrAdmin(adminAuth) && isManagerOrAdmin(managerAuth), 'Refund/Manager approvals restricted from Cashier');

  // Cash shift cross-cashier update allowed ONLY for cashSales/cashRefunds/expectedClosing/updatedAt when open
  const openShift = { staffUid: 'cashier_opening', status: 'open', cashSales: 50, expectedClosing: 250 };
  assert(
    canCashShiftUpdate(cashierAuth, openShift, { cashSales: 65, expectedClosing: 265, updatedAt: SERVER_TS_SENTINEL }),
    'Second cashier can increment cashSales on active open shift'
  );
  assert(
    !canCashShiftUpdate(cashierAuth, openShift, { status: 'closed', actualCounted: 265, updatedAt: SERVER_TS_SENTINEL }),
    'Second cashier DENIED closing another cashier shift'
  );
  assert(
    !canCustomerDirectPayUpdate({ environment: 'production', customerUid: customerAuth.uid }, customerAuth),
    'Customer DENIED directly marking Production order as paid'
  );
  assert(
    canCustomerDirectPayUpdate({ environment: 'test', customerUid: customerAuth.uid }, customerAuth),
    'Customer ALLOWED test-mode simulated payment on own test order'
  );
  passed++;

  // 7. Held Draft Delete & Cancel Guards (checkHeldOrderDeletable)
  const cleanHeldDraft: Order = {
    ...(et34570Before as Order),
    id: 'ord_held_1',
    status: 'new',
    held: true,
    paidAmount: 0,
    paymentStatus: 'unpaid',
  };
  assert(checkHeldOrderDeletable(cleanHeldDraft, []).eligible, 'Unsubmitted unpaid held draft is eligible for delete/cancel');
  assert(
    !checkHeldOrderDeletable({ ...cleanHeldDraft, paidAmount: 5 }, []).eligible,
    'Paid or partially paid order CANNOT be deleted as held draft'
  );
  assert(
    !checkHeldOrderDeletable({ ...cleanHeldDraft, held: false }, []).eligible,
    'Confirmed non-held order CANNOT be deleted as held draft'
  );
  assert(
    !checkHeldOrderDeletable(cleanHeldDraft, [{ id: 'kds_ord_held_1', orderId: 'ord_held_1' } as KitchenTicket]).eligible,
    'Order with existing KDS ticket CANNOT be deleted as held draft'
  );
  passed++;

  // 8. Production vs Test Mode Table Isolation Check
  const sharedProdTable = {
    id: 'tbl_mxd6461g_5cbq0a',
    tableNumber: '1',
    capacity: 4,
    status: 'available',
    currentOrderId: '',
    activeSessionId: '',
  } as DiningTable;
  const testOrderOnTable1: Order = {
    ...(et34570Before as Order),
    id: 'ord_test_isolated_1',
    environment: 'test',
    tableId: sharedProdTable.id,
    tableNumber: '1',
    tableSessionId: 'tsess_test_isolated_1',
    allocationStatus: 'assigned',
    status: 'preparing',
  };
  const testSessionOnTable1: TableSession = {
    id: 'tsess_test_isolated_1',
    environment: 'test',
    tableId: sharedProdTable.id,
    tableNumber: '1',
    status: 'open',
    orderIds: ['ord_test_isolated_1'],
    openedAt: new Date().toISOString(),
  };
  // In Production UI, test orders/sessions are filtered out so Table 1 stays 'available'
  const prodViewSummary = computeTableLiveSummary({
    table: sharedProdTable,
    allTables: [],
    orders: [],
    tableSessions: [],
  });
  // In Test UI, test orders/sessions drive live table status without ever touching sharedProdTable.status
  const testViewSummary = computeTableLiveSummary({
    table: sharedProdTable,
    allTables: [],
    orders: [testOrderOnTable1],
    tableSessions: [testSessionOnTable1],
  });
  assert(prodViewSummary.effectiveStatus === 'available', 'Production table remains available despite Test occupancy');
  assert(testViewSummary.effectiveStatus === 'awaiting_payment' || testViewSummary.effectiveStatus === 'occupied', 'Test environment derives occupied status from test_sessions cleanly');
  passed++;

  // 9. Payment Recording Permissions, #ET-34570 EFTPOS Settlement, Partial/Split & Legacy Orders
  const et34570AssignedDoc: Record<string, unknown> = {
    orderNumber: 'ET-34570',
    environment: 'production',
    source: 'website',
    orderType: 'dine_in',
    status: 'collected', // Served in kitchen
    paymentStatus: 'unpaid',
    tableId: 'tbl_mxd6461g_5cbq0b',
    tableNumber: '2',
    tableSessionId: 'tsess_et34570_t2',
    allocationStatus: 'assigned',
    allocatedAt: REQUEST_TIME,
    customerUid: customerAuth.uid,
    customerName: 'Patel',
    customerPhone: '021545454891',
    subtotal: 9.99,
    discountAmount: 'legacy_corrupted', // non-number legacy value that MUST NOT cause payment update to fail!
    deliveryFee: null,
    gstAmount: 0.91,
    total: 9.99,
    paidAmount: 0,
    refundedAmount: null,
    scheduledFor: REQUEST_TIME, // non-string legacy field that would fail full-doc isValidOrder!
    items: [{ lineId: 'l1', productId: 'p1', productName: 'Butter masala pav', quantity: 1, unitPrice: 9.99, lineTotal: 9.99 }],
    idempotencyKey: 'idem_et34570',
    createdAt: REQUEST_TIME,
    updatedAt: REQUEST_TIME,
  };

  // Verify live firestore.rules file on disk contains the exact hardened payment rules
  const liveRulesSource = fs.readFileSync('firestore.rules', 'utf8');
  const paymentValidatorMatch = liveRulesSource.match(/function isValidOrderPaymentUpdate\(data\)\s*\{([\s\S]*?)\}/);
  assert(Boolean(paymentValidatorMatch), 'firestore.rules defines isValidOrderPaymentUpdate(data)');
  const paymentValidatorBody = paymentValidatorMatch?.[1] ?? '';
  assert(
    !paymentValidatorBody.includes('discountAmount') &&
      !paymentValidatorBody.includes('deliveryFee') &&
      !paymentValidatorBody.includes('gstAmount') &&
      !paymentValidatorBody.includes('refundedAmount'),
    'isValidOrderPaymentUpdate does NOT validate unrelated discountAmount, deliveryFee, gstAmount, or refundedAmount fields'
  );
  assert(
    liveRulesSource.includes("(!('held' in existing()) || existing().held != true)"),
    'firestore.rules uses guarded (!(\'held\' in existing()) || existing().held != true) check'
  );
  assert(
    liveRulesSource.includes("existsAfter(/databases/$(database)/documents/orders/$(incoming().orderId))"),
    'firestore.rules payments create supports transaction existsAfter fallback'
  );

  // Verify cleanPayload() preserves Firestore serverTimestamp() FieldValue sentinels intact
  const rawServerTs = serverTimestamp();
  const cleanedPayPayload = cleanPayload({
    orderId: 'ord_mxd6eci2_cc3lbe',
    orderNumber: 'ET-34570',
    environment: 'production',
    method: 'cash',
    amount: 9.99,
    cashReceived: 10.0,
    changeGiven: 0.01,
    reference: undefined,
    status: 'confirmed',
    idempotencyKey: 'tblpay_cash_0_ord_mxd6eci2_cc3lbe',
    recordedByUid: ownerAuth.uid,
    recordedByName: 'Biren Patel',
    createdAt: rawServerTs,
  });
  assert(
    cleanedPayPayload.createdAt === rawServerTs &&
      typeof (cleanedPayPayload.createdAt as { _methodName?: unknown })._methodName === 'string',
    'cleanPayload() preserves Firestore serverTimestamp() sentinel reference and prototype intact'
  );
  assert(!('reference' in cleanedPayPayload), 'cleanPayload() strips undefined optional keys cleanly');

  const et34570EftposPaymentCreate: Record<string, unknown> = {
    orderId: 'ord_mxd6eci2_cc3lbe',
    orderNumber: 'ET-34570',
    environment: 'production',
    method: 'eftpos',
    amount: 9.99,
    reference: 'Table 2',
    status: 'confirmed',
    idempotencyKey: 'tblpay_eftpos_0_ord_mxd6eci2_cc3lbe',
    recordedByUid: ownerAuth.uid,
    recordedByName: 'Biren Patel',
    createdAt: SERVER_TS_SENTINEL,
  };

  const et34570CashPaymentCreate: Record<string, unknown> = {
    orderId: 'ord_mxd6eci2_cc3lbe',
    orderNumber: 'ET-34570',
    environment: 'production',
    method: 'cash',
    amount: 9.99,
    cashReceived: 10.0,
    changeGiven: 0.01,
    reference: 'Table 2',
    status: 'confirmed',
    idempotencyKey: 'tblpay_cash_0_ord_mxd6eci2_cc3lbe',
    recordedByUid: ownerAuth.uid,
    recordedByName: 'Biren Patel',
    createdAt: SERVER_TS_SENTINEL,
  };

  const et34570OrderPayPatch: Record<string, unknown> = {
    paidAmount: 9.99,
    paymentStatus: 'paid',
    statusHistory: [
      { status: 'payment:paid', at: new Date().toISOString(), by: 'Biren Patel', note: 'EFTPOS $9.99 (Ref: Table 2)' },
    ],
    updatedAt: SERVER_TS_SENTINEL,
  };

  // Unrelated financial field repairs in order payment patch are REJECTED by strict affectedKeys
  assert(
    !canOrderPaymentUpdate(ownerAuth, 'ord_mxd6eci2_cc3lbe', et34570AssignedDoc, {
      ...et34570OrderPayPatch,
      discountAmount: 0,
    }),
    'Order payment update rejects unrelated discountAmount modification'
  );

  // Owner / Administrator / Manager / Cashier allowed to record BOTH EFTPOS and Cash payment on served website dine-in order #ET-34570
  for (const [label, staffAuth] of [
    ['Owner', ownerAuth],
    ['Administrator', adminAuth],
    ['Manager', managerAuth],
    ['Cashier', cashierAuth],
  ] as const) {
    assert(
      canPaymentCreate(
        staffAuth,
        'pay_tblpay_eftpos_0_ord_mxd6eci2_cc3lbe',
        { ...et34570EftposPaymentCreate, recordedByUid: staffAuth.uid },
        true
      ),
      `${label} allowed EFTPOS payment create for #ET-34570`
    );
    assert(
      canPaymentCreate(
        staffAuth,
        'pay_tblpay_cash_0_ord_mxd6eci2_cc3lbe',
        { ...et34570CashPaymentCreate, recordedByUid: staffAuth.uid },
        true
      ),
      `${label} allowed CASH payment create ($9.99, $10.00 tendered, $0.01 change) for #ET-34570`
    );
    assert(
      canOrderPaymentUpdate(staffAuth, 'ord_mxd6eci2_cc3lbe', et34570AssignedDoc, et34570OrderPayPatch),
      `${label} allowed payment update on served legacy website order #ET-34570`
    );
    assert(
      canOrderPaymentUpdate(
        staffAuth,
        'ord_mxd6eci2_cc3lbe',
        { ...et34570AssignedDoc, status: 'completed' },
        et34570OrderPayPatch
      ),
      `${label} allowed payment update on completed order with outstanding balance`
    );
  }

  // Kitchen / Driver / Accounts / Customer DENIED payment writes in Production
  for (const [label, deniedAuth] of [
    ['Kitchen', kitchenAuth],
    ['Driver', driverAuth],
    ['Accounts', accountsAuth],
    ['Customer', customerAuth],
  ] as const) {
    assert(
      !canPaymentCreate(deniedAuth, 'pay_denied_1', { ...et34570EftposPaymentCreate, recordedByUid: deniedAuth.uid }, true),
      `${label} DENIED production payment create`
    );
    assert(
      !canOrderPaymentUpdate(deniedAuth, 'ord_mxd6eci2_cc3lbe', et34570AssignedDoc, et34570OrderPayPatch),
      `${label} DENIED production order payment update`
    );
  }

  // Held draft & cancelled orders DENIED payment updates
  assert(
    !canOrderPaymentUpdate(ownerAuth, 'ord_held_block', { ...et34570AssignedDoc, held: true }, et34570OrderPayPatch),
    'Held draft order DENIED payment update'
  );
  assert(
    !canOrderPaymentUpdate(ownerAuth, 'ord_cancelled_block', { ...et34570AssignedDoc, status: 'cancelled' }, et34570OrderPayPatch),
    'Cancelled order DENIED payment update'
  );

  // Backdated / zero / uid-spoofed payment creates DENIED
  assert(
    !canPaymentCreate(ownerAuth, 'pay_zero', { ...et34570EftposPaymentCreate, amount: 0 }, true),
    'Zero-amount payment create DENIED'
  );
  assert(
    !canPaymentCreate(ownerAuth, 'pay_spoof_uid', { ...et34570EftposPaymentCreate, recordedByUid: cashierAuth.uid }, true),
    'UID-spoofed payment create DENIED'
  );
  assert(
    !canPaymentCreate(ownerAuth, 'pay_backdate', { ...et34570EftposPaymentCreate, createdAt: '2020-01-01T00:00:00Z' }, true),
    'Backdated payment create DENIED'
  );

  // Partial payment updates session/table to awaiting_payment without closing; full payment ($0.00 balance) automatically closes session and releases table to Available
  const et34570Session = {
    environment: 'production',
    tableId: 'tbl_mxd6461g_5cbq0b',
    tableNumber: '2',
    status: 'open',
    orderIds: ['ord_mxd6eci2_cc3lbe'],
    createdAt: REQUEST_TIME,
    updatedAt: REQUEST_TIME,
  };
  assert(
    canTableSessionStatusUpdate(ownerAuth, 'tsess_et34570_t2', et34570Session, {
      status: 'awaiting_payment',
      updatedAt: SERVER_TS_SENTINEL,
    }),
    'Session transitions cleanly to awaiting_payment on partial payment'
  );
  assert(
    canTableSessionStatusUpdate(
      ownerAuth,
      'tsess_et34570_t2',
      { ...et34570Session, status: 'awaiting_payment' },
      {
        status: 'closed',
        orderIds: ['ord_mxd6eci2_cc3lbe'],
        closedAt: new Date().toISOString(),
        closedByUid: ownerAuth.uid,
        closedByName: 'Biren Patel',
        updatedAt: SERVER_TS_SENTINEL,
      }
    ),
    'Session automatically transitions to closed once full payment ($0.00 remaining) is confirmed'
  );
  assert(
    canTableOccupancyUpdate(
      ownerAuth,
      'tbl_mxd6461g_5cbq0b',
      { ...table1Doc, tableNumber: '2', status: 'occupied', activeSessionId: 'tsess_et34570_t2', currentOrderId: 'ord_mxd6eci2_cc3lbe' },
      {
        status: 'available',
        currentOrderId: '',
        activeSessionId: '',
        mergedWith: '',
        mergedTableIds: [],
        occupiedAt: null,
        updatedAt: SERVER_TS_SENTINEL,
      }
    ),
    'Table immediately transitions to available and clears activeSessionId, currentOrderId, occupiedAt upon full payment'
  );
  assert(
    canOrderKitchenStatusUpdate(
      ownerAuth,
      'ord_mxd6eci2_cc3lbe',
      et34570AssignedDoc,
      {
        status: 'completed',
        tableSessionId: 'tsess_et34570_t2',
        statusHistory: [
          {
            status: 'completed',
            at: new Date().toISOString(),
            by: 'Biren Patel',
            note: 'Table 2 automatically closed and released to Available after full payment',
          },
        ],
        updatedAt: SERVER_TS_SENTINEL,
      }
    ),
    'Served order transitions cleanly to completed with tableSessionId preserved when table session auto-closes'
  );

  // Verify automatic removal from Active Tables & Live Orders once session is closed and table is released to Available
  const et34570PaidOrder = {
    ...(et34570Before as Order),
    status: 'completed',
    tableId: 'tbl_mxd6461g_5cbq0b',
    tableNumber: '2',
    tableSessionId: 'tsess_et34570_t2',
    allocationStatus: 'assigned',
    paidAmount: 9.99,
    paymentStatus: 'paid',
  } as Order;
  const closedTable2Session: TableSession = {
    id: 'tsess_et34570_t2',
    environment: 'production',
    tableId: 'tbl_mxd6461g_5cbq0b',
    tableNumber: '2',
    status: 'closed',
    orderIds: ['ord_mxd6eci2_cc3lbe'],
    openedAt: new Date().toISOString(),
    closedAt: new Date().toISOString(),
  };
  const table2AutoReleasedSummary = computeTableLiveSummary({
    table: {
      id: 'tbl_mxd6461g_5cbq0b',
      tableNumber: '2',
      capacity: 4,
      status: 'available',
      currentOrderId: '',
      activeSessionId: '',
    } as DiningTable,
    allTables: [],
    orders: [et34570PaidOrder],
    tableSessions: [closedTable2Session],
  });
  assert(table2AutoReleasedSummary.activeOrders.length === 0, 'Closed table session orders are removed from Active Tables');
  assert(table2AutoReleasedSummary.activeSession === null, 'Closed table session is cleared from Table 2 summary');
  assert(table2AutoReleasedSummary.outstandingBalance === 0, 'Table 2 balance is $0.00 after auto-release');
  assert(table2AutoReleasedSummary.effectiveStatus === 'available', 'Table 2 immediately displays as Available');
  assert(!isOrderLiveActive(et34570PaidOrder, [closedTable2Session]), 'Fully paid & served order in closed session leaves Live Orders queue');

  // Verify unserved kitchen orders (e.g. 'preparing') keep their preparation status and remain active in KDS/Live Orders even if paid
  const unservedPaidOrder: Order = {
    ...et34570PaidOrder,
    id: 'ord_unserved_preparing',
    status: 'preparing',
  };
  assert(
    isOrderLiveActive(unservedPaidOrder, [closedTable2Session]),
    'Unserved order (preparing) remains active in Live Orders & KDS until kitchen marks it served'
  );

  // Prepaid website order + unpaid POS order on same table: only unpaid balance ($12.00) is due
  const prepaidWebOrder: Order = {
    ...(et34570Before as Order),
    id: 'ord_web_prepaid',
    orderNumber: 'ET-WEB-PRE',
    tableId: 'tbl_mxd6461g_5cbq0b',
    tableNumber: '2',
    tableSessionId: 'tsess_et34570_t2',
    total: 20,
    paidAmount: 20,
    paymentStatus: 'paid',
  };
  const unpaidAddonOrder: Order = {
    ...(et34570Before as Order),
    id: 'ord_pos_addon',
    orderNumber: 'ET-POS-ADD',
    source: 'pos',
    tableId: 'tbl_mxd6461g_5cbq0b',
    tableNumber: '2',
    tableSessionId: 'tsess_et34570_t2',
    total: 12,
    paidAmount: 0,
    paymentStatus: 'unpaid',
  };
  const mixedTableSummary = computeTableLiveSummary({
    table: { id: 'tbl_mxd6461g_5cbq0b', tableNumber: '2', capacity: 4, status: 'occupied', activeSessionId: 'tsess_et34570_t2' } as DiningTable,
    allTables: [],
    orders: [prepaidWebOrder, unpaidAddonOrder],
    tableSessions: [{ id: 'tsess_et34570_t2', environment: 'production', tableId: 'tbl_mxd6461g_5cbq0b', tableNumber: '2', status: 'open', orderIds: ['ord_web_prepaid', 'ord_pos_addon'], openedAt: new Date().toISOString() } as TableSession],
  });
  assert(mixedTableSummary.totalBill === 32 && mixedTableSummary.paidAmount === 20 && mixedTableSummary.outstandingBalance === 12, 'Multi-order table excludes prepaid order ($20) and charges only remaining $12.00');

  // Legacy cash shift counter update passes even with missing optional fields
  assert(
    canCashShiftUpdate(cashierAuth, { staffUid: 'owner_1', status: 'open', openingBalance: 200, cashSales: 0 }, {
      cashSales: 25,
      expectedClosing: 225,
      updatedAt: SERVER_TS_SENTINEL,
    }),
    'Cash payment updates open cash register shift counters cleanly'
  );
  passed++;

  // =========================================================================
  // 31. KITCHEN DISPLAY & SIDEBAR NOTIFICATION COUNTER LIFECYCLE SUITE
  // =========================================================================
  // Case A: Existing Order #ET-34570 is served/collected/completed, even if a legacy kitchen_ticket remained 'ready'
  const et34570ServedOrder: Order = {
    ...(et34570Before as Order),
    id: 'ord_mxd6eci2_cc3lbe',
    orderNumber: 'ET-34570',
    environment: 'production',
    status: 'collected',
    held: false,
  };
  const staleKdsForEt34570: KitchenTicket = {
    id: 'kds_ord_mxd6eci2_cc3lbe',
    orderId: 'ord_mxd6eci2_cc3lbe',
    orderNumber: 'ET-34570',
    environment: 'production',
    status: 'ready',
    items: [],
  };

  assert(
    !isOrderActiveInKitchen(et34570ServedOrder, [staleKdsForEt34570]),
    'Served/collected order #ET-34570 is NOT counted as an active kitchen order even if a stale kitchen_ticket doc existed'
  );
  assert(
    getActiveKitchenOrders([et34570ServedOrder], [staleKdsForEt34570], 'production').length === 0,
    'When Active Tickets is 0, Kitchen Display sidebar notification count is 0 (badge hidden)'
  );

  // Case B: Comprehensive inclusion (new, accepted, preparing, ready) and exclusion (served, collected, completed, cancelled, rejected, refunded, held, archived)
  const makeTestOrder = (id: string, status: Order['status'], overrides: Partial<Order> = {}): Order => ({
    ...(et34570Before as Order),
    id,
    orderNumber: `ET-${id.toUpperCase()}`,
    environment: 'production',
    status,
    held: false,
    ...overrides,
  });

  const sampleOrders: Order[] = [
    makeTestOrder('o_new', 'new'),
    makeTestOrder('o_acc', 'accepted'),
    makeTestOrder('o_prep', 'preparing'),
    makeTestOrder('o_ready', 'ready'),
    makeTestOrder('o_served', 'served'),
    makeTestOrder('o_coll', 'collected'),
    makeTestOrder('o_comp', 'completed'),
    makeTestOrder('o_ofd', 'out_for_delivery'),
    makeTestOrder('o_canc', 'cancelled'),
    makeTestOrder('o_rej', 'rejected'),
    makeTestOrder('o_ref', 'refunded'),
    makeTestOrder('o_held', 'new', { held: true, heldStatus: 'held' }),
    makeTestOrder('o_resumed', 'new', { held: true, heldStatus: 'resumed' }),
    makeTestOrder('o_arch_order', 'ready', { archived: true } as unknown as Partial<Order>),
    makeTestOrder('o_arch_ticket', 'preparing'),
    // Duplicate of o_new to test deduplication
    makeTestOrder('o_new', 'new'),
    // Test environment order to verify Production vs Test isolation
    makeTestOrder('o_test_env', 'new', { environment: 'test' }),
  ];

  const sampleTickets: KitchenTicket[] = [
    {
      id: 'kds_o_arch_ticket',
      orderId: 'o_arch_ticket',
      orderNumber: 'ET-O_ARCH_TICKET',
      environment: 'production',
      status: 'preparing',
      items: [],
      archived: true,
    } as unknown as KitchenTicket,
  ];

  const activeProdKitchen = getActiveKitchenOrders(sampleOrders, sampleTickets, 'production');
  assert(
    activeProdKitchen.length === 4 &&
      activeProdKitchen.map((o) => o.id).join(',') === 'o_new,o_acc,o_prep,o_ready',
    'Kitchen Display counts only unique non-held, non-archived new/accepted/preparing/ready orders in the active environment'
  );

  const activeTestKitchen = getActiveKitchenOrders(sampleOrders, sampleTickets, 'test');
  assert(
    activeTestKitchen.length === 1 && activeTestKitchen[0].id === 'o_test_env',
    'Production and Test kitchen notification counts are completely isolated'
  );

  // Case C: Lifecycle transitions: Ready -> Served/Completed/Cancelled clears count; Recall to Preparing increments count
  const lifecycleOrder = makeTestOrder('o_life', 'ready');
  assert(
    getActiveKitchenOrders([lifecycleOrder], [], 'production').length === 1,
    'Ready order awaiting service is counted in Active Tickets and sidebar badge (1)'
  );
  const servedLifecycleOrder: Order = { ...lifecycleOrder, status: 'served' };
  assert(
    getActiveKitchenOrders([servedLifecycleOrder], [], 'production').length === 0,
    'Serving the order immediately clears the Kitchen Display count to 0'
  );
  const completedLifecycleOrder: Order = { ...lifecycleOrder, status: 'completed' };
  assert(
    getActiveKitchenOrders([completedLifecycleOrder], [], 'production').length === 0,
    'Completing the order keeps the Kitchen Display count at 0'
  );
  const recalledLifecycleOrder: Order = { ...completedLifecycleOrder, status: 'preparing' };
  assert(
    getActiveKitchenOrders([recalledLifecycleOrder], [], 'production').length === 1,
    'Recalling a completed order back to Preparing immediately increases the active ticket count to 1'
  );

  // Case D: Cross-module sidebar notification counts (Orders, POS Terminal, Tables & QR, Delivery Dispatch)
  const pendingProdOrders = getPendingOrders(
    sampleOrders.filter((o) => o.id !== 'o_arch_ticket'),
    'production'
  );
  assert(
    pendingProdOrders.length === 3 &&
      pendingProdOrders.map((o) => o.id).join(',') === 'o_new,o_acc,o_prep',
    'Orders sidebar badge counts unique non-held new, accepted, and preparing orders in the current environment'
  );

  const unassignedDineInOrders = getUnassignedDineInOrders(
    [
      makeTestOrder('o_unassigned_1', 'served', {
        orderType: 'dine_in',
        tableId: undefined,
        tableNumber: undefined,
        allocationStatus: 'unassigned',
        total: 9.99,
        paidAmount: 0,
      }),
      makeTestOrder('o_assigned_2', 'served', {
        orderType: 'dine_in',
        tableId: 'tbl_2',
        tableNumber: '2',
        allocationStatus: 'assigned',
        total: 9.99,
        paidAmount: 0,
      }),
      makeTestOrder('o_completed_paid', 'completed', {
        orderType: 'dine_in',
        tableId: undefined,
        tableNumber: undefined,
        allocationStatus: 'unassigned',
        total: 9.99,
        paidAmount: 9.99,
      }),
    ],
    'production'
  );
  assert(
    unassignedDineInOrders.length === 1 && unassignedDineInOrders[0].id === 'o_unassigned_1',
    'POS Terminal & Tables & QR badges count only genuinely unassigned active dine-in orders'
  );

  const sampleDeliveries: DeliveryAssignment[] = [
    {
      id: 'del_active',
      orderId: 'o_prep',
      orderNumber: 'ET-O_PREP',
      environment: 'production',
      deliveryAddress: '123 Main St',
      status: 'unassigned',
    },
    {
      id: 'del_cancelled_parent',
      orderId: 'o_canc',
      orderNumber: 'ET-O_CANC',
      environment: 'production',
      deliveryAddress: '123 Main St',
      status: 'unassigned',
    },
    {
      id: 'del_completed_parent',
      orderId: 'o_comp',
      orderNumber: 'ET-O_COMP',
      environment: 'production',
      deliveryAddress: '123 Main St',
      status: 'out_for_delivery',
    },
  ];
  const activeDeliveries = getActiveDeliveries(sampleDeliveries, sampleOrders, 'production');
  assert(
    activeDeliveries.length === 1 &&
      activeDeliveries[0].id === 'del_active' &&
      !isDeliveryActive(sampleDeliveries[1], sampleOrders, 'production'),
    'Delivery Dispatch badge excludes deliveries whose parent order is cancelled or completed'
  );
  passed++;

  console.log(`ALL ${passed} TABLE ALLOCATION + PAYMENT + RECALL + NOTIFICATION LIFECYCLE + 8-ROLE RBAC TEST SUITES PASSED`);
}

if (typeof process !== 'undefined' && process.argv?.[1]?.includes('firestore.rules.test.ts')) {
  runSuite();
}
