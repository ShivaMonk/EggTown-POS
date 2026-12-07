import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Clock,
  Layers,
  Users,
  X,
} from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import { BOOTSTRAPPED_OWNER_EMAIL } from '../data/menuSeed';
import { formatAUD } from '../lib/calculations';
import { auth, formatUserFriendlyError } from '../lib/firebase';
import { allocateTableToOrderAtomic } from '../lib/firestoreOps';
import {
  computeTableLiveSummary,
  formatOccupancyDuration,
  formatSourceLabel,
  TABLE_STATUS_META,
  TableLiveSummary,
} from '../lib/tableSessionHelpers';
import { Order } from '../types';

interface AssignTableModalProps {
  order: Order;
  onClose: () => void;
  onAssigned?: (tableId: string, tableNumber: string, tableSessionId: string) => void;
}

export const AssignTableModal: React.FC<AssignTableModalProps> = ({
  order,
  onClose,
  onAssigned,
}) => {
  const { tables, orders, tableSessions, payments, userAccount, addToast } = useApp();
  const [confirmOccupiedSummary, setConfirmOccupiedSummary] = useState<TableLiveSummary | null>(null);
  const [submittingTableId, setSubmittingTableId] = useState<string | null>(null);
  const [errorMsg, setErrorMsg] = useState('');

  const tableSummaries = useMemo(() => {
    const sorted = [...tables].sort((a, b) =>
      a.tableNumber.localeCompare(b.tableNumber, undefined, { numeric: true })
    );
    return sorted.map((t) =>
      computeTableLiveSummary({
        table: t,
        allTables: tables,
        orders,
        tableSessions,
        payments,
      })
    );
  }, [tables, orders, tableSessions, payments]);

  const executeAssign = async (summary: TableLiveSummary, confirmedOccupied: boolean) => {
    const fbUser = auth.currentUser;
    const effectiveActor =
      userAccount ||
      (fbUser &&
      fbUser.emailVerified &&
      fbUser.email?.toLowerCase() === BOOTSTRAPPED_OWNER_EMAIL.toLowerCase()
        ? {
            id: fbUser.uid,
            uid: fbUser.uid,
            email: fbUser.email || BOOTSTRAPPED_OWNER_EMAIL,
            displayName: fbUser.displayName || 'Owner',
            role: 'owner' as const,
            status: 'active' as const,
          }
        : null);

    if (!effectiveActor) {
      setErrorMsg('Sign in as authorised staff to allocate tables.');
      return;
    }
    setSubmittingTableId(summary.table.id);
    setErrorMsg('');
    try {
      const result = await allocateTableToOrderAtomic({
        order,
        targetTable: summary.table,
        actor: effectiveActor,
        existingActiveOrderIds: summary.activeOrders.map((o) => o.id),
        mergeIntoOccupiedConfirmed: confirmedOccupied,
      });
      addToast(
        'success',
        `Order successfully assigned to Table ${summary.table.tableNumber}.`
      );
      onAssigned?.(summary.table.id, summary.table.tableNumber, result.tableSessionId);
      onClose();
    } catch (err) {
      console.error('[AssignTableModal] Table allocation failed:', err);
      const msg = formatUserFriendlyError(
        err,
        'Unable to assign table. Please check your permissions or contact the administrator.'
      );
      setErrorMsg(msg);
      addToast('error', msg);
    } finally {
      setSubmittingTableId(null);
    }
  };

  const handleSelectTable = (summary: TableLiveSummary) => {
    setErrorMsg('');
    if (summary.effectiveStatus === 'disabled') {
      setErrorMsg(`Table ${summary.table.tableNumber} is disabled.`);
      return;
    }
    if (summary.effectiveStatus === 'requires_cleaning') {
      setErrorMsg(`Table ${summary.table.tableNumber} requires cleaning before seating guests.`);
      return;
    }
    if (
      (summary.effectiveStatus === 'occupied' ||
        summary.effectiveStatus === 'awaiting_payment' ||
        summary.activeOrders.length > 0) &&
      order.tableId !== summary.table.id
    ) {
      setConfirmOccupiedSummary(summary);
      return;
    }
    executeAssign(summary, false);
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 backdrop-blur-sm p-4">
      <div className="w-full max-w-4xl max-h-[90vh] flex flex-col rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden">
        {/* Header */}
        <div className="flex items-start justify-between gap-3 bg-slate-900 text-white px-5 py-4 border-b border-amber-400/30">
          <div>
            <div className="flex items-center gap-2 flex-wrap">
              <span className="inline-flex items-center gap-1 rounded-md bg-amber-400 px-2 py-0.5 text-xs font-extrabold text-slate-950">
                #{order.orderNumber}
              </span>
              <span className="rounded-md bg-white/15 px-2 py-0.5 text-xs font-semibold">
                {formatSourceLabel(order.source)}
              </span>
              <span className="rounded-md bg-white/15 px-2 py-0.5 text-xs font-semibold">
                {formatAUD(order.total)} · {order.paymentStatus.replace('_', ' ').toUpperCase()}
              </span>
            </div>
            <h3 className="mt-1.5 text-lg font-extrabold tracking-tight">
              {order.tableNumber
                ? `Reassign Table (Currently Table ${order.tableNumber})`
                : 'Assign Table to Dine-In Order'}
            </h3>
            <p className="text-xs text-slate-300 mt-0.5">
              {order.customerName ? `Guest: ${order.customerName} · ` : ''}
              {order.items.length} item(s). Updates the original order and KDS ticket atomically without creating duplicates.
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-xl p-2 text-slate-300 hover:bg-white/10 hover:text-white transition"
            aria-label="Close Assign Table modal"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        {/* Status Legend */}
        <div className="flex flex-wrap items-center gap-3 px-5 py-2.5 bg-slate-50 border-b border-slate-200 text-xs font-semibold text-slate-700">
          {(['available', 'occupied', 'reserved', 'awaiting_payment', 'requires_cleaning', 'disabled'] as const).map(
            (st) => (
              <span key={st} className="inline-flex items-center gap-1.5">
                <span className={`h-2.5 w-2.5 rounded-full ${TABLE_STATUS_META[st].dotClass}`} />
                {TABLE_STATUS_META[st].label}
              </span>
            )
          )}
        </div>

        {/* Error banner */}
        {errorMsg && (
          <div className="mx-5 mt-3 rounded-xl bg-red-50 border border-red-200 px-4 py-2.5 text-xs font-semibold text-red-700 flex items-center gap-2">
            <AlertTriangle className="h-4 w-4 shrink-0" />
            <span>{errorMsg}</span>
          </div>
        )}

        {/* Occupied Table Explicit Confirmation Prompt */}
        {confirmOccupiedSummary ? (
          <div className="p-6 space-y-4 overflow-y-auto">
            <div className="rounded-2xl border-2 border-amber-300 bg-amber-50 p-5">
              <div className="flex items-start gap-3">
                <AlertTriangle className="h-6 w-6 text-amber-600 shrink-0 mt-0.5" />
                <div className="space-y-1.5">
                  <h4 className="text-base font-extrabold text-slate-900">
                    Add Order #{order.orderNumber} to Occupied Table {confirmOccupiedSummary.table.tableNumber}?
                  </h4>
                  <p className="text-sm text-slate-700">
                    Table {confirmOccupiedSummary.table.tableNumber} currently has{' '}
                    <strong>{confirmOccupiedSummary.activeOrders.length} active order(s)</strong>{' '}
                    with a table bill of <strong>{formatAUD(confirmOccupiedSummary.totalBill)}</strong>{' '}
                    (Outstanding: <strong>{formatAUD(confirmOccupiedSummary.outstandingBalance)}</strong>).
                  </p>
                  <p className="text-xs text-slate-600">
                    Confirming will link Order #{order.orderNumber} into Table {confirmOccupiedSummary.table.tableNumber}&apos;s active session without duplicating any order or kitchen ticket.
                  </p>
                </div>
              </div>

              {confirmOccupiedSummary.activeOrders.length > 0 && (
                <div className="mt-4 rounded-xl bg-white border border-amber-200 p-3 space-y-1.5">
                  <p className="text-xs font-bold uppercase tracking-wider text-slate-500">
                    Existing Active Orders on Table {confirmOccupiedSummary.table.tableNumber}
                  </p>
                  {confirmOccupiedSummary.activeOrders.map((o) => (
                    <div key={o.id} className="flex items-center justify-between text-xs text-slate-800">
                      <span className="font-semibold">
                        #{o.orderNumber} · {formatSourceLabel(o.source)} ({o.items.length} items)
                      </span>
                      <span className="font-bold">
                        {formatAUD(o.total)} · {o.paymentStatus.replace('_', ' ')}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              <div className="mt-5 flex flex-wrap items-center justify-end gap-3">
                <button
                  type="button"
                  onClick={() => setConfirmOccupiedSummary(null)}
                  className="rounded-xl border border-slate-300 bg-white px-4 py-2.5 text-sm font-bold text-slate-700 hover:bg-slate-50"
                >
                  Choose Another Table
                </button>
                <button
                  type="button"
                  disabled={Boolean(submittingTableId)}
                  onClick={() => executeAssign(confirmOccupiedSummary, true)}
                  className="inline-flex items-center gap-2 rounded-xl bg-amber-500 hover:bg-amber-600 text-slate-950 px-5 py-2.5 text-sm font-extrabold shadow-sm disabled:opacity-50"
                >
                  <CheckCircle2 className="h-4 w-4" />
                  {submittingTableId ? 'Allocating...' : `Confirm Add to Table ${confirmOccupiedSummary.table.tableNumber}`}
                </button>
              </div>
            </div>
          </div>
        ) : (
          /* Visual Table Grid */
          <div className="p-5 overflow-y-auto flex-1">
            {tableSummaries.length === 0 ? (
              <div className="rounded-2xl border border-dashed border-slate-300 p-10 text-center text-sm text-slate-500">
                No tables configured yet. Create tables in the <strong>Tables &amp; QR</strong> module first.
              </div>
            ) : (
              <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-3.5">
                {tableSummaries.map((summary) => {
                  const style = TABLE_STATUS_META[summary.effectiveStatus];
                  const isDisabled =
                    summary.effectiveStatus === 'disabled' ||
                    summary.effectiveStatus === 'requires_cleaning';
                  const isCurrent = order.tableId === summary.table.id;
                  const isBusy = submittingTableId === summary.table.id;

                  return (
                    <button
                      key={summary.table.id}
                      type="button"
                      disabled={isDisabled || Boolean(submittingTableId)}
                      onClick={() => handleSelectTable(summary)}
                      className={`text-left rounded-2xl border-2 p-3.5 transition-all flex flex-col justify-between min-h-[148px] ${
                        style.cardBorderClass
                      } ${style.cardBgClass} ${
                        isCurrent ? 'ring-2 ring-slate-900 ring-offset-1' : ''
                      } ${
                        isDisabled
                          ? 'cursor-not-allowed opacity-60'
                          : 'hover:shadow-md active:scale-[0.98] cursor-pointer'
                      }`}
                    >
                      <div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-lg font-black text-slate-900">
                            Table {summary.table.tableNumber}
                          </span>
                          <span
                            className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-extrabold uppercase ${style.badgeClass}`}
                          >
                            <span className={`h-1.5 w-1.5 rounded-full ${style.dotClass}`} />
                            {style.label}
                          </span>
                        </div>

                        <div className="mt-1.5 flex items-center gap-3 text-xs text-slate-600 font-medium">
                          <span className="inline-flex items-center gap-1">
                            <Users className="h-3.5 w-3.5" />
                            {summary.table.capacity} seats
                          </span>
                          {summary.table.zone && (
                            <span className="truncate">{summary.table.zone}</span>
                          )}
                        </div>
                      </div>

                      <div className="mt-3 pt-2.5 border-t border-slate-200/80 space-y-1 text-xs">
                        {summary.activeOrders.length > 0 ? (
                          <>
                            <div className="flex items-center justify-between text-slate-700 font-semibold">
                              <span className="inline-flex items-center gap-1">
                                <Layers className="h-3.5 w-3.5 text-slate-500" />
                                {summary.activeOrders.length} active order(s)
                              </span>
                              <span className="inline-flex items-center gap-1 text-slate-500">
                                <Clock className="h-3 w-3" />
                                {formatOccupancyDuration(summary.occupancyMinutes)}
                              </span>
                            </div>
                            <div className="flex items-center justify-between">
                              <span className="text-slate-600">Table Balance</span>
                              <span className="font-extrabold text-slate-900">
                                {formatAUD(summary.outstandingBalance)}
                                <span className="text-[10px] font-medium text-slate-500">
                                  {' '}/ {formatAUD(summary.totalBill)}
                                </span>
                              </span>
                            </div>
                          </>
                        ) : summary.effectiveStatus === 'reserved' && summary.table.reservationName ? (
                          <p className="text-amber-800 font-semibold truncate">
                            Reserved: {summary.table.reservationName} {summary.table.reservationTime || ''}
                          </p>
                        ) : (
                          <p className="text-slate-500 font-medium">
                            {isBusy
                              ? 'Allocating table...'
                              : isCurrent
                              ? 'Currently assigned'
                              : isDisabled
                              ? summary.effectiveStatus === 'requires_cleaning'
                                ? 'Needs cleaning first'
                                : 'Table disabled'
                              : 'Tap to allocate table'}
                          </p>
                        )}
                      </div>
                    </button>
                  );
                })}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
};
