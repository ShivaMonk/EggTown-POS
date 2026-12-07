import React from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  CheckCircle2,
  Clock,
  CreditCard,
  Layers,
  PlayCircle,
  Plus,
  Receipt,
  Sparkles,
  Users,
  Utensils,
} from 'lucide-react';
import { formatAUD, formatBrisbaneDateTime } from '../lib/calculations';
import {
  formatKitchenStatusLabel,
  formatOccupancyDuration,
  formatSourceLabel,
  getOrderOutstanding,
  isOrderCancelledOrVoid,
  TABLE_STATUS_META,
  TableLiveSummary,
} from '../lib/tableSessionHelpers';
import { DiningTable, Order } from '../types';

export type PosWorkspaceTab =
  | 'new_order'
  | 'live_orders'
  | 'unassigned_dine_in'
  | 'active_tables'
  | 'held_orders';

interface POSLiveOrdersTabProps {
  orders: Order[];
  tables: DiningTable[];
  onAssignTable: (order: Order) => void;
  onOpenTableInPos: (tableId: string) => void;
  onPrintReceipt: (order: Order) => void;
}

export const POSLiveOrdersTab: React.FC<POSLiveOrdersTabProps> = ({
  orders,
  tables,
  onAssignTable,
  onOpenTableInPos,
  onPrintReceipt,
}) => {
  const activeOrders = orders.filter(
    (o) =>
      !o.held &&
      !isOrderCancelledOrVoid(o) &&
      (o.status !== 'completed' || getOrderOutstanding(o) > 0)
  );

  return (
    <div className="flex-1 min-h-0 overflow-y-auto ios-scroll p-4 bg-[#FFF8ED]/55 rounded-2xl border border-slate-200">
      <div className="flex items-center justify-between mb-3">
        <div>
          <h3 className="font-display text-base font-extrabold text-[#0D1729]">
            Live Active Orders ({activeOrders.length})
          </h3>
          <p className="text-xs text-slate-600">
            Open any website, QR, or POS order to allocate tables, add items, or collect payment without re-entering.
          </p>
        </div>
      </div>

      {activeOrders.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center text-sm text-slate-500">
          No live active orders in this environment right now.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {activeOrders.map((order) => {
            const isUnassigned = order.orderType === 'dine_in' && !order.tableId;
            const due = getOrderOutstanding(order);
            const matchedTable = order.tableId ? tables.find((t) => t.id === order.tableId) : null;

            return (
              <div
                key={order.id}
                className={`rounded-2xl border bg-white p-4 shadow-xs flex flex-col justify-between gap-3 ${
                  isUnassigned ? 'border-amber-400 ring-2 ring-amber-200' : 'border-slate-200'
                }`}
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <div className="flex items-center gap-1.5 flex-wrap">
                        <span className="font-mono text-sm font-black text-[#0D1729]">
                          #{order.orderNumber}
                        </span>
                        <span className="rounded-md bg-slate-100 px-2 py-0.5 text-[10px] font-bold text-slate-700">
                          {formatSourceLabel(order.source)}
                        </span>
                        <span className="rounded-md bg-blue-50 px-2 py-0.5 text-[10px] font-bold text-blue-700 uppercase">
                          {order.orderType.replace('_', ' ')}
                        </span>
                      </div>
                      <p className="text-xs text-slate-500 mt-0.5">
                        {order.customerName || 'Walk-in Guest'} ·{' '}
                        {order.createdAt?.toDate ? formatBrisbaneDateTime(order.createdAt.toDate()) : 'Just now'}
                      </p>
                    </div>
                    <span className="font-mono text-sm font-extrabold text-[#0D1729]">
                      {formatAUD(order.total)}
                    </span>
                  </div>

                  {/* Table / Kitchen / Payment Badges */}
                  <div className="flex flex-wrap items-center gap-1.5 text-[11px] font-bold">
                    {order.orderType === 'dine_in' && (
                      isUnassigned ? (
                        <span className="inline-flex items-center gap-1 rounded-md bg-red-100 border border-red-200 px-2 py-0.5 text-red-700">
                          <AlertTriangle className="h-3 w-3" /> Unassigned Table
                        </span>
                      ) : (
                        <span className="inline-flex items-center gap-1 rounded-md bg-[#0D1729] px-2 py-0.5 text-[#FFC107]">
                          Table {order.tableNumber}
                        </span>
                      )
                    )}
                    <span className="rounded-md bg-slate-100 px-2 py-0.5 text-slate-700">
                      Kitchen: {formatKitchenStatusLabel(order.status)}
                    </span>
                    <span
                      className={`rounded-md px-2 py-0.5 ${
                        due <= 0.01
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-amber-100 text-amber-900'
                      }`}
                    >
                      {due <= 0.01 ? 'PAID' : `DUE ${formatAUD(due)}`}
                    </span>
                  </div>

                  {/* Items preview */}
                  <div className="rounded-xl bg-slate-50 p-2.5 text-xs space-y-1">
                    {order.items.slice(0, 4).map((item) => (
                      <div key={item.lineId} className="flex justify-between gap-2 text-slate-700">
                        <span className="truncate font-medium">
                          {item.quantity}× {item.productName}
                        </span>
                        <span className="font-mono font-semibold shrink-0">{formatAUD(item.lineTotal)}</span>
                      </div>
                    ))}
                    {order.items.length > 4 && (
                      <p className="text-[11px] text-slate-500">+{order.items.length - 4} more item(s)</p>
                    )}
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
                  {order.orderType === 'dine_in' && (
                    <button
                      type="button"
                      onClick={() => onAssignTable(order)}
                      className={`flex-1 min-h-[40px] rounded-xl px-3 py-1.5 text-xs font-extrabold inline-flex items-center justify-center gap-1.5 ${
                        isUnassigned
                          ? 'bg-[#FFC107] hover:bg-[#F59E0B] text-[#0D1729]'
                          : 'border border-slate-300 bg-white text-slate-700 hover:bg-slate-50'
                      }`}
                    >
                      <Utensils className="h-3.5 w-3.5" />
                      {isUnassigned ? 'Assign Table' : 'Change Table'}
                    </button>
                  )}
                  {matchedTable && (
                    <button
                      type="button"
                      onClick={() => onOpenTableInPos(matchedTable.id)}
                      className="flex-1 min-h-[40px] rounded-xl bg-[#0D1729] hover:bg-[#162544] text-[#FFC107] px-3 py-1.5 text-xs font-extrabold inline-flex items-center justify-center gap-1.5"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      Open Table {matchedTable.tableNumber}
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={() => onPrintReceipt(order)}
                    className="h-10 w-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 flex items-center justify-center text-slate-700"
                    title="View / Print Receipt"
                  >
                    <Receipt className="h-4 w-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

interface POSUnassignedTabProps {
  unassignedOrders: Order[];
  onAssignTable: (order: Order) => void;
  onPrintReceipt: (order: Order) => void;
}

export const POSUnassignedDineInTab: React.FC<POSUnassignedTabProps> = ({
  unassignedOrders,
  onAssignTable,
  onPrintReceipt,
}) => {
  return (
    <div className="flex-1 min-h-0 overflow-y-auto ios-scroll p-4 bg-[#FFF8ED]/55 rounded-2xl border border-slate-200">
      <div className="flex items-center justify-between gap-3 mb-4">
        <div>
          <h3 className="font-display text-base font-extrabold text-[#0D1729] flex items-center gap-2">
            <AlertTriangle className="h-5 w-5 text-red-600" />
            Unassigned Website Dine-In Orders ({unassignedOrders.length})
          </h3>
          <p className="text-xs text-slate-600 mt-0.5">
            These customers ordered dine-in online without scanning a table QR. Kitchen can prepare while you allocate a table.
          </p>
        </div>
      </div>

      {unassignedOrders.length === 0 ? (
        <div className="rounded-2xl border border-emerald-200 bg-emerald-50/70 p-10 text-center space-y-2">
          <CheckCircle2 className="h-10 w-10 text-emerald-600 mx-auto" />
          <p className="font-display text-base font-extrabold text-emerald-900">
            All Dine-In Orders Allocated!
          </p>
          <p className="text-xs text-emerald-700">
            No website dine-in orders are waiting for a table assignment.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3.5">
          {unassignedOrders.map((order) => {
            const due = getOrderOutstanding(order);
            return (
              <div
                key={order.id}
                className="rounded-2xl border-2 border-red-300 bg-white p-4 shadow-sm flex flex-col justify-between gap-3"
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="inline-flex items-center gap-1 rounded-md bg-red-600 text-white px-2 py-0.5 text-[10px] font-extrabold uppercase">
                        <AlertTriangle className="h-3 w-3" /> Table Required
                      </span>
                      <h4 className="mt-1 font-mono text-base font-black text-[#0D1729]">
                        #{order.orderNumber}
                      </h4>
                      <p className="text-xs font-semibold text-slate-700">
                        {order.customerName || 'Website Guest'}
                        {order.customerPhone ? ` · ${order.customerPhone}` : ''}
                      </p>
                    </div>
                    <div className="text-right">
                      <p className="font-mono text-base font-black text-[#0D1729]">{formatAUD(order.total)}</p>
                      <span
                        className={`inline-block mt-0.5 rounded px-1.5 py-0.5 text-[10px] font-extrabold uppercase ${
                          due <= 0.01 ? 'bg-emerald-100 text-emerald-800' : 'bg-amber-100 text-amber-900'
                        }`}
                      >
                        {due <= 0.01 ? 'PREPAID ONLINE' : `UNPAID (${formatAUD(due)})`}
                      </span>
                    </div>
                  </div>

                  <div className="rounded-xl bg-slate-50 border border-slate-200 p-2.5 space-y-1 text-xs">
                    {order.items.map((item) => (
                      <div key={item.lineId} className="flex justify-between gap-2">
                        <span className="font-semibold text-slate-800">
                          {item.quantity}× {item.productName}
                        </span>
                        <span className="font-mono text-slate-600">{formatAUD(item.lineTotal)}</span>
                      </div>
                    ))}
                  </div>

                  <p className="text-[11px] text-slate-500">
                    Kitchen: <strong>{formatKitchenStatusLabel(order.status)}</strong> · Ordered{' '}
                    {order.createdAt?.toDate ? formatBrisbaneDateTime(order.createdAt.toDate()) : 'Just now'}
                  </p>
                </div>

                <div className="flex items-center gap-2 pt-2 border-t border-slate-100">
                  <button
                    type="button"
                    onClick={() => onAssignTable(order)}
                    className="flex-1 min-h-[44px] rounded-xl bg-[#FFC107] hover:bg-[#F59E0B] text-[#0D1729] font-extrabold text-xs inline-flex items-center justify-center gap-1.5 shadow-xs"
                  >
                    <Utensils className="h-4 w-4" />
                    Assign Table Now
                  </button>
                  <button
                    type="button"
                    onClick={() => onPrintReceipt(order)}
                    className="h-11 w-11 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 flex items-center justify-center text-slate-700"
                    title="Receipt"
                  >
                    <Receipt className="h-4 w-4" />
                  </button>
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

interface POSActiveTablesTabProps {
  summaries: TableLiveSummary[];
  onOpenTableInPos: (tableId: string) => void;
  onCollectPayment: (summary: TableLiveSummary) => void;
  onTransferTable: (summary: TableLiveSummary) => void;
  onCloseTable: (summary: TableLiveSummary) => void;
  onMarkCleaned: (table: DiningTable) => void;
}

export const POSActiveTablesTab: React.FC<POSActiveTablesTabProps> = ({
  summaries,
  onOpenTableInPos,
  onCollectPayment,
  onTransferTable,
  onCloseTable,
  onMarkCleaned,
}) => {
  return (
    <div className="flex-1 min-h-0 overflow-y-auto ios-scroll p-4 bg-[#FFF8ED]/55 rounded-2xl border border-slate-200 space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-display text-base font-extrabold text-[#0D1729]">
            Live Restaurant Tables ({summaries.length})
          </h3>
          <p className="text-xs text-slate-600">
            Select any occupied table to automatically load its existing orders, add food, or settle the bill.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2.5 text-[11px] font-bold text-slate-700">
          {(['available', 'occupied', 'reserved', 'awaiting_payment', 'requires_cleaning', 'disabled'] as const).map(
            (st) => (
              <span key={st} className="inline-flex items-center gap-1">
                <span className={`h-2.5 w-2.5 rounded-full ${TABLE_STATUS_META[st].dotClass}`} />
                {TABLE_STATUS_META[st].label}
              </span>
            )
          )}
        </div>
      </div>

      {summaries.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center text-sm text-slate-500">
          No tables configured yet. Add tables in Tables &amp; QR.
        </div>
      ) : (
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-3.5">
          {summaries.map((s) => {
            const st = TABLE_STATUS_META[s.effectiveStatus];
            const isOccupied = s.activeOrders.length > 0 || Boolean(s.activeSession);
            return (
              <div
                key={s.table.id}
                className={`rounded-2xl border-2 p-4 flex flex-col justify-between gap-3 bg-white ${st.cardBorderClass}`}
              >
                <div className="space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <h4 className="font-display text-lg font-black text-[#0D1729]">
                        Table {s.table.tableNumber}
                      </h4>
                      <p className="text-xs text-slate-500 flex items-center gap-2">
                        <span className="inline-flex items-center gap-1">
                          <Users className="h-3.5 w-3.5" /> {s.table.capacity} seats
                        </span>
                        {s.openedAtMs && (
                          <span className="inline-flex items-center gap-1 text-slate-700 font-semibold">
                            <Clock className="h-3 w-3" /> {formatOccupancyDuration(s.occupancyMinutes)}
                          </span>
                        )}
                      </p>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-extrabold uppercase ${st.badgeClass}`}
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${st.dotClass}`} />
                      {st.label}
                    </span>
                  </div>

                  {isOccupied ? (
                    <div className="rounded-xl bg-slate-50 border border-slate-200 p-2.5 space-y-1 text-xs">
                      <div className="flex items-center justify-between">
                        <span className="text-slate-600 inline-flex items-center gap-1">
                          <Layers className="h-3.5 w-3.5" /> {s.activeOrders.length} order(s)
                        </span>
                        <span className="font-mono font-bold text-[#0D1729]">
                          Bill {formatAUD(s.totalBill)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between">
                        <span className="text-slate-500">Paid {formatAUD(s.paidAmount)}</span>
                        <span
                          className={`font-mono font-extrabold ${
                            s.outstandingBalance > 0.01 ? 'text-red-600' : 'text-emerald-700'
                          }`}
                        >
                          Due {formatAUD(s.outstandingBalance)}
                        </span>
                      </div>
                      <p className="text-[11px] text-slate-500 truncate">
                        {s.activeOrders.map((o) => `#${o.orderNumber}`).join(', ')}
                      </p>
                    </div>
                  ) : (
                    <p className="text-xs text-slate-500 py-2">
                      {s.effectiveStatus === 'requires_cleaning'
                        ? 'Table cleared — awaiting cleaning confirmation.'
                        : s.effectiveStatus === 'disabled'
                        ? 'Table disabled by administrator.'
                        : 'Ready for new dine-in guests.'}
                    </p>
                  )}
                </div>

                <div className="flex flex-wrap items-center gap-1.5 pt-2 border-t border-slate-100">
                  {s.effectiveStatus === 'requires_cleaning' ? (
                    <button
                      type="button"
                      onClick={() => onMarkCleaned(s.table)}
                      className="w-full min-h-[40px] rounded-xl bg-purple-600 hover:bg-purple-700 text-white text-xs font-extrabold inline-flex items-center justify-center gap-1.5"
                    >
                      <Sparkles className="h-3.5 w-3.5" /> Mark as Cleaned
                    </button>
                  ) : s.effectiveStatus === 'disabled' ? (
                    <span className="text-[11px] text-slate-400 font-semibold w-full text-center py-2">
                      Enable in Tables &amp; QR
                    </span>
                  ) : (
                    <>
                      <button
                        type="button"
                        onClick={() => onOpenTableInPos(s.table.id)}
                        className="flex-1 min-h-[40px] rounded-xl bg-[#0D1729] hover:bg-[#162544] text-[#FFC107] px-3 py-1.5 text-xs font-extrabold inline-flex items-center justify-center gap-1"
                      >
                        <Utensils className="h-3.5 w-3.5" />
                        {isOccupied ? 'Open Table' : 'Start Order'}
                      </button>
                      {isOccupied && s.outstandingBalance > 0.01 && (
                        <button
                          type="button"
                          onClick={() => onCollectPayment(s)}
                          className="h-10 px-2.5 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold inline-flex items-center gap-1"
                          title="Collect Payment"
                        >
                          <CreditCard className="h-3.5 w-3.5" /> Pay
                        </button>
                      )}
                      {isOccupied && (
                        <button
                          type="button"
                          onClick={() => onTransferTable(s)}
                          className="h-10 w-10 rounded-xl border border-slate-200 bg-white hover:bg-slate-50 flex items-center justify-center text-slate-700"
                          title="Transfer Table"
                        >
                          <ArrowRightLeft className="h-4 w-4" />
                        </button>
                      )}
                      {isOccupied && (
                        <button
                          type="button"
                          onClick={() => onCloseTable(s)}
                          className="h-10 px-2.5 rounded-xl border border-purple-300 bg-purple-50 hover:bg-purple-100 text-purple-800 text-xs font-bold"
                          title="Close Table"
                        >
                          Close
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
};

interface POSHeldOrdersTabProps {
  heldOrders: Order[];
  onResume: (order: Order) => void;
}

export const POSHeldOrdersTab: React.FC<POSHeldOrdersTabProps> = ({ heldOrders, onResume }) => {
  return (
    <div className="flex-1 min-h-0 overflow-y-auto ios-scroll p-4 bg-[#FFF8ED]/55 rounded-2xl border border-slate-200">
      <h3 className="font-display text-base font-extrabold text-[#0D1729] mb-3">
        Held Draft Orders ({heldOrders.length})
      </h3>
      {heldOrders.length === 0 ? (
        <div className="rounded-2xl border border-dashed border-slate-300 bg-white p-12 text-center text-sm text-slate-500">
          No held orders right now. Use &quot;Hold Order&quot; in the New Order tab to park an order.
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 xl:grid-cols-3 gap-3">
          {heldOrders.map((ho) => (
            <div key={ho.id} className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs space-y-3">
              <div className="flex items-start justify-between">
                <div>
                  <p className="font-mono text-sm font-black text-[#0D1729]">#{ho.orderNumber}</p>
                  <p className="text-xs text-slate-500">
                    {ho.items.length} items · {ho.orderType.replace('_', ' ')}
                    {ho.tableNumber ? ` (Table ${ho.tableNumber})` : ''}
                  </p>
                  {ho.customerName && <p className="text-xs font-semibold text-slate-700 mt-0.5">{ho.customerName}</p>}
                </div>
                <span className="font-mono text-sm font-extrabold text-[#0D1729]">{formatAUD(ho.total)}</span>
              </div>
              <button
                type="button"
                onClick={() => onResume(ho)}
                className="w-full min-h-[42px] rounded-xl bg-[#FFC107] hover:bg-[#F59E0B] text-[#0D1729] text-xs font-extrabold inline-flex items-center justify-center gap-1.5"
              >
                <PlayCircle className="h-4 w-4" />
                Resume in New Order Cart
              </button>
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
