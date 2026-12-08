import React, { useMemo } from 'react';
import {
  CheckCircle2,
  Clock,
  CreditCard,
  FileDown,
  Layers,
  Lock,
  Printer,
  Receipt,
  Users,
  Utensils,
  X,
} from 'lucide-react';
import { formatAUD, formatBrisbaneDateTime, roundMoney } from '../lib/calculations';
import {
  formatOccupancyDuration,
  formatSourceLabel,
  getOrderOutstanding,
  TABLE_STATUS_META,
  TableLiveSummary,
} from '../lib/tableSessionHelpers';
import { MenuProduct, OrderItem, PaymentRecord } from '../types';

export function getKitchenStatusBadge(status: string): {
  label: string;
  badgeClass: string;
} {
  if (['cancelled', 'rejected', 'refunded'].includes(status)) {
    return {
      label: 'Cancelled',
      badgeClass: 'bg-red-100 text-red-800 border-red-200',
    };
  }
  if (['collected', 'served', 'completed'].includes(status)) {
    return {
      label: 'Served',
      badgeClass: 'bg-blue-100 text-blue-800 border-blue-200',
    };
  }
  if (status === 'ready') {
    return {
      label: 'Ready',
      badgeClass: 'bg-emerald-100 text-emerald-800 border-emerald-200',
    };
  }
  return {
    label: 'Preparing',
    badgeClass: 'bg-amber-100 text-amber-900 border-amber-300',
  };
}

interface ExpandedTableOrderModalProps {
  summary: TableLiveSummary;
  products: MenuProduct[];
  payments: PaymentRecord[];
  draftNewItems: OrderItem[];
  draftNewTotal: number;
  gstRegistered: boolean;
  onClose: () => void;
  onPrintBill: () => void;
  onDownloadPdf: () => void;
  onProceedPayment: () => void;
  onReleaseTable: () => void;
}

export const ExpandedTableOrderModal: React.FC<ExpandedTableOrderModalProps> = ({
  summary,
  products,
  payments,
  draftNewItems,
  draftNewTotal,
  gstRegistered,
  onClose,
  onPrintBill,
  onDownloadPdf,
  onProceedPayment,
  onReleaseTable,
}) => {
  const productImageMap = useMemo(() => {
    const map = new Map<string, string>();
    for (const p of products) {
      if (p.imageUrl) map.set(p.id, p.imageUrl);
    }
    return map;
  }, [products]);

  const sessionPayments = useMemo(() => {
    const orderIds = new Set(summary.activeOrders.map((o) => o.id));
    return payments.filter((p) => orderIds.has(p.orderId));
  }, [payments, summary.activeOrders]);

  const combinedTotal = roundMoney(summary.totalBill + draftNewTotal);
  const combinedOutstanding = roundMoney(summary.outstandingBalance + draftNewTotal);
  const isFullyPaid = combinedOutstanding <= 0.01 && summary.totalBill > 0;
  const statusMeta = TABLE_STATUS_META[summary.effectiveStatus];

  return (
    <div className="fixed inset-0 z-[75] flex items-center justify-center bg-slate-950/75 backdrop-blur-xs p-0 sm:p-4">
      <div className="w-full h-[100dvh] sm:h-auto sm:max-h-[92dvh] sm:max-w-5xl sm:rounded-2xl bg-white border border-slate-200 shadow-2xl flex flex-col overflow-hidden pt-safe pb-safe">
        {/* Header */}
        <div className="shrink-0 bg-[#0D1729] text-white px-5 py-4 flex items-start justify-between gap-3">
          <div className="space-y-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1.5 font-display text-lg sm:text-xl font-black text-white">
                <Utensils className="h-5 w-5 text-[#FFC107]" />
                Table {summary.table.tableNumber} — Complete Order View
              </span>
              <span
                className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-extrabold uppercase ${statusMeta.badgeClass}`}
              >
                <span className={`h-2 w-2 rounded-full ${statusMeta.dotClass}`} />
                {statusMeta.label}
              </span>
              {isFullyPaid && (
                <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500 px-2.5 py-0.5 text-[11px] font-extrabold text-white">
                  <CheckCircle2 className="h-3.5 w-3.5" /> Fully Paid
                </span>
              )}
            </div>
            <p className="text-xs text-slate-300 flex flex-wrap items-center gap-x-3 gap-y-1">
              <span className="inline-flex items-center gap-1">
                <Users className="h-3.5 w-3.5 text-[#FFC107]" /> {summary.table.capacity} seats
              </span>
              {summary.openedAtMs && (
                <span className="inline-flex items-center gap-1">
                  <Clock className="h-3.5 w-3.5 text-[#FFC107]" /> Seated{' '}
                  {formatOccupancyDuration(summary.occupancyMinutes)}
                </span>
              )}
              <span>
                Orders: {summary.activeOrders.map((o) => `#${o.orderNumber}`).join(', ')}
              </span>
              {summary.customerNames.length > 0 && (
                <span>Guest(s): {summary.customerNames.join(', ')}</span>
              )}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="h-10 w-10 rounded-xl bg-white/10 hover:bg-white/20 flex items-center justify-center text-white shrink-0"
            aria-label="Close expanded order view"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Body */}
        <div className="flex-1 min-h-0 overflow-y-auto ios-scroll p-4 sm:p-6 grid lg:grid-cols-12 gap-5 bg-[#FFF8ED]/40">
          {/* Left 7 cols: Full Itemized Orders */}
          <div className="lg:col-span-7 space-y-4">
            <h3 className="text-xs font-black uppercase tracking-wider text-[#0D1729] flex items-center gap-1.5">
              <Layers className="h-4 w-4 text-amber-600" />
              All Existing Ordered Items ({summary.activeOrders.length} Order
              {summary.activeOrders.length === 1 ? '' : 's'})
            </h3>

            {summary.activeOrders.map((order) => {
              const kBadge = getKitchenStatusBadge(order.status);
              const due = getOrderOutstanding(order);
              return (
                <div
                  key={order.id}
                  className="rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-xs"
                >
                  <div className="bg-slate-50 border-b border-slate-200 px-4 py-2.5 flex flex-wrap items-center justify-between gap-2 text-xs">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-mono font-black text-[#0D1729]">
                        #{order.orderNumber}
                      </span>
                      <span className="rounded bg-white border border-slate-200 px-2 py-0.5 text-[11px] font-bold text-slate-700">
                        {formatSourceLabel(order.source)}
                      </span>
                      <span
                        className={`rounded-full border px-2 py-0.5 text-[10px] font-extrabold uppercase ${kBadge.badgeClass}`}
                      >
                        {kBadge.label}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <span className="text-[11px] text-slate-500">
                        {order.createdAt?.toDate
                          ? formatBrisbaneDateTime(order.createdAt.toDate())
                          : ''}
                      </span>
                      <span
                        className={`rounded px-2 py-0.5 text-[10px] font-extrabold uppercase ${
                          due <= 0.01
                            ? 'bg-emerald-100 text-emerald-800'
                            : 'bg-amber-100 text-amber-900'
                        }`}
                      >
                        {due <= 0.01 ? 'Paid' : `Due ${formatAUD(due)}`}
                      </span>
                    </div>
                  </div>

                  <div className="divide-y divide-slate-100">
                    {order.items.map((item) => {
                      const img = productImageMap.get(item.productId);
                      const itemKitchenBadge = item.completed
                        ? getKitchenStatusBadge('ready')
                        : kBadge;
                      return (
                        <div
                          key={item.lineId}
                          className="p-3.5 min-h-[76px] flex items-center gap-3"
                        >
                          {img ? (
                            <img
                              src={img}
                              alt={item.productName}
                              className="h-14 w-14 rounded-xl object-cover border border-slate-200 shrink-0"
                            />
                          ) : (
                            <div className="h-14 w-14 rounded-xl bg-[#FFF8ED] border border-amber-200 flex items-center justify-center text-[#0D1729] font-mono font-black text-sm shrink-0">
                              {item.quantity}×
                            </div>
                          )}
                          <div className="flex-1 min-w-0">
                            <div className="flex items-start justify-between gap-2">
                              <p className="font-display text-sm font-extrabold text-[#0D1729] leading-snug">
                                <span className="font-mono text-amber-700 mr-1">
                                  {item.quantity}×
                                </span>
                                {item.productName}
                              </p>
                              <span className="font-mono text-sm font-black text-[#0D1729] shrink-0 tabular-nums">
                                {formatAUD(item.lineTotal)}
                              </span>
                            </div>
                            <div className="mt-1 flex flex-wrap items-center gap-2 text-xs text-slate-600">
                              <span className="font-mono">{formatAUD(item.unitPrice)} each</span>
                              {item.spiceLevel && item.spiceLevel !== 'none' && (
                                <span className="rounded bg-amber-50 border border-amber-200 px-1.5 py-0.5 text-[10px] font-bold uppercase text-amber-900">
                                  {item.spiceLevel} spice
                                </span>
                              )}
                              <span
                                className={`rounded-full border px-2 py-0.5 text-[10px] font-bold ${itemKitchenBadge.badgeClass}`}
                              >
                                {itemKitchenBadge.label}
                              </span>
                            </div>
                            {item.addons?.length > 0 && (
                              <p className="text-xs text-slate-600 mt-0.5">
                                + {item.addons.map((a) => a.name).join(', ')}
                              </p>
                            )}
                            {item.instructions && (
                              <p className="text-xs italic text-amber-800 mt-0.5">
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

            {draftNewItems.length > 0 && (
              <div className="rounded-2xl border-2 border-[#FFC107] bg-amber-50/40 overflow-hidden">
                <div className="bg-[#FFC107]/25 px-4 py-2 text-xs font-extrabold text-[#0D1729]">
                  Unsent New Items in Cart ({draftNewItems.length})
                </div>
                <div className="divide-y divide-amber-200/60 px-4">
                  {draftNewItems.map((item) => (
                    <div
                      key={item.lineId}
                      className="py-2.5 flex items-center justify-between text-xs"
                    >
                      <span className="font-bold text-[#0D1729]">
                        {item.quantity}× {item.productName}
                      </span>
                      <span className="font-mono font-extrabold text-[#0D1729]">
                        {formatAUD(item.lineTotal)}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Right 5 cols: Complete Table Bill & Payment Records */}
          <div className="lg:col-span-5 space-y-4">
            <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-2.5 shadow-xs">
              <h4 className="text-xs font-black uppercase tracking-wider text-[#0D1729]">
                Complete Table Bill
              </h4>
              <div className="space-y-1.5 text-xs">
                <div className="flex justify-between text-slate-600">
                  <span>Existing Orders Subtotal</span>
                  <span className="font-mono font-bold text-slate-900">
                    {formatAUD(summary.existingSubtotal)}
                  </span>
                </div>
                {draftNewTotal > 0 && (
                  <div className="flex justify-between text-amber-900 font-semibold">
                    <span>Unsent New Items</span>
                    <span className="font-mono">+{formatAUD(draftNewTotal)}</span>
                  </div>
                )}
                {summary.discountsTotal > 0 && (
                  <div className="flex justify-between text-emerald-700 font-semibold">
                    <span>Discounts &amp; Coupons</span>
                    <span className="font-mono">-{formatAUD(summary.discountsTotal)}</span>
                  </div>
                )}
                {gstRegistered && (
                  <div className="flex justify-between text-slate-500">
                    <span>Applicable GST (10% incl.)</span>
                    <span className="font-mono">{formatAUD(summary.gstTotal)}</span>
                  </div>
                )}
                <div className="flex justify-between text-sm font-extrabold text-[#0D1729] pt-2 border-t border-slate-200">
                  <span>Total Table Bill</span>
                  <span className="font-mono">{formatAUD(combinedTotal)}</span>
                </div>
                {summary.paidAmount > 0 && (
                  <div className="flex justify-between text-emerald-700 font-bold">
                    <span>Amount Already Paid</span>
                    <span className="font-mono">-{formatAUD(summary.paidAmount)}</span>
                  </div>
                )}
                {summary.refundedAmount > 0 && (
                  <div className="flex justify-between text-red-600 font-semibold">
                    <span>Approved Refunds</span>
                    <span className="font-mono">{formatAUD(summary.refundedAmount)}</span>
                  </div>
                )}
                <div className="flex justify-between items-center pt-2 border-t border-slate-200">
                  <span className="text-sm font-black text-[#0D1729]">Outstanding Balance</span>
                  {isFullyPaid ? (
                    <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 border border-emerald-300 px-3 py-1 text-xs font-extrabold text-emerald-800">
                      <CheckCircle2 className="h-3.5 w-3.5" /> Fully Paid ($0.00)
                    </span>
                  ) : (
                    <span className="font-mono text-xl font-black text-red-700 tabular-nums">
                      {formatAUD(combinedOutstanding)}
                    </span>
                  )}
                </div>
              </div>
            </div>

            {/* Payment Records */}
            <div className="rounded-2xl border border-slate-200 bg-white p-4 space-y-2.5 shadow-xs">
              <h4 className="text-xs font-black uppercase tracking-wider text-[#0D1729] flex items-center gap-1.5">
                <CreditCard className="h-4 w-4 text-emerald-600" />
                Payment Records ({sessionPayments.length})
              </h4>
              {sessionPayments.length === 0 ? (
                <p className="text-xs text-slate-500 py-3 text-center">
                  No payments recorded on this table session yet.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 text-xs">
                  {sessionPayments.map((pay) => (
                    <div key={pay.id} className="py-2 flex items-center justify-between gap-2">
                      <div>
                        <p className="font-bold text-slate-800 uppercase">
                          {pay.method.replace('_', ' ')}
                          {pay.orderNumber ? ` · #${pay.orderNumber}` : ''}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {pay.recordedByName || 'Staff'}
                          {pay.reference ? ` · Ref: ${pay.reference}` : ''}
                          {pay.createdAt?.toDate
                            ? ` · ${formatBrisbaneDateTime(pay.createdAt.toDate())}`
                            : ''}
                        </p>
                      </div>
                      <span className="font-mono font-extrabold text-emerald-700">
                        {formatAUD(pay.amount)}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </div>

        {/* Sticky Footer */}
        <div className="shrink-0 bg-white border-t border-slate-200 px-5 py-3.5 flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={onPrintBill}
              className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-3.5 py-2 text-xs font-bold text-[#0D1729]"
            >
              <Printer className="h-4 w-4" /> Print Bill
            </button>
            <button
              type="button"
              onClick={onDownloadPdf}
              className="min-h-[42px] inline-flex items-center gap-1.5 rounded-xl border border-slate-300 bg-white hover:bg-slate-50 px-3.5 py-2 text-xs font-bold text-[#0D1729]"
            >
              <FileDown className="h-4 w-4" /> Download PDF
            </button>
          </div>
          <div className="flex items-center gap-2">
            {combinedOutstanding > 0.01 ? (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onProceedPayment();
                }}
                className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl bg-[#FFC107] hover:bg-[#F59E0B] text-[#0D1729] px-5 py-2 text-xs sm:text-sm font-extrabold shadow-xs"
              >
                <Receipt className="h-4 w-4" />
                Proceed to Payment ({formatAUD(combinedOutstanding)})
              </button>
            ) : (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onReleaseTable();
                }}
                className="min-h-[44px] inline-flex items-center gap-1.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white px-4 py-2 text-xs sm:text-sm font-extrabold shadow-xs"
              >
                <CheckCircle2 className="h-4 w-4" />
                Release Table to Available
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
