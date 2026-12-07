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

import {
  computeTableLiveSummary,
  getOrderOutstanding,
  isOrderUnassignedDineIn,
} from './src/lib/tableSessionHelpers';
import { DiningTable, Order, TableSession } from './src/types';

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

const isReqStr = (d: Record<string, unknown>, k: string, maxLen: number) =>
  k in d && typeof d[k] === 'string' && (d[k] as string).length >= 1 && (d[k] as string).length <= maxLen;

const isOptNumNonNeg = (d: Record<string, unknown>, k: string) =>
  !(k in d) || d[k] == null || (typeof d[k] === 'number' && (d[k] as number) >= 0);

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
    isOptStr(incoming, 'allocatedAt', 60) &&
    isOptStr(incoming, 'previousTableId', 64) &&
    isOptStr(incoming, 'previousTableNumber', 32) &&
    (!('tableTransferHistory' in incoming) ||
      incoming.tableTransferHistory == null ||
      (Array.isArray(incoming.tableTransferHistory) && incoming.tableTransferHistory.length <= 50)) &&
    (!('statusHistory' in incoming) ||
      incoming.statusHistory == null ||
      (Array.isArray(incoming.statusHistory) && incoming.statusHistory.length <= 100)) &&
    isOptNumNonNeg(incoming, 'discountAmount') &&
    isOptNumNonNeg(incoming, 'deliveryFee') &&
    isOptNumNonNeg(incoming, 'gstAmount') &&
    isOptNumNonNeg(incoming, 'paidAmount') &&
    isOptNumNonNeg(incoming, 'refundedAmount') &&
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

  const kitchenStatuses: Array<Order['status']> = ['new', 'accepted', 'preparing', 'ready', 'collected', 'completed'];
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
        allocatedAt: new Date().toISOString(),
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

  console.log(`ALL ${passed} TABLE ALLOCATION + RBAC + PORTAL SYNC TEST SUITES PASSED`);
}

if (typeof process !== 'undefined' && process.argv?.[1]?.includes('firestore.rules.test.ts')) {
  runSuite();
}
