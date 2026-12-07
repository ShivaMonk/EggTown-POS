import {
  collection,
  deleteDoc,
  deleteField,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  runTransaction,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  BOOTSTRAPPED_OWNER_EMAIL,
  DEFAULT_MODIFIERS_SEED,
  DEFAULT_PRIVATE_SETTINGS,
  DEFAULT_PUBLIC_SETTINGS,
  DEFAULT_ROLES,
  MENU_CATEGORIES_SEED,
  MENU_PRODUCTS_SEED,
} from '../data/menuSeed';
import {
  AppEnvironment,
  DiningTable,
  Ingredient,
  KitchenTicket,
  Order,
  OrderItem,
  OrderSource,
  OrderStatus,
  OrderType,
  PaymentMethod,
  RecipeBOM,
  TableAllocationStatus,
  TableSession,
  TableTransferEntry,
  UserAccount,
} from '../types';
import { calculateOrderTotals, generateId, roundMoney } from './calculations';
import { auth, db, handleFirestoreError, OperationType } from './firebase';
import {
  checkHeldOrderDeletable,
  shouldReleaseTableReservationOnDraftDelete,
} from './heldOrderHelpers';

function isPlainObject(val: unknown): val is Record<string, unknown> {
  if (val === null || typeof val !== 'object') return false;
  const proto = Object.getPrototypeOf(val);
  return proto === Object.prototype || proto === null;
}

function sanitizeFirestoreValue(value: unknown): unknown {
  if (value === undefined || value === null) return undefined;
  if (typeof value === 'number' && !Number.isFinite(value)) return undefined;
  if (Array.isArray(value)) {
    return value
      .map((entry) => sanitizeFirestoreValue(entry))
      .filter((entry) => entry !== undefined);
  }
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const cleaned = sanitizeFirestoreValue(v);
      if (cleaned !== undefined) {
        out[k] = cleaned;
      }
    }
    return out;
  }
  // Preserve Firestore FieldValue (e.g. serverTimestamp()), Timestamp, Date, and primitives
  return value;
}

/** Recursively remove undefined, null, and NaN keys so Firestore SDK & security rules never reject nested payloads */
export function cleanPayload<T extends Record<string, unknown>>(obj: T): Record<string, unknown> {
  return (sanitizeFirestoreValue(obj) as Record<string, unknown>) ?? {};
}

/**
 * Seeds ONLY the 38 real menu items, 5 categories, default modifiers, roles,
 * and default restaurant settings (zero fake orders, sales, customers, or financials).
 */
export async function seedInitialCatalogIfNeeded(actor: UserAccount): Promise<{ seeded: boolean; count: number }> {
  try {
    const existingProds = await getDocs(query(collection(db, 'menu_products'), limit(1)));
    const pubSettingsSnap = await getDoc(doc(db, 'restaurant_settings', 'public'));

    const batch = writeBatch(db);
    let ops = 0;

    if (!pubSettingsSnap.exists()) {
      const { id: _pubId, ...pubRest } = DEFAULT_PUBLIC_SETTINGS;
      batch.set(doc(db, 'restaurant_settings', 'public'), {
        ...pubRest,
        scope: 'public',
        updatedAt: serverTimestamp(),
      });
      const { id: _privId, ...privRest } = DEFAULT_PRIVATE_SETTINGS;
      batch.set(doc(db, 'restaurant_settings', 'private'), {
        ...privRest,
        scope: 'private',
        updatedAt: serverTimestamp(),
      });
      ops += 2;

      for (const role of DEFAULT_ROLES) {
        batch.set(doc(db, 'roles', role.id), {
          ...role,
          updatedAt: serverTimestamp(),
        });
        ops++;
      }
    }

    let count = 0;
    if (existingProds.empty) {
      for (const cat of MENU_CATEGORIES_SEED) {
        batch.set(doc(db, 'menu_categories', cat.id), {
          ...cat,
          updatedAt: serverTimestamp(),
        });
        ops++;
      }
      for (const mod of DEFAULT_MODIFIERS_SEED) {
        batch.set(doc(db, 'product_modifiers', mod.id), {
          ...mod,
          updatedAt: serverTimestamp(),
        });
        ops++;
      }
      for (const prod of MENU_PRODUCTS_SEED) {
        batch.set(doc(db, 'menu_products', prod.id), cleanPayload({
          ...prod,
          updatedAt: serverTimestamp(),
        }));
        count++;
        ops++;
      }
    } else {
      // Backfill illustrative WebP photos onto previously seeded menu_products that have no imageUrl key yet
      const allProdsSnap = await getDocs(query(collection(db, 'menu_products'), limit(100)));
      for (const d of allProdsSnap.docs) {
        const data = d.data();
        const seedMatch = MENU_PRODUCTS_SEED.find((p) => p.id === d.id);
        if (seedMatch && data.imageUrl === undefined) {
          batch.update(doc(db, 'menu_products', d.id), {
            imageUrl: seedMatch.imageUrl,
            imageAlt: seedMatch.imageAlt,
            imageIllustrative: true,
            imageApproved: false,
            updatedAt: serverTimestamp(),
          });
          count++;
          ops++;
        }
      }
    }

    if (ops > 0) {
      await batch.commit();
      await logAudit({
        actorUid: actor.uid,
        actorEmail: actor.email,
        actorRole: actor.role,
        action: 'CATALOG_INITIALIZED',
        resourceType: 'menu_products',
        details: `Synced ${count || 38} Egg Town Brisbane menu items & illustrative dish photos (zero fake operational data).`,
        environment: 'production',
      });
      return { seeded: true, count };
    }
    return { seeded: false, count: 0 };
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, 'menu_products');
  }
}

export async function logAudit(params: {
  actorUid: string;
  actorEmail?: string;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId?: string;
  details?: string;
  environment: AppEnvironment;
}) {
  try {
    const id = generateId('audit');
    const safeUid = auth.currentUser?.uid || params.actorUid;
    await setDoc(
      doc(db, 'audit_logs', id),
      cleanPayload({
        actorUid: String(safeUid || 'unknown').slice(0, 128),
        actorEmail: params.actorEmail ? String(params.actorEmail).trim().slice(0, 200) : undefined,
        actorRole: String(params.actorRole || 'staff').trim().slice(0, 40) || 'staff',
        action: String(params.action || 'ACTION').trim().slice(0, 100),
        resourceType: String(params.resourceType || 'system').trim().slice(0, 60),
        resourceId: params.resourceId ? String(params.resourceId).slice(0, 128) : undefined,
        details: (params.details ?? '').slice(0, 480),
        environment: params.environment,
        createdAt: serverTimestamp(),
      })
    );
  } catch (error) {
    // Audit logging should not crash customer flows where non-staff cannot write audit_logs
    console.warn('Audit log skipped:', error);
  }
}

export async function createOrderAtomic(params: {
  environment: AppEnvironment;
  source: OrderSource;
  orderType: OrderType;
  items: OrderItem[];
  discountAmount?: number;
  couponCode?: string;
  deliveryFee?: number;
  deliveryAddress?: string;
  deliveryDistanceKm?: number;
  gstRegistered: boolean;
  tableId?: string;
  tableNumber?: string;
  tableSessionId?: string;
  customerUid?: string;
  customerName?: string;
  customerPhone?: string;
  customerEmail?: string;
  notes?: string;
  scheduledFor?: string;
  externalOrderId?: string;
  marketplaceCommission?: number;
  held?: boolean;
  idempotencyKey?: string;
  actor?: UserAccount | null;
  isMarketplacePrepaid?: boolean;
}): Promise<{ orderId: string; orderNumber: string; total: number; tableSessionId?: string }> {
  const idemKey = params.idempotencyKey ?? generateId('idem');
  // Idempotency check against duplicate order creation
  try {
    const dupQuery = query(
      collection(db, 'orders'),
      where('idempotencyKey', '==', idemKey),
      where('environment', '==', params.environment),
      limit(1)
    );
    const dupSnap = await getDocs(dupQuery);
    if (!dupSnap.empty) {
      const existingDoc = dupSnap.docs[0];
      const existingData = existingDoc.data() as Order;
      return {
        orderId: existingDoc.id,
        orderNumber: existingData.orderNumber,
        total: existingData.total,
      };
    }
  } catch {
    // Customer query may be scoped strictly to customerUid; proceed safely with unique doc ID
  }

  const orderId = generateId('ord');
  const shortCode = String(Date.now()).slice(-5);
  const envPrefix = params.environment === 'test' ? 'TEST-' : 'ET-';
  const orderNumber = `${envPrefix}${shortCode}`;

  const totals = calculateOrderTotals({
    items: params.items,
    discountAmount: params.discountAmount ?? 0,
    deliveryFee: params.orderType === 'delivery' ? params.deliveryFee ?? 0 : 0,
    gstRegistered: params.gstRegistered,
  });

  const nowIso = new Date().toISOString();
  const actorName = params.actor?.displayName || params.customerName || 'Guest';
  const prepTimeMins = Math.max(
    10,
    ...params.items.map((i) => 12 + (i.quantity > 2 ? 4 : 0))
  );

  const isStaff = params.actor && params.actor.role !== 'customer';
  const paymentStatus = params.isMarketplacePrepaid && isStaff ? 'paid' : 'unpaid';
  const paidAmount = params.isMarketplacePrepaid && isStaff ? totals.total : 0;

  const safeItems = params.items.map((item) => cleanPayload(item as unknown as Record<string, unknown>));
  const safeDistanceKm =
    typeof params.deliveryDistanceKm === 'number' && Number.isFinite(params.deliveryDistanceKm)
      ? params.deliveryDistanceKm
      : undefined;
  const safeDeliveryAddress = params.deliveryAddress?.trim().slice(0, 300) || undefined;
  const safeCustomerName = params.customerName?.trim().slice(0, 120) || undefined;
  const safeCustomerPhone = params.customerPhone?.trim().slice(0, 40) || undefined;
  const safeCustomerEmail = params.customerEmail?.trim().slice(0, 200) || undefined;
  const safeTableNumber = params.tableNumber?.trim().slice(0, 32) || undefined;
  const safeNotes = params.notes?.trim().slice(0, 500) || undefined;
  const safeScheduledFor = params.scheduledFor?.trim().slice(0, 60) || undefined;
  const safeCouponCode = params.couponCode?.trim().slice(0, 40) || undefined;

  const allocationStatus: TableAllocationStatus =
    params.orderType !== 'dine_in'
      ? 'not_applicable'
      : params.tableId
      ? params.source === 'table_qr'
        ? 'qr_assigned'
        : 'assigned'
      : 'unassigned';

  // Resolve or initialise active TableSession atomically when dine-in has a tableId (non-held)
  let resolvedSessionId: string | undefined = params.tableSessionId || undefined;
  let shouldCreateNewSession = false;
  let existingSessionOrderIds: string[] = [];

  if (params.orderType === 'dine_in' && params.tableId && !params.held) {
    try {
      let candidateSessionId = resolvedSessionId;
      if (params.environment !== 'test' && !candidateSessionId) {
        const tableSnap = await getDoc(doc(db, 'tables', params.tableId));
        candidateSessionId = tableSnap.exists()
          ? (tableSnap.data().activeSessionId as string | undefined)
          : undefined;
      }
      if (params.environment === 'test' && !candidateSessionId) {
        const testSessSnap = await getDocs(
          query(
            collection(db, 'table_sessions'),
            where('environment', '==', 'test'),
            where('tableId', '==', params.tableId),
            limit(5)
          )
        );
        const openTestSess = testSessSnap.docs.find((d) => d.data().status !== 'closed');
        if (openTestSess) {
          candidateSessionId = openTestSess.id;
        }
      }
      if (candidateSessionId) {
        const sessSnap = await getDoc(doc(db, 'table_sessions', candidateSessionId));
        if (
          sessSnap.exists() &&
          sessSnap.data().status !== 'closed' &&
          sessSnap.data().environment === params.environment
        ) {
          resolvedSessionId = candidateSessionId;
          existingSessionOrderIds = Array.isArray(sessSnap.data().orderIds)
            ? (sessSnap.data().orderIds as string[])
            : [];
        } else {
          resolvedSessionId = generateId('tsess');
          shouldCreateNewSession = true;
        }
      } else {
        resolvedSessionId = generateId('tsess');
        shouldCreateNewSession = true;
      }
    } catch {
      if (!resolvedSessionId) {
        resolvedSessionId = generateId('tsess');
        shouldCreateNewSession = true;
      }
    }
  }

  const orderPayload = cleanPayload({
    orderNumber,
    externalOrderId: params.externalOrderId?.trim().slice(0, 120) || undefined,
    environment: params.environment,
    source: params.source,
    orderType: params.orderType,
    status: 'new',
    paymentStatus,
    tableId: params.tableId || undefined,
    tableNumber: safeTableNumber,
    tableSessionId: resolvedSessionId,
    allocationStatus,
    allocatedByUid:
      params.orderType === 'dine_in' && params.tableId && isStaff ? params.actor?.uid : undefined,
    allocatedByName:
      params.orderType === 'dine_in' && params.tableId && isStaff
        ? params.actor?.displayName
        : params.source === 'table_qr' && params.tableId
        ? 'Table QR Auto-Allocation'
        : undefined,
    allocatedAt: params.orderType === 'dine_in' && params.tableId ? serverTimestamp() : undefined,
    customerUid: params.customerUid || auth.currentUser?.uid || undefined,
    customerName: safeCustomerName,
    customerPhone: safeCustomerPhone,
    customerEmail: safeCustomerEmail,
    deliveryAddress: safeDeliveryAddress,
    deliveryDistanceKm: safeDistanceKm,
    deliveryFee: totals.deliveryFee,
    deliveryStatus: params.orderType === 'delivery'
      ? (params.source === 'ubereats' || params.source === 'doordash' ? 'marketplace_managed' : 'unassigned')
      : undefined,
    items: safeItems,
    subtotal: totals.subtotal,
    discountAmount: totals.discountAmount,
    couponCode: safeCouponCode,
    gstAmount: totals.gstAmount,
    marketplaceCommission:
      typeof params.marketplaceCommission === 'number' && Number.isFinite(params.marketplaceCommission)
        ? params.marketplaceCommission
        : undefined,
    total: totals.total,
    paidAmount,
    refundedAmount: 0,
    notes: safeNotes,
    prepTimeMins,
    scheduledFor: safeScheduledFor,
    idempotencyKey: idemKey,
    inventoryDeducted: false,
    assignedStaffId: isStaff ? params.actor?.uid : undefined,
    assignedStaffName: isStaff ? params.actor?.displayName : undefined,
    statusHistory: [
      {
        status: 'new',
        at: nowIso,
        by: actorName,
        note:
          allocationStatus === 'unassigned'
            ? `Created via ${params.source} (Dine-in — Table Unassigned)`
            : allocationStatus === 'qr_assigned'
            ? `Created via Table QR (Table ${safeTableNumber})`
            : `Created via ${params.source}`,
      },
    ],
    held: Boolean(params.held),
    heldStatus: params.held ? 'held' : undefined,
    heldAt: params.held ? nowIso : undefined,
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  const batch = writeBatch(db);
  batch.set(doc(db, 'orders', orderId), orderPayload);

  // Create or append TableSession for dine-in orders with an assigned table
  if (params.orderType === 'dine_in' && params.tableId && resolvedSessionId && !params.held) {
    const sessRef = doc(db, 'table_sessions', resolvedSessionId);
    if (shouldCreateNewSession) {
      batch.set(
        sessRef,
        cleanPayload({
          environment: params.environment,
          tableId: params.tableId,
          tableNumber: safeTableNumber || params.tableId,
          status: 'open',
          orderIds: [orderId],
          customerName: safeCustomerName,
          customerPhone: safeCustomerPhone,
          openedAt: nowIso,
          openedByUid: params.actor?.uid || auth.currentUser?.uid || undefined,
          openedByName: actorName,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    } else {
      const mergedIds = Array.from(new Set([...existingSessionOrderIds, orderId]));
      batch.update(
        sessRef,
        cleanPayload({
          orderIds: mergedIds,
          customerName: safeCustomerName || undefined,
          customerPhone: safeCustomerPhone || undefined,
          updatedAt: serverTimestamp(),
        })
      );
    }
  }

  // Normalized order items (only for submitted orders; held drafts create them on submission)
  if (!params.held) {
    for (const item of params.items) {
      const itemId = generateId('oi');
      batch.set(
        doc(db, 'order_items', itemId),
        cleanPayload({
          orderId,
          environment: params.environment,
          productId: String(item.productId || 'custom_item').slice(0, 64),
          productName: String(item.productName || 'Item').slice(0, 120),
          categoryName: item.categoryName ? String(item.categoryName).slice(0, 80) : undefined,
          quantity: Math.max(1, Number(item.quantity) || 1),
          unitPrice: Math.max(0, Number(item.unitPrice) || 0),
          lineTotal: Math.max(0, Number(item.lineTotal) || 0),
          completed: false,
          createdAt: serverTimestamp(),
        })
      );
    }
  }

  // Kitchen Display Ticket (unless held order) — ONLY contains the items in THIS order!
  if (!params.held) {
    const verifiedAllergies = params.items
      .filter((i) => i.allergensVerified && i.allergens)
      .map((i) => `${i.productName}: ${i.allergens}`)
      .join(' | ')
      .slice(0, 300);

    batch.set(
      doc(db, 'kitchen_tickets', `kds_${orderId}`),
      cleanPayload({
        orderId,
        orderNumber,
        environment: params.environment,
        source: params.source,
        orderType: params.orderType,
        tableId: params.tableId || undefined,
        tableNumber: safeTableNumber,
        tableSessionId: resolvedSessionId,
        allocationStatus,
        status: 'new',
        items: safeItems,
        allergyAlerts: verifiedAllergies || undefined,
        estimatedMins: prepTimeMins,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
  }

  // Internal Delivery Assignment (strictly separate from Uber Eats / DoorDash marketplace deliveries; not for held drafts)
  if (
    !params.held &&
    params.orderType === 'delivery' &&
    safeDeliveryAddress &&
    params.source !== 'ubereats' &&
    params.source !== 'doordash'
  ) {
    batch.set(
      doc(db, 'deliveries', `del_${orderId}`),
      cleanPayload({
        orderId,
        orderNumber,
        environment: params.environment,
        customerName: safeCustomerName,
        customerPhone: safeCustomerPhone,
        deliveryAddress: safeDeliveryAddress,
        distanceKm: safeDistanceKm,
        deliveryFee: totals.deliveryFee,
        status: 'unassigned',
        deliveryNotes: safeNotes ? safeNotes.slice(0, 400) : undefined,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
  }

  // Mark table occupied if dine-in table attached by staff (never mutate shared tables doc in Test environment)
  if (params.tableId && isStaff && !params.held && params.environment !== 'test') {
    batch.update(
      doc(db, 'tables', params.tableId),
      cleanPayload({
        status: 'occupied',
        currentOrderId: orderId,
        activeSessionId: resolvedSessionId,
        occupiedAt: shouldCreateNewSession ? serverTimestamp() : undefined,
        updatedAt: serverTimestamp(),
      })
    );
  }

  // Operational notification for kitchen (only for submitted orders)
  if (!params.held) {
    batch.set(
      doc(db, 'notifications', generateId('notif')),
      cleanPayload({
        targetRole: 'kitchen',
        orderId,
        environment: params.environment,
        title: `New ${params.source.toUpperCase()} Order #${orderNumber}`.slice(0, 140),
        message: `${params.items.length} item(s) · ${
          params.orderType === 'dine_in'
            ? safeTableNumber
              ? `Dine-in Table ${safeTableNumber}`
              : 'Dine-in (UNASSIGNED TABLE)'
            : params.orderType.replace('_', ' ')
        } · $${totals.total.toFixed(2)} AUD`.slice(0, 400),
        type: 'order',
        read: false,
        linkTab: 'kds',
        createdAt: serverTimestamp(),
      })
    );
  }

  // Additional urgent staff notification when Website Dine-In has NO table assigned
  if (allocationStatus === 'unassigned' && !params.held) {
    batch.set(
      doc(db, 'notifications', generateId('notif')),
      cleanPayload({
        targetRole: 'cashier',
        orderId,
        environment: params.environment,
        title: `Table Allocation Required — #${orderNumber}`.slice(0, 140),
        message: `${safeCustomerName || 'Website Guest'} placed a dine-in order ($${totals.total.toFixed(2)}) without a table number. Assign a table in POS or Orders.`.slice(0, 400),
        type: 'task',
        read: false,
        linkTab: 'pos',
        createdAt: serverTimestamp(),
      })
    );
  }

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `orders/${orderId}`);
  }

  if (isStaff && params.actor) {
    await logAudit({
      actorUid: params.actor.uid,
      actorEmail: params.actor.email,
      actorRole: params.actor.role,
      action: 'ORDER_CREATED',
      resourceType: 'orders',
      resourceId: orderId,
      details: `Order #${orderNumber} (${params.source} / ${params.orderType}${safeTableNumber ? ` / Table ${safeTableNumber}` : ''}) total $${totals.total.toFixed(2)} AUD`,
      environment: params.environment,
    });
  }

  return { orderId, orderNumber, total: totals.total, tableSessionId: resolvedSessionId };
}

async function verifyProductionOnlineStripePayment(params: {
  environment: AppEnvironment;
  method: PaymentMethod;
  reference?: string;
  stripeSessionVerified?: boolean;
}): Promise<void> {
  if (params.environment !== 'production' || params.method !== 'online_stripe') {
    return;
  }
  if (params.stripeSessionVerified) {
    return;
  }
  const refStr = (params.reference || '').trim();
  if (!/^cs_[A-Za-z0-9_]{8,128}$/.test(refStr)) {
    throw new Error(
      'Production online card payments require a verified Stripe Checkout session ID (cs_...). Use EFTPOS or Card for in-person terminal payments.'
    );
  }
  if (typeof fetch !== 'function') {
    throw new Error('Unable to verify Stripe Checkout session in this runtime.');
  }
  const resp = await fetch('/api/payments/stripe/verify-session', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ sessionId: refStr }),
  });
  const data = (await resp.json().catch(() => null)) as {
    configured?: boolean;
    verified?: boolean;
    paymentStatus?: string;
    error?: string;
    message?: string;
  } | null;

  if (!resp.ok || !data?.configured || !data?.verified || data?.paymentStatus !== 'paid') {
    throw new Error(
      data?.error ||
        data?.message ||
        'Stripe payment session could not be verified. Confirm payment before recording.'
    );
  }
}

async function dismissSettledOrderNotifications(
  settledOrderIds: string[],
  settledOrderNumbers: string[]
): Promise<void> {
  if (settledOrderIds.length === 0 && settledOrderNumbers.length === 0) return;
  try {
    const notifQ = query(
      collection(db, 'notifications'),
      where('read', '==', false),
      limit(40)
    );
    const notifSnap = await getDocs(notifQ);
    const idSet = new Set(settledOrderIds);
    const numTokens = settledOrderNumbers.filter(Boolean).map((n) => `#${n}`);
    const toClear = notifSnap.docs.filter((d) => {
      const data = d.data() as Record<string, unknown>;
      const title = String(data.title || '');
      const msg = String(data.message || '');
      const matchesOrder =
        (typeof data.orderId === 'string' && idSet.has(data.orderId)) ||
        numTokens.some((tok) => title.includes(tok) || msg.includes(tok));
      if (!matchesOrder) return false;
      return (
        data.type === 'task' ||
        /unpaid|payment|allocation|table/i.test(`${title} ${msg}`)
      );
    });
    if (toClear.length > 0) {
      const clearBatch = writeBatch(db);
      for (const nDoc of toClear) {
        clearBatch.update(nDoc.ref, { read: true });
      }
      await clearBatch.commit();
    }
  } catch {
    // Non-blocking notification cleanup
  }
}

export interface PaymentTenderInput {
  method: PaymentMethod;
  amount: number;
  cashReceived?: number;
  reference?: string;
  stripeSessionVerified?: boolean;
}

async function executeAtomicPaymentSettlement(params: {
  orders: Order[];
  tenders: PaymentTenderInput[];
  actor: UserAccount;
  idempotencyKey?: string;
  table?: DiningTable | null;
  activeSessionId?: string | null;
  defaultReference?: string;
  singleOrderCompatKey?: boolean;
}): Promise<{ totalApplied: number; remainingAfter: number; settledOrderIds: string[]; settledOrderNumbers: string[] }> {
  const { orders, tenders, actor, table, activeSessionId, defaultReference, singleOrderCompatKey } = params;
  if (orders.length === 0) {
    throw new Error('No orders specified for payment.');
  }
  if (tenders.length === 0) {
    throw new Error('Enter at least one payment tender.');
  }

  const fbUser = auth.currentUser;
  if (!fbUser) {
    throw new Error('Your sign-in session expired. Please sign in with Google again.');
  }

  const normalizedTenders = tenders.map((t) => ({
    ...t,
    amount: roundMoney(t.amount),
  }));
  for (const t of normalizedTenders) {
    if (!Number.isFinite(t.amount) || t.amount <= 0) {
      throw new Error('Payment amount must be greater than $0.00');
    }
  }

  const totalAttempt = roundMoney(normalizedTenders.reduce((s, t) => s + t.amount, 0));
  if (totalAttempt <= 0) {
    throw new Error('Enter a payment amount greater than $0.00.');
  }

  const env: AppEnvironment = orders[0]?.environment === 'test' ? 'test' : 'production';

  // Enforce Stripe Checkout verification for production online_stripe tenders before opening transaction
  for (const t of normalizedTenders) {
    await verifyProductionOnlineStripePayment({
      environment: env,
      method: t.method,
      reference: t.reference || defaultReference,
      stripeSessionVerified: t.stripeSessionVerified,
    });
  }

  const rawIdem = (params.idempotencyKey || '').trim();
  const idemBase = (rawIdem || generateId('payidem')).slice(0, 96);
  const actorUid = fbUser.uid || actor.uid;
  const normalizedRole = String(actor.role || '').trim().toLowerCase();
  const isBootstrappedOwner =
    Boolean(fbUser.emailVerified) &&
    fbUser.email?.toLowerCase() === BOOTSTRAPPED_OWNER_EMAIL.toLowerCase();
  const isStaffActor =
    isBootstrappedOwner ||
    ['owner', 'admin', 'administrator', 'manager', 'cashier', 'accounts'].includes(normalizedRole);
  const actorName = (actor.displayName || actor.email || 'Staff').trim().slice(0, 120) || 'Staff';
  const nowIso = new Date().toISOString();

  // Pre-query open cash shift outside transaction if any tender is cash
  let preShiftId: string | null = null;
  if (normalizedTenders.some((t) => t.method === 'cash')) {
    try {
      const shiftQ = query(
        collection(db, 'cash_register_shifts'),
        where('environment', '==', env),
        where('status', '==', 'open'),
        limit(1)
      );
      const shiftSnap = await getDocs(shiftQ);
      if (!shiftSnap.empty) {
        preShiftId = shiftSnap.docs[0].id;
      }
    } catch {
      preShiftId = null;
    }
  }

  // Pre-query active session if table is provided without an explicit sessionId
  let preQueriedSessId: string | null = activeSessionId || null;
  if (!preQueriedSessId && table) {
    const orderSess = orders.find((o) => o.tableSessionId)?.tableSessionId;
    if (orderSess) {
      preQueriedSessId = orderSess;
    } else if (env !== 'test' && table.activeSessionId) {
      preQueriedSessId = table.activeSessionId;
    } else {
      try {
        const sessQ = query(
          collection(db, 'table_sessions'),
          where('environment', '==', env),
          where('tableId', '==', table.id),
          limit(5)
        );
        const sessSnap = await getDocs(sessQ);
        const openSess = sessSnap.docs.find((d) => d.data().status !== 'closed');
        if (openSess) preQueriedSessId = openSess.id;
      } catch {
        preQueriedSessId = null;
      }
    }
  }

  // Build deterministic payment IDs for every (tenderIndex, order) candidate
  const candidatePaymentRefs = new Map<string, ReturnType<typeof doc>>();
  const getSliceIds = (pIdx: number, orderId: string) => {
    const sliceIdem =
      singleOrderCompatKey && orders.length === 1 && normalizedTenders.length === 1
        ? idemBase.slice(0, 128)
        : `${idemBase}_${pIdx}_${orderId}`.slice(0, 128);
    const sanitized = sliceIdem.replace(/[^a-zA-Z0-9_-]/g, '_').slice(0, 118);
    const paymentId = rawIdem || !singleOrderCompatKey ? `pay_${sanitized}` : generateId('pay');
    return { sliceIdem, paymentId };
  };

  for (let pIdx = 0; pIdx < normalizedTenders.length; pIdx++) {
    for (const ord of orders) {
      const { paymentId } = getSliceIds(pIdx, ord.id);
      if (!candidatePaymentRefs.has(paymentId)) {
        candidatePaymentRefs.set(paymentId, doc(db, 'payments', paymentId));
      }
    }
  }

  let currentStepOp: OperationType = OperationType.WRITE;
  let currentStepPath = `orders/${orders[0].id}`;
  let plannedWrites: Array<{ collection: string; docId: string; operation: 'create' | 'update'; keys: string[] }> = [];
  let totalApplied = 0;
  let remainingAfter = 0;
  const settledOrderIds: string[] = [];
  const settledOrderNumbers: string[] = [];

  const isBusinessValidationError = (err: unknown): boolean =>
    err instanceof Error &&
    (err.message.includes('paid in full') ||
      err.message.includes('exceeds remaining') ||
      err.message.includes('exceeds the unpaid balance') ||
      err.message.includes('Cannot record payment') ||
      err.message.includes('held draft') ||
      err.message.includes('could not be found') ||
      err.message.includes('Enter a payment amount') ||
      err.message.includes('greater than $0.00') ||
      err.message.includes('Stripe'));

  try {
    await runTransaction(db, async (tx) => {
      // Phase 1: ALL Firestore reads BEFORE any writes
      const orderRefs = orders.map((o) => doc(db, 'orders', o.id));
      const candidateEntries = Array.from(candidatePaymentRefs.entries());
      const [orderSnaps, paymentSnaps] = await Promise.all([
        Promise.all(orderRefs.map((ref) => tx.get(ref))),
        Promise.all(candidateEntries.map(([, ref]) => tx.get(ref))),
      ]);

      const paymentSnapMap = new Map<string, (typeof paymentSnaps)[number]>();
      candidateEntries.forEach(([id], idx) => {
        paymentSnapMap.set(id, paymentSnaps[idx]);
      });

      const resolvedSessId =
        preQueriedSessId ||
        orderSnaps
          .map((s) => (s.exists() ? (s.data().tableSessionId as string | undefined) : undefined))
          .find(Boolean) ||
        null;
      const targetTableId =
        table?.id ||
        orderSnaps
          .map((s) => (s.exists() ? (s.data().tableId as string | undefined) : undefined))
          .find(Boolean) ||
        null;

      const sessRef = resolvedSessId ? doc(db, 'table_sessions', resolvedSessId) : null;
      const tableRef = targetTableId && env !== 'test' ? doc(db, 'tables', targetTableId) : null;
      const shiftRef = preShiftId ? doc(db, 'cash_register_shifts', preShiftId) : null;

      const [sessSnap, tableSnap, shiftSnap] = await Promise.all([
        sessRef ? tx.get(sessRef) : Promise.resolve(null),
        tableRef ? tx.get(tableRef) : Promise.resolve(null),
        shiftRef ? tx.get(shiftRef) : Promise.resolve(null),
      ]);

      // Phase 2: In-memory validation & allocation
      const liveOrders: Array<{
        id: string;
        ref: ReturnType<typeof doc>;
        data: Order;
        liveTotal: number;
        livePaid: number;
        remaining: number;
        appliedHere: number;
        notes: string[];
      }> = [];

      for (let i = 0; i < orderSnaps.length; i++) {
        const snap = orderSnaps[i];
        const fallbackOrder = orders[i];
        if (!snap.exists()) {
          throw new Error(`Order #${fallbackOrder.orderNumber} could not be found.`);
        }
        const liveData = snap.data() as Order;
        if (liveData.held) {
          throw new Error('Submit this held draft order before recording payment.');
        }
        if (['cancelled', 'rejected', 'refunded'].includes(liveData.status)) {
          if (orders.length === 1) {
            throw new Error(`Cannot record payment for a ${liveData.status} order.`);
          }
          continue;
        }
        const liveTotal = roundMoney(Math.max(0, Number(liveData.total ?? 0)));
        const livePaid = roundMoney(Math.max(0, Number(liveData.paidAmount ?? 0)));
        const remaining = roundMoney(Math.max(0, liveTotal - livePaid));
        liveOrders.push({
          id: snap.id,
          ref: snap.ref,
          data: liveData,
          liveTotal,
          livePaid,
          remaining,
          appliedHere: 0,
          notes: [],
        });
      }

      const unpaidQueue = liveOrders.filter((o) => o.remaining > 0.01);
      const totalOutstanding = roundMoney(unpaidQueue.reduce((s, o) => s + o.remaining, 0));

      // Check idempotency BEFORE failing on already-paid orders if same idempotencyKey already wrote payments
      const preExistingMatches = candidateEntries.filter(([, ], idx) => paymentSnaps[idx].exists());
      if (rawIdem && preExistingMatches.length > 0 && totalOutstanding <= 0.01) {
        totalApplied = 0;
        remainingAfter = 0;
        return;
      }

      if (totalOutstanding <= 0.01) {
        if (orders.length === 1) {
          throw new Error(`Order #${orders[0].orderNumber} is already paid in full.`);
        }
        throw new Error('All orders on this table are already paid in full (including any prepaid website orders).');
      }

      if (totalAttempt > roundMoney(totalOutstanding + 0.05)) {
        throw new Error(
          orders.length === 1
            ? `Payment amount ($${totalAttempt.toFixed(2)}) exceeds remaining balance ($${totalOutstanding.toFixed(2)}).`
            : `Payment total ($${totalAttempt.toFixed(2)}) exceeds the unpaid balance ($${totalOutstanding.toFixed(2)}). Prepaid orders are excluded automatically.`
        );
      }

      const txWrites: Array<{
        collection: string;
        docId: string;
        operation: 'create' | 'update';
        ref: ReturnType<typeof doc>;
        payload: Record<string, unknown>;
      }> = [];

      let cashDelta = 0;
      let runApplied = 0;
      const paymentDescriptions: string[] = [];

      for (let pIdx = 0; pIdx < normalizedTenders.length; pIdx++) {
        const tender = normalizedTenders[pIdx];
        let payLeft = tender.amount;
        if (payLeft <= 0) continue;

        for (const entry of unpaidQueue) {
          if (payLeft <= 0.005) break;
          if (entry.remaining <= 0.005) continue;

          const slice = roundMoney(Math.min(payLeft, entry.remaining));
          const { sliceIdem, paymentId } = getSliceIds(pIdx, entry.id);
          const existingPaySnap = paymentSnapMap.get(paymentId);
          if (existingPaySnap?.exists()) {
            // Idempotent replay of this exact slice: subtract without writing again
            entry.remaining = roundMoney(Math.max(0, entry.remaining - slice));
            payLeft = roundMoney(Math.max(0, payLeft - slice));
            continue;
          }

          const changeGiven =
            tender.method === 'cash' && tender.cashReceived != null
              ? roundMoney(Math.max(0, tender.cashReceived - slice))
              : 0;
          const refText = (tender.reference || defaultReference || '').trim().slice(0, 120);
          const orderNum = entry.data.orderNumber || 'ORDER';

          txWrites.push({
            collection: 'payments',
            docId: paymentId,
            operation: 'create',
            ref: candidatePaymentRefs.get(paymentId) ?? doc(db, 'payments', paymentId),
            payload: cleanPayload({
              orderId: entry.id,
              orderNumber: orderNum,
              environment: entry.data.environment === 'test' ? 'test' : 'production',
              method: tender.method,
              amount: slice,
              cashReceived: tender.method === 'cash' ? tender.cashReceived : undefined,
              changeGiven: tender.method === 'cash' ? changeGiven : undefined,
              reference: refText || undefined,
              status: 'confirmed',
              idempotencyKey: sliceIdem,
              recordedByUid: actorUid,
              recordedByName: actorName,
              createdAt: serverTimestamp(),
            }),
          });

          if (tender.method === 'cash') {
            cashDelta = roundMoney(cashDelta + slice);
          }

          entry.appliedHere = roundMoney(entry.appliedHere + slice);
          entry.remaining = roundMoney(Math.max(0, entry.remaining - slice));
          payLeft = roundMoney(Math.max(0, payLeft - slice));
          runApplied = roundMoney(runApplied + slice);
          const noteTxt = `${tender.method.toUpperCase()} $${slice.toFixed(2)}${refText ? ` (Ref: ${refText})` : ''}`.slice(0, 240);
          entry.notes.push(noteTxt);
          paymentDescriptions.push(`#${orderNum} ${noteTxt}`);
        }
      }

      if (txWrites.length === 0) {
        totalApplied = 0;
        remainingAfter = roundMoney(liveOrders.reduce((s, o) => s + o.remaining, 0));
        return;
      }

      for (const entry of unpaidQueue) {
        if (entry.appliedHere <= 0) continue;
        const newPaidAmount = roundMoney(entry.livePaid + entry.appliedHere);
        const newPaymentStatus =
          newPaidAmount >= roundMoney(entry.liveTotal - 0.01) ? 'paid' : 'partially_paid';

        if (newPaymentStatus === 'paid') {
          settledOrderIds.push(entry.id);
          if (entry.data.orderNumber) settledOrderNumbers.push(entry.data.orderNumber);
        }

        const nextHistory = [
          ...(Array.isArray(entry.data.statusHistory) ? entry.data.statusHistory : []).slice(-24),
          ...entry.notes.map((n) => ({
            status: `payment:${newPaymentStatus}`,
            at: nowIso,
            by: actorName,
            note: n,
          })),
        ].slice(-100);

        txWrites.push({
          collection: 'orders',
          docId: entry.id,
          operation: 'update',
          ref: entry.ref,
          payload: cleanPayload({
            paidAmount: newPaidAmount,
            paymentStatus: newPaymentStatus,
            refundedAmount:
              entry.data.refundedAmount == null || Number.isNaN(Number(entry.data.refundedAmount))
                ? 0
                : undefined,
            discountAmount:
              entry.data.discountAmount == null || Number.isNaN(Number(entry.data.discountAmount))
                ? 0
                : undefined,
            deliveryFee:
              entry.data.deliveryFee == null || Number.isNaN(Number(entry.data.deliveryFee))
                ? 0
                : undefined,
            gstAmount:
              entry.data.gstAmount == null || Number.isNaN(Number(entry.data.gstAmount))
                ? 0
                : undefined,
            statusHistory: nextHistory,
            updatedAt: serverTimestamp(),
          }),
        });
      }

      const nextRemainingAfter = roundMoney(liveOrders.reduce((s, o) => s + o.remaining, 0));

      // Keep table session active while dining (awaiting_payment if partial balance, open if paid in full — never auto-closed on payment)
      if (isStaffActor && table && sessSnap && sessSnap.exists() && sessSnap.data().status !== 'closed') {
        const curSessStatus = String(sessSnap.data().status || 'open');
        const nextSessStatus = nextRemainingAfter > 0.01 ? 'awaiting_payment' : 'open';
        if (curSessStatus !== nextSessStatus) {
          txWrites.push({
            collection: 'table_sessions',
            docId: sessSnap.id,
            operation: 'update',
            ref: sessSnap.ref,
            payload: {
              status: nextSessStatus,
              updatedAt: serverTimestamp(),
            },
          });
        }
      }

      // Sync shared Production table occupancy status cleanly (never release table on payment; never touch Test mode tables)
      if (isStaffActor && table && env !== 'test' && tableSnap && tableSnap.exists()) {
        const curTableStatus = String(tableSnap.data().status || '');
        if (nextRemainingAfter > 0.01 && curTableStatus === 'occupied') {
          txWrites.push({
            collection: 'tables',
            docId: tableSnap.id,
            operation: 'update',
            ref: tableSnap.ref,
            payload: {
              status: 'awaiting_payment',
              updatedAt: serverTimestamp(),
            },
          });
        } else if (nextRemainingAfter <= 0.01 && curTableStatus === 'awaiting_payment') {
          txWrites.push({
            collection: 'tables',
            docId: tableSnap.id,
            operation: 'update',
            ref: tableSnap.ref,
            payload: {
              status: 'occupied',
              updatedAt: serverTimestamp(),
            },
          });
        }
      }

      // Atomically update open cash register shift inside the same transaction for cash tenders
      if (isStaffActor && cashDelta > 0 && shiftSnap && shiftSnap.exists() && shiftSnap.data().status === 'open') {
        const sData = shiftSnap.data();
        const nextCashSales = roundMoney(Number(sData.cashSales ?? 0) + cashDelta);
        const expected = roundMoney(
          Number(sData.openingBalance ?? 0) +
            nextCashSales -
            Number(sData.cashRefunds ?? 0) -
            Number(sData.cashExpenses ?? 0) -
            Number(sData.cashDeposits ?? 0)
        );
        txWrites.push({
          collection: 'cash_register_shifts',
          docId: shiftSnap.id,
          operation: 'update',
          ref: shiftSnap.ref,
          payload: {
            cashSales: nextCashSales,
            expectedClosing: expected,
            updatedAt: serverTimestamp(),
          },
        });
      }

      // Atomically write audit trail for staff payments
      if (isStaffActor) {
        const auditId = generateId('audit');
        txWrites.push({
          collection: 'audit_logs',
          docId: auditId,
          operation: 'create',
          ref: doc(db, 'audit_logs', auditId),
          payload: cleanPayload({
            actorUid,
            actorEmail: actor.email ? String(actor.email).trim().slice(0, 200) : undefined,
            actorRole: normalizedRole || 'staff',
            action: 'PAYMENT_RECORDED',
            resourceType: 'payments',
            resourceId: txWrites[0]?.docId || orders[0].id,
            details: `Recorded $${runApplied.toFixed(2)} AUD (${paymentDescriptions.join('; ')})`.slice(0, 480),
            environment: env,
            createdAt: serverTimestamp(),
          }),
        });
      }

      plannedWrites = txWrites.map((w) => ({
        collection: w.collection,
        docId: w.docId,
        operation: w.operation,
        keys: Object.keys(w.payload),
      }));

      // Phase 3: Execute ALL writes together
      for (const w of txWrites) {
        currentStepOp = w.operation === 'create' ? OperationType.CREATE : OperationType.UPDATE;
        currentStepPath = `${w.collection}/${w.docId}`;
        if (w.operation === 'create') {
          tx.set(w.ref, w.payload);
        } else {
          tx.update(w.ref, w.payload);
        }
      }

      totalApplied = runApplied;
      remainingAfter = nextRemainingAfter;
    });
  } catch (error) {
    if (isBusinessValidationError(error)) {
      throw error;
    }

    const firebaseCode =
      error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code
        : null;

    // Secure developer diagnostics (no PII or raw tokens exposed in UI)
    let roleDiag: Record<string, unknown> = { actorRole: normalizedRole, isBootstrappedOwner };
    try {
      const [uSnap, aSnap, oSnap] = await Promise.all([
        getDoc(doc(db, 'users', fbUser.uid)),
        getDoc(doc(db, 'admins', fbUser.uid)),
        getDoc(doc(db, 'orders', orders[0].id)),
      ]);
      const od = oSnap.exists() ? (oSnap.data() as Record<string, unknown>) : null;
      roleDiag = {
        ...roleDiag,
        userDocExists: uSnap.exists(),
        userDocRole: uSnap.exists() ? (uSnap.data() as Record<string, unknown>).role ?? null : null,
        userDocStatus: uSnap.exists() ? (uSnap.data() as Record<string, unknown>).status ?? null : null,
        adminDocExists: aSnap.exists(),
        emailVerified: Boolean(fbUser.emailVerified),
        firstOrderDiag: od
          ? {
              orderId: orders[0].id,
              status: od.status ?? null,
              paymentStatus: od.paymentStatus ?? null,
              held: od.held ?? false,
              environment: od.environment ?? null,
              source: od.source ?? null,
              orderType: od.orderType ?? null,
              total: od.total ?? null,
              paidAmount: od.paidAmount ?? null,
              tableId: od.tableId ?? null,
              tableSessionId: od.tableSessionId ?? null,
            }
          : { exists: false },
      };
    } catch {
      // Ignore secondary diagnostic read failures
    }

    console.error('[executeAtomicPaymentSettlement] Failed:', {
      firebaseCode,
      errorName: error instanceof Error ? error.name : null,
      errorMessage: error instanceof Error ? error.message : String(error),
      currentStepOp,
      currentStepPath,
      roleDiag,
      plannedWrites,
    });
    handleFirestoreError(error, currentStepOp, currentStepPath);
  }

  if (settledOrderIds.length > 0) {
    await dismissSettledOrderNotifications(settledOrderIds, settledOrderNumbers);
  }

  return { totalApplied, remainingAfter, settledOrderIds, settledOrderNumbers };
}

export async function recordOrderPaymentsAtomic(params: {
  order: Order;
  tenders: PaymentTenderInput[];
  actor: UserAccount;
  idempotencyKey?: string;
}): Promise<{ totalApplied: number; remainingAfter: number }> {
  const res = await executeAtomicPaymentSettlement({
    orders: [params.order],
    tenders: params.tenders,
    actor: params.actor,
    idempotencyKey: params.idempotencyKey,
  });
  return { totalApplied: res.totalApplied, remainingAfter: res.remainingAfter };
}

export async function recordOrderPayment(params: {
  order: Order;
  method: PaymentMethod;
  amount: number;
  cashReceived?: number;
  reference?: string;
  actor: UserAccount;
  idempotencyKey?: string;
  stripeSessionVerified?: boolean;
}): Promise<void> {
  await executeAtomicPaymentSettlement({
    orders: [params.order],
    tenders: [
      {
        method: params.method,
        amount: params.amount,
        cashReceived: params.cashReceived,
        reference: params.reference,
        stripeSessionVerified: params.stripeSessionVerified,
      },
    ],
    actor: params.actor,
    idempotencyKey: params.idempotencyKey,
    singleOrderCompatKey: true,
  });
}

export async function issueManagerRefund(params: {
  order: Order;
  amount: number;
  method: string;
  reason: string;
  actor: UserAccount;
  restoreInventory?: boolean;
  recipes?: RecipeBOM[];
  ingredients?: Ingredient[];
}): Promise<void> {
  const refundAmt = roundMoney(params.amount);
  if (!Number.isFinite(refundAmt) || refundAmt <= 0) {
    throw new Error('Refund amount must be greater than $0.00.');
  }

  const refundId = generateId('ref');
  const actorUid = auth.currentUser?.uid || params.actor.uid;
  const actorName = (params.actor.displayName || params.actor.email || 'Staff').trim().slice(0, 120) || 'Staff';
  const nowIso = new Date().toISOString();
  const orderRef = doc(db, 'orders', params.order.id);
  const refundRef = doc(db, 'refunds', refundId);
  let refundedOrderNumber = params.order.orderNumber;
  let refundedEnv: AppEnvironment = params.order.environment === 'test' ? 'test' : 'production';

  try {
    await runTransaction(db, async (tx) => {
      const orderSnap = await tx.get(orderRef);
      if (!orderSnap.exists()) {
        throw new Error(`Order #${params.order.orderNumber} could not be found.`);
      }
      const liveOrder = orderSnap.data() as Order;
      refundedOrderNumber = liveOrder.orderNumber || params.order.orderNumber;
      refundedEnv = liveOrder.environment === 'test' ? 'test' : 'production';

      const livePaid = roundMoney(Math.max(0, Number(liveOrder.paidAmount ?? 0)));
      const liveRefunded = roundMoney(Math.max(0, Number(liveOrder.refundedAmount ?? 0)));
      const remainingRefundable = roundMoney(Math.max(0, livePaid - liveRefunded));
      if (refundAmt > roundMoney(remainingRefundable + 0.01)) {
        throw new Error(
          `Refund amount ($${refundAmt.toFixed(2)}) exceeds remaining paid balance ($${remainingRefundable.toFixed(2)}).`
        );
      }

      // Read live ingredients BEFORE any writes when restoring production inventory
      const restorePlan: Array<{
        ingId: string;
        ingName: string;
        restoreQty: number;
        unitCost: number;
        liveStock: number;
      }> = [];
      if (
        params.restoreInventory &&
        liveOrder.inventoryDeducted &&
        params.recipes &&
        params.ingredients
      ) {
        const totalsByIng = new Map<string, { ing: Ingredient; qty: number }>();
        for (const item of liveOrder.items || []) {
          const recipe = params.recipes.find((r) => r.productId === item.productId);
          if (!recipe) continue;
          for (const line of recipe.ingredients) {
            const ing = params.ingredients.find((i) => i.id === line.ingredientId);
            if (!ing) continue;
            const prev = totalsByIng.get(ing.id);
            totalsByIng.set(ing.id, { ing, qty: (prev?.qty ?? 0) + line.quantity * item.quantity });
          }
        }
        const ingSnaps = await Promise.all(
          Array.from(totalsByIng.values()).map(({ ing }) => tx.get(doc(db, 'ingredients', ing.id)))
        );
        let idx = 0;
        for (const { ing, qty } of totalsByIng.values()) {
          const snap = ingSnaps[idx++];
          const liveStock = snap.exists()
            ? Number(snap.data().currentStock ?? ing.currentStock ?? 0)
            : Number(ing.currentStock ?? 0);
          restorePlan.push({
            ingId: ing.id,
            ingName: String(ing.name || 'Ingredient').slice(0, 120),
            restoreQty: roundMoney(qty),
            unitCost: Math.max(0, Number(ing.unitCost) || 0),
            liveStock,
          });
        }
      }

      const nextRefunded = roundMoney(liveRefunded + refundAmt);
      const isFullRefund = nextRefunded >= roundMoney(livePaid - 0.01);
      const nextPaymentStatus = isFullRefund ? 'refunded' : 'partially_refunded';
      const nextOrderStatus: OrderStatus = isFullRefund ? 'refunded' : liveOrder.status;

      const nextHistory = [
        ...(Array.isArray(liveOrder.statusHistory) ? liveOrder.statusHistory : []).slice(-24),
        {
          status: nextOrderStatus,
          at: nowIso,
          by: actorName,
          note: `Refund $${refundAmt.toFixed(2)} (${params.method}): ${params.reason}`.slice(0, 240),
        },
      ];

      tx.set(
        refundRef,
        cleanPayload({
          orderId: params.order.id,
          orderNumber: refundedOrderNumber,
          environment: refundedEnv,
          amount: refundAmt,
          method: params.method ? String(params.method).slice(0, 40) : undefined,
          reason: params.reason.slice(0, 280),
          approvedByUid: actorUid,
          approvedByName: actorName,
          createdAt: serverTimestamp(),
        })
      );

      tx.update(
        orderRef,
        cleanPayload({
          refundedAmount: nextRefunded,
          paymentStatus: nextPaymentStatus,
          status: nextOrderStatus,
          statusHistory: nextHistory,
          updatedAt: serverTimestamp(),
        })
      );

      for (const item of restorePlan) {
        // Test environment refunds NEVER mutate production ingredient stock
        if (refundedEnv !== 'test') {
          tx.update(doc(db, 'ingredients', item.ingId), {
            currentStock: roundMoney(item.liveStock + item.restoreQty),
            updatedAt: serverTimestamp(),
          });
        }
        tx.set(
          doc(db, 'inventory_transactions', generateId('invtx')),
          cleanPayload({
            ingredientId: item.ingId,
            ingredientName: item.ingName,
            type: 'refund_restore',
            quantityDelta: item.restoreQty,
            unitCost: item.unitCost,
            totalCost: roundMoney(item.restoreQty * item.unitCost),
            orderId: params.order.id,
            reason: `Refund restore for Order #${refundedOrderNumber}`.slice(0, 280),
            performedByUid: actorUid,
            performedByName: actorName,
            environment: refundedEnv,
            createdAt: serverTimestamp(),
          })
        );
      }
    });
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes('exceeds remaining') ||
        error.message.includes('could not be found'))
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.WRITE, `refunds/${refundId}`);
  }

  // Update open cash shift if cash refund
  if (params.method.trim().toLowerCase() === 'cash') {
    try {
      const shiftQ = query(
        collection(db, 'cash_register_shifts'),
        where('environment', '==', refundedEnv),
        where('status', '==', 'open'),
        limit(1)
      );
      const shiftSnap = await getDocs(shiftQ);
      if (!shiftSnap.empty) {
        const shiftRef = doc(db, 'cash_register_shifts', shiftSnap.docs[0].id);
        await runTransaction(db, async (tx) => {
          const liveShift = await tx.get(shiftRef);
          if (!liveShift.exists() || liveShift.data().status !== 'open') return;
          const sData = liveShift.data();
          const nextCashRefunds = roundMoney(Number(sData.cashRefunds ?? 0) + refundAmt);
          const expected = roundMoney(
            Number(sData.openingBalance ?? 0) +
              Number(sData.cashSales ?? 0) -
              nextCashRefunds -
              Number(sData.cashExpenses ?? 0) -
              Number(sData.cashDeposits ?? 0)
          );
          tx.update(shiftRef, {
            cashRefunds: nextCashRefunds,
            expectedClosing: expected,
            updatedAt: serverTimestamp(),
          });
        });
      }
    } catch {
      // Shift update is non-blocking
    }
  }

  await logAudit({
    actorUid,
    actorEmail: params.actor.email,
    actorRole: params.actor.role,
    action: 'REFUND_APPROVED',
    resourceType: 'refunds',
    resourceId: refundId,
    details: `Approved $${refundAmt.toFixed(2)} refund for Order #${refundedOrderNumber}: ${params.reason}`,
    environment: refundedEnv,
  });
}

/**
 * Transitions order status + syncs Kitchen Ticket + auto-deducts recipe inventory
 * at configured preparation stage with idempotency control (`inventoryDeducted`).
 */
export async function updateOrderStatusSynced(params: {
  order: Order;
  nextStatus: OrderStatus;
  actor: UserAccount;
  note?: string;
  recipes?: RecipeBOM[];
  ingredients?: Ingredient[];
}): Promise<{ deductedCount: number }> {
  const { order, nextStatus, actor, note, recipes = [], ingredients = [] } = params;
  const actorUid = auth.currentUser?.uid || actor.uid;
  const actorName = (actor.displayName || actor.email || 'Staff').trim().slice(0, 120) || 'Staff';
  const nowIso = new Date().toISOString();
  const nextHistory = [
    ...(Array.isArray(order.statusHistory) ? order.statusHistory : []).slice(-24),
    {
      status: nextStatus,
      at: nowIso,
      by: actorName,
      note: (note || `Status updated to ${nextStatus}`).slice(0, 240),
    },
  ];

  let shouldDeductInventory = false;
  if (!order.inventoryDeducted && ['accepted', 'preparing', 'ready'].includes(nextStatus)) {
    const matchedRecipes = order.items
      .map((item) => recipes.find((r) => r.productId === item.productId && r.ingredients.length > 0))
      .filter((r): r is RecipeBOM => Boolean(r));
    if (matchedRecipes.some((r) => r.deductionStage === nextStatus)) {
      shouldDeductInventory = true;
    }
  }

  const batch = writeBatch(db);
  batch.update(
    doc(db, 'orders', order.id),
    cleanPayload({
      status: nextStatus,
      statusHistory: nextHistory,
      inventoryDeducted: shouldDeductInventory ? true : order.inventoryDeducted,
      discountAmount:
        order.discountAmount == null || Number.isNaN(Number(order.discountAmount)) ? 0 : undefined,
      deliveryFee:
        order.deliveryFee == null || Number.isNaN(Number(order.deliveryFee)) ? 0 : undefined,
      gstAmount:
        order.gstAmount == null || Number.isNaN(Number(order.gstAmount)) ? 0 : undefined,
      paidAmount:
        order.paidAmount == null || Number.isNaN(Number(order.paidAmount)) ? 0 : undefined,
      refundedAmount:
        order.refundedAmount == null || Number.isNaN(Number(order.refundedAmount)) ? 0 : undefined,
      updatedAt: serverTimestamp(),
    })
  );

  // Sync Kitchen Ticket if it exists
  const kdsStatusMap: Record<OrderStatus, KitchenTicket['status']> = {
    new: 'new',
    accepted: 'accepted',
    preparing: 'preparing',
    ready: 'ready',
    collected: 'completed',
    served: 'completed',
    out_for_delivery: 'completed',
    completed: 'completed',
    rejected: 'cancelled',
    cancelled: 'cancelled',
    refunded: 'cancelled',
  };

  try {
    const kdsSnap = await getDoc(doc(db, 'kitchen_tickets', `kds_${order.id}`));
    if (kdsSnap.exists()) {
      batch.update(doc(db, 'kitchen_tickets', `kds_${order.id}`), {
        status: kdsStatusMap[nextStatus],
        updatedAt: serverTimestamp(),
      });
    }
  } catch {
    // Non-blocking if KDS ticket does not exist
  }

  // IMPORTANT: Kitchen completion MUST NEVER prematurely close or free a dine-in table!
  // Table closure is strictly managed via closeTableSessionAtomic after payment verification.

  // Automatic BOM inventory deduction with duplicate-prevention guard
  let deductedCount = 0;
  if (shouldDeductInventory) {
    const totalsByIng = new Map<string, { ing: Ingredient; qty: number }>();
    for (const item of order.items) {
      const recipe = recipes.find((r) => r.productId === item.productId);
      if (!recipe) continue;
      for (const line of recipe.ingredients) {
        const ing = ingredients.find((i) => i.id === line.ingredientId);
        if (!ing) continue;
        const prev = totalsByIng.get(ing.id);
        const addQty = line.quantity * item.quantity;
        totalsByIng.set(ing.id, { ing, qty: (prev?.qty ?? 0) + addQty });
      }
    }

    for (const { ing, qty } of totalsByIng.values()) {
      const deductQty = roundMoney(qty);
      const safeUnitCost = Math.max(0, Number(ing.unitCost) || 0);
      // Test orders NEVER mutate production ingredient stock
      if (order.environment !== 'test') {
        batch.update(doc(db, 'ingredients', ing.id), {
          currentStock: roundMoney(Number(ing.currentStock || 0) - deductQty),
          updatedAt: serverTimestamp(),
        });
      }
      batch.set(
        doc(db, 'inventory_transactions', generateId('invtx')),
        cleanPayload({
          ingredientId: ing.id,
          ingredientName: String(ing.name || 'Ingredient').slice(0, 120),
          type: 'order_deduction',
          quantityDelta: -deductQty,
          unitCost: safeUnitCost,
          totalCost: roundMoney(deductQty * safeUnitCost),
          orderId: order.id,
          idempotencyKey: `deduct_${order.id}_${ing.id}`,
          reason: `Auto-deduction at ${nextStatus} stage for Order #${order.orderNumber}`.slice(0, 280),
          performedByUid: actorUid,
          performedByName: actorName,
          environment: order.environment,
          createdAt: serverTimestamp(),
        })
      );
      deductedCount++;
    }
  }

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `orders/${order.id}`);
  }

  return { deductedCount };
}

/**
 * Atomically recalls a Ready / Served / Completed Kitchen Display ticket back to `preparing`.
 * Resets item-level `completed: false`, clears ready/completed timestamps on KDS ticket,
 * synchronises `orders` and `kitchen_tickets`, preserves payments, table info, and `inventoryDeducted`,
 * rejects cancelled/refunded/rejected orders, and records `KDS_ORDER_RECALLED` audit log.
 */
export async function recallKitchenOrderAtomic(params: {
  order: Order;
  actor: UserAccount;
  reason?: string;
}): Promise<void> {
  const { order, actor, reason } = params;
  const fbUser = auth.currentUser;
  if (!fbUser) {
    throw new Error('Your sign-in session expired. Please sign in with Google again.');
  }

  const normalizedRole = String(actor?.role || '').trim().toLowerCase();
  const normalizedStatus = String(actor?.status || '').trim().toLowerCase();
  const isBootstrappedOwner =
    Boolean(fbUser.emailVerified) &&
    fbUser.email?.toLowerCase() === BOOTSTRAPPED_OWNER_EMAIL.toLowerCase();
  const allowedRoles = new Set(['owner', 'admin', 'administrator', 'manager', 'cashier', 'kitchen']);
  if (!isBootstrappedOwner && (normalizedStatus !== 'active' || !allowedRoles.has(normalizedRole))) {
    throw new Error('Only authorised kitchen or POS staff can recall completed tickets.');
  }

  const actorUid = fbUser.uid || actor.uid;
  const actorName =
    (actor?.displayName || fbUser.displayName || actor?.email || fbUser.email || 'Kitchen')
      .trim()
      .slice(0, 120) || 'Kitchen';
  const nowIso = new Date().toISOString();
  const orderRef = doc(db, 'orders', order.id);
  const kdsRef = doc(db, 'kitchen_tickets', `kds_${order.id}`);
  let recalledOrderNumber = order.orderNumber;
  let recalledEnv: AppEnvironment = order.environment === 'test' ? 'test' : 'production';

  try {
    await runTransaction(db, async (tx) => {
      const [orderSnap, kdsSnap] = await Promise.all([tx.get(orderRef), tx.get(kdsRef)]);
      if (!orderSnap.exists()) {
        throw new Error(`Order #${order.orderNumber} no longer exists.`);
      }

      const liveOrder = orderSnap.data() as Order;
      recalledOrderNumber = liveOrder.orderNumber || order.orderNumber;
      recalledEnv = liveOrder.environment === 'test' ? 'test' : 'production';

      if (liveOrder.held) {
        throw new Error(`Held draft #${recalledOrderNumber} cannot be recalled in KDS.`);
      }
      if (['cancelled', 'refunded', 'rejected'].includes(liveOrder.status)) {
        throw new Error(`Cancelled, refunded, or rejected order #${recalledOrderNumber} cannot be recalled.`);
      }

      const resetOrderItems = (Array.isArray(liveOrder.items) ? liveOrder.items : []).map((item) =>
        cleanPayload({
          ...(item as unknown as Record<string, unknown>),
          completed: false,
        })
      );

      const nextHistory = [
        ...(Array.isArray(liveOrder.statusHistory) ? liveOrder.statusHistory : []).slice(-24),
        {
          status: 'preparing',
          at: nowIso,
          by: actorName,
          note: (reason?.trim()
            ? `KDS recalled to preparing: ${reason.trim()}`
            : 'KDS recalled ticket back to preparing (items reset)'
          ).slice(0, 240),
        },
      ];

      tx.update(
        orderRef,
        cleanPayload({
          status: 'preparing',
          items: resetOrderItems,
          statusHistory: nextHistory,
          discountAmount:
            liveOrder.discountAmount == null || Number.isNaN(Number(liveOrder.discountAmount))
              ? 0
              : undefined,
          deliveryFee:
            liveOrder.deliveryFee == null || Number.isNaN(Number(liveOrder.deliveryFee))
              ? 0
              : undefined,
          gstAmount:
            liveOrder.gstAmount == null || Number.isNaN(Number(liveOrder.gstAmount))
              ? 0
              : undefined,
          paidAmount:
            liveOrder.paidAmount == null || Number.isNaN(Number(liveOrder.paidAmount))
              ? 0
              : undefined,
          refundedAmount:
            liveOrder.refundedAmount == null || Number.isNaN(Number(liveOrder.refundedAmount))
              ? 0
              : undefined,
          updatedAt: serverTimestamp(),
        })
      );

      if (kdsSnap.exists()) {
        const liveKds = kdsSnap.data() as KitchenTicket;
        const resetKdsItems = (Array.isArray(liveKds.items) && liveKds.items.length > 0
          ? liveKds.items
          : liveOrder.items || []
        ).map((item) =>
          cleanPayload({
            ...(item as unknown as Record<string, unknown>),
            completed: false,
          })
        );
        tx.update(kdsRef, {
          status: 'preparing',
          items: resetKdsItems,
          readyAt: deleteField(),
          completedAt: deleteField(),
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes('cannot be recalled') || error.message.includes('no longer exists'))
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, `orders/${order.id}`);
  }

  await logAudit({
    actorUid,
    actorEmail: actor.email,
    actorRole: normalizedRole || 'kitchen',
    action: 'KDS_ORDER_RECALLED',
    resourceType: 'orders',
    resourceId: order.id,
    details: `Recalled KDS ticket #${recalledOrderNumber} back to preparing${reason ? `: ${reason}` : ''}`,
    environment: recalledEnv,
  });
}

/**
 * Atomically toggles an individual line item's `completed` state on both `orders` and `kitchen_tickets`.
 */
export async function syncKitchenItemCompleted(params: {
  order: Order;
  lineId: string;
}): Promise<void> {
  const { order, lineId } = params;
  const orderRef = doc(db, 'orders', order.id);
  const kdsRef = doc(db, 'kitchen_tickets', `kds_${order.id}`);

  const nextItems = order.items.map((item) =>
    cleanPayload({
      ...(item as unknown as Record<string, unknown>),
      completed: item.lineId === lineId ? !item.completed : Boolean(item.completed),
    })
  );

  const batch = writeBatch(db);
  batch.update(orderRef, {
    items: nextItems,
    updatedAt: serverTimestamp(),
  });

  try {
    const kdsSnap = await getDoc(kdsRef);
    if (kdsSnap.exists()) {
      batch.update(kdsRef, {
        items: nextItems,
        updatedAt: serverTimestamp(),
      });
    }
  } catch {
    // Non-blocking if KDS ticket does not exist
  }

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `orders/${order.id}`);
  }
}

// ============================================================================
// ATOMIC DINE-IN TABLE ALLOCATION, SESSION, TRANSFER, MERGE & CLOSURE OPS
// ============================================================================

/**
 * Atomically allocates an unassigned (or reassigns a) dine-in order to a target table
 * using Firestore runTransaction. NEVER creates duplicate orders or duplicate kitchen tickets.
 * Prevents duplicate active sessions on the target table.
 */
export async function allocateTableToOrderAtomic(params: {
  order: Order;
  targetTable: DiningTable;
  actor: UserAccount;
  existingActiveOrderIds?: string[];
  mergeIntoOccupiedConfirmed?: boolean;
}): Promise<{ tableSessionId: string }> {
  const { order, targetTable, actor, existingActiveOrderIds = [], mergeIntoOccupiedConfirmed = false } = params;

  const fbUser = auth.currentUser;
  if (!fbUser) {
    throw new Error('Your sign-in session expired. Please sign in with Google again.');
  }

  const normalizedRole = String(actor?.role || '').trim().toLowerCase();
  const normalizedStatus = String(actor?.status || '').trim().toLowerCase();
  const isBootstrappedOwner =
    Boolean(fbUser.emailVerified) &&
    fbUser.email?.toLowerCase() === BOOTSTRAPPED_OWNER_EMAIL.toLowerCase();
  const allowedRoles = new Set(['owner', 'admin', 'administrator', 'manager', 'cashier']);
  const isAuthorisedStaff =
    isBootstrappedOwner ||
    (Boolean(actor) && normalizedStatus === 'active' && allowedRoles.has(normalizedRole));

  if (!isAuthorisedStaff) {
    throw new Error('Unable to assign table. Please check your permissions or contact the administrator.');
  }

  if (targetTable.status === 'disabled') {
    throw new Error(`Table ${targetTable.tableNumber} is disabled and cannot be allocated.`);
  }
  if (targetTable.status === 'requires_cleaning') {
    throw new Error(`Table ${targetTable.tableNumber} requires cleaning before seating guests.`);
  }

  const actorUid = fbUser.uid || actor.uid;
  const actorName =
    (actor?.displayName || fbUser.displayName || actor?.email || fbUser.email || 'Staff')
      .trim()
      .slice(0, 120) || 'Staff';
  const nowIso = new Date().toISOString();
  const orderRef = doc(db, 'orders', order.id);
  const kdsRef = doc(db, 'kitchen_tickets', `kds_${order.id}`);
  const tableRef = doc(db, 'tables', targetTable.id);

  let finalSessionId = '';
  let auditEnv: AppEnvironment = order.environment === 'test' ? 'test' : 'production';
  let auditAction = 'TABLE_ALLOCATED';
  let auditDetails = `Order #${order.orderNumber} allocated to Table ${targetTable.tableNumber}`;
  let currentStepOp: OperationType = OperationType.UPDATE;
  let currentStepPath = `orders/${order.id}`;
  const plannedWrites: Array<{
    collection: string;
    docId: string;
    operation: 'create' | 'update';
    keys: string[];
  }> = [];
  let schemaDiag: Record<string, unknown> = {
    orderId: order.id,
    targetTableId: targetTable.id,
    actorRole: normalizedRole || (isBootstrappedOwner ? 'owner' : 'unknown'),
    emailVerified: Boolean(fbUser.emailVerified),
    isBootstrappedOwner,
  };

  type AllocationWriteOp = {
    collection: string;
    docId: string;
    operation: 'create' | 'update';
    ref: ReturnType<typeof doc>;
    payload: Record<string, unknown>;
  };

  const buildAllocationPlan = async (
    readDoc: (ref: ReturnType<typeof doc>) => Promise<Awaited<ReturnType<typeof getDoc>>>
  ): Promise<{ idempotentSessionId: string | null; writeOps: AllocationWriteOp[] }> => {
    plannedWrites.length = 0;
    currentStepOp = OperationType.GET;
    currentStepPath = `orders/${order.id}`;
    const [orderSnap, kdsSnap, tableSnap] = await Promise.all([
      readDoc(orderRef),
      readDoc(kdsRef),
      readDoc(tableRef),
    ]);

    if (!orderSnap.exists()) {
      throw new Error('Order record no longer exists.');
    }
    if (!tableSnap.exists()) {
      throw new Error('Selected table record no longer exists.');
    }

    const liveOrder = orderSnap.data() as Order;
    const liveTable = tableSnap.data() as DiningTable;
    const orderEnv: AppEnvironment = liveOrder.environment === 'test' ? 'test' : 'production';
    auditEnv = orderEnv;

    if (liveOrder.status === 'cancelled' || liveOrder.status === 'refunded' || liveOrder.status === 'rejected') {
      throw new Error('Cancelled or refunded orders cannot be assigned to a table.');
    }

    if (liveTable.status === 'disabled') {
      throw new Error(`Table ${liveTable.tableNumber} is disabled.`);
    }
    if (liveTable.status === 'requires_cleaning') {
      throw new Error(`Table ${liveTable.tableNumber} requires cleaning before seating guests.`);
    }

    // Concurrent allocation guard: if caller thought order was unassigned, but another staff member already assigned it to a different table
    if (!order.tableId && liveOrder.tableId && liveOrder.tableId !== targetTable.id) {
      throw new Error(
        `Order #${liveOrder.orderNumber} was just assigned to Table ${liveOrder.tableNumber || liveOrder.tableId} by another staff member. Refresh and verify before reassigning.`
      );
    }

    // Idempotent return if already assigned to this exact table with an active session
    if (liveOrder.tableId === targetTable.id && liveOrder.tableSessionId && liveOrder.allocationStatus === 'assigned') {
      return { idempotentSessionId: liveOrder.tableSessionId, writeOps: [] };
    }

    // Pre-resolve open session for test mode safely via collection query before tx/batch reads
    let preResolvedTestSessionId = '';
    if ((order.environment === 'test') && targetTable.id) {
      try {
        const tsSnap = await getDocs(
          query(
            collection(db, 'table_sessions'),
            where('environment', '==', 'test'),
            where('tableId', '==', targetTable.id),
            limit(10)
          )
        );
        const openTestSess = tsSnap.docs.find((d) => (d.data() as TableSession).status !== 'closed');
        if (openTestSess) {
          preResolvedTestSessionId = openTestSess.id;
        }
      } catch {
        // Ignore query error and rely on tx read
      }
    }

    // Read target active session + previous table/session (if reassigning) BEFORE any writes
    let activeSessionSnap: Awaited<ReturnType<typeof getDoc>> | null = null;
    const candidateTargetSessId =
      orderEnv === 'test'
        ? preResolvedTestSessionId || ''
        : liveTable.activeSessionId || '';
    if (candidateTargetSessId) {
      currentStepPath = `table_sessions/${candidateTargetSessId}`;
      const candidateSnap = await readDoc(doc(db, 'table_sessions', candidateTargetSessId));
      if (
        candidateSnap.exists() &&
        (candidateSnap.data() as TableSession).status !== 'closed' &&
        (candidateSnap.data() as TableSession).environment === orderEnv
      ) {
        activeSessionSnap = candidateSnap;
      }
    }

    let prevTableSnap: Awaited<ReturnType<typeof getDoc>> | null = null;
    let prevSessionSnap: Awaited<ReturnType<typeof getDoc>> | null = null;
    if (liveOrder.tableId && liveOrder.tableId !== targetTable.id) {
      if (orderEnv !== 'test') {
        prevTableSnap = await readDoc(doc(db, 'tables', liveOrder.tableId));
      }
      if (liveOrder.tableSessionId) {
        const pSess = await readDoc(doc(db, 'table_sessions', liveOrder.tableSessionId));
        if (pSess.exists() && (pSess.data() as TableSession).status !== 'closed') {
          prevSessionSnap = pSess;
        }
      }
    }

    const kdsData = kdsSnap.exists() ? (kdsSnap.data() as Record<string, unknown>) : null;
    schemaDiag = {
      ...schemaDiag,
      orderEnv,
      orderSource: liveOrder.source ?? null,
      orderType: liveOrder.orderType ?? null,
      orderStatus: liveOrder.status ?? null,
      orderCreatedAtOk: Boolean(liveOrder.createdAt && typeof (liveOrder.createdAt as { toMillis?: unknown }).toMillis === 'function'),
      orderUpdatedAtOk: Boolean(liveOrder.updatedAt && typeof (liveOrder.updatedAt as { toMillis?: unknown }).toMillis === 'function'),
      orderNumsOk:
        (liveOrder.discountAmount === undefined || (typeof liveOrder.discountAmount === 'number' && liveOrder.discountAmount >= 0)) &&
        (liveOrder.deliveryFee === undefined || (typeof liveOrder.deliveryFee === 'number' && liveOrder.deliveryFee >= 0)) &&
        (liveOrder.gstAmount === undefined || (typeof liveOrder.gstAmount === 'number' && liveOrder.gstAmount >= 0)) &&
        (liveOrder.paidAmount === undefined || (typeof liveOrder.paidAmount === 'number' && liveOrder.paidAmount >= 0)) &&
        (liveOrder.refundedAmount === undefined || (typeof liveOrder.refundedAmount === 'number' && liveOrder.refundedAmount >= 0)),
      orderHistoryLen: Array.isArray(liveOrder.statusHistory) ? liveOrder.statusHistory.length : 0,
      kdsExists: kdsSnap.exists(),
      kdsCreatedAtOk: Boolean(kdsData?.createdAt && typeof (kdsData.createdAt as { toMillis?: unknown }).toMillis === 'function'),
      tableStatus: liveTable.status ?? null,
      activeSessionExists: Boolean(activeSessionSnap),
    };

    const hasLiveTableOrder = Boolean(String(liveTable.currentOrderId || '').trim());
    // Test allocations derive table occupancy strictly from test sessions/orders so production tables are never conflated
    const isTableOccupied =
      orderEnv === 'test'
        ? Boolean(activeSessionSnap) || existingActiveOrderIds.length > 0
        : Boolean(activeSessionSnap) ||
          existingActiveOrderIds.length > 0 ||
          ((liveTable.status === 'occupied' || liveTable.status === 'awaiting_payment') && hasLiveTableOrder);

    if (isTableOccupied && !mergeIntoOccupiedConfirmed && liveOrder.tableId !== targetTable.id) {
      throw new Error(
        `Table ${liveTable.tableNumber} is currently occupied. Please confirm adding this order to the existing table session.`
      );
    }

    const transferHistory: TableTransferEntry[] = [
      ...(Array.isArray(liveOrder.tableTransferHistory) ? liveOrder.tableTransferHistory : []).slice(-20),
    ];
    if (liveOrder.tableId && liveOrder.tableId !== targetTable.id) {
      transferHistory.push({
        fromTableId: liveOrder.tableId,
        fromTableNumber: liveOrder.tableNumber,
        toTableId: targetTable.id,
        toTableNumber: liveTable.tableNumber,
        transferredByUid: actorUid,
        transferredByName: actorName,
        transferredAt: nowIso,
        reason: 'Manual table reallocation',
      });
    }

    const safeOrderCustName = liveOrder.customerName
      ? String(liveOrder.customerName).trim().slice(0, 120)
      : undefined;
    const safeOrderCustPhone = liveOrder.customerPhone
      ? String(liveOrder.customerPhone).trim().slice(0, 40)
      : undefined;

    const writeOps: AllocationWriteOp[] = [];

    if (activeSessionSnap) {
      finalSessionId = activeSessionSnap.id;
      const sessData = activeSessionSnap.data() as TableSession;
      const prevOrderIds = Array.isArray(sessData.orderIds) ? sessData.orderIds : [];
      const mergedIds = Array.from(
        new Set([...prevOrderIds, ...existingActiveOrderIds, order.id])
      ).slice(0, 100);
      const rawSessCustName = sessData.customerName;
      const rawSessCustPhone = sessData.customerPhone;
      const safeSessCustName = rawSessCustName
        ? String(rawSessCustName).trim().slice(0, 120)
        : safeOrderCustName;
      const safeSessCustPhone = rawSessCustPhone
        ? String(rawSessCustPhone).trim().slice(0, 40)
        : safeOrderCustPhone;
      const sessionUpdatePayload = cleanPayload({
        orderIds: mergedIds,
        customerName: safeSessCustName || undefined,
        customerPhone: safeSessCustPhone || undefined,
        updatedAt: serverTimestamp(),
      });
      writeOps.push({
        collection: 'table_sessions',
        docId: finalSessionId,
        operation: 'update',
        ref: doc(db, 'table_sessions', finalSessionId),
        payload: sessionUpdatePayload,
      });
    } else {
      finalSessionId = generateId('tsess');
      const initialIds = Array.from(new Set([...existingActiveOrderIds, order.id])).slice(0, 100);
      const sessionCreatePayload = cleanPayload({
        environment: orderEnv,
        tableId: targetTable.id,
        tableNumber: String(liveTable.tableNumber).slice(0, 32),
        status: 'open',
        orderIds: initialIds,
        customerName: safeOrderCustName || undefined,
        customerPhone: safeOrderCustPhone || undefined,
        openedAt: nowIso,
        openedByUid: actorUid,
        openedByName: actorName,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      writeOps.push({
        collection: 'table_sessions',
        docId: finalSessionId,
        operation: 'create',
        ref: doc(db, 'table_sessions', finalSessionId),
        payload: sessionCreatePayload,
      });
    }

    if (prevSessionSnap) {
      const prevSessData = prevSessionSnap.data() as TableSession;
      const remainingIds = (Array.isArray(prevSessData.orderIds) ? prevSessData.orderIds : []).filter(
        (id) => id !== order.id
      );

      if (remainingIds.length === 0) {
        writeOps.push({
          collection: 'table_sessions',
          docId: prevSessionSnap.id,
          operation: 'update',
          ref: doc(db, 'table_sessions', prevSessionSnap.id),
          payload: {
            orderIds: [],
            status: 'closed',
            closedAt: nowIso,
            closedByUid: actorUid,
            closedByName: actorName,
            updatedAt: serverTimestamp(),
          },
        });
        if (orderEnv !== 'test' && prevTableSnap && prevTableSnap.exists()) {
          writeOps.push({
            collection: 'tables',
            docId: prevTableSnap.id,
            operation: 'update',
            ref: doc(db, 'tables', prevTableSnap.id),
            payload: {
              status: 'available',
              currentOrderId: '',
              activeSessionId: '',
              occupiedAt: deleteField(),
              updatedAt: serverTimestamp(),
            },
          });
        }
      } else {
        writeOps.push({
          collection: 'table_sessions',
          docId: prevSessionSnap.id,
          operation: 'update',
          ref: doc(db, 'table_sessions', prevSessionSnap.id),
          payload: {
            orderIds: remainingIds,
            updatedAt: serverTimestamp(),
          },
        });
      }
    }

    const nextHistory = [
      ...(Array.isArray(liveOrder.statusHistory) ? liveOrder.statusHistory : []).slice(-24),
      {
        status: liveOrder.status,
        at: nowIso,
        by: actorName,
        note: (liveOrder.tableNumber
          ? `Table reassigned from ${liveOrder.tableNumber} to Table ${liveTable.tableNumber}`
          : `Allocated to Table ${liveTable.tableNumber}`).slice(0, 240),
      },
    ];

    const orderUpdatePayload = cleanPayload({
      tableId: targetTable.id,
      tableNumber: String(liveTable.tableNumber).slice(0, 32),
      tableSessionId: finalSessionId,
      allocationStatus: 'assigned',
      allocatedByUid: actorUid,
      allocatedByName: actorName,
      allocatedAt: serverTimestamp(),
      previousTableId: liveOrder.tableId || undefined,
      previousTableNumber: liveOrder.tableNumber ? String(liveOrder.tableNumber).slice(0, 32) : undefined,
      tableTransferHistory: transferHistory.length > 0 ? transferHistory : undefined,
      discountAmount: liveOrder.discountAmount == null || Number.isNaN(Number(liveOrder.discountAmount)) ? 0 : undefined,
      deliveryFee: liveOrder.deliveryFee == null || Number.isNaN(Number(liveOrder.deliveryFee)) ? 0 : undefined,
      gstAmount: liveOrder.gstAmount == null || Number.isNaN(Number(liveOrder.gstAmount)) ? 0 : undefined,
      paidAmount: liveOrder.paidAmount == null || Number.isNaN(Number(liveOrder.paidAmount)) ? 0 : undefined,
      refundedAmount: liveOrder.refundedAmount == null || Number.isNaN(Number(liveOrder.refundedAmount)) ? 0 : undefined,
      statusHistory: nextHistory,
      updatedAt: serverTimestamp(),
    });
    writeOps.push({
      collection: 'orders',
      docId: order.id,
      operation: 'update',
      ref: orderRef,
      payload: orderUpdatePayload,
    });

    if (kdsSnap.exists()) {
      const kdsUpdatePayload = cleanPayload({
        tableId: targetTable.id,
        tableNumber: String(liveTable.tableNumber).slice(0, 32),
        tableSessionId: finalSessionId,
        allocationStatus: 'assigned',
        updatedAt: serverTimestamp(),
      });
      writeOps.push({
        collection: 'kitchen_tickets',
        docId: `kds_${order.id}`,
        operation: 'update',
        ref: kdsRef,
        payload: kdsUpdatePayload,
      });
    }

    // Never mutate shared Production `tables/{id}` occupancy from Test environment allocations
    if (orderEnv !== 'test') {
      const hasValidOccupiedTs = Boolean(
        activeSessionSnap &&
          liveTable.occupiedAt &&
          typeof (liveTable.occupiedAt as { toMillis?: unknown }).toMillis === 'function'
      );
      const tableUpdatePayload = cleanPayload({
        status:
          activeSessionSnap && liveTable.status === 'awaiting_payment'
            ? 'awaiting_payment'
            : 'occupied',
        currentOrderId: order.id,
        activeSessionId: finalSessionId,
        occupiedAt: hasValidOccupiedTs ? undefined : serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      writeOps.push({
        collection: 'tables',
        docId: targetTable.id,
        operation: 'update',
        ref: tableRef,
        payload: tableUpdatePayload,
      });
    }

    for (const op of writeOps) {
      plannedWrites.push({
        collection: op.collection,
        docId: op.docId,
        operation: op.operation,
        keys: Object.keys(op.payload),
      });
    }

    auditAction = liveOrder.tableId ? 'TABLE_REASSIGNED' : 'TABLE_ALLOCATED';
    auditDetails = `Order #${liveOrder.orderNumber} allocated to Table ${liveTable.tableNumber} (session ${finalSessionId})`.slice(0, 480);

    return { idempotentSessionId: null as string | null, writeOps };
  };

  const isBusinessValidationError = (err: unknown): boolean =>
    err instanceof Error &&
    (err.message.includes('Table ') ||
      err.message.includes('Unable to assign table') ||
      err.message.includes('just assigned') ||
      err.message.includes('Cancelled or refunded') ||
      err.message.includes('no longer exists'));

  try {
    await runTransaction(db, async (tx) => {
      const plan = await buildAllocationPlan((ref) => tx.get(ref));
      if (plan.idempotentSessionId) {
        finalSessionId = plan.idempotentSessionId;
        return;
      }
      for (const op of plan.writeOps) {
        currentStepOp = op.operation === 'create' ? OperationType.CREATE : OperationType.UPDATE;
        currentStepPath = `${op.collection}/${op.docId}`;
        if (op.operation === 'create') {
          tx.set(op.ref, op.payload);
        } else {
          tx.update(op.ref, op.payload);
        }
      }
    });
  } catch (error) {
    if (isBusinessValidationError(error)) {
      throw error;
    }

    const txFirebaseCode =
      error && typeof error === 'object' && 'code' in error && typeof (error as { code?: unknown }).code === 'string'
        ? (error as { code: string }).code
        : null;

    // Atomic writeBatch fallback if runTransaction encounters a Firestore transaction-rules permission rejection
    if (txFirebaseCode === 'permission-denied') {
      try {
        const batchPlan = await buildAllocationPlan((ref) => getDoc(ref));
        if (batchPlan.idempotentSessionId) {
          finalSessionId = batchPlan.idempotentSessionId;
        } else {
          const batch = writeBatch(db);
          for (const op of batchPlan.writeOps) {
            currentStepOp = op.operation === 'create' ? OperationType.CREATE : OperationType.UPDATE;
            currentStepPath = `${op.collection}/${op.docId}`;
            if (op.operation === 'create') {
              batch.set(op.ref, op.payload);
            } else {
              batch.update(op.ref, op.payload);
            }
          }
          await batch.commit();
        }
      } catch (batchError) {
        if (isBusinessValidationError(batchError)) {
          throw batchError;
        }
        const batchFirebaseCode =
          batchError &&
          typeof batchError === 'object' &&
          'code' in batchError &&
          typeof (batchError as { code?: unknown }).code === 'string'
            ? (batchError as { code: string }).code
            : null;
        let userDocDiag: Record<string, unknown> = {};
        let adminDocExists = false;
        let docFieldDiag: Record<string, unknown> = {};
        let tokenDiag: Record<string, unknown> = {};
        try {
          const [uSnap, aSnap, oSnap, kSnap, tSnap, tokenRes] = await Promise.all([
            getDoc(doc(db, 'users', fbUser.uid)),
            getDoc(doc(db, 'admins', fbUser.uid)),
            getDoc(orderRef),
            getDoc(kdsRef),
            getDoc(tableRef),
            fbUser.getIdTokenResult().catch(() => null),
          ]);
          userDocDiag = uSnap.exists()
            ? {
                exists: true,
                role: (uSnap.data() as Record<string, unknown>).role ?? null,
                status: (uSnap.data() as Record<string, unknown>).status ?? null,
              }
            : { exists: false };
          adminDocExists = aSnap.exists();
          const od = oSnap.exists() ? (oSnap.data() as Record<string, unknown>) : null;
          const kd = kSnap.exists() ? (kSnap.data() as Record<string, unknown>) : null;
          const td = tSnap.exists() ? (tSnap.data() as Record<string, unknown>) : null;
          docFieldDiag = {
            order: od
              ? {
                  status: od.status ?? null,
                  paymentStatus: od.paymentStatus ?? null,
                  source: od.source ?? null,
                  orderType: od.orderType ?? null,
                  environment: od.environment ?? null,
                  tableId: od.tableId ?? null,
                  tableNumber: od.tableNumber ?? null,
                  allocationStatus: od.allocationStatus ?? null,
                  hasCreatedAt: 'createdAt' in od,
                  hasUpdatedAt: 'updatedAt' in od,
                  hasOrderNumber: 'orderNumber' in od,
                  hasIdempotencyKey: 'idempotencyKey' in od,
                }
              : null,
            kds: kd
              ? {
                  exists: true,
                  status: kd.status ?? null,
                  hasCreatedAt: 'createdAt' in kd,
                  allocationStatus: kd.allocationStatus ?? null,
                }
              : { exists: false },
            table: td
              ? {
                  status: td.status ?? null,
                  tableNumberType: typeof td.tableNumber,
                  currentOrderId: td.currentOrderId ?? null,
                  activeSessionId: td.activeSessionId ?? null,
                  occupiedAtType: td.occupiedAt === null ? 'null' : typeof td.occupiedAt,
                }
              : null,
          };
          tokenDiag = tokenRes
            ? {
                signInProvider: tokenRes.signInProvider ?? null,
                emailVerifiedClaim: Boolean(tokenRes.claims?.email_verified),
                hasEmailClaim: Boolean(tokenRes.claims?.email),
                matchesBootstrappedOwner:
                  String(tokenRes.claims?.email || '').toLowerCase() ===
                  BOOTSTRAPPED_OWNER_EMAIL.toLowerCase(),
              }
            : { unavailable: true };
        } catch {
          userDocDiag = { readFailed: true };
        }
        // Per-collection safe permission isolation probes (only runs after BOTH tx + batch fail)
        const probeResults: Record<string, unknown> = {};
        const describeTypes = (obj: Record<string, unknown> | null): Record<string, string> | null => {
          if (!obj) return null;
          const out: Record<string, string> = {};
          for (const [k, v] of Object.entries(obj)) {
            if (v === null) out[k] = 'null';
            else if (Array.isArray(v)) out[k] = `array(${v.length})`;
            else if (typeof v === 'object' && 'toMillis' in (v as Record<string, unknown>)) out[k] = 'timestamp';
            else out[k] = typeof v;
          }
          return out;
        };
        const runNoopUpdateProbe = async (
          label: string,
          ref: ReturnType<typeof doc>
        ): Promise<void> => {
          try {
            await updateDoc(ref, { updatedAt: serverTimestamp() });
            probeResults[label] = { ok: true };
          } catch (probeErr) {
            const pCode =
              probeErr && typeof probeErr === 'object' && 'code' in probeErr
                ? String((probeErr as { code?: unknown }).code)
                : 'unknown';
            probeResults[label] = {
              ok: false,
              code: pCode,
              message: probeErr instanceof Error ? probeErr.message : String(probeErr),
            };
          }
        };

        let odRefForProbe: Record<string, unknown> | null = null;
        let tdRefForProbe: Record<string, unknown> | null = null;
        try {
          const [oProbeSnap, kProbeSnap, tProbeSnap] = await Promise.all([
            getDoc(orderRef),
            getDoc(kdsRef),
            getDoc(tableRef),
          ]);
          odRefForProbe = oProbeSnap.exists() ? (oProbeSnap.data() as Record<string, unknown>) : null;
          tdRefForProbe = tProbeSnap.exists() ? (tProbeSnap.data() as Record<string, unknown>) : null;
          await runNoopUpdateProbe(`update:orders/${order.id}`, orderRef);
          if (kProbeSnap.exists()) {
            await runNoopUpdateProbe(`update:kitchen_tickets/kds_${order.id}`, kdsRef);
          }
          await runNoopUpdateProbe(`update:tables/${targetTable.id}`, tableRef);
          if (isBootstrappedOwner || ['owner', 'admin', 'administrator'].includes(normalizedRole)) {
            const probeSessRef = doc(db, 'table_sessions', generateId('tsess_probe'));
            try {
              await setDoc(probeSessRef, {
                environment: 'test',
                tableId: targetTable.id,
                tableNumber: String(targetTable.tableNumber).slice(0, 32),
                status: 'open',
                orderIds: [order.id],
                openedAt: nowIso,
                openedByUid: actorUid,
                openedByName: actorName,
                createdAt: serverTimestamp(),
                updatedAt: serverTimestamp(),
              });
              probeResults['create:table_sessions_probe'] = { ok: true };
            } catch (sessErr) {
              const sCode =
                sessErr && typeof sessErr === 'object' && 'code' in sessErr
                  ? String((sessErr as { code?: unknown }).code)
                  : 'unknown';
              probeResults['create:table_sessions_probe'] = {
                ok: false,
                code: sCode,
                message: sessErr instanceof Error ? sessErr.message : String(sessErr),
              };
            } finally {
              await deleteDoc(probeSessRef).catch(() => {});
            }
          }
        } catch {
          probeResults.error = 'Probe orchestration failed';
        }

        console.error('[allocateTableToOrderAtomic] Failed (tx + writeBatch):', {
          txFirebaseCode,
          batchFirebaseCode,
          currentStepPath,
          probeResults,
          userDocDiag,
          adminDocExists,
          tokenDiag,
          docFieldDiag,
          orderFieldTypes: describeTypes(odRefForProbe),
          tableFieldTypes: describeTypes(tdRefForProbe),
          schemaDiag,
          writeTargets: plannedWrites.map((w) => `${w.operation}:${w.collection}/${w.docId}`),
        });
        handleFirestoreError(batchError, currentStepOp, currentStepPath);
      }
    } else {
      console.error('[allocateTableToOrderAtomic] Failed:', {
        firebaseCode: txFirebaseCode,
        errorName: error instanceof Error ? error.name : null,
        errorMessage: error instanceof Error ? error.message : String(error),
        currentStepOp,
        currentStepPath,
        schemaDiag,
        writeTargets: plannedWrites.map((w) => `${w.operation}:${w.collection}/${w.docId}`),
      });
      handleFirestoreError(error, currentStepOp, currentStepPath);
    }
  }

  // Non-blockingly auto-clear unread "Table Allocation Required" notifications for this order
  try {
    const notifQ = query(
      collection(db, 'notifications'),
      where('targetRole', '==', 'cashier'),
      where('read', '==', false),
      limit(25)
    );
    const notifSnap = await getDocs(notifQ);
    const toClear = notifSnap.docs.filter((d) => {
      const data = d.data() as Record<string, unknown>;
      return (
        data.orderId === order.id ||
        String(data.title || '').includes(`#${order.orderNumber}`)
      );
    });
    if (toClear.length > 0) {
      const clearBatch = writeBatch(db);
      for (const nDoc of toClear) {
        clearBatch.update(nDoc.ref, { read: true });
      }
      await clearBatch.commit();
    }
  } catch {
    // Non-blocking notification dismissal
  }

  await logAudit({
    actorUid,
    actorEmail: actor.email,
    actorRole: normalizedRole || 'owner',
    action: auditAction,
    resourceType: 'orders',
    resourceId: order.id,
    details: auditDetails,
    environment: auditEnv,
  });

  return { tableSessionId: finalSessionId };
}

/**
 * Atomically submits newly added POS items into an existing occupied table session.
 * Preserves all existing orders, creates a NEW order & NEW kitchen ticket for the new items ONLY,
 * and links legacy pre-session orders into the session cleanly.
 */
export async function addItemsToTableSessionAtomic(params: {
  environment: AppEnvironment;
  table: DiningTable;
  existingSession?: TableSession | null;
  existingActiveOrders: Order[];
  newItems: OrderItem[];
  discountAmount?: number;
  couponCode?: string;
  gstRegistered: boolean;
  notes?: string;
  customerName?: string;
  customerPhone?: string;
  customerEmail?: string;
  actor: UserAccount;
  idempotencyKey?: string;
}): Promise<{ orderId: string; orderNumber: string; total: number; tableSessionId: string }> {
  const {
    environment,
    table,
    existingSession,
    existingActiveOrders,
    newItems,
    discountAmount = 0,
    couponCode,
    gstRegistered,
    notes,
    customerName,
    customerPhone,
    customerEmail,
    actor,
    idempotencyKey,
  } = params;

  if (newItems.length === 0) {
    throw new Error('Add at least one new item before sending to kitchen.');
  }

  const idemKey = idempotencyKey ?? generateId('addidem');
  const orderId = generateId('ord');
  const shortCode = String(Date.now()).slice(-5);
  const envPrefix = environment === 'test' ? 'TEST-' : 'ET-';
  const orderNumber = `${envPrefix}${shortCode}`;
  const nowIso = new Date().toISOString();

  const totals = calculateOrderTotals({
    items: newItems,
    discountAmount,
    deliveryFee: 0,
    gstRegistered,
  });

  const safeItems = newItems.map((i) => cleanPayload(i as unknown as Record<string, unknown>));
  const prepTimeMins = Math.max(10, ...newItems.map((i) => 12 + (i.quantity > 2 ? 4 : 0)));
  const verifiedAllergies = newItems
    .filter((i) => i.allergensVerified && i.allergens)
    .map((i) => `${i.productName}: ${i.allergens}`)
    .join(' | ')
    .slice(0, 300);

  let finalSessionId = existingSession?.id || (environment === 'production' ? table.activeSessionId || '' : '');

  if (environment === 'test' && !finalSessionId) {
    try {
      const tsSnap = await getDocs(
        query(
          collection(db, 'table_sessions'),
          where('environment', '==', 'test'),
          where('tableId', '==', table.id),
          limit(10)
        )
      );
      const openSess = tsSnap.docs.find((d) => (d.data() as TableSession).status !== 'closed');
      if (openSess) finalSessionId = openSess.id;
    } catch {
      // Fallback to creating new test session
    }
  }

  try {
    await runTransaction(db, async (tx) => {
      const tableRef = doc(db, 'tables', table.id);
      const tableSnap = await tx.get(tableRef);
      if (!tableSnap.exists()) throw new Error('Selected table not found.');
      const liveTable = tableSnap.data() as DiningTable;

      const candidateSessId =
        finalSessionId || (environment === 'production' ? liveTable.activeSessionId || '' : '');
      let liveSessionSnap = null;
      if (candidateSessId) {
        const sSnap = await tx.get(doc(db, 'table_sessions', candidateSessId));
        if (sSnap.exists() && sSnap.data().status !== 'closed' && sSnap.data().environment === environment) {
          liveSessionSnap = sSnap;
        }
      }

      const legacyIds = existingActiveOrders.map((o) => o.id);
      const legacyOrdersToStamp = existingActiveOrders.filter((o) => !o.tableSessionId);

      // Read any legacy orders that don't yet have a tableSessionId before writes
      const legacySnaps = await Promise.all(
        legacyOrdersToStamp.map((o) => tx.get(doc(db, 'orders', o.id)))
      );

      if (liveSessionSnap) {
        finalSessionId = liveSessionSnap.id;
        const prevIds = Array.isArray(liveSessionSnap.data().orderIds)
          ? (liveSessionSnap.data().orderIds as string[])
          : [];
        const allIds = Array.from(new Set([...prevIds, ...legacyIds, orderId]));
        tx.update(
          doc(db, 'table_sessions', finalSessionId),
          cleanPayload({
            orderIds: allIds,
            customerName: liveSessionSnap.data().customerName || customerName || undefined,
            customerPhone: liveSessionSnap.data().customerPhone || customerPhone || undefined,
            updatedAt: serverTimestamp(),
          })
        );
      } else {
        finalSessionId = generateId('tsess');
        const allIds = Array.from(new Set([...legacyIds, orderId]));
        tx.set(
          doc(db, 'table_sessions', finalSessionId),
          cleanPayload({
            environment,
            tableId: table.id,
            tableNumber: liveTable.tableNumber,
            status: 'open',
            orderIds: allIds,
            customerName: customerName || existingActiveOrders[0]?.customerName || undefined,
            customerPhone: customerPhone || existingActiveOrders[0]?.customerPhone || undefined,
            openedAt: nowIso,
            openedByUid: actor.uid,
            openedByName: actor.displayName,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
      }

      // Stamp legacy pre-session orders with the unified tableSessionId so they stay linked
      for (const lSnap of legacySnaps) {
        if (lSnap.exists()) {
          tx.update(lSnap.ref, {
            tableSessionId: finalSessionId,
            allocationStatus: 'assigned',
            updatedAt: serverTimestamp(),
          });
        }
      }

      // Create the NEW additional order doc
      tx.set(
        doc(db, 'orders', orderId),
        cleanPayload({
          orderNumber,
          environment,
          source: 'pos',
          orderType: 'dine_in',
          status: 'new',
          paymentStatus: 'unpaid',
          tableId: table.id,
          tableNumber: liveTable.tableNumber,
          tableSessionId: finalSessionId,
          allocationStatus: 'assigned',
          allocatedByUid: actor.uid,
          allocatedByName: actor.displayName,
          allocatedAt: serverTimestamp(),
          customerName: customerName?.trim().slice(0, 120) || existingActiveOrders[0]?.customerName || undefined,
          customerPhone: customerPhone?.trim().slice(0, 40) || existingActiveOrders[0]?.customerPhone || undefined,
          customerEmail: customerEmail?.trim().slice(0, 200) || undefined,
          deliveryFee: 0,
          items: safeItems,
          subtotal: totals.subtotal,
          discountAmount: totals.discountAmount,
          couponCode: couponCode?.trim().slice(0, 40) || undefined,
          gstAmount: totals.gstAmount,
          total: totals.total,
          paidAmount: 0,
          refundedAmount: 0,
          notes: notes?.trim().slice(0, 500) || undefined,
          prepTimeMins,
          idempotencyKey: idemKey,
          inventoryDeducted: false,
          assignedStaffId: actor.uid,
          assignedStaffName: actor.displayName,
          statusHistory: [
            {
              status: 'new',
              at: nowIso,
              by: actor.displayName,
              note: `Additional items added to Table ${liveTable.tableNumber}`,
            },
          ],
          held: false,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );

      // Create Kitchen Ticket for NEW items ONLY!
      tx.set(
        doc(db, 'kitchen_tickets', `kds_${orderId}`),
        cleanPayload({
          orderId,
          orderNumber,
          environment,
          source: 'pos',
          orderType: 'dine_in',
          tableId: table.id,
          tableNumber: liveTable.tableNumber,
          tableSessionId: finalSessionId,
          allocationStatus: 'assigned',
          status: 'new',
          items: safeItems,
          allergyAlerts: verifiedAllergies || undefined,
          estimatedMins: prepTimeMins,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );

      if (environment !== 'test') {
        tx.update(
          tableRef,
          cleanPayload({
            status: 'occupied',
            currentOrderId: orderId,
            activeSessionId: finalSessionId,
            occupiedAt: liveTable.occupiedAt ? undefined : serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
      }
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.CREATE, `orders/${orderId}`);
  }

  // Write normalized order_items & kitchen notification non-blockingly
  try {
    const batch = writeBatch(db);
    for (const item of newItems) {
      batch.set(
        doc(db, 'order_items', generateId('oi')),
        cleanPayload({
          orderId,
          environment,
          productId: String(item.productId || 'custom_item').slice(0, 64),
          productName: String(item.productName || 'Item').slice(0, 120),
          categoryName: item.categoryName ? String(item.categoryName).slice(0, 80) : undefined,
          quantity: Math.max(1, Number(item.quantity) || 1),
          unitPrice: Math.max(0, Number(item.unitPrice) || 0),
          lineTotal: Math.max(0, Number(item.lineTotal) || 0),
          completed: false,
          createdAt: serverTimestamp(),
        })
      );
    }
    batch.set(
      doc(db, 'notifications', generateId('notif')),
      cleanPayload({
        targetRole: 'kitchen',
        orderId,
        environment,
        title: `Add-On Order #${orderNumber} — Table ${table.tableNumber}`.slice(0, 140),
        message: `${newItems.length} additional item(s) sent to kitchen for Table ${table.tableNumber}`.slice(0, 400),
        type: 'order',
        read: false,
        linkTab: 'kds',
        createdAt: serverTimestamp(),
      })
    );
    await batch.commit();
  } catch {
    // Non-blocking supplementary writes
  }

  await logAudit({
    actorUid: actor.uid,
    actorEmail: actor.email,
    actorRole: actor.role,
    action: 'TABLE_ADD_ON_ORDER',
    resourceType: 'orders',
    resourceId: orderId,
    details: `Added ${newItems.length} item(s) ($${totals.total.toFixed(2)}) to Table ${table.tableNumber} session ${finalSessionId}`,
    environment,
  });

  return { orderId, orderNumber, total: totals.total, tableSessionId: finalSessionId };
}

/**
 * Atomically transfers an entire active table session + all its orders + KDS tickets
 * from sourceTable to targetTable without duplicating any records.
 */
export async function transferTableAtomic(params: {
  sourceTable: DiningTable;
  targetTable: DiningTable;
  activeSession?: TableSession | null;
  activeOrders: Order[];
  actor: UserAccount;
  reason?: string;
  markSourceCleaning?: boolean;
}): Promise<void> {
  const {
    sourceTable,
    targetTable,
    activeSession,
    activeOrders,
    actor,
    reason,
    markSourceCleaning = true,
  } = params;

  if (sourceTable.id === targetTable.id) {
    throw new Error('Select a different destination table.');
  }
  if (targetTable.status === 'disabled' || targetTable.status === 'requires_cleaning') {
    throw new Error(`Table ${targetTable.tableNumber} is not available for transfer.`);
  }

  const nowIso = new Date().toISOString();
  const transferEnv: AppEnvironment =
    activeOrders[0]?.environment || activeSession?.environment || 'production';

  let hasOpenTestTargetSession = false;
  if (transferEnv === 'test') {
    try {
      const targetTsSnap = await getDocs(
        query(
          collection(db, 'table_sessions'),
          where('environment', '==', 'test'),
          where('tableId', '==', targetTable.id),
          limit(10)
        )
      );
      hasOpenTestTargetSession = targetTsSnap.docs.some(
        (d) => (d.data() as TableSession).status !== 'closed'
      );
    } catch {
      // ignore
    }
  }

  try {
    await runTransaction(db, async (tx) => {
      const sourceRef = doc(db, 'tables', sourceTable.id);
      const targetRef = doc(db, 'tables', targetTable.id);
      const [sourceSnap, targetSnap] = await Promise.all([tx.get(sourceRef), tx.get(targetRef)]);
      if (!sourceSnap.exists() || !targetSnap.exists()) {
        throw new Error('Table record missing.');
      }

      const liveTarget = targetSnap.data() as DiningTable;
      const targetBusy =
        transferEnv === 'test'
          ? hasOpenTestTargetSession
          : liveTarget.status === 'occupied' || liveTarget.status === 'awaiting_payment';
      if (targetBusy) {
        throw new Error(
          `Table ${liveTarget.tableNumber} is already occupied. Use Merge Tables to combine two occupied tables.`
        );
      }

      // Read all orders and KDS tickets before writing
      const orderSnaps = await Promise.all(
        activeOrders.map((o) => tx.get(doc(db, 'orders', o.id)))
      );
      const kdsSnaps = await Promise.all(
        activeOrders.map((o) => tx.get(doc(db, 'kitchen_tickets', `kds_${o.id}`)))
      );

      let sessionId = activeSession?.id || sourceSnap.data().activeSessionId || '';
      let sessionSnap = null;
      if (sessionId) {
        const sSnap = await tx.get(doc(db, 'table_sessions', sessionId));
        if (sSnap.exists() && sSnap.data().status !== 'closed') {
          sessionSnap = sSnap;
        }
      }

      if (sessionSnap) {
        tx.update(sessionSnap.ref, {
          tableId: targetTable.id,
          tableNumber: liveTarget.tableNumber,
          updatedAt: serverTimestamp(),
        });
      } else if (activeOrders.length > 0) {
        sessionId = generateId('tsess');
        tx.set(
          doc(db, 'table_sessions', sessionId),
          cleanPayload({
            environment: activeOrders[0].environment,
            tableId: targetTable.id,
            tableNumber: liveTarget.tableNumber,
            status: 'open',
            orderIds: activeOrders.map((o) => o.id),
            customerName: activeOrders[0].customerName || undefined,
            customerPhone: activeOrders[0].customerPhone || undefined,
            openedAt: nowIso,
            openedByUid: actor.uid,
            openedByName: actor.displayName,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
      }

      for (let i = 0; i < orderSnaps.length; i++) {
        const oSnap = orderSnaps[i];
        if (!oSnap.exists()) continue;
        const oData = oSnap.data() as Order;
        const transferHistory: TableTransferEntry[] = [
          ...(oData.tableTransferHistory ?? []).slice(-20),
          {
            fromTableId: sourceTable.id,
            fromTableNumber: sourceTable.tableNumber,
            toTableId: targetTable.id,
            toTableNumber: liveTarget.tableNumber,
            transferredByUid: actor.uid,
            transferredByName: actor.displayName,
            transferredAt: nowIso,
            reason: reason?.trim() || 'Table transfer',
          },
        ];
        const nextHistory = [
          ...(oData.statusHistory ?? []).slice(-24),
          {
            status: oData.status,
            at: nowIso,
            by: actor.displayName,
            note: `Transferred from Table ${sourceTable.tableNumber} to Table ${liveTarget.tableNumber}`,
          },
        ];

        tx.update(
          oSnap.ref,
          cleanPayload({
            tableId: targetTable.id,
            tableNumber: liveTarget.tableNumber,
            tableSessionId: sessionId || undefined,
            allocationStatus: 'assigned',
            previousTableId: sourceTable.id,
            previousTableNumber: sourceTable.tableNumber,
            tableTransferHistory: transferHistory,
            statusHistory: nextHistory,
            updatedAt: serverTimestamp(),
          })
        );

        const kSnap = kdsSnaps[i];
        if (kSnap && kSnap.exists()) {
          tx.update(
            kSnap.ref,
            cleanPayload({
              tableId: targetTable.id,
              tableNumber: liveTarget.tableNumber,
              tableSessionId: sessionId || undefined,
              allocationStatus: 'assigned',
              updatedAt: serverTimestamp(),
            })
          );
        }
      }

      if (transferEnv !== 'test') {
        tx.update(
          targetRef,
          cleanPayload({
            status: sourceSnap.data().status === 'awaiting_payment' ? 'awaiting_payment' : 'occupied',
            currentOrderId: activeOrders[activeOrders.length - 1]?.id || '',
            activeSessionId: sessionId || '',
            occupiedAt: sourceSnap.data().occupiedAt || serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );

        tx.update(sourceRef, {
          status: markSourceCleaning ? 'requires_cleaning' : 'available',
          currentOrderId: '',
          activeSessionId: '',
          mergedWith: '',
          mergedTableIds: [],
          occupiedAt: deleteField(),
          updatedAt: serverTimestamp(),
        });
      }
    });
  } catch (error) {
    if (error instanceof Error && error.message.includes('Table ')) throw error;
    handleFirestoreError(error, OperationType.UPDATE, `tables/${sourceTable.id}`);
  }

  await logAudit({
    actorUid: actor.uid,
    actorEmail: actor.email,
    actorRole: actor.role,
    action: 'TABLE_TRANSFERRED',
    resourceType: 'tables',
    resourceId: targetTable.id,
    details: `Transferred Table ${sourceTable.tableNumber} (${activeOrders.length} orders) -> Table ${targetTable.tableNumber}`,
    environment: activeOrders[0]?.environment || 'production',
  });
}

/**
 * Atomically merges secondaryTable (and any of its active orders) into primaryTable's active session.
 */
export async function mergeTablesAtomic(params: {
  primaryTable: DiningTable;
  secondaryTable: DiningTable;
  primarySession?: TableSession | null;
  secondarySession?: TableSession | null;
  primaryOrders: Order[];
  secondaryOrders: Order[];
  environment: AppEnvironment;
  actor: UserAccount;
}): Promise<void> {
  const {
    primaryTable,
    secondaryTable,
    primarySession,
    secondarySession,
    primaryOrders,
    secondaryOrders,
    environment,
    actor,
  } = params;

  if (primaryTable.id === secondaryTable.id) {
    throw new Error('Cannot merge a table with itself.');
  }

  const nowIso = new Date().toISOString();

  try {
    await runTransaction(db, async (tx) => {
      const primaryRef = doc(db, 'tables', primaryTable.id);
      const secondaryRef = doc(db, 'tables', secondaryTable.id);
      const [pSnap, sSnap] = await Promise.all([tx.get(primaryRef), tx.get(secondaryRef)]);
      if (!pSnap.exists() || !sSnap.exists()) throw new Error('Table record not found.');

      const secOrderSnaps = await Promise.all(
        secondaryOrders.map((o) => tx.get(doc(db, 'orders', o.id)))
      );
      const secKdsSnaps = await Promise.all(
        secondaryOrders.map((o) => tx.get(doc(db, 'kitchen_tickets', `kds_${o.id}`)))
      );

      let pSessId = primarySession?.id || pSnap.data().activeSessionId || '';
      let pSessSnap = null;
      if (pSessId) {
        const snap = await tx.get(doc(db, 'table_sessions', pSessId));
        if (snap.exists() && snap.data().status !== 'closed') {
          pSessSnap = snap;
        }
      }

      let sSessSnap = null;
      const sSessId = secondarySession?.id || sSnap.data().activeSessionId || '';
      if (sSessId && sSessId !== pSessId) {
        const snap = await tx.get(doc(db, 'table_sessions', sSessId));
        if (snap.exists() && snap.data().status !== 'closed') {
          sSessSnap = snap;
        }
      }

      const mergedTableIds = Array.from(
        new Set([...(pSnap.data().mergedTableIds ?? []), secondaryTable.id])
      );
      const allOrderIds = Array.from(
        new Set([
          ...(pSessSnap?.data().orderIds ?? []),
          ...primaryOrders.map((o) => o.id),
          ...secondaryOrders.map((o) => o.id),
        ])
      );

      if (pSessSnap) {
        tx.update(
          pSessSnap.ref,
          cleanPayload({
            mergedTableIds,
            mergedTableNumbers: Array.from(
              new Set([...(pSessSnap.data().mergedTableNumbers ?? []), secondaryTable.tableNumber])
            ),
            orderIds: allOrderIds,
            updatedAt: serverTimestamp(),
          })
        );
      } else {
        pSessId = generateId('tsess');
        tx.set(
          doc(db, 'table_sessions', pSessId),
          cleanPayload({
            environment,
            tableId: primaryTable.id,
            tableNumber: primaryTable.tableNumber,
            mergedTableIds,
            mergedTableNumbers: [secondaryTable.tableNumber],
            status: 'open',
            orderIds: allOrderIds,
            openedAt: nowIso,
            openedByUid: actor.uid,
            openedByName: actor.displayName,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
      }

      if (sSessSnap) {
        tx.update(sSessSnap.ref, {
          status: 'closed',
          closedAt: nowIso,
          closedByUid: actor.uid,
          closedByName: actor.displayName,
          closureExceptionReason: `Merged into Table ${primaryTable.tableNumber} (${pSessId})`,
          updatedAt: serverTimestamp(),
        });
      }

      for (let i = 0; i < secOrderSnaps.length; i++) {
        const oSnap = secOrderSnaps[i];
        if (!oSnap.exists()) continue;
        const oData = oSnap.data() as Order;
        tx.update(
          oSnap.ref,
          cleanPayload({
            tableId: primaryTable.id,
            tableNumber: primaryTable.tableNumber,
            tableSessionId: pSessId,
            previousTableId: secondaryTable.id,
            previousTableNumber: secondaryTable.tableNumber,
            statusHistory: [
              ...(oData.statusHistory ?? []).slice(-24),
              {
                status: oData.status,
                at: nowIso,
                by: actor.displayName,
                note: `Merged from Table ${secondaryTable.tableNumber} into Table ${primaryTable.tableNumber}`,
              },
            ],
            updatedAt: serverTimestamp(),
          })
        );
        const kSnap = secKdsSnaps[i];
        if (kSnap && kSnap.exists()) {
          tx.update(
            kSnap.ref,
            cleanPayload({
              tableId: primaryTable.id,
              tableNumber: primaryTable.tableNumber,
              tableSessionId: pSessId,
              updatedAt: serverTimestamp(),
            })
          );
        }
      }

      if (environment !== 'test') {
        tx.update(
          primaryRef,
          cleanPayload({
            status: 'occupied',
            activeSessionId: pSessId,
            mergedTableIds,
            updatedAt: serverTimestamp(),
          })
        );
        tx.update(
          secondaryRef,
          cleanPayload({
            status: 'occupied',
            mergedWith: primaryTable.id,
            activeSessionId: pSessId,
            currentOrderId: '',
            updatedAt: serverTimestamp(),
          })
        );
      }
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `tables/${primaryTable.id}`);
  }

  await logAudit({
    actorUid: actor.uid,
    actorEmail: actor.email,
    actorRole: actor.role,
    action: 'TABLES_MERGED',
    resourceType: 'tables',
    resourceId: primaryTable.id,
    details: `Merged Table ${secondaryTable.tableNumber} into Table ${primaryTable.tableNumber}`,
    environment,
  });
}

/**
 * Collects payment across one or more active orders on a table WITHOUT ever double-charging
 * prepaid website orders. Allocates payment proportionally/sequentially only against
 * remaining unpaid balances (`max(0, order.total - order.paidAmount)`).
 */
export async function collectTablePaymentAtomic(params: {
  table: DiningTable;
  activeOrders: Order[];
  payments: Array<{
    method: PaymentMethod;
    amount: number;
    cashReceived?: number;
    reference?: string;
    stripeSessionVerified?: boolean;
  }>;
  actor: UserAccount;
  idempotencyKey?: string;
  activeSessionId?: string | null;
}): Promise<{ totalApplied: number; remainingAfter: number }> {
  const { table, activeOrders, payments, actor, idempotencyKey, activeSessionId } = params;
  const candidateOrders = activeOrders.filter(
    (o) => !['cancelled', 'rejected', 'refunded'].includes(o.status) && !o.held
  );

  if (candidateOrders.length === 0) {
    throw new Error('All orders on this table are already paid in full (including any prepaid website orders).');
  }

  const res = await executeAtomicPaymentSettlement({
    orders: candidateOrders,
    tenders: payments,
    actor,
    idempotencyKey,
    table,
    activeSessionId,
    defaultReference: `Table ${table.tableNumber}`,
  });

  return { totalApplied: res.totalApplied, remainingAfter: res.remainingAfter };
}

/**
 * Atomically closes a table session ONLY when:
 * - All active orders have been served/resolved AND outstanding balance is $0.00, OR
 * - An authorised Owner/Manager approves an explicit exception with a reason.
 * Sets table (and any merged tables) to `requires_cleaning` and preserves all order/payment history.
 */
export async function closeTableSessionAtomic(params: {
  table: DiningTable;
  mergedTables?: DiningTable[];
  activeSession?: TableSession | null;
  activeOrders: Order[];
  outstandingBalance: number;
  allKitchenResolved: boolean;
  actor: UserAccount;
  managerExceptionReason?: string;
}): Promise<void> {
  const {
    table,
    mergedTables = [],
    activeSession,
    activeOrders,
    outstandingBalance,
    allKitchenResolved,
    actor,
    managerExceptionReason,
  } = params;

  const isManager = actor.role === 'owner' || actor.role === 'manager';
  const hasOutstanding = roundMoney(outstandingBalance) > 0.01;
  const hasUnresolvedKitchen = !allKitchenResolved;

  if (hasOutstanding || hasUnresolvedKitchen) {
    if (!isManager || !managerExceptionReason?.trim()) {
      const reasons: string[] = [];
      if (hasOutstanding) {
        reasons.push(`Outstanding balance of $${outstandingBalance.toFixed(2)} remains unpaid`);
      }
      if (hasUnresolvedKitchen) {
        reasons.push('Some kitchen items have not yet been marked ready or served');
      }
      throw new Error(
        `Cannot close Table ${table.tableNumber}: ${reasons.join('; ')}. Resolve first or use Manager Exception approval.`
      );
    }
  }

  const nowIso = new Date().toISOString();
  const closeEnv: AppEnvironment =
    activeOrders[0]?.environment || activeSession?.environment || 'production';

  try {
    await runTransaction(db, async (tx) => {
      const tableRef = doc(db, 'tables', table.id);
      const tableSnap = await tx.get(tableRef);
      if (!tableSnap.exists()) throw new Error('Table not found.');

      const sessId =
        activeSession?.id || (closeEnv === 'production' ? tableSnap.data().activeSessionId || '' : '');
      const sessSnap = sessId ? await tx.get(doc(db, 'table_sessions', sessId)) : null;

      const orderSnaps = await Promise.all(
        activeOrders.map((o) => tx.get(doc(db, 'orders', o.id)))
      );

      // Ensure a closed TableSession record exists so closed orders never reappear on next seating
      const closedSessId = sessSnap && sessSnap.exists() ? sessSnap.id : generateId('tsess');
      if (sessSnap && sessSnap.exists()) {
        tx.update(
          sessSnap.ref,
          cleanPayload({
            status: 'closed',
            orderIds: Array.from(new Set([...(sessSnap.data().orderIds ?? []), ...activeOrders.map((o) => o.id)])),
            closedAt: nowIso,
            closedByUid: actor.uid,
            closedByName: actor.displayName,
            closureExceptionReason: managerExceptionReason?.trim() || undefined,
            updatedAt: serverTimestamp(),
          })
        );
      } else if (activeOrders.length > 0) {
        tx.set(
          doc(db, 'table_sessions', closedSessId),
          cleanPayload({
            environment: activeOrders[0].environment,
            tableId: table.id,
            tableNumber: table.tableNumber,
            status: 'closed',
            orderIds: activeOrders.map((o) => o.id),
            openedAt: nowIso,
            openedByUid: actor.uid,
            openedByName: actor.displayName,
            closedAt: nowIso,
            closedByUid: actor.uid,
            closedByName: actor.displayName,
            closureExceptionReason: managerExceptionReason?.trim() || undefined,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          })
        );
      }

      // Mark active orders in this session as completed (preserving all financial/payment records)
      for (const oSnap of orderSnaps) {
        if (!oSnap.exists()) continue;
        const oData = oSnap.data() as Order;
        if (['cancelled', 'rejected', 'refunded'].includes(oData.status)) continue;
        tx.update(
          oSnap.ref,
          cleanPayload({
            status: 'completed',
            tableSessionId: closedSessId,
            statusHistory: [
              ...(oData.statusHistory ?? []).slice(-24),
              {
                status: 'completed',
                at: nowIso,
                by: actor.displayName,
                note: managerExceptionReason?.trim()
                  ? `Table ${table.tableNumber} closed (Manager exception: ${managerExceptionReason.trim()})`
                  : `Table ${table.tableNumber} settled and closed`,
              },
            ],
            updatedAt: serverTimestamp(),
          })
        );
      }

      // Transition primary table & any merged tables to requires_cleaning ONLY in production mode
      if (closeEnv !== 'test') {
        tx.update(tableRef, {
          status: 'requires_cleaning',
          currentOrderId: '',
          activeSessionId: '',
          mergedWith: '',
          mergedTableIds: [],
          occupiedAt: deleteField(),
          updatedAt: serverTimestamp(),
        });

        for (const mt of mergedTables) {
          tx.update(doc(db, 'tables', mt.id), {
            status: 'requires_cleaning',
            currentOrderId: '',
            activeSessionId: '',
            mergedWith: '',
            mergedTableIds: [],
            occupiedAt: deleteField(),
            updatedAt: serverTimestamp(),
          });
        }
      }
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `tables/${table.id}`);
  }

  await logAudit({
    actorUid: actor.uid,
    actorEmail: actor.email,
    actorRole: actor.role,
    action: managerExceptionReason ? 'TABLE_CLOSED_MANAGER_EXCEPTION' : 'TABLE_CLOSED',
    resourceType: 'tables',
    resourceId: table.id,
    details: `Closed Table ${table.tableNumber} (${activeOrders.length} orders).${
      managerExceptionReason ? ` Exception: ${managerExceptionReason}` : ''
    }`,
    environment: activeOrders[0]?.environment || 'production',
  });
}

/**
 * Transitions a table from `requires_cleaning` back to `available`.
 */
export async function markTableCleanedAtomic(params: {
  table: DiningTable;
  actor: UserAccount;
  environment?: AppEnvironment;
}): Promise<void> {
  const { table, actor, environment = 'production' } = params;
  try {
    await updateDoc(doc(db, 'tables', table.id), {
      status: 'available',
      currentOrderId: '',
      activeSessionId: '',
      mergedWith: '',
      mergedTableIds: [],
      occupiedAt: deleteField(),
      updatedAt: serverTimestamp(),
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `tables/${table.id}`);
  }

  await logAudit({
    actorUid: actor.uid,
    actorEmail: actor.email,
    actorRole: actor.role,
    action: 'TABLE_MARKED_CLEANED',
    resourceType: 'tables',
    resourceId: table.id,
    details: `Table ${table.tableNumber} marked as cleaned and available`,
    environment,
  });
}

/**
 * Admin/Manager QR lifecycle management: regenerate unique QR token, disable QR, or enable QR.
 */
export async function updateTableQrConfig(params: {
  table: DiningTable;
  action: 'regenerate' | 'disable' | 'enable';
  actor: UserAccount;
  environment?: AppEnvironment;
}): Promise<{ qrToken?: string; qrEnabled: boolean; qrVersion: number }> {
  const { table, action, actor, environment = 'production' } = params;
  const currentVersion = Number(table.qrVersion ?? 1);
  let nextToken = table.qrToken || generateId('qr');
  let nextEnabled = table.qrEnabled !== false;
  let nextVersion = currentVersion;

  if (action === 'regenerate') {
    nextToken = generateId('qr');
    nextVersion = currentVersion + 1;
    nextEnabled = true;
  } else if (action === 'disable') {
    nextEnabled = false;
  } else if (action === 'enable') {
    nextEnabled = true;
    if (!table.qrToken) {
      nextToken = generateId('qr');
    }
  }

  try {
    await updateDoc(
      doc(db, 'tables', table.id),
      cleanPayload({
        qrToken: nextToken,
        qrVersion: nextVersion,
        qrEnabled: nextEnabled,
        updatedAt: serverTimestamp(),
      })
    );
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `tables/${table.id}`);
  }

  await logAudit({
    actorUid: actor.uid,
    actorEmail: actor.email,
    actorRole: actor.role,
    action: `TABLE_QR_${action.toUpperCase()}`,
    resourceType: 'tables',
    resourceId: table.id,
    details: `Table ${table.tableNumber} QR ${action} (v${nextVersion}, enabled=${nextEnabled})`,
    environment,
  });

  return { qrToken: nextToken, qrEnabled: nextEnabled, qrVersion: nextVersion };
}

// ============================================================================
// HELD ORDER LIFECYCLE OPERATIONS (RESUME, UPDATE, SUBMIT, DELETE & BULK CLEAR)
// ============================================================================

/**
 * Transitions a parked held order in Firestore to `heldStatus: 'resumed'` so it
 * immediately leaves the Held Orders queue & decreases the notification badge across all devices,
 * while remaining `held: true` (draft) so it never leaks into KDS or Financial Reports until submitted.
 */
export async function resumeHeldOrderAtomic(params: {
  order: Order;
  actor: UserAccount;
}): Promise<void> {
  const { order, actor } = params;
  const actorUid = auth.currentUser?.uid || actor.uid;
  const actorName = (actor.displayName || actor.email || 'Staff').trim().slice(0, 120) || 'Staff';
  const nowIso = new Date().toISOString();
  const orderRef = doc(db, 'orders', order.id);

  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(orderRef);
      if (!snap.exists()) {
        throw new Error(`Held order #${order.orderNumber} no longer exists.`);
      }
      const live = snap.data() as Order;
      if (!live.held || live.status !== 'new') {
        throw new Error(`Order #${order.orderNumber} is no longer a held draft.`);
      }
      const nextHistory = [
        ...(Array.isArray(live.statusHistory) ? live.statusHistory : []).slice(-24),
        {
          status: 'resumed_draft',
          at: nowIso,
          by: actorName,
          note: 'Resumed held order into POS cart',
        },
      ];
      tx.update(
        orderRef,
        cleanPayload({
          held: true,
          heldStatus: 'resumed',
          resumedAt: nowIso,
          resumedByUid: actorUid,
          resumedByName: actorName,
          assignedStaffId: actorUid,
          assignedStaffName: actorName,
          statusHistory: nextHistory,
          updatedAt: serverTimestamp(),
        })
      );
    });
  } catch (error) {
    if (error instanceof Error && error.message.includes('Order #')) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, `orders/${order.id}`);
  }

  await logAudit({
    actorUid,
    actorEmail: actor.email,
    actorRole: actor.role,
    action: 'HELD_ORDER_RESUMED',
    resourceType: 'orders',
    resourceId: order.id,
    details: `Resumed held order #${order.orderNumber} into POS cart`,
    environment: order.environment,
  });
}

/**
 * Updates an existing resumed draft in-place when re-parked via Hold Order (prevents duplicate held records).
 */
export async function updateHeldOrderDraftAtomic(params: {
  orderId: string;
  orderNumber: string;
  environment: AppEnvironment;
  orderType: OrderType;
  items: OrderItem[];
  discountAmount?: number;
  couponCode?: string;
  deliveryFee?: number;
  deliveryAddress?: string;
  deliveryDistanceKm?: number;
  gstRegistered: boolean;
  tableId?: string;
  tableNumber?: string;
  customerName?: string;
  customerPhone?: string;
  customerEmail?: string;
  notes?: string;
  actor: UserAccount;
}): Promise<{ orderId: string; orderNumber: string; total: number }> {
  const nowIso = new Date().toISOString();
  const totals = calculateOrderTotals({
    items: params.items,
    discountAmount: params.discountAmount ?? 0,
    deliveryFee: params.orderType === 'delivery' ? params.deliveryFee ?? 0 : 0,
    gstRegistered: params.gstRegistered,
  });

  const safeItems = params.items.slice(0, 60).map((item) =>
    cleanPayload({
      lineId: String(item.lineId || generateId('line')).slice(0, 64),
      productId: String(item.productId || '').slice(0, 64),
      productName: String(item.productName || 'Item').slice(0, 120),
      categoryName: String(item.categoryName || 'Menu').slice(0, 80),
      quantity: Math.max(1, Number(item.quantity) || 1),
      unitPrice: Math.max(0, Number(item.unitPrice) || 0),
      addons: Array.isArray(item.addons)
        ? item.addons.slice(0, 15).map((a) => ({
            id: String(a.id || '').slice(0, 64),
            name: String(a.name || '').slice(0, 80),
            price: Math.max(0, Number(a.price) || 0),
          }))
        : [],
      spiceLevel: item.spiceLevel || 'none',
      instructions: item.instructions ? String(item.instructions).slice(0, 200) : undefined,
      allergens: item.allergens ? String(item.allergens).slice(0, 200) : undefined,
      allergensVerified: Boolean(item.allergensVerified),
      gstClassification: item.gstClassification || 'gst_inclusive',
      lineTotal: Math.max(0, Number(item.lineTotal) || 0),
      completed: false,
    })
  );

  const orderRef = doc(db, 'orders', params.orderId);
  try {
    await runTransaction(db, async (tx) => {
      const snap = await tx.get(orderRef);
      if (!snap.exists()) {
        throw new Error(`Draft order #${params.orderNumber} no longer exists.`);
      }
      const live = snap.data() as Order;
      const actorUid = auth.currentUser?.uid || params.actor.uid;
      const actorName = (params.actor.displayName || params.actor.email || 'Staff').trim().slice(0, 120) || 'Staff';
      const nextHistory = [
        ...(Array.isArray(live.statusHistory) ? live.statusHistory : []).slice(-24),
        {
          status: 'held',
          at: nowIso,
          by: actorName,
          note: 'Returned order to Held Orders queue',
        },
      ];
      tx.update(
        orderRef,
        cleanPayload({
          orderType: params.orderType,
          tableId: params.orderType === 'dine_in' && params.tableId ? params.tableId : deleteField(),
          tableNumber:
            params.orderType === 'dine_in' && params.tableNumber ? String(params.tableNumber).slice(0, 32) : deleteField(),
          customerName: params.customerName ? params.customerName.trim().slice(0, 120) : deleteField(),
          customerPhone: params.customerPhone ? params.customerPhone.trim().slice(0, 40) : deleteField(),
          customerEmail: params.customerEmail ? params.customerEmail.trim().slice(0, 200) : deleteField(),
          deliveryAddress:
            params.orderType === 'delivery' && params.deliveryAddress
              ? params.deliveryAddress.trim().slice(0, 300)
              : deleteField(),
          deliveryDistanceKm:
            params.orderType === 'delivery' &&
            typeof params.deliveryDistanceKm === 'number' &&
            Number.isFinite(params.deliveryDistanceKm)
              ? params.deliveryDistanceKm
              : deleteField(),
          deliveryFee: totals.deliveryFee,
          items: safeItems,
          subtotal: totals.subtotal,
          discountAmount: totals.discountAmount,
          couponCode: params.couponCode ? params.couponCode.trim().slice(0, 40) : deleteField(),
          gstAmount: totals.gstAmount,
          total: totals.total,
          notes: params.notes ? params.notes.trim().slice(0, 500) : deleteField(),
          assignedStaffId: actorUid,
          assignedStaffName: actorName,
          held: true,
          heldStatus: 'held',
          heldAt: nowIso,
          statusHistory: nextHistory,
          updatedAt: serverTimestamp(),
        })
      );
    });
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `orders/${params.orderId}`);
  }

  return { orderId: params.orderId, orderNumber: params.orderNumber, total: totals.total };
}

/**
 * Promotes a resumed held draft IN-PLACE into a live confirmed order (preserving original orderId
 * and orderNumber, creating KDS ticket, order_items, delivery record, and table_session cleanly
 * with ZERO duplicate orders).
 */
export async function submitResumedOrderAtomic(params: {
  orderId: string;
  orderNumber: string;
  environment: AppEnvironment;
  orderType: OrderType;
  items: OrderItem[];
  discountAmount?: number;
  couponCode?: string;
  deliveryFee?: number;
  deliveryAddress?: string;
  deliveryDistanceKm?: number;
  gstRegistered: boolean;
  tableId?: string;
  tableNumber?: string;
  customerName?: string;
  customerPhone?: string;
  customerEmail?: string;
  notes?: string;
  prepTimeMins?: number;
  actor: UserAccount;
}): Promise<{ orderId: string; orderNumber: string; total: number; tableSessionId?: string }> {
  const nowIso = new Date().toISOString();
  const totals = calculateOrderTotals({
    items: params.items,
    discountAmount: params.discountAmount ?? 0,
    deliveryFee: params.orderType === 'delivery' ? params.deliveryFee ?? 0 : 0,
    gstRegistered: params.gstRegistered,
  });

  const safeTableNumber = params.tableNumber ? String(params.tableNumber).trim().slice(0, 32) : undefined;
  const safeCustomerName = params.customerName ? String(params.customerName).trim().slice(0, 120) : undefined;
  const safeCustomerPhone = params.customerPhone ? String(params.customerPhone).trim().slice(0, 40) : undefined;
  const safeCustomerEmail = params.customerEmail ? String(params.customerEmail).trim().slice(0, 200) : undefined;
  const safeDeliveryAddress = params.deliveryAddress ? String(params.deliveryAddress).trim().slice(0, 300) : undefined;
  const safeNotes = params.notes ? String(params.notes).trim().slice(0, 500) : undefined;
  const safeCouponCode = params.couponCode ? String(params.couponCode).trim().slice(0, 40) : undefined;
  const prepTimeMins = params.prepTimeMins ?? 18;

  const safeItems = params.items.slice(0, 60).map((item) =>
    cleanPayload({
      lineId: String(item.lineId || generateId('line')).slice(0, 64),
      productId: String(item.productId || '').slice(0, 64),
      productName: String(item.productName || 'Item').slice(0, 120),
      categoryName: String(item.categoryName || 'Menu').slice(0, 80),
      quantity: Math.max(1, Number(item.quantity) || 1),
      unitPrice: Math.max(0, Number(item.unitPrice) || 0),
      addons: Array.isArray(item.addons)
        ? item.addons.slice(0, 15).map((a) => ({
            id: String(a.id || '').slice(0, 64),
            name: String(a.name || '').slice(0, 80),
            price: Math.max(0, Number(a.price) || 0),
          }))
        : [],
      spiceLevel: item.spiceLevel || 'none',
      instructions: item.instructions ? String(item.instructions).slice(0, 200) : undefined,
      allergens: item.allergens ? String(item.allergens).slice(0, 200) : undefined,
      allergensVerified: Boolean(item.allergensVerified),
      gstClassification: item.gstClassification || 'gst_inclusive',
      lineTotal: Math.max(0, Number(item.lineTotal) || 0),
      completed: false,
    })
  );

  // Resolve active table session if dine-in with table
  const actorUid = auth.currentUser?.uid || params.actor.uid;
  const actorName = (params.actor.displayName || params.actor.email || 'Staff').trim().slice(0, 120) || 'Staff';
  let resolvedSessionId: string | undefined;
  let shouldCreateNewSession = false;
  let existingSessionOrderIds: string[] = [];
  let tableHasValidOccupiedTs = false;

  if (params.orderType === 'dine_in' && params.tableId) {
    try {
      if (params.environment === 'test') {
        const tsSnap = await getDocs(
          query(
            collection(db, 'table_sessions'),
            where('environment', '==', 'test'),
            where('tableId', '==', params.tableId),
            limit(10)
          )
        );
        const openTestSess = tsSnap.docs.find((d) => (d.data() as TableSession).status !== 'closed');
        if (openTestSess) {
          resolvedSessionId = openTestSess.id;
          existingSessionOrderIds = Array.isArray(openTestSess.data().orderIds)
            ? (openTestSess.data().orderIds as string[])
            : [];
        }
      } else {
        const tblSnap = await getDoc(doc(db, 'tables', params.tableId));
        if (tblSnap.exists()) {
          const tblData = tblSnap.data() as DiningTable;
          tableHasValidOccupiedTs = Boolean(
            tblData.occupiedAt && typeof (tblData.occupiedAt as { toMillis?: unknown }).toMillis === 'function'
          );
          if (tblData.activeSessionId) {
            const sessSnap = await getDoc(doc(db, 'table_sessions', tblData.activeSessionId));
            if (
              sessSnap.exists() &&
              sessSnap.data().status !== 'closed' &&
              sessSnap.data().environment === params.environment
            ) {
              resolvedSessionId = sessSnap.id;
              existingSessionOrderIds = Array.isArray(sessSnap.data().orderIds)
                ? (sessSnap.data().orderIds as string[])
                : [];
            }
          }
        }
      }
      if (!resolvedSessionId) {
        resolvedSessionId = generateId('tsess');
        shouldCreateNewSession = true;
      }
    } catch {
      resolvedSessionId = generateId('tsess');
      shouldCreateNewSession = true;
    }
  }

  const allocationStatus: TableAllocationStatus =
    params.orderType !== 'dine_in'
      ? 'not_applicable'
      : params.tableId
      ? 'assigned'
      : 'unassigned';

  const orderRef = doc(db, 'orders', params.orderId);
  const kdsRef = doc(db, 'kitchen_tickets', `kds_${params.orderId}`);
  const delRef = doc(db, 'deliveries', `del_${params.orderId}`);
  const [existingSnap, existingKdsSnap, existingDelSnap] = await Promise.all([
    getDoc(orderRef),
    getDoc(kdsRef),
    getDoc(delRef),
  ]);
  if (!existingSnap.exists()) {
    throw new Error(`Resumed order #${params.orderNumber} no longer exists.`);
  }
  const existingOrder = existingSnap.data() as Order;
  const nextHistory = [
    ...(Array.isArray(existingOrder.statusHistory) ? existingOrder.statusHistory : []).slice(-24),
    {
      status: 'new',
      at: nowIso,
      by: actorName,
      note: 'Submitted resumed held order to Kitchen Display',
    },
  ];

  const batch = writeBatch(db);
  batch.update(
    orderRef,
    cleanPayload({
      orderType: params.orderType,
      status: 'new',
      tableId: params.orderType === 'dine_in' && params.tableId ? params.tableId : deleteField(),
      tableNumber: params.orderType === 'dine_in' && safeTableNumber ? safeTableNumber : deleteField(),
      tableSessionId: resolvedSessionId ?? deleteField(),
      allocationStatus,
      allocatedByUid: params.orderType === 'dine_in' && params.tableId ? actorUid : deleteField(),
      allocatedByName: params.orderType === 'dine_in' && params.tableId ? actorName : deleteField(),
      allocatedAt: params.orderType === 'dine_in' && params.tableId ? serverTimestamp() : deleteField(),
      customerName: safeCustomerName ?? deleteField(),
      customerPhone: safeCustomerPhone ?? deleteField(),
      customerEmail: safeCustomerEmail ?? deleteField(),
      deliveryAddress: params.orderType === 'delivery' && safeDeliveryAddress ? safeDeliveryAddress : deleteField(),
      deliveryDistanceKm:
        params.orderType === 'delivery' &&
        typeof params.deliveryDistanceKm === 'number' &&
        Number.isFinite(params.deliveryDistanceKm)
          ? params.deliveryDistanceKm
          : deleteField(),
      deliveryFee: totals.deliveryFee,
      deliveryStatus: params.orderType === 'delivery' ? 'unassigned' : deleteField(),
      items: safeItems,
      subtotal: totals.subtotal,
      discountAmount: totals.discountAmount,
      couponCode: safeCouponCode ?? deleteField(),
      gstAmount: totals.gstAmount,
      total: totals.total,
      paidAmount: existingOrder.paidAmount === undefined ? 0 : undefined,
      refundedAmount: existingOrder.refundedAmount === undefined ? 0 : undefined,
      notes: safeNotes ?? deleteField(),
      prepTimeMins,
      assignedStaffId: actorUid,
      assignedStaffName: actorName,
      held: false,
      heldStatus: deleteField(),
      statusHistory: nextHistory,
      updatedAt: serverTimestamp(),
    })
  );

  if (params.orderType === 'dine_in' && params.tableId && resolvedSessionId) {
    const sessRef = doc(db, 'table_sessions', resolvedSessionId);
    if (shouldCreateNewSession) {
      batch.set(
        sessRef,
        cleanPayload({
          environment: params.environment,
          tableId: params.tableId,
          tableNumber: safeTableNumber || String(params.tableId).slice(0, 32),
          status: 'open',
          orderIds: [params.orderId],
          customerName: safeCustomerName,
          customerPhone: safeCustomerPhone,
          openedAt: nowIso,
          openedByUid: actorUid,
          openedByName: actorName,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    } else {
      batch.update(
        sessRef,
        cleanPayload({
          orderIds: Array.from(new Set([...existingSessionOrderIds, params.orderId])).slice(0, 100),
          customerName: safeCustomerName || undefined,
          customerPhone: safeCustomerPhone || undefined,
          updatedAt: serverTimestamp(),
        })
      );
    }

    if (params.environment !== 'test') {
      batch.update(
        doc(db, 'tables', params.tableId),
        cleanPayload({
          status: 'occupied',
          currentOrderId: params.orderId,
          activeSessionId: resolvedSessionId,
          occupiedAt: !tableHasValidOccupiedTs ? serverTimestamp() : undefined,
          updatedAt: serverTimestamp(),
        })
      );
    }
  }

  // Write normalized order_items on submission
  for (const item of params.items) {
    batch.set(
      doc(db, 'order_items', generateId('oi')),
      cleanPayload({
        orderId: params.orderId,
        environment: params.environment,
        productId: String(item.productId || 'custom_item').slice(0, 64),
        productName: String(item.productName || 'Item').slice(0, 120),
        categoryName: item.categoryName ? String(item.categoryName).slice(0, 80) : undefined,
        quantity: Math.max(1, Number(item.quantity) || 1),
        unitPrice: Math.max(0, Number(item.unitPrice) || 0),
        lineTotal: Math.max(0, Number(item.lineTotal) || 0),
        completed: false,
        createdAt: serverTimestamp(),
      })
    );
  }

  // Create or update Kitchen Display ticket now that order is confirmed
  const verifiedAllergies = params.items
    .filter((i) => i.allergensVerified && i.allergens)
    .map((i) => `${i.productName}: ${i.allergens}`)
    .join(' | ')
    .slice(0, 300);

  if (existingKdsSnap.exists()) {
    batch.update(
      kdsRef,
      cleanPayload({
        tableId: params.orderType === 'dine_in' ? params.tableId : deleteField(),
        tableNumber: params.orderType === 'dine_in' ? safeTableNumber : deleteField(),
        tableSessionId: resolvedSessionId ?? deleteField(),
        allocationStatus,
        status: 'new',
        items: safeItems,
        allergyAlerts: verifiedAllergies || deleteField(),
        estimatedMins: prepTimeMins,
        updatedAt: serverTimestamp(),
      })
    );
  } else {
    batch.set(
      kdsRef,
      cleanPayload({
        orderId: params.orderId,
        orderNumber: params.orderNumber,
        environment: params.environment,
        source: 'pos',
        orderType: params.orderType,
        tableId: params.orderType === 'dine_in' ? params.tableId : undefined,
        tableNumber: params.orderType === 'dine_in' ? safeTableNumber : undefined,
        tableSessionId: resolvedSessionId,
        allocationStatus,
        status: 'new',
        items: safeItems,
        allergyAlerts: verifiedAllergies || undefined,
        estimatedMins: prepTimeMins,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
  }

  if (params.orderType === 'delivery' && safeDeliveryAddress) {
    if (existingDelSnap.exists()) {
      batch.update(
        delRef,
        cleanPayload({
          customerName: safeCustomerName ?? deleteField(),
          customerPhone: safeCustomerPhone ?? deleteField(),
          deliveryAddress: safeDeliveryAddress,
          distanceKm:
            typeof params.deliveryDistanceKm === 'number' && Number.isFinite(params.deliveryDistanceKm)
              ? params.deliveryDistanceKm
              : deleteField(),
          deliveryFee: totals.deliveryFee,
          status: 'unassigned',
          deliveryNotes: safeNotes ? safeNotes.slice(0, 400) : deleteField(),
          updatedAt: serverTimestamp(),
        })
      );
    } else {
      batch.set(
        delRef,
        cleanPayload({
          orderId: params.orderId,
          orderNumber: params.orderNumber,
          environment: params.environment,
          customerName: safeCustomerName,
          customerPhone: safeCustomerPhone,
          deliveryAddress: safeDeliveryAddress,
          distanceKm:
            typeof params.deliveryDistanceKm === 'number' && Number.isFinite(params.deliveryDistanceKm)
              ? params.deliveryDistanceKm
              : undefined,
          deliveryFee: totals.deliveryFee,
          status: 'unassigned',
          deliveryNotes: safeNotes ? safeNotes.slice(0, 400) : undefined,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
    }
  }

  batch.set(
    doc(db, 'notifications', generateId('notif')),
    cleanPayload({
      targetRole: 'kitchen',
      orderId: params.orderId,
      environment: params.environment,
      title: `POS Order #${params.orderNumber} Submitted`.slice(0, 140),
      message: `${params.items.length} item(s) · ${
        params.orderType === 'dine_in'
          ? safeTableNumber
            ? `Dine-in Table ${safeTableNumber}`
            : 'Dine-in'
          : params.orderType.replace('_', ' ')
      } · $${totals.total.toFixed(2)} AUD`.slice(0, 400),
      type: 'order',
      read: false,
      linkTab: 'kds',
      createdAt: serverTimestamp(),
    })
  );

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.UPDATE, `orders/${params.orderId}`);
  }

  await logAudit({
    actorUid,
    actorEmail: params.actor.email,
    actorRole: params.actor.role,
    action: 'HELD_ORDER_SUBMITTED',
    resourceType: 'orders',
    resourceId: params.orderId,
    details: `Submitted resumed order #${params.orderNumber} ($${totals.total.toFixed(2)} AUD)`.slice(0, 480),
    environment: params.environment,
  });

  return {
    orderId: params.orderId,
    orderNumber: params.orderNumber,
    total: totals.total,
    tableSessionId: resolvedSessionId,
  };
}

/**
 * Permanently deletes an eligible unsubmitted, unpaid held-order draft from Firestore.
 * NEVER deletes confirmed orders, kitchen tickets, completed orders, paid orders, or financial records.
 * Releases any table reservation held solely by this draft without touching occupied tables.
 * Records full audit history in `audit_logs`.
 */
export async function deleteHeldOrderAtomic(params: {
  order: Order;
  actor: UserAccount;
  kitchenTickets?: KitchenTicket[];
  tables?: DiningTable[];
  allOrders?: Order[];
  tableSessions?: TableSession[];
  reason?: string;
}): Promise<{ releasedTableNumber?: string }> {
  const {
    order,
    actor,
    kitchenTickets = [],
    tables = [],
    allOrders = [],
    tableSessions = [],
    reason,
  } = params;

  const clientCheck = checkHeldOrderDeletable(order, kitchenTickets);
  if (!clientCheck.eligible) {
    throw new Error(clientCheck.reason || 'This order is not eligible for held-draft deletion.');
  }

  const orderRef = doc(db, 'orders', order.id);
  const kdsRef = doc(db, 'kitchen_tickets', `kds_${order.id}`);

  // Authoritative server-state verification before delete
  const [orderSnap, kdsSnap] = await Promise.all([getDoc(orderRef), getDoc(kdsRef)]);
  if (!orderSnap.exists()) {
    return {};
  }
  if (kdsSnap.exists()) {
    throw new Error(
      `Order #${order.orderNumber} already has a Kitchen Display ticket and cannot be deleted.`
    );
  }

  const liveOrder = { id: orderSnap.id, ...(orderSnap.data() as Omit<Order, 'id'>) };
  const serverCheck = checkHeldOrderDeletable(liveOrder, kitchenTickets);
  if (!serverCheck.eligible) {
    throw new Error(serverCheck.reason || 'Order state changed and can no longer be deleted.');
  }

  // Delete the held draft document from Firestore
  try {
    await deleteDoc(orderRef);
  } catch (error) {
    handleFirestoreError(error, OperationType.DELETE, `orders/${order.id}`);
  }

  // Clean up any legacy order_items written for older held orders (best-effort)
  try {
    const itemsSnap = await getDocs(
      query(
        collection(db, 'order_items'),
        where('orderId', '==', order.id),
        where('environment', '==', liveOrder.environment),
        limit(60)
      )
    );
    if (!itemsSnap.empty) {
      const cleanupBatch = writeBatch(db);
      itemsSnap.docs.forEach((d) => cleanupBatch.delete(d.ref));
      await cleanupBatch.commit();
    }
  } catch {
    // Non-blocking cleanup for legacy drafts
  }

  // Safely release table reservation ONLY if reserved exclusively by this draft & no active orders/sessions exist
  let releasedTableNumber: string | undefined;
  const linkedTable = liveOrder.tableId
    ? tables.find((t) => t.id === liveOrder.tableId)
    : undefined;
  if (
    liveOrder.environment !== 'test' &&
    linkedTable &&
    shouldReleaseTableReservationOnDraftDelete({
      deletedOrder: liveOrder,
      table: linkedTable,
      allOrders,
      tableSessions,
    })
  ) {
    try {
      await updateDoc(doc(db, 'tables', linkedTable.id), {
        status: 'available',
        currentOrderId: '',
        reservationName: '',
        reservationTime: '',
        updatedAt: serverTimestamp(),
      });
      releasedTableNumber = linkedTable.tableNumber;
    } catch {
      // Non-blocking
    }
  }

  await logAudit({
    actorUid: actor.uid,
    actorEmail: actor.email,
    actorRole: actor.role,
    action: 'HELD_ORDER_DELETED',
    resourceType: 'orders',
    resourceId: order.id,
    details: `Deleted unsubmitted held draft #${liveOrder.orderNumber} ($${Number(liveOrder.total || 0).toFixed(2)} AUD, ${liveOrder.items.length} item(s))${
      releasedTableNumber ? ` · Released reservation on Table ${releasedTableNumber}` : ''
    }${reason ? ` · Reason: ${reason}` : ''}`,
    environment: liveOrder.environment,
  });

  return { releasedTableNumber };
}

/**
 * Deletes multiple held-order drafts (used by Delete Selected and Clear All Held Orders).
 * Evaluates each draft independently, skips ineligible records with clear reasons, and logs every deletion.
 */
export async function deleteMultipleHeldOrdersAtomic(params: {
  orders: Order[];
  actor: UserAccount;
  kitchenTickets?: KitchenTicket[];
  tables?: DiningTable[];
  allOrders?: Order[];
  tableSessions?: TableSession[];
  reason?: string;
}): Promise<{
  deletedIds: string[];
  deletedNumbers: string[];
  skipped: Array<{ orderId: string; orderNumber: string; reason: string }>;
}> {
  const deletedIds: string[] = [];
  const deletedNumbers: string[] = [];
  const skipped: Array<{ orderId: string; orderNumber: string; reason: string }> = [];

  for (const order of params.orders) {
    try {
      await deleteHeldOrderAtomic({
        order,
        actor: params.actor,
        kitchenTickets: params.kitchenTickets,
        tables: params.tables,
        allOrders: params.allOrders,
        tableSessions: params.tableSessions,
        reason: params.reason,
      });
      deletedIds.push(order.id);
      deletedNumbers.push(order.orderNumber);
    } catch (err) {
      skipped.push({
        orderId: order.id,
        orderNumber: order.orderNumber,
        reason: err instanceof Error ? err.message : 'Could not delete held order.',
      });
    }
  }

  return { deletedIds, deletedNumbers, skipped };
}

/**
 * Cancels an unsubmitted, unpaid held draft IN-PLACE (`status: 'cancelled'`, `held: false`)
 * when staff want to preserve a cancelled audit record instead of permanently deleting the draft.
 */
export async function cancelHeldOrderAtomic(params: {
  order: Order;
  actor: UserAccount;
  kitchenTickets?: KitchenTicket[];
  tables?: DiningTable[];
  allOrders?: Order[];
  tableSessions?: TableSession[];
  reason?: string;
}): Promise<{ releasedTableNumber?: string }> {
  const {
    order,
    actor,
    kitchenTickets = [],
    tables = [],
    allOrders = [],
    tableSessions = [],
    reason,
  } = params;

  const clientCheck = checkHeldOrderDeletable(order, kitchenTickets);
  if (!clientCheck.eligible) {
    throw new Error(clientCheck.reason || 'Only unsubmitted, unpaid held drafts can be cancelled here.');
  }

  const actorUid = auth.currentUser?.uid || actor.uid;
  const actorName = (actor.displayName || actor.email || 'Staff').trim().slice(0, 120) || 'Staff';
  const nowIso = new Date().toISOString();
  const orderRef = doc(db, 'orders', order.id);
  const kdsRef = doc(db, 'kitchen_tickets', `kds_${order.id}`);

  let liveOrderSnapshot: Order = order;

  try {
    await runTransaction(db, async (tx) => {
      const [orderSnap, kdsSnap] = await Promise.all([tx.get(orderRef), tx.get(kdsRef)]);
      if (!orderSnap.exists()) {
        throw new Error(`Held order #${order.orderNumber} no longer exists.`);
      }
      if (kdsSnap.exists()) {
        throw new Error(
          `Order #${order.orderNumber} already has a Kitchen Display ticket and must be cancelled from Orders.`
        );
      }

      const live = { id: orderSnap.id, ...(orderSnap.data() as Omit<Order, 'id'>) };
      const serverCheck = checkHeldOrderDeletable(live, kitchenTickets);
      if (!serverCheck.eligible) {
        throw new Error(serverCheck.reason || 'Order state changed and cannot be cancelled as a draft.');
      }
      liveOrderSnapshot = live;

      const nextHistory = [
        ...(Array.isArray(live.statusHistory) ? live.statusHistory : []).slice(-24),
        {
          status: 'cancelled' as OrderStatus,
          at: nowIso,
          by: actorName,
          note: (reason?.trim() || 'Held order draft cancelled by staff').slice(0, 240),
        },
      ];

      tx.update(
        orderRef,
        cleanPayload({
          status: 'cancelled',
          held: false,
          heldStatus: deleteField(),
          discountAmount: live.discountAmount == null || Number.isNaN(Number(live.discountAmount)) ? 0 : undefined,
          deliveryFee: live.deliveryFee == null || Number.isNaN(Number(live.deliveryFee)) ? 0 : undefined,
          gstAmount: live.gstAmount == null || Number.isNaN(Number(live.gstAmount)) ? 0 : undefined,
          paidAmount: live.paidAmount == null || Number.isNaN(Number(live.paidAmount)) ? 0 : undefined,
          refundedAmount: live.refundedAmount == null || Number.isNaN(Number(live.refundedAmount)) ? 0 : undefined,
          statusHistory: nextHistory,
          updatedAt: serverTimestamp(),
        })
      );
    });
  } catch (error) {
    if (
      error instanceof Error &&
      (error.message.includes('no longer exists') ||
        error.message.includes('Kitchen Display') ||
        error.message.includes('unsubmitted'))
    ) {
      throw error;
    }
    handleFirestoreError(error, OperationType.UPDATE, `orders/${order.id}`);
  }

  let releasedTableNumber: string | undefined;
  const linkedTable = liveOrderSnapshot.tableId
    ? tables.find((t) => t.id === liveOrderSnapshot.tableId)
    : undefined;
  if (
    liveOrderSnapshot.environment !== 'test' &&
    linkedTable &&
    shouldReleaseTableReservationOnDraftDelete({
      deletedOrder: liveOrderSnapshot,
      table: linkedTable,
      allOrders,
      tableSessions,
    })
  ) {
    try {
      await updateDoc(doc(db, 'tables', linkedTable.id), {
        status: 'available',
        currentOrderId: '',
        reservationName: '',
        reservationTime: '',
        updatedAt: serverTimestamp(),
      });
      releasedTableNumber = linkedTable.tableNumber;
    } catch {
      // Non-blocking
    }
  }

  await logAudit({
    actorUid,
    actorEmail: actor.email,
    actorRole: actor.role,
    action: 'HELD_ORDER_CANCELLED',
    resourceType: 'orders',
    resourceId: order.id,
    details: `Cancelled held draft #${liveOrderSnapshot.orderNumber} ($${Number(liveOrderSnapshot.total || 0).toFixed(2)} AUD)${
      releasedTableNumber ? ` · Released reservation on Table ${releasedTableNumber}` : ''
    }${reason ? ` · Reason: ${reason}` : ''}`,
    environment: liveOrderSnapshot.environment,
  });

  return { releasedTableNumber };
}

/**
 * Safely deletes ONLY records belonging to the isolated `test` environment.
 */
export async function clearTestEnvironmentData(actor: UserAccount): Promise<number> {
  if (actor.role !== 'owner') {
    throw new Error('Only Owner / Administrator can clear Test Environment records.');
  }
  const collectionsToClear = [
    'orders',
    'order_items',
    'payments',
    'refunds',
    'kitchen_tickets',
    'table_sessions',
    'deliveries',
    'inventory_transactions',
    'expenses',
    'cash_register_shifts',
    'integration_events',
    'settlements',
  ];

  let deleted = 0;
  for (const colName of collectionsToClear) {
    try {
      const snap = await getDocs(
        query(collection(db, colName), where('environment', '==', 'test'), limit(200))
      );
      for (const d of snap.docs) {
        await deleteDoc(doc(db, colName, d.id));
        deleted++;
      }
    } catch {
      // Continue across collections
    }
  }
  return deleted;
}
