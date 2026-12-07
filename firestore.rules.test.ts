/**
 * Phase 0 Security Rules Verification Suite (Dirty Dozen Test Cases)
 * Run against Firebase Local Emulator Suite when testing locally:
 *   firebase emulators:exec "npx tsx firestore.rules.test.ts"
 */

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
