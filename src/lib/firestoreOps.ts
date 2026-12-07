import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  DEFAULT_MODIFIERS_SEED,
  DEFAULT_PRIVATE_SETTINGS,
  DEFAULT_PUBLIC_SETTINGS,
  DEFAULT_ROLES,
  MENU_CATEGORIES_SEED,
  MENU_PRODUCTS_SEED,
} from '../data/menuSeed';
import {
  AppEnvironment,
  Ingredient,
  Order,
  OrderItem,
  OrderSource,
  OrderStatus,
  OrderType,
  PaymentMethod,
  RecipeBOM,
  UserAccount,
} from '../types';
import { calculateOrderTotals, generateId, roundMoney } from './calculations';
import { auth, db, handleFirestoreError, OperationType } from './firebase';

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
    await setDoc(
      doc(db, 'audit_logs', id),
      cleanPayload({
        actorUid: params.actorUid,
        actorEmail: params.actorEmail,
        actorRole: params.actorRole,
        action: params.action,
        resourceType: params.resourceType,
        resourceId: params.resourceId,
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
}): Promise<{ orderId: string; orderNumber: string; total: number }> {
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
        note: `Created via ${params.source}`,
      },
    ],
    held: Boolean(params.held),
    createdAt: serverTimestamp(),
    updatedAt: serverTimestamp(),
  });

  const batch = writeBatch(db);
  batch.set(doc(db, 'orders', orderId), orderPayload);

  // Normalized order items
  for (const item of params.items) {
    const itemId = generateId('oi');
    batch.set(
      doc(db, 'order_items', itemId),
      cleanPayload({
        orderId,
        environment: params.environment,
        productId: String(item.productId || '').slice(0, 64),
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

  // Kitchen Display Ticket (unless held order)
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
        tableNumber: safeTableNumber,
        status: 'new',
        items: safeItems,
        allergyAlerts: verifiedAllergies || undefined,
        estimatedMins: prepTimeMins,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      })
    );
  }

  // Internal Delivery Assignment (strictly separate from Uber Eats / DoorDash marketplace deliveries)
  if (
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

  // Mark table occupied if dine-in table attached by staff
  if (params.tableId && isStaff) {
    batch.update(doc(db, 'tables', params.tableId), {
      status: 'occupied',
      currentOrderId: orderId,
      updatedAt: serverTimestamp(),
    });
  }

  // Operational notification
  batch.set(
    doc(db, 'notifications', generateId('notif')),
    cleanPayload({
      targetRole: 'kitchen',
      title: `New ${params.source.toUpperCase()} Order #${orderNumber}`,
      message: `${params.items.length} item(s) · ${params.orderType.replace('_', ' ')} · $${totals.total.toFixed(2)} AUD`,
      type: 'order',
      read: false,
      linkTab: 'orders',
      createdAt: serverTimestamp(),
    })
  );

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
      details: `Order #${orderNumber} (${params.source} / ${params.orderType}) total $${totals.total.toFixed(2)} AUD`,
      environment: params.environment,
    });
  }

  return { orderId, orderNumber, total: totals.total };
}

export async function recordOrderPayment(params: {
  order: Order;
  method: PaymentMethod;
  amount: number;
  cashReceived?: number;
  reference?: string;
  actor: UserAccount;
  idempotencyKey?: string;
}): Promise<void> {
  const idemKey = params.idempotencyKey ?? generateId('payidem');
  const payAmount = roundMoney(params.amount);
  if (payAmount <= 0) throw new Error('Payment amount must be greater than $0.00');

  const paymentId = generateId('pay');
  const changeGiven =
    params.method === 'cash' && params.cashReceived != null
      ? roundMoney(Math.max(0, params.cashReceived - payAmount))
      : 0;

  const newPaidAmount = roundMoney((params.order.paidAmount ?? 0) + payAmount);
  const newPaymentStatus = newPaidAmount >= roundMoney(params.order.total - 0.01)
    ? 'paid'
    : 'partially_paid';

  const nowIso = new Date().toISOString();
  const nextHistory = [
    ...(params.order.statusHistory ?? []).slice(-24),
    {
      status: `payment:${newPaymentStatus}`,
      at: nowIso,
      by: params.actor.displayName,
      note: `${params.method.toUpperCase()} $${payAmount.toFixed(2)}${params.reference ? ` (Ref: ${params.reference})` : ''}`,
    },
  ];

  const batch = writeBatch(db);
  batch.set(
    doc(db, 'payments', paymentId),
    cleanPayload({
      orderId: params.order.id,
      orderNumber: params.order.orderNumber,
      environment: params.order.environment,
      method: params.method,
      amount: payAmount,
      cashReceived: params.method === 'cash' ? params.cashReceived : undefined,
      changeGiven: params.method === 'cash' ? changeGiven : undefined,
      reference: params.reference || undefined,
      status: 'confirmed',
      idempotencyKey: idemKey,
      recordedByUid: params.actor.uid,
      recordedByName: params.actor.displayName,
      createdAt: serverTimestamp(),
    })
  );

  batch.update(doc(db, 'orders', params.order.id), {
    paidAmount: newPaidAmount,
    paymentStatus: newPaymentStatus,
    statusHistory: nextHistory,
    updatedAt: serverTimestamp(),
  });

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `payments/${paymentId}`);
  }

  // Update open cash register shift if cash payment
  if (params.method === 'cash') {
    try {
      const shiftQ = query(
        collection(db, 'cash_register_shifts'),
        where('environment', '==', params.order.environment),
        where('status', '==', 'open'),
        limit(1)
      );
      const shiftSnap = await getDocs(shiftQ);
      if (!shiftSnap.empty) {
        const shiftDoc = shiftSnap.docs[0];
        const sData = shiftDoc.data();
        const nextCashSales = roundMoney(Number(sData.cashSales ?? 0) + payAmount);
        const expected = roundMoney(
          Number(sData.openingBalance ?? 0) +
            nextCashSales -
            Number(sData.cashRefunds ?? 0) -
            Number(sData.cashExpenses ?? 0) -
            Number(sData.cashDeposits ?? 0)
        );
        await updateDoc(doc(db, 'cash_register_shifts', shiftDoc.id), {
          cashSales: nextCashSales,
          expectedClosing: expected,
          updatedAt: serverTimestamp(),
        });
      }
    } catch {
      // Shift update is non-blocking if user has no open shift
    }
  }

  await logAudit({
    actorUid: params.actor.uid,
    actorEmail: params.actor.email,
    actorRole: params.actor.role,
    action: 'PAYMENT_RECORDED',
    resourceType: 'payments',
    resourceId: paymentId,
    details: `Order #${params.order.orderNumber} paid $${payAmount.toFixed(2)} via ${params.method}`,
    environment: params.order.environment,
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
  if (refundAmt <= 0 || refundAmt > roundMoney(params.order.paidAmount - params.order.refundedAmount + 0.01)) {
    throw new Error('Refund amount exceeds remaining paid balance.');
  }

  const refundId = generateId('ref');
  const nextRefunded = roundMoney((params.order.refundedAmount ?? 0) + refundAmt);
  const isFullRefund = nextRefunded >= roundMoney(params.order.paidAmount - 0.01);
  const nextPaymentStatus = isFullRefund ? 'refunded' : 'partially_refunded';
  const nextOrderStatus: OrderStatus = isFullRefund ? 'refunded' : params.order.status;

  const nowIso = new Date().toISOString();
  const nextHistory = [
    ...(params.order.statusHistory ?? []).slice(-24),
    {
      status: nextOrderStatus,
      at: nowIso,
      by: params.actor.displayName,
      note: `Refund $${refundAmt.toFixed(2)} (${params.method}): ${params.reason}`,
    },
  ];

  const batch = writeBatch(db);
  batch.set(
    doc(db, 'refunds', refundId),
    cleanPayload({
      orderId: params.order.id,
      orderNumber: params.order.orderNumber,
      environment: params.order.environment,
      amount: refundAmt,
      method: params.method,
      reason: params.reason.slice(0, 280),
      approvedByUid: params.actor.uid,
      approvedByName: params.actor.displayName,
      createdAt: serverTimestamp(),
    })
  );

  batch.update(doc(db, 'orders', params.order.id), {
    refundedAmount: nextRefunded,
    paymentStatus: nextPaymentStatus,
    status: nextOrderStatus,
    statusHistory: nextHistory,
    updatedAt: serverTimestamp(),
  });

  // Restore inventory if requested and previously deducted
  if (params.restoreInventory && params.order.inventoryDeducted && params.recipes && params.ingredients) {
    for (const item of params.order.items) {
      const recipe = params.recipes.find((r) => r.productId === item.productId);
      if (!recipe) continue;
      for (const line of recipe.ingredients) {
        const ing = params.ingredients.find((i) => i.id === line.ingredientId);
        if (!ing) continue;
        const restoreQty = roundMoney(line.quantity * item.quantity);
        batch.update(doc(db, 'ingredients', ing.id), {
          currentStock: roundMoney(ing.currentStock + restoreQty),
          updatedAt: serverTimestamp(),
        });
        batch.set(
          doc(db, 'inventory_transactions', generateId('invtx')),
          cleanPayload({
            ingredientId: ing.id,
            ingredientName: ing.name,
            type: 'refund_restore',
            quantityDelta: restoreQty,
            unitCost: ing.unitCost,
            totalCost: roundMoney(restoreQty * ing.unitCost),
            orderId: params.order.id,
            reason: `Refund restore for Order #${params.order.orderNumber}`,
            performedByUid: params.actor.uid,
            performedByName: params.actor.displayName,
            environment: params.order.environment,
            createdAt: serverTimestamp(),
          })
        );
      }
    }
  }

  try {
    await batch.commit();
  } catch (error) {
    handleFirestoreError(error, OperationType.WRITE, `refunds/${refundId}`);
  }

  await logAudit({
    actorUid: params.actor.uid,
    actorEmail: params.actor.email,
    actorRole: params.actor.role,
    action: 'REFUND_APPROVED',
    resourceType: 'refunds',
    resourceId: refundId,
    details: `Approved $${refundAmt.toFixed(2)} refund for Order #${params.order.orderNumber}: ${params.reason}`,
    environment: params.order.environment,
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
  const nowIso = new Date().toISOString();
  const nextHistory = [
    ...(order.statusHistory ?? []).slice(-24),
    {
      status: nextStatus,
      at: nowIso,
      by: actor.displayName,
      note: note || `Status updated to ${nextStatus}`,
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
      updatedAt: serverTimestamp(),
    })
  );

  // Sync Kitchen Ticket if it exists
  const kdsStatusMap: Record<OrderStatus, 'new' | 'accepted' | 'preparing' | 'ready' | 'completed' | 'cancelled'> = {
    new: 'new',
    accepted: 'accepted',
    preparing: 'preparing',
    ready: 'ready',
    collected: 'completed',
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

  // Free dine-in table on completion or cancellation
  if (order.tableId && ['completed', 'cancelled', 'rejected', 'refunded'].includes(nextStatus)) {
    batch.update(doc(db, 'tables', order.tableId), {
      status: 'available',
      currentOrderId: '',
      updatedAt: serverTimestamp(),
    });
  }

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
      batch.update(doc(db, 'ingredients', ing.id), {
        currentStock: roundMoney(ing.currentStock - deductQty),
        updatedAt: serverTimestamp(),
      });
      batch.set(
        doc(db, 'inventory_transactions', generateId('invtx')),
        cleanPayload({
          ingredientId: ing.id,
          ingredientName: ing.name,
          type: 'order_deduction',
          quantityDelta: -deductQty,
          unitCost: ing.unitCost,
          totalCost: roundMoney(deductQty * ing.unitCost),
          orderId: order.id,
          idempotencyKey: `deduct_${order.id}_${ing.id}`,
          reason: `Auto-deduction at ${nextStatus} stage for Order #${order.orderNumber}`,
          performedByUid: actor.uid,
          performedByName: actor.displayName,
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
