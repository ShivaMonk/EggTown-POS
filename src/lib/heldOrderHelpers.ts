import { DiningTable, KitchenTicket, Order, TableSession } from '../types';
import { toDate } from './calculations';

/**
 * Returns true if an order is actively parked in the Held Orders queue
 * (counts toward the Held Orders notification badge).
 * Resumed drafts (`heldStatus === 'resumed'`) remain `held: true` so they never leak into
 * Kitchen Display or Financial Reports, but are excluded from the Held Orders queue & badge.
 */
export function isActiveHeldOrder(order: Order): boolean {
  return Boolean(order.held === true && order.status === 'new' && order.heldStatus !== 'resumed');
}

/**
 * Returns true if an order is an unsubmitted POS draft (either parked on hold or actively resumed in cart).
 */
export function isUnsubmittedDraftOrder(order: Order): boolean {
  return Boolean(order.held === true && order.status === 'new');
}

export interface HeldOrderEligibility {
  eligible: boolean;
  reason?: string;
}

/**
 * Strictly determines whether a held/resumed order draft can be permanently deleted.
 * NEVER permits deleting confirmed orders, kitchen tickets, completed orders, paid orders, or financial records.
 */
export function checkHeldOrderDeletable(
  order: Order,
  kitchenTickets: KitchenTicket[] = []
): HeldOrderEligibility {
  if (!order.held) {
    return {
      eligible: false,
      reason: `Order #${order.orderNumber} is a confirmed order and cannot be deleted.`,
    };
  }
  if (order.status !== 'new') {
    return {
      eligible: false,
      reason: `Order #${order.orderNumber} has status "${order.status}" and cannot be deleted.`,
    };
  }
  if ((order.paidAmount ?? 0) > 0.001 || order.paymentStatus !== 'unpaid') {
    return {
      eligible: false,
      reason: `Order #${order.orderNumber} has payment activity (${order.paymentStatus}) and cannot be deleted.`,
    };
  }
  if ((order.refundedAmount ?? 0) > 0.001) {
    return {
      eligible: false,
      reason: `Order #${order.orderNumber} has refund history and cannot be deleted.`,
    };
  }
  if (order.tableSessionId) {
    return {
      eligible: false,
      reason: `Order #${order.orderNumber} is linked to an active table session and cannot be deleted.`,
    };
  }
  const hasKitchenTicket = kitchenTickets.some((k) => k.orderId === order.id);
  if (hasKitchenTicket) {
    return {
      eligible: false,
      reason: `Order #${order.orderNumber} already has a Kitchen Display ticket and cannot be deleted.`,
    };
  }
  return { eligible: true };
}

/**
 * Determines whether a table reservation held by a deleted draft can safely be released.
 * Releases ONLY if the table is strictly in `reserved` status linked to this draft AND
 * has zero other active orders, open table sessions, or active reservations.
 * NEVER marks an occupied table as available.
 */
export function shouldReleaseTableReservationOnDraftDelete(params: {
  deletedOrder: Order;
  table?: DiningTable | null;
  allOrders: Order[];
  tableSessions: TableSession[];
}): boolean {
  const { deletedOrder, table, allOrders, tableSessions } = params;
  if (!table || !deletedOrder.tableId || table.id !== deletedOrder.tableId) {
    return false;
  }
  // Never touch occupied, awaiting_payment, requires_cleaning, disabled, or already available tables
  if (table.status !== 'reserved') {
    return false;
  }
  // Must have been reserved specifically by this draft (matched via currentOrderId)
  if (table.currentOrderId !== deletedOrder.id) {
    return false;
  }
  // Ensure no other open table session exists for this table
  const hasOpenSession = tableSessions.some(
    (s) =>
      s.status !== 'closed' &&
      (s.tableId === table.id || (s.mergedTableIds ?? []).includes(table.id))
  );
  if (hasOpenSession) {
    return false;
  }
  // Ensure no other active orders or held drafts point to this table
  const hasOtherOrderOnTable = allOrders.some(
    (o) =>
      o.id !== deletedOrder.id &&
      o.tableId === table.id &&
      !['completed', 'cancelled', 'rejected', 'refunded'].includes(o.status)
  );
  if (hasOtherOrderOnTable) {
    return false;
  }
  return true;
}

/**
 * Formats how long a held order has been parked (e.g., "Just now", "6m", "1h 14m", "2d 3h").
 */
export function formatHeldDuration(order: Order, nowMs = Date.now()): string {
  const startMs = order.heldAt
    ? Date.parse(order.heldAt)
    : order.createdAt
    ? toDate(order.createdAt).getTime()
    : nowMs;
  if (!Number.isFinite(startMs)) return 'Just now';
  const diffMins = Math.max(0, Math.floor((nowMs - startMs) / 60000));
  if (diffMins < 1) return 'Just now';
  if (diffMins < 60) return `${diffMins}m`;
  const hrs = Math.floor(diffMins / 60);
  const mins = diffMins % 60;
  if (hrs < 24) return mins > 0 ? `${hrs}h ${mins}m` : `${hrs}h`;
  const days = Math.floor(hrs / 24);
  const remHrs = hrs % 24;
  return remHrs > 0 ? `${days}d ${remHrs}h` : `${days}d`;
}
