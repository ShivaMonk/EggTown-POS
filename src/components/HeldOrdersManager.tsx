import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  CheckSquare,
  Clock,
  Eye,
  PlayCircle,
  Square,
  Trash2,
  User,
  Utensils,
  X,
  XCircle,
} from 'lucide-react';
import { formatAUD, formatBrisbaneDateTime } from '../lib/calculations';
import { checkHeldOrderDeletable, formatHeldDuration } from '../lib/heldOrderHelpers';
import { KitchenTicket, Order } from '../types';

export interface BulkDeleteResult {
  deletedIds: string[];
  deletedNumbers: string[];
  skipped: Array<{ orderId: string; orderNumber: string; reason: string }>;
}

interface HeldOrdersManagerProps {
  heldOrders: Order[];
  kitchenTickets: KitchenTicket[];
  variant: 'panel' | 'modal';
  onClose?: () => void;
  onResume: (order: Order) => void;
  onCompleteDirect?: (order: Order) => void;
  onCancelOne?: (order: Order) => Promise<void>;
  onDeleteOne: (order: Order) => Promise<void>;
  onDeleteMany: (orders: Order[], reason: string) => Promise<BulkDeleteResult>;
}

type ConfirmAction =
  | { type: 'single_cancel'; order: Order }
  | { type: 'single'; order: Order }
  | { type: 'selected'; orders: Order[] }
  | { type: 'clear_all'; orders: Order[] }
  | null;

export const HeldOrdersManager: React.FC<HeldOrdersManagerProps> = ({
  heldOrders,
  kitchenTickets,
  variant,
  onClose,
  onResume,
  onCompleteDirect,
  onCancelOne,
  onDeleteOne,
  onDeleteMany,
}) => {
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [detailOrder, setDetailOrder] = useState<Order | null>(null);
  const [confirmAction, setConfirmAction] = useState<ConfirmAction>(null);
  const [busy, setBusy] = useState(false);
  const [lastResult, setLastResult] = useState<BulkDeleteResult | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());

  useEffect(() => {
    const t = window.setInterval(() => setNowMs(Date.now()), 30000);
    return () => window.clearInterval(t);
  }, []);

  // Prune selectedIds whenever live Firestore heldOrders changes
  useEffect(() => {
    const validIds = new Set(heldOrders.map((o) => o.id));
    setSelectedIds((prev) => prev.filter((id) => validIds.has(id)));
    if (detailOrder && !validIds.has(detailOrder.id)) {
      setDetailOrder(null);
    }
  }, [heldOrders, detailOrder]);

  const eligibilityMap = useMemo(() => {
    const map = new Map<string, { eligible: boolean; reason?: string }>();
    for (const o of heldOrders) {
      map.set(o.id, checkHeldOrderDeletable(o, kitchenTickets));
    }
    return map;
  }, [heldOrders, kitchenTickets]);

  const allSelected = heldOrders.length > 0 && selectedIds.length === heldOrders.length;
  const selectedOrders = useMemo(
    () => heldOrders.filter((o) => selectedIds.includes(o.id)),
    [heldOrders, selectedIds]
  );

  const toggleSelectAll = () => {
    if (allSelected) {
      setSelectedIds([]);
    } else {
      setSelectedIds(heldOrders.map((o) => o.id));
    }
  };

  const toggleSelectOne = (id: string) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const runConfirmDelete = async () => {
    if (!confirmAction || busy) return;
    setBusy(true);
    setLastResult(null);
    try {
      if (confirmAction.type === 'single_cancel' && onCancelOne) {
        await onCancelOne(confirmAction.order);
        setSelectedIds((prev) => prev.filter((id) => id !== confirmAction.order.id));
      } else if (confirmAction.type === 'single') {
        await onDeleteOne(confirmAction.order);
        setSelectedIds((prev) => prev.filter((id) => id !== confirmAction.order.id));
      } else if (confirmAction.type === 'selected') {
        const res = await onDeleteMany(
          confirmAction.orders,
          'Bulk delete selected held drafts'
        );
        setLastResult(res);
        setSelectedIds([]);
      } else if (confirmAction.type === 'clear_all') {
        const res = await onDeleteMany(
          confirmAction.orders,
          'Clear All Held Orders'
        );
        setLastResult(res);
        setSelectedIds([]);
      }
      setConfirmAction(null);
    } finally {
      setBusy(false);
    }
  };

  const content = (
    <div
      className={`flex flex-col min-h-0 ${
        variant === 'modal'
          ? 'w-full max-w-4xl max-h-[90dvh] rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden'
          : 'flex-1 rounded-2xl border border-slate-200 bg-[#FFF8ED]/60 overflow-hidden'
      }`}
    >
      {/* Header Bar */}
      <div className="shrink-0 bg-[#0D1729] text-white px-4 sm:px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <h3 className="font-display text-base sm:text-lg font-extrabold tracking-tight">
              Held Draft Orders
            </h3>
            {heldOrders.length > 0 && (
              <span className="min-w-[24px] h-6 px-2 rounded-full bg-[#FFC107] text-[#0D1729] font-mono text-xs font-black inline-flex items-center justify-center tabular-nums">
                {heldOrders.length}
              </span>
            )}
          </div>
          <p className="text-xs text-slate-300 mt-0.5">
            Resume an unsubmitted draft into the cart, complete it directly to checkout, or remove it from hold permanently.
          </p>
        </div>

        {variant === 'modal' && onClose && (
          <button
            type="button"
            onClick={onClose}
            className="h-9 w-9 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center text-white shrink-0"
            aria-label="Close Held Orders"
          >
            <X className="h-5 w-5" />
          </button>
        )}
      </div>

      {/* Selection Toolbar */}
      {heldOrders.length > 0 && (
        <div className="shrink-0 bg-white border-b border-slate-200 px-4 sm:px-5 py-2.5 flex flex-wrap items-center justify-between gap-2">
          <button
            type="button"
            onClick={toggleSelectAll}
            className="inline-flex items-center gap-2 text-xs font-bold text-[#0D1729] hover:text-slate-700"
          >
            {allSelected ? (
              <CheckSquare className="h-4 w-4 text-[#0D1729]" />
            ) : (
              <Square className="h-4 w-4 text-slate-400" />
            )}
            <span>
              {allSelected ? 'Deselect All' : `Select All (${heldOrders.length})`}
            </span>
          </button>

          <div className="flex items-center gap-2">
            {selectedOrders.length > 0 && (
              <button
                type="button"
                disabled={busy}
                onClick={() =>
                  setConfirmAction({ type: 'selected', orders: selectedOrders })
                }
                className="inline-flex items-center gap-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white px-3.5 py-2 text-xs font-extrabold shadow-xs disabled:opacity-40"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Delete Selected ({selectedOrders.length})
              </button>
            )}
          </div>
        </div>
      )}

      {/* Bulk Operation Report Banner */}
      {lastResult && (
        <div className="shrink-0 mx-4 mt-3 rounded-xl border border-slate-200 bg-white p-3 text-xs space-y-1.5 shadow-xs">
          <div className="flex items-center justify-between gap-2">
            <span className="inline-flex items-center gap-1.5 font-extrabold text-emerald-700">
              <CheckCircle2 className="h-4 w-4" />
              Deleted {lastResult.deletedIds.length} held order draft
              {lastResult.deletedIds.length === 1 ? '' : 's'}
              {lastResult.deletedNumbers.length > 0
                ? ` (#${lastResult.deletedNumbers.join(', #')})`
                : ''}
            </span>
            <button
              type="button"
              onClick={() => setLastResult(null)}
              className="text-slate-400 hover:text-slate-700"
              aria-label="Dismiss summary"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
          {lastResult.skipped.length > 0 && (
            <div className="rounded-lg bg-amber-50 border border-amber-200 p-2 text-amber-900 space-y-1">
              <p className="font-bold flex items-center gap-1">
                <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                {lastResult.skipped.length} record(s) could not be deleted:
              </p>
              <ul className="list-disc list-inside space-y-0.5 text-[11px]">
                {lastResult.skipped.map((s) => (
                  <li key={s.orderId}>
                    <strong>#{s.orderNumber}</strong>: {s.reason}
                  </li>
                ))}
              </ul>
            </div>
          )}
        </div>
      )}

      {/* Scrollable Held Orders List */}
      <div className="flex-1 min-h-0 overflow-y-auto ios-scroll p-4 space-y-3">
        {heldOrders.length === 0 ? (
          <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center space-y-2">
            <CheckCircle2 className="h-10 w-10 text-emerald-500 mx-auto" />
            <p className="font-display text-base font-extrabold text-[#0D1729]">
              No Held Orders
            </p>
            <p className="text-xs text-slate-500 max-w-sm mx-auto">
              All held drafts have been resumed or cleared. Use &quot;Hold Order&quot; in the POS cart whenever you want to park a draft.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
            {heldOrders.map((ho) => {
              const isChecked = selectedIds.includes(ho.id);
              const totalQty = ho.items.reduce((sum, i) => sum + i.quantity, 0);
              const elig = eligibilityMap.get(ho.id) ?? { eligible: false };

              return (
                <div
                  key={ho.id}
                  className={`rounded-2xl border-2 bg-white p-4 shadow-xs transition flex flex-col justify-between gap-3 ${
                    isChecked ? 'border-[#0D1729] ring-2 ring-[#FFC107]/40' : 'border-slate-200'
                  }`}
                >
                  <div className="space-y-2.5">
                    {/* Top Row: Checkbox + Order # + Order Type + Table + Total */}
                    <div className="flex items-start justify-between gap-2">
                      <div className="flex items-start gap-2.5 min-w-0">
                        <button
                          type="button"
                          onClick={() => toggleSelectOne(ho.id)}
                          className="mt-0.5 text-[#0D1729] shrink-0"
                          aria-label={`Select held order #${ho.orderNumber}`}
                        >
                          {isChecked ? (
                            <CheckSquare className="h-5 w-5 text-[#0D1729]" />
                          ) : (
                            <Square className="h-5 w-5 text-slate-400 hover:text-slate-600" />
                          )}
                        </button>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <span className="font-mono text-sm font-black text-[#0D1729]">
                              #{ho.orderNumber}
                            </span>
                            <span className="rounded-md bg-blue-50 border border-blue-200 px-2 py-0.5 text-[10px] font-extrabold uppercase text-blue-800">
                              {ho.orderType.replace('_', ' ')}
                            </span>
                            {ho.tableNumber && (
                              <span className="inline-flex items-center gap-1 rounded-md bg-[#0D1729] px-2 py-0.5 text-[10px] font-extrabold text-[#FFC107]">
                                <Utensils className="h-3 w-3" />
                                Table {ho.tableNumber}
                              </span>
                            )}
                          </div>
                          <p className="text-xs font-bold text-slate-800 mt-1 truncate">
                            {ho.customerName || 'Walk-in Guest'}
                            {ho.customerPhone ? ` · ${ho.customerPhone}` : ''}
                          </p>
                        </div>
                      </div>
                      <div className="text-right shrink-0">
                        <p className="font-mono text-base font-black text-[#0D1729] tabular-nums">
                          {formatAUD(ho.total)}
                        </p>
                        <p className="text-[11px] font-semibold text-slate-500">
                          {ho.items.length} line{ho.items.length === 1 ? '' : 's'} ({totalQty} qty)
                        </p>
                      </div>
                    </div>

                    {/* Metadata Grid: Created, Time Held, Staff */}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 rounded-xl bg-[#FFF8ED] border border-amber-200/60 px-3 py-2 text-[11px] text-slate-700">
                      <span className="inline-flex items-center gap-1.5 truncate">
                        <Clock className="h-3.5 w-3.5 text-amber-700 shrink-0" />
                        <span>
                          Created:{' '}
                          <strong>
                            {ho.createdAt?.toDate
                              ? formatBrisbaneDateTime(ho.createdAt.toDate())
                              : 'Just now'}
                          </strong>
                        </span>
                      </span>
                      <span className="inline-flex items-center gap-1.5 truncate">
                        <Clock className="h-3.5 w-3.5 text-red-600 shrink-0" />
                        <span>
                          Held for:{' '}
                          <strong className="text-red-700">
                            {formatHeldDuration(ho, nowMs)}
                          </strong>
                        </span>
                      </span>
                      <span className="sm:col-span-2 inline-flex items-center gap-1.5 truncate">
                        <User className="h-3.5 w-3.5 text-slate-500 shrink-0" />
                        <span>
                          Staff: <strong>{ho.assignedStaffName || 'POS Staff'}</strong>
                        </span>
                      </span>
                    </div>

                    {/* Compact Items Preview */}
                    <div className="rounded-xl bg-slate-50 border border-slate-200/80 px-3 py-2 text-xs space-y-1">
                      {ho.items.slice(0, 3).map((item) => (
                        <div key={item.lineId} className="flex justify-between gap-2 text-slate-700">
                          <span className="truncate font-medium">
                            <strong className="font-mono text-[#0D1729]">{item.quantity}×</strong>{' '}
                            {item.productName}
                          </span>
                          <span className="font-mono font-bold shrink-0">
                            {formatAUD(item.lineTotal)}
                          </span>
                        </div>
                      ))}
                      {ho.items.length > 3 && (
                        <p className="text-[11px] font-semibold text-slate-500">
                          +{ho.items.length - 3} more item(s)
                        </p>
                      )}
                    </div>
                  </div>

                  {/* Card Actions: Complete Directly, Resume in Cart, View Details, Remove from Hold */}
                  <div className="space-y-2 pt-2 border-t border-slate-100">
                    <div className="flex items-center gap-2">
                      {onCompleteDirect && (
                        <button
                          type="button"
                          disabled={busy}
                          onClick={() => onCompleteDirect(ho)}
                          className="flex-1 min-h-[42px] rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white px-3 py-2 text-xs font-extrabold inline-flex items-center justify-center gap-1.5 shadow-xs disabled:opacity-40"
                        >
                          <CheckCircle2 className="h-4 w-4 shrink-0" />
                          <span>Complete Order</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => onResume(ho)}
                        className="flex-1 min-h-[42px] rounded-xl bg-[#FFC107] hover:bg-[#F59E0B] text-[#0D1729] px-3 py-2 text-xs font-extrabold inline-flex items-center justify-center gap-1.5 shadow-xs disabled:opacity-40"
                      >
                        <PlayCircle className="h-4 w-4 shrink-0" />
                        <span>Resume in Cart</span>
                      </button>
                    </div>
                    <div className="flex flex-wrap items-center gap-2">
                      <button
                        type="button"
                        onClick={() => setDetailOrder(ho)}
                        className="flex-1 min-h-[38px] rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-3 py-1.5 text-xs font-bold text-[#0D1729] inline-flex items-center justify-center gap-1.5"
                        title="View Order Details"
                      >
                        <Eye className="h-3.5 w-3.5" />
                        <span>Details</span>
                      </button>
                      {onCancelOne && (
                        <button
                          type="button"
                          disabled={busy || !elig.eligible}
                          onClick={() => setConfirmAction({ type: 'single_cancel', order: ho })}
                          title={
                            elig.eligible
                              ? 'Cancel Draft (Keep Cancelled Record)'
                              : elig.reason || 'Cannot cancel this record'
                          }
                          className="flex-1 min-h-[38px] rounded-xl border border-amber-300 bg-amber-50 hover:bg-amber-100 text-amber-900 px-3 py-1.5 text-xs font-extrabold inline-flex items-center justify-center gap-1.5 disabled:opacity-35 disabled:cursor-not-allowed"
                          aria-label={`Cancel held order #${ho.orderNumber}`}
                        >
                          <XCircle className="h-3.5 w-3.5" />
                          <span>Cancel Draft</span>
                        </button>
                      )}
                      <button
                        type="button"
                        disabled={busy || !elig.eligible}
                        onClick={() => setConfirmAction({ type: 'single', order: ho })}
                        title={
                          elig.eligible
                            ? 'Remove from Hold (Delete Draft)'
                            : elig.reason || 'Cannot delete this record'
                        }
                        className="flex-1 min-h-[38px] rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 px-3 py-1.5 text-xs font-extrabold inline-flex items-center justify-center gap-1.5 disabled:opacity-35 disabled:cursor-not-allowed"
                        aria-label={`Remove held order #${ho.orderNumber}`}
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>Remove from Hold</span>
                      </button>
                    </div>
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Bottom Footer with Red Clear All Held Orders Button */}
      {heldOrders.length > 0 && (
        <div className="shrink-0 bg-white border-t border-slate-200 px-4 sm:px-5 py-3 flex flex-wrap items-center justify-between gap-2">
          <p className="text-[11px] text-slate-500">
            Confirmed orders, kitchen tickets &amp; paid transactions are protected and never deleted.
          </p>
          <button
            type="button"
            disabled={busy}
            onClick={() => setConfirmAction({ type: 'clear_all', orders: heldOrders })}
            className="min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-red-600 hover:bg-red-700 text-white px-4 py-2 text-xs font-extrabold shadow-xs disabled:opacity-40"
          >
            <Trash2 className="h-4 w-4" />
            Clear All Held Orders ({heldOrders.length})
          </button>
        </div>
      )}

      {/* View Order Details Modal */}
      {detailOrder && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center bg-slate-950/70 p-4">
          <div className="w-full max-w-lg rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden max-h-[88dvh] flex flex-col">
            <div className="bg-[#0D1729] text-white px-5 py-4 flex items-center justify-between">
              <div>
                <h4 className="font-mono text-base font-black text-[#FFC107]">
                  Held Order #{detailOrder.orderNumber}
                </h4>
                <p className="text-xs text-slate-300 mt-0.5">
                  {detailOrder.orderType.replace('_', ' ').toUpperCase()}
                  {detailOrder.tableNumber ? ` · Table ${detailOrder.tableNumber}` : ''} ·{' '}
                  {detailOrder.assignedStaffName || 'POS Staff'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setDetailOrder(null)}
                className="rounded-lg p-1.5 hover:bg-white/10"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="p-5 overflow-y-auto space-y-4 text-xs flex-1">
              <div className="grid grid-cols-2 gap-2 rounded-xl bg-[#FFF8ED] border border-amber-200 p-3">
                <div>
                  <span className="text-slate-500 block">Customer</span>
                  <strong className="text-[#0D1729]">
                    {detailOrder.customerName || 'Walk-in Guest'}
                  </strong>
                  {detailOrder.customerPhone && (
                    <span className="block text-slate-600">{detailOrder.customerPhone}</span>
                  )}
                </div>
                <div>
                  <span className="text-slate-500 block">Held Time</span>
                  <strong className="text-[#0D1729]">
                    {formatHeldDuration(detailOrder, nowMs)}
                  </strong>
                  <span className="block text-slate-500">
                    {detailOrder.createdAt?.toDate
                      ? formatBrisbaneDateTime(detailOrder.createdAt.toDate())
                      : 'Just now'}
                  </span>
                </div>
              </div>

              <div className="divide-y divide-slate-200 rounded-xl border border-slate-200 px-3">
                {detailOrder.items.map((item) => (
                  <div key={item.lineId} className="py-2.5 flex items-start justify-between gap-2">
                    <div>
                      <p className="font-bold text-slate-900">
                        {item.quantity}× {item.productName}
                      </p>
                      <p className="text-[11px] text-slate-500">
                        {formatAUD(item.unitPrice)} each
                        {item.spiceLevel && item.spiceLevel !== 'none'
                          ? ` · ${item.spiceLevel} spice`
                          : ''}
                      </p>
                      {item.addons?.length > 0 && (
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
                    <span className="font-mono font-bold text-[#0D1729]">
                      {formatAUD(item.lineTotal)}
                    </span>
                  </div>
                ))}
              </div>

              {detailOrder.notes && (
                <div className="rounded-xl bg-amber-50 border border-amber-200 p-3 text-amber-950">
                  <strong>Order Notes:</strong> {detailOrder.notes}
                </div>
              )}

              <div className="space-y-1 border-t border-slate-200 pt-3">
                <div className="flex justify-between text-slate-600">
                  <span>Subtotal</span>
                  <span className="font-mono font-semibold">{formatAUD(detailOrder.subtotal)}</span>
                </div>
                {detailOrder.discountAmount > 0 && (
                  <div className="flex justify-between text-emerald-700 font-semibold">
                    <span>
                      Discount{detailOrder.couponCode ? ` (${detailOrder.couponCode})` : ''}
                    </span>
                    <span className="font-mono">-{formatAUD(detailOrder.discountAmount)}</span>
                  </div>
                )}
                {detailOrder.deliveryFee > 0 && (
                  <div className="flex justify-between text-slate-600">
                    <span>Delivery Fee</span>
                    <span className="font-mono">{formatAUD(detailOrder.deliveryFee)}</span>
                  </div>
                )}
                <div className="flex justify-between text-sm font-black text-[#0D1729] pt-1 border-t border-slate-200">
                  <span>Total Value</span>
                  <span className="font-mono">{formatAUD(detailOrder.total)}</span>
                </div>
              </div>
            </div>
            <div className="p-4 border-t border-slate-200 bg-slate-50 flex flex-wrap items-center justify-end gap-2">
              <button
                type="button"
                onClick={() => {
                  const target = detailOrder;
                  setDetailOrder(null);
                  setConfirmAction({ type: 'single', order: target });
                }}
                className="rounded-xl border border-red-200 bg-red-50 hover:bg-red-100 text-red-700 px-3.5 py-2 text-xs font-extrabold inline-flex items-center gap-1.5"
              >
                <Trash2 className="h-3.5 w-3.5" />
                Remove from Hold
              </button>
              <button
                type="button"
                onClick={() => {
                  const target = detailOrder;
                  setDetailOrder(null);
                  onResume(target);
                }}
                className="rounded-xl bg-[#FFC107] hover:bg-[#F59E0B] text-[#0D1729] px-4 py-2 text-xs font-extrabold inline-flex items-center gap-1.5"
              >
                <PlayCircle className="h-3.5 w-3.5" />
                Resume in Cart
              </button>
              {onCompleteDirect && (
                <button
                  type="button"
                  onClick={() => {
                    const target = detailOrder;
                    setDetailOrder(null);
                    onCompleteDirect(target);
                  }}
                  className="rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 text-xs font-extrabold inline-flex items-center gap-1.5"
                >
                  <CheckCircle2 className="h-3.5 w-3.5" />
                  Complete Order
                </button>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Confirmation Dialog (No window.confirm!) */}
      {confirmAction && (
        <div className="fixed inset-0 z-[85] flex items-center justify-center bg-slate-950/75 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white border border-slate-200 shadow-2xl overflow-hidden">
            <div
              className={`px-5 py-4 flex items-center gap-2.5 text-white ${
                confirmAction.type === 'single_cancel' ? 'bg-amber-600' : 'bg-red-600'
              }`}
            >
              <AlertTriangle className="h-5 w-5 shrink-0" />
              <h4 className="font-display text-base font-extrabold">
                {confirmAction.type === 'single_cancel'
                  ? `Cancel Held Draft #${confirmAction.order.orderNumber}`
                  : confirmAction.type === 'single'
                  ? `Delete Held Order #${confirmAction.order.orderNumber}`
                  : confirmAction.type === 'selected'
                  ? `Delete ${confirmAction.orders.length} Selected Held Orders`
                  : `Clear All Held Orders (${confirmAction.orders.length})`}
              </h4>
            </div>
            <div className="p-5 space-y-3 text-sm text-slate-700">
              <p className="font-bold text-[#0D1729]">
                {confirmAction.type === 'single_cancel'
                  ? 'Cancel this held draft and move it to Cancelled Orders?'
                  : confirmAction.type === 'single'
                  ? 'Are you sure you want to delete this held order?'
                  : confirmAction.type === 'selected'
                  ? `Are you sure you want to permanently delete ${confirmAction.orders.length} selected held order draft(s)?`
                  : `Are you sure you want to permanently delete all ${confirmAction.orders.length} eligible unpaid, unsubmitted held order drafts?`}
              </p>
              <p className="text-xs text-slate-500">
                {confirmAction.type === 'single_cancel'
                  ? 'This keeps the cancelled order record in the audit trail (excluded from revenue and kitchen display) and releases any draft-only table reservation.'
                  : 'This permanently removes the unsubmitted draft(s) from Firestore and records the deletion in the audit trail. Confirmed orders, kitchen tickets, and paid transactions will never be deleted.'}
              </p>
              <div className="flex justify-end gap-2 pt-3 border-t border-slate-200">
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => setConfirmAction(null)}
                  className="rounded-xl border border-slate-300 bg-white px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
                >
                  Back
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={runConfirmDelete}
                  className={`rounded-xl text-white px-4 py-2 text-xs font-extrabold disabled:opacity-50 ${
                    confirmAction.type === 'single_cancel'
                      ? 'bg-amber-600 hover:bg-amber-700'
                      : 'bg-red-600 hover:bg-red-700'
                  }`}
                >
                  {busy
                    ? 'Processing...'
                    : confirmAction.type === 'single_cancel'
                    ? 'Confirm Cancel Draft'
                    : 'Confirm Permanent Delete'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );

  if (variant === 'modal') {
    return (
      <div className="fixed inset-0 z-[65] flex items-center justify-center bg-slate-950/70 backdrop-blur-xs p-3 sm:p-4">
        {content}
      </div>
    );
  }

  return content;
};
