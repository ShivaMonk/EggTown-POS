import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Banknote,
  CheckCircle2,
  CreditCard,
  GitMerge,
  History,
  Lock,
  ShieldAlert,
  Split,
  Tag,
  Users,
  X,
} from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import { formatAUD, formatBrisbaneDateTime, generateId, roundMoney } from '../lib/calculations';
import { formatUserFriendlyError } from '../lib/firebase';
import {
  closeTableSessionAtomic,
  collectTablePaymentAtomic,
  mergeTablesAtomic,
  transferTableAtomic,
} from '../lib/firestoreOps';
import {
  computeTableLiveSummary,
  formatKitchenStatusLabel,
  formatOccupancyDuration,
  formatSourceLabel,
  getOrderOutstanding,
  TABLE_STATUS_META,
  TableLiveSummary,
} from '../lib/tableSessionHelpers';
import { PaymentMethod } from '../types';

// ============================================================================
// 1. TRANSFER TABLE MODAL
// ============================================================================
export const TransferTableModal: React.FC<{
  sourceSummary: TableLiveSummary;
  onClose: () => void;
  onTransferred?: (newTableId: string) => void;
}> = ({ sourceSummary, onClose, onTransferred }) => {
  const { tables, orders, tableSessions, payments, userAccount, addToast } = useApp();
  const [targetId, setTargetId] = useState('');
  const [reason, setReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const availableTargets = useMemo(() => {
    return [...tables]
      .sort((a, b) => a.tableNumber.localeCompare(b.tableNumber, undefined, { numeric: true }))
      .map((t) =>
        computeTableLiveSummary({ table: t, allTables: tables, orders, tableSessions, payments })
      )
      .filter(
        (s) =>
          s.table.id !== sourceSummary.table.id &&
          (s.effectiveStatus === 'available' || s.effectiveStatus === 'reserved')
      );
  }, [tables, orders, tableSessions, payments, sourceSummary.table.id]);

  const handleConfirm = async () => {
    if (!userAccount || !targetId) return;
    const targetTable = tables.find((t) => t.id === targetId);
    if (!targetTable) return;
    setSubmitting(true);
    try {
      await transferTableAtomic({
        sourceTable: sourceSummary.table,
        targetTable,
        activeSession: sourceSummary.activeSession,
        activeOrders: sourceSummary.activeOrders,
        actor: userAccount,
        reason: reason.trim() || undefined,
        markSourceCleaning: false,
      });
      addToast(
        'success',
        `Transferred Table ${sourceSummary.table.tableNumber} -> Table ${targetTable.tableNumber}. Table ${sourceSummary.table.tableNumber} is now available.`
      );
      onTransferred?.(targetTable.id);
      onClose();
    } catch (err) {
      addToast('error', formatUserFriendlyError(err, 'Unable to transfer table. Please check your permissions or try again.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/70 p-4">
      <div className="w-full max-w-lg rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden">
        <div className="flex items-center justify-between bg-[#0D1729] px-5 py-4 text-white">
          <div className="flex items-center gap-2">
            <ArrowRightLeft className="h-5 w-5 text-[#FFC107]" />
            <div>
              <h3 className="text-base font-extrabold">
                Transfer Table {sourceSummary.table.tableNumber}
              </h3>
              <p className="text-xs text-slate-300">
                Moves {sourceSummary.activeOrders.length} active order(s) &amp; kitchen tickets atomically
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          {availableTargets.length === 0 ? (
            <p className="rounded-xl bg-amber-50 border border-amber-200 p-4 text-xs font-semibold text-amber-900">
              No available or reserved tables right now. Use Merge Tables to combine with an occupied table.
            </p>
          ) : (
            <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 max-h-60 overflow-y-auto">
              {availableTargets.map((s) => (
                <button
                  key={s.table.id}
                  type="button"
                  onClick={() => setTargetId(s.table.id)}
                  className={`rounded-xl border-2 p-3 text-left transition ${
                    targetId === s.table.id
                      ? 'border-[#0D1729] bg-[#FFC107]/25'
                      : 'border-emerald-200 bg-emerald-50/50 hover:border-emerald-400'
                  }`}
                >
                  <p className="font-extrabold text-sm text-[#0D1729]">Table {s.table.tableNumber}</p>
                  <p className="text-[11px] text-slate-600 flex items-center gap-1 mt-0.5">
                    <Users className="h-3 w-3" /> {s.table.capacity} seats · {TABLE_STATUS_META[s.effectiveStatus].label}
                  </p>
                </button>
              ))}
            </div>
          )}

          <div>
            <label className="text-xs font-bold text-slate-700 block mb-1">Transfer Reason (Optional)</label>
            <input
              type="text"
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              placeholder="e.g. Guest requested window table / larger group"
              className="w-full rounded-xl border border-slate-300 px-3 py-2 text-sm"
            />
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!targetId || submitting}
              onClick={handleConfirm}
              className="rounded-xl bg-[#FFC107] hover:bg-[#F59E0B] text-[#0D1729] px-5 py-2 text-xs font-extrabold disabled:opacity-40"
            >
              {submitting ? 'Transferring...' : 'Confirm Table Transfer'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// 2. MERGE TABLES MODAL
// ============================================================================
export const MergeTablesModal: React.FC<{
  primarySummary: TableLiveSummary;
  onClose: () => void;
}> = ({ primarySummary, onClose }) => {
  const { tables, orders, tableSessions, payments, environment, userAccount, addToast } = useApp();
  const [secondaryId, setSecondaryId] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const candidates = useMemo(() => {
    return [...tables]
      .sort((a, b) => a.tableNumber.localeCompare(b.tableNumber, undefined, { numeric: true }))
      .map((t) =>
        computeTableLiveSummary({ table: t, allTables: tables, orders, tableSessions, payments })
      )
      .filter(
        (s) =>
          s.table.id !== primarySummary.table.id &&
          s.effectiveStatus !== 'disabled' &&
          s.table.mergedWith !== primarySummary.table.id
      );
  }, [tables, orders, tableSessions, payments, primarySummary.table.id]);

  const selectedSecondary = candidates.find((c) => c.table.id === secondaryId) ?? null;

  const handleConfirm = async () => {
    if (!userAccount || !selectedSecondary) return;
    setSubmitting(true);
    try {
      await mergeTablesAtomic({
        primaryTable: primarySummary.table,
        secondaryTable: selectedSecondary.table,
        primarySession: primarySummary.activeSession,
        secondarySession: selectedSecondary.activeSession,
        primaryOrders: primarySummary.activeOrders,
        secondaryOrders: selectedSecondary.activeOrders,
        environment,
        actor: userAccount,
      });
      addToast(
        'success',
        `Merged Table ${selectedSecondary.table.tableNumber} into Table ${primarySummary.table.tableNumber}.`
      );
      onClose();
    } catch (err) {
      addToast('error', formatUserFriendlyError(err, 'Unable to merge tables. Please check your permissions or try again.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/70 p-4">
      <div className="w-full max-w-lg rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden">
        <div className="flex items-center justify-between bg-[#0D1729] px-5 py-4 text-white">
          <div className="flex items-center gap-2">
            <GitMerge className="h-5 w-5 text-[#FFC107]" />
            <div>
              <h3 className="text-base font-extrabold">
                Merge Into Table {primarySummary.table.tableNumber}
              </h3>
              <p className="text-xs text-slate-300">
                Combines seating capacity, orders &amp; bill under Table {primarySummary.table.tableNumber}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2.5 max-h-64 overflow-y-auto">
            {candidates.map((s) => {
              const st = TABLE_STATUS_META[s.effectiveStatus];
              return (
                <button
                  key={s.table.id}
                  type="button"
                  onClick={() => setSecondaryId(s.table.id)}
                  className={`rounded-xl border-2 p-3 text-left transition ${
                    secondaryId === s.table.id
                      ? 'border-[#0D1729] bg-[#FFC107]/25'
                      : `${st.cardBorderClass} ${st.cardBgClass}`
                  }`}
                >
                  <p className="font-extrabold text-sm text-[#0D1729]">Table {s.table.tableNumber}</p>
                  <p className="text-[11px] text-slate-600 mt-0.5">{s.table.capacity} seats · {st.label}</p>
                  {s.activeOrders.length > 0 && (
                    <p className="text-[11px] font-bold text-slate-800 mt-1">
                      {s.activeOrders.length} order(s) · {formatAUD(s.totalBill)}
                    </p>
                  )}
                </button>
              );
            })}
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!selectedSecondary || submitting}
              onClick={handleConfirm}
              className="rounded-xl bg-[#FFC107] hover:bg-[#F59E0B] text-[#0D1729] px-5 py-2 text-xs font-extrabold disabled:opacity-40"
            >
              {submitting ? 'Merging...' : 'Confirm Merge Tables'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// 3. COLLECT TABLE PAYMENT / SPLIT BILL MODAL (Prepaid-Safe!)
// ============================================================================
interface SplitRow {
  id: string;
  method: PaymentMethod;
  amount: number;
  cashReceived?: number;
  reference?: string;
}

export const TablePaymentModal: React.FC<{
  summary: TableLiveSummary;
  initialSplitMode?: boolean;
  onClose: () => void;
  onPaid?: (result?: { tableReleased: boolean; remainingAfter: number; tableNumber: string }) => void;
}> = ({ summary, initialSplitMode = false, onClose, onPaid }) => {
  const { userAccount, addToast } = useApp();
  const [splitWays, setSplitWays] = useState(initialSplitMode ? 2 : 1);
  const [rows, setRows] = useState<SplitRow[]>([]);
  const [method, setMethod] = useState<PaymentMethod>('eftpos');
  const [amountInput, setAmountInput] = useState(() =>
    initialSplitMode
      ? roundMoney(summary.outstandingBalance / 2).toFixed(2)
      : summary.outstandingBalance.toFixed(2)
  );
  const [cashReceived, setCashReceived] = useState(() => summary.outstandingBalance.toFixed(2));
  const [reference, setReference] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const [payIdemKey, setPayIdemKey] = useState(() => generateId('tblpay'));

  const queuedTotal = useMemo(
    () => roundMoney(rows.reduce((s, r) => s + r.amount, 0)),
    [rows]
  );
  const remainingUnpaid = roundMoney(Math.max(0, summary.outstandingBalance - queuedTotal));

  const addTender = () => {
    const val = roundMoney(parseFloat(amountInput));
    if (!Number.isFinite(val) || val <= 0) return;
    const capped = roundMoney(Math.min(val, remainingUnpaid));
    if (capped <= 0) return;
    setRows((prev) => [
      ...prev,
      {
        id: `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
        method,
        amount: capped,
        cashReceived: method === 'cash' ? roundMoney(parseFloat(cashReceived) || capped) : undefined,
        reference: reference.trim() || undefined,
      },
    ]);
    const nextRem = roundMoney(Math.max(0, remainingUnpaid - capped));
    setAmountInput(nextRem.toFixed(2));
    setCashReceived(nextRem.toFixed(2));
    setReference('');
  };

  const handleConfirmPayment = async () => {
    if (!userAccount || submitting) return;
    const isAlreadyZeroBalance = summary.outstandingBalance <= 0.01;
    const tendersToRun: SplitRow[] = isAlreadyZeroBalance
      ? []
      : rows.length > 0
      ? rows
      : [
          {
            id: 'single',
            method,
            amount: roundMoney(Math.min(parseFloat(amountInput) || remainingUnpaid, summary.outstandingBalance)),
            cashReceived:
              method === 'cash'
                ? roundMoney(parseFloat(cashReceived) || summary.outstandingBalance)
                : undefined,
            reference: reference.trim() || undefined,
          },
        ];

    if (!isAlreadyZeroBalance && (tendersToRun.length === 0 || tendersToRun[0].amount <= 0)) {
      addToast('warning', 'Enter a valid payment amount.');
      return;
    }

    setSubmitting(true);
    try {
      const res = await collectTablePaymentAtomic({
        table: summary.table,
        activeOrders: summary.activeOrders,
        payments: tendersToRun,
        actor: userAccount,
        idempotencyKey: payIdemKey,
        activeSessionId: summary.activeSession?.id,
      });
      setPayIdemKey(generateId('tblpay'));
      const dynamicTableNum = res.releasedTableNumber || summary.table.tableNumber;
      const released = Boolean(res.tableReleased || res.remainingAfter <= 0.01);

      addToast(
        'success',
        released
          ? `Payment successful. Table ${dynamicTableNum} is now available.`
          : `Recorded ${formatAUD(res.totalApplied)} for Table ${dynamicTableNum}. Remaining: ${formatAUD(res.remainingAfter)}`
      );
      onPaid?.({
        tableReleased: released,
        remainingAfter: res.remainingAfter,
        tableNumber: dynamicTableNum,
      });
      onClose();
    } catch (err) {
      addToast('error', formatUserFriendlyError(err, 'Unable to record payment. Please check your permissions or try again.'));
    } finally {
      setSubmitting(false);
    }
  };

  const prepaidOrders = summary.activeOrders.filter((o) => getOrderOutstanding(o) <= 0.01 && o.paidAmount > 0);
  const unpaidOrders = summary.activeOrders.filter((o) => getOrderOutstanding(o) > 0.01);

  return (
    <div className="fixed inset-0 z-[70] flex items-end sm:items-center justify-center bg-slate-950/70 p-0 sm:p-4">
      <div className="w-full max-w-xl rounded-t-2xl sm:rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden max-h-[92dvh] flex flex-col">
        <div className="flex items-center justify-between bg-[#0D1729] px-5 py-4 text-white shrink-0">
          <div>
            <h3 className="text-base sm:text-lg font-extrabold">
              Table {summary.table.tableNumber} — Collect Payment
            </h3>
            <p className="text-xs text-slate-300 mt-0.5">
              Total Bill: <strong className="text-white">{formatAUD(summary.totalBill)}</strong> · Already Paid:{' '}
              <strong className="text-emerald-400">{formatAUD(summary.paidAmount)}</strong> · Due:{' '}
              <strong className="text-[#FFC107]">{formatAUD(summary.outstandingBalance)}</strong>
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-5 space-y-4 overflow-y-auto">
          {prepaidOrders.length > 0 && (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-xs text-emerald-900">
              <p className="font-bold flex items-center gap-1.5">
                <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0" />
                {prepaidOrders.length} prepaid order(s) excluded automatically (never double-charged):
              </p>
              <p className="mt-0.5 text-[11px] text-emerald-700">
                {prepaidOrders.map((o) => `#${o.orderNumber} (${formatAUD(o.paidAmount)} paid)`).join(', ')}
              </p>
            </div>
          )}

          {summary.outstandingBalance <= 0.01 ? (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-5 text-center space-y-3">
              <CheckCircle2 className="h-8 w-8 text-emerald-600 mx-auto" />
              <p className="font-extrabold text-slate-900">
                All orders on Table {summary.table.tableNumber} are paid in full ($0.00 due).
              </p>
              {summary.hasUnservedItems && (
                <p className="text-xs text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
                  Note: Some items are still being prepared in the kitchen. Releasing the table preserves all active kitchen tickets untouched.
                </p>
              )}
              <button
                type="button"
                disabled={submitting}
                onClick={handleConfirmPayment}
                className="w-full min-h-[46px] rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-sm disabled:opacity-50"
              >
                {submitting
                  ? 'Releasing Table...'
                  : `Release Table ${summary.table.tableNumber} to Available`}
              </button>
            </div>
          ) : (
            <>
              {/* Unpaid order breakdown */}
              <div className="rounded-xl bg-slate-50 border border-slate-200 p-3 space-y-1 text-xs">
                <p className="font-bold text-slate-600 uppercase tracking-wider text-[10px]">
                  Unpaid Balance Breakdown
                </p>
                {unpaidOrders.map((o) => (
                  <div key={o.id} className="flex items-center justify-between text-slate-800">
                    <span>
                      #{o.orderNumber} ({formatSourceLabel(o.source)})
                    </span>
                    <span className="font-mono font-bold">
                      Due {formatAUD(getOrderOutstanding(o))}
                      {o.paidAmount > 0 ? ` (Paid ${formatAUD(o.paidAmount)})` : ''}
                    </span>
                  </div>
                ))}
              </div>

              {/* Split Bill Helper */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[#FFF8ED] border border-slate-200 px-3 py-2.5 text-xs">
                <span className="flex items-center gap-1.5 font-bold text-[#0D1729]">
                  <Split className="h-4 w-4" /> Split Unpaid Balance
                </span>
                <div className="flex items-center gap-1.5">
                  {[1, 2, 3, 4].map((n) => (
                    <button
                      key={n}
                      type="button"
                      onClick={() => {
                        setSplitWays(n);
                        const per = roundMoney(summary.outstandingBalance / n);
                        setAmountInput(Math.min(per, remainingUnpaid).toFixed(2));
                      }}
                      className={`rounded-lg px-2.5 py-1 font-bold ${
                        splitWays === n
                          ? 'bg-[#0D1729] text-[#FFC107]'
                          : 'bg-white border border-slate-300 text-slate-700'
                      }`}
                    >
                      {n === 1 ? 'Full' : `÷${n}`}
                    </button>
                  ))}
                </div>
              </div>

              {/* Payment Method */}
              <div className="grid grid-cols-5 gap-2">
                {([
                  ['cash', 'Cash', Banknote],
                  ['eftpos', 'EFTPOS', CreditCard],
                  ['card', 'Card', CreditCard],
                  ['online_stripe', 'Online', CreditCard],
                  ['voucher', 'Voucher', Tag],
                ] as const).map(([m, label, Icon]) => (
                  <button
                    key={m}
                    type="button"
                    onClick={() => setMethod(m)}
                    className={`min-h-[52px] flex flex-col items-center justify-center gap-1 rounded-xl border text-xs font-bold ${
                      method === m
                        ? 'bg-[#0D1729] text-[#FFC107] border-[#0D1729]'
                        : 'bg-white text-slate-700 border-slate-200 hover:bg-slate-50'
                    }`}
                  >
                    <Icon className="h-4 w-4" />
                    {label}
                  </button>
                ))}
              </div>

              <div className="grid sm:grid-cols-2 gap-3">
                <div>
                  <label className="text-xs font-semibold text-slate-600 block mb-1">
                    Amount to Collect (Max {formatAUD(remainingUnpaid)})
                  </label>
                  <input
                    type="number"
                    step="0.01"
                    min="0"
                    max={remainingUnpaid}
                    value={amountInput}
                    onChange={(e) => setAmountInput(e.target.value)}
                    className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-sm font-bold"
                  />
                </div>
                {method === 'cash' ? (
                  <div>
                    <label className="text-xs font-semibold text-slate-600 block mb-1">
                      Cash Received (Change:{' '}
                      <strong className="text-emerald-700">
                        {formatAUD(
                          roundMoney(Math.max(0, (parseFloat(cashReceived) || 0) - (parseFloat(amountInput) || 0)))
                        )}
                      </strong>
                      )
                    </label>
                    <input
                      type="number"
                      step="0.01"
                      value={cashReceived}
                      onChange={(e) => setCashReceived(e.target.value)}
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 font-mono text-sm font-bold"
                    />
                  </div>
                ) : (
                  <div>
                    <label className="text-xs font-semibold text-slate-600 block mb-1">
                      Terminal / Receipt Reference
                    </label>
                    <input
                      type="text"
                      value={reference}
                      onChange={(e) => setReference(e.target.value)}
                      placeholder="Optional EFTPOS / terminal ref"
                      className="w-full min-h-[42px] rounded-xl border border-slate-300 px-3 text-sm"
                    />
                  </div>
                )}
              </div>

              <div className="flex justify-end">
                <button
                  type="button"
                  disabled={remainingUnpaid <= 0.01}
                  onClick={addTender}
                  className="rounded-xl border border-[#0D1729] px-3.5 py-2 text-xs font-bold text-[#0D1729] hover:bg-slate-50 disabled:opacity-40"
                >
                  + Add Partial / Split Tender
                </button>
              </div>

              {rows.length > 0 && (
                <div className="rounded-xl border border-slate-200 divide-y divide-slate-100 text-xs">
                  {rows.map((r) => (
                    <div key={r.id} className="flex items-center justify-between px-3 py-2">
                      <span className="font-bold uppercase">{r.method}</span>
                      <div className="flex items-center gap-3">
                        <span className="font-mono font-bold">{formatAUD(r.amount)}</span>
                        <button
                          type="button"
                          onClick={() => setRows((p) => p.filter((x) => x.id !== r.id))}
                          className="text-red-600 hover:underline"
                        >
                          Remove
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}

              <button
                type="button"
                disabled={submitting}
                onClick={handleConfirmPayment}
                className="w-full min-h-[48px] rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white font-extrabold text-sm disabled:opacity-50"
              >
                {submitting
                  ? 'Recording Payment...'
                  : `Confirm Payment (${formatAUD(
                      rows.length > 0
                        ? queuedTotal
                        : Math.min(parseFloat(amountInput) || remainingUnpaid, summary.outstandingBalance)
                    )})`}
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// 4. CLOSE TABLE MODAL (Enforces Payment + Kitchen Resolution OR Manager Exception)
// ============================================================================
export const CloseTableModal: React.FC<{
  summary: TableLiveSummary;
  onClose: () => void;
  onClosed?: () => void;
}> = ({ summary, onClose, onClosed }) => {
  const { userAccount, isManagerOrOwner, addToast } = useApp();
  const [exceptionReason, setExceptionReason] = useState('');
  const [submitting, setSubmitting] = useState(false);

  const hasOutstanding = summary.outstandingBalance > 0.01;
  const hasUnresolvedKitchen = !summary.allKitchenResolved;
  const needsException = hasOutstanding;

  const canSubmit = !needsException || (isManagerOrOwner && exceptionReason.trim().length >= 5);

  const handleCloseTable = async () => {
    if (!userAccount) return;
    setSubmitting(true);
    try {
      await closeTableSessionAtomic({
        table: summary.table,
        mergedTables: summary.mergedTables,
        activeSession: summary.activeSession,
        activeOrders: summary.activeOrders,
        outstandingBalance: summary.outstandingBalance,
        allKitchenResolved: summary.allKitchenResolved,
        actor: userAccount,
        managerExceptionReason: needsException ? exceptionReason.trim() : undefined,
      });
      addToast(
        'success',
        `Payment successful. Table ${summary.table.tableNumber} is now available.`
      );
      onClosed?.();
      onClose();
    } catch (err) {
      addToast('error', formatUserFriendlyError(err, 'Unable to release table. Please check your permissions or try again.'));
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/70 p-4">
      <div className="w-full max-w-md rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden">
        <div className="flex items-center justify-between bg-[#0D1729] px-5 py-4 text-white">
          <div className="flex items-center gap-2">
            <Lock className="h-5 w-5 text-[#FFC107]" />
            <h3 className="text-base font-extrabold">Release Table {summary.table.tableNumber}</h3>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-5 space-y-4 text-sm">
          <div className="rounded-xl bg-slate-50 border border-slate-200 p-3.5 space-y-1.5 text-xs">
            <div className="flex justify-between">
              <span className="text-slate-600">Active Orders</span>
              <span className="font-bold text-slate-900">{summary.activeOrders.length}</span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600">Total Bill / Paid</span>
              <span className="font-mono font-bold text-slate-900">
                {formatAUD(summary.totalBill)} / {formatAUD(summary.paidAmount)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600">Outstanding Balance</span>
              <span className={`font-mono font-extrabold ${hasOutstanding ? 'text-red-600' : 'text-emerald-700'}`}>
                {formatAUD(summary.outstandingBalance)}
              </span>
            </div>
            <div className="flex justify-between">
              <span className="text-slate-600">Kitchen Status</span>
              <span className={`font-bold ${hasUnresolvedKitchen ? 'text-amber-700' : 'text-emerald-700'}`}>
                {hasUnresolvedKitchen ? 'Items Still Preparing (Preserved on KDS)' : 'All Orders Ready / Served'}
              </span>
            </div>
          </div>

          {needsException ? (
            <div className="rounded-xl bg-red-50 border border-red-200 p-3.5 space-y-2.5 text-xs text-red-800">
              <div className="flex items-start gap-2">
                <ShieldAlert className="h-4 w-4 text-red-600 shrink-0 mt-0.5" />
                <div>
                  <p className="font-extrabold">Unpaid Balance Check</p>
                  <ul className="mt-1 list-disc list-inside space-y-0.5">
                    {hasOutstanding && (
                      <li>Unpaid balance of {formatAUD(summary.outstandingBalance)} remains.</li>
                    )}
                  </ul>
                </div>
              </div>

              {isManagerOrOwner ? (
                <div className="pt-2 border-t border-red-200 space-y-1.5">
                  <label className="font-bold text-slate-900 block">
                    Manager Exception Approval Reason (logged to Audit Trail)
                  </label>
                  <input
                    type="text"
                    value={exceptionReason}
                    onChange={(e) => setExceptionReason(e.target.value)}
                    placeholder="e.g. Guest walkout recorded / Complimentary manager comp"
                    className="w-full rounded-lg border border-red-300 bg-white px-3 py-2 text-xs text-slate-900"
                  />
                </div>
              ) : (
                <p className="font-semibold text-red-700">
                  Collect full payment to release automatically, or ask a Manager/Owner for exception approval.
                </p>
              )}
            </div>
          ) : (
            <div className="rounded-xl bg-emerald-50 border border-emerald-200 p-3 text-xs text-emerald-900 font-medium">
              Releasing this prepaid table closes the session, preserves all order, payment &amp; kitchen records, and immediately sets{' '}
              <strong>Table {summary.table.tableNumber}</strong> to <strong>Available</strong>.
            </div>
          )}

          <div className="flex justify-end gap-2 pt-2 border-t border-slate-200">
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl border border-slate-300 px-4 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50"
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={!canSubmit || submitting}
              onClick={handleCloseTable}
              className="rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white px-5 py-2 text-xs font-extrabold disabled:opacity-40"
            >
              {submitting
                ? 'Releasing...'
                : needsException
                ? 'Approve Exception & Release Table'
                : 'Release Table to Available'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};

// ============================================================================
// 5. TABLE ORDER HISTORY MODAL
// ============================================================================
export const TableOrderHistoryModal: React.FC<{
  summary: TableLiveSummary;
  onClose: () => void;
  onManageInOrders?: () => void;
}> = ({ summary, onClose, onManageInOrders }) => {
  return (
    <div className="fixed inset-0 z-[70] flex items-center justify-center bg-slate-950/70 p-4">
      <div className="w-full max-w-2xl max-h-[88vh] flex flex-col rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden">
        <div className="flex items-center justify-between bg-[#0D1729] px-5 py-4 text-white shrink-0">
          <div className="flex items-center gap-2">
            <History className="h-5 w-5 text-[#FFC107]" />
            <div>
              <h3 className="text-base font-extrabold">
                Table {summary.table.tableNumber} — Active Session Order History
              </h3>
              <p className="text-xs text-slate-300">
                {summary.activeOrders.length} order(s) · Seated {formatOccupancyDuration(summary.occupancyMinutes)} · Total {formatAUD(summary.totalBill)}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white"
          >
            <X className="h-5 w-5" />
          </button>
        </div>

        <div className="p-5 overflow-y-auto space-y-3 flex-1">
          {summary.activeOrders.length === 0 ? (
            <p className="text-center text-sm text-slate-500 py-8">No active orders in this table session.</p>
          ) : (
            summary.activeOrders.map((order) => (
              <div key={order.id} className="rounded-xl border border-slate-200 p-4 space-y-2.5 bg-slate-50/50">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 flex-wrap">
                    <span className="font-mono text-sm font-black text-[#0D1729]">#{order.orderNumber}</span>
                    <span className="rounded-md bg-slate-200 px-2 py-0.5 text-[11px] font-bold text-slate-800">
                      {formatSourceLabel(order.source)}
                    </span>
                    <span className="rounded-md bg-blue-100 px-2 py-0.5 text-[11px] font-bold text-blue-800">
                      Kitchen: {formatKitchenStatusLabel(order.status)}
                    </span>
                    <span
                      className={`rounded-md px-2 py-0.5 text-[11px] font-bold ${
                        order.paymentStatus === 'paid'
                          ? 'bg-emerald-100 text-emerald-800'
                          : 'bg-amber-100 text-amber-900'
                      }`}
                    >
                      {order.paymentStatus.replace('_', ' ').toUpperCase()}
                    </span>
                  </div>
                  <span className="text-[11px] text-slate-500">
                    {order.createdAt?.toDate ? formatBrisbaneDateTime(order.createdAt.toDate()) : 'Just now'}
                  </span>
                </div>

                <div className="divide-y divide-slate-200/70 rounded-lg bg-white border border-slate-200/80 px-3">
                  {order.items.map((item) => (
                    <div key={item.lineId} className="py-2 flex items-start justify-between gap-2 text-xs">
                      <div>
                        <p className="font-bold text-slate-900">
                          {item.quantity}× {item.productName}
                        </p>
                        <p className="text-[11px] text-slate-500">
                          {formatAUD(item.unitPrice)} each
                          {item.spiceLevel && item.spiceLevel !== 'none' ? ` · ${item.spiceLevel} spice` : ''}
                          {item.addons?.length ? ` · + ${item.addons.map((a) => a.name).join(', ')}` : ''}
                        </p>
                        {item.instructions && (
                          <p className="text-[11px] italic text-amber-800">Note: {item.instructions}</p>
                        )}
                      </div>
                      <span className="font-mono font-bold text-slate-900">{formatAUD(item.lineTotal)}</span>
                    </div>
                  ))}
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 text-xs pt-1">
                  <span className="text-slate-600">
                    Paid: <strong>{formatAUD(order.paidAmount)}</strong> · Remaining:{' '}
                    <strong>{formatAUD(getOrderOutstanding(order))}</strong>
                  </span>
                  <span className="font-mono font-extrabold text-[#0D1729]">
                    Order Total: {formatAUD(order.total)}
                  </span>
                </div>
              </div>
            ))
          )}
        </div>

        <div className="flex items-center justify-between gap-2 px-5 py-3.5 bg-slate-50 border-t border-slate-200 shrink-0">
          <span className="text-[11px] text-slate-500 flex items-center gap-1">
            <AlertTriangle className="h-3.5 w-3.5 text-amber-600" />
            Cancellations &amp; refunds require authorised workflow in Orders.
          </span>
          <div className="flex items-center gap-2">
            {onManageInOrders && (
              <button
                type="button"
                onClick={() => {
                  onClose();
                  onManageInOrders();
                }}
                className="rounded-xl border border-[#0D1729] px-3.5 py-2 text-xs font-bold text-[#0D1729] hover:bg-slate-100"
              >
                Open in Orders
              </button>
            )}
            <button
              type="button"
              onClick={onClose}
              className="rounded-xl bg-[#0D1729] px-4 py-2 text-xs font-bold text-[#FFC107]"
            >
              Close
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
