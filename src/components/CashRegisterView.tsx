import React, { useMemo, useState } from 'react';
import { doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import {
  AlertTriangle,
  Banknote,
  CheckCircle2,
  ClipboardCheck,
  Download,
  Lock,
  Plus,
  Printer,
  Unlock,
} from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import {
  formatAUD,
  formatBrisbaneDateTime,
  generateId,
  roundMoney,
} from '../lib/calculations';
import { db } from '../lib/firebase';
import { cleanPayload, logAudit } from '../lib/firestoreOps';
import {
  buildCashRegisterPrintHtml,
  downloadPdfDocument,
  generateCashRegisterPdf,
  printDocumentHtml,
} from '../lib/printPdfService';
import { CashRegisterShift } from '../types';

export function CashRegisterView() {
  const {
    cashShifts,
    publicSettings,
    privateSettings,
    environment,
    userAccount,
    isManagerOrOwner,
    isPosStaff,
    addToast,
  } = useApp();

  const mergedPrintSettings = useMemo(
    () => ({
      ...publicSettings,
      printerConfig: privateSettings?.printerConfig ?? publicSettings.printerConfig,
    }),
    [publicSettings, privateSettings]
  );

  const [openingBalance, setOpeningBalance] = useState('200.00');
  const [openingNotes, setOpeningNotes] = useState('');
  const [submitting, setSubmitting] = useState(false);

  // Mid-shift cash movement form
  const [moveType, setMoveType] = useState<'cashExpenses' | 'cashDeposits' | 'cashRefunds'>('cashExpenses');
  const [moveAmount, setMoveAmount] = useState('');
  const [moveNote, setMoveNote] = useState('');

  // Close shift form
  const [actualCounted, setActualCounted] = useState('');
  const [closingNotes, setClosingNotes] = useState('');

  const openShift = useMemo(
    () => cashShifts.find((s) => s.status === 'open') || null,
    [cashShifts]
  );

  const expectedClosing = useMemo(() => {
    if (!openShift) return 0;
    return roundMoney(
      (openShift.openingBalance || 0) +
        (openShift.cashSales || 0) -
        (openShift.cashRefunds || 0) -
        (openShift.cashExpenses || 0) -
        (openShift.cashDeposits || 0)
    );
  }, [openShift]);

  const handleOpenShift = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userAccount || !isPosStaff) return;
    const floatAmt = roundMoney(Number(openingBalance));
    if (!Number.isFinite(floatAmt) || floatAmt < 0) {
      addToast('warning', 'Enter a valid opening cash float ($0.00 or higher).');
      return;
    }
    setSubmitting(true);
    try {
      const id = generateId('shift');
      await setDoc(
        doc(db, 'cash_register_shifts', id),
        cleanPayload({
          environment,
          status: 'open',
          staffUid: userAccount.uid,
          staffName: userAccount.displayName,
          openingBalance: floatAmt,
          cashSales: 0,
          cashRefunds: 0,
          cashExpenses: 0,
          cashDeposits: 0,
          expectedClosing: floatAmt,
          notes: openingNotes.trim() || undefined,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        })
      );
      await logAudit({
        actorUid: userAccount.uid,
        actorEmail: userAccount.email,
        actorRole: userAccount.role,
        action: 'SHIFT_OPENED',
        resourceType: 'cash_register_shifts',
        resourceId: id,
        details: `Opened cash register shift with float ${formatAUD(floatAmt)}`,
        environment,
      });
      setOpeningNotes('');
      addToast('success', `Cash register shift opened with ${formatAUD(floatAmt)} float.`);
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Failed to open shift.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleRecordMovement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!openShift || !userAccount) return;
    const amt = roundMoney(Number(moveAmount));
    if (!Number.isFinite(amt) || amt <= 0) {
      addToast('warning', 'Enter an amount above $0.00.');
      return;
    }
    setSubmitting(true);
    try {
      const nextVal = roundMoney(Number(openShift[moveType] || 0) + amt);
      const nextSales = openShift.cashSales || 0;
      const nextRefunds = moveType === 'cashRefunds' ? nextVal : openShift.cashRefunds || 0;
      const nextExpenses = moveType === 'cashExpenses' ? nextVal : openShift.cashExpenses || 0;
      const nextDeposits = moveType === 'cashDeposits' ? nextVal : openShift.cashDeposits || 0;
      const nextExpected = roundMoney(
        (openShift.openingBalance || 0) + nextSales - nextRefunds - nextExpenses - nextDeposits
      );
      const combinedNotes = [
        openShift.notes,
        `${moveType.replace('cash', 'Cash ')} ${formatAUD(amt)}${moveNote.trim() ? `: ${moveNote.trim()}` : ''}`,
      ]
        .filter(Boolean)
        .join(' | ')
        .slice(0, 390);

      await updateDoc(doc(db, 'cash_register_shifts', openShift.id), {
        [moveType]: nextVal,
        expectedClosing: nextExpected,
        notes: combinedNotes,
        updatedAt: serverTimestamp(),
      });
      setMoveAmount('');
      setMoveNote('');
      addToast('success', 'Cash drawer movement recorded.');
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Failed to update shift.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleCloseShift = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!openShift || !userAccount) return;
    const counted = roundMoney(Number(actualCounted));
    if (!Number.isFinite(counted) || counted < 0) {
      addToast('warning', 'Enter the actual counted cash drawer total.');
      return;
    }
    setSubmitting(true);
    try {
      const variance = roundMoney(counted - expectedClosing);
      const combinedNotes = [openShift.notes, closingNotes.trim()].filter(Boolean).join(' | ').slice(0, 390);
      await updateDoc(
        doc(db, 'cash_register_shifts', openShift.id),
        cleanPayload({
          status: 'closed',
          expectedClosing,
          actualCounted: counted,
          variance,
          notes: combinedNotes || undefined,
          closedAt: new Date().toISOString(),
          updatedAt: serverTimestamp(),
        })
      );
      await logAudit({
        actorUid: userAccount.uid,
        actorEmail: userAccount.email,
        actorRole: userAccount.role,
        action: 'SHIFT_CLOSED',
        resourceType: 'cash_register_shifts',
        resourceId: openShift.id,
        details: `Expected ${formatAUD(expectedClosing)}, Counted ${formatAUD(counted)}, Variance ${formatAUD(variance)}`,
        environment,
      });
      setActualCounted('');
      setClosingNotes('');
      addToast('success', 'Shift closed. Ready for manager approval.');
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Failed to close shift.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleApproveShift = async (shift: CashRegisterShift) => {
    if (!isManagerOrOwner || !userAccount) return;
    try {
      await updateDoc(doc(db, 'cash_register_shifts', shift.id), {
        status: 'approved',
        approvedByUid: userAccount.uid,
        approvedByName: userAccount.displayName,
        updatedAt: serverTimestamp(),
      });
      await logAudit({
        actorUid: userAccount.uid,
        actorEmail: userAccount.email,
        actorRole: userAccount.role,
        action: 'SHIFT_APPROVED',
        resourceType: 'cash_register_shifts',
        resourceId: shift.id,
        details: `Manager approved shift variance ${formatAUD(shift.variance || 0)}`,
        environment,
      });
      addToast('success', 'Cash register shift approved.');
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Could not approve shift.');
    }
  };

  const handlePrintCashReport = async () => {
    const htmlBody = buildCashRegisterPrintHtml({
      shifts: cashShifts,
      settings: mergedPrintSettings,
      environment,
      generatedBy: userAccount?.displayName || 'Staff',
    });
    const res = await printDocumentHtml({
      title: 'Cash Register Reconciliation',
      htmlBody,
      paperSize: 'a4',
      marginMm: 8,
      copies: 1,
    });
    addToast(res.ok ? 'success' : 'warning', res.message);
  };

  const handleDownloadCashPdf = async () => {
    try {
      const { doc: pdfDoc, filename } = await generateCashRegisterPdf({
        shifts: cashShifts,
        openShift,
        settings: mergedPrintSettings,
        environment,
        generatedBy: userAccount?.displayName || 'Staff',
      });
      const res = downloadPdfDocument(pdfDoc, filename);
      addToast(res.ok ? 'success' : 'warning', res.message);
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Failed to generate cash reconciliation PDF.');
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 bg-white border border-slate-200 rounded-xl p-5">
        <div>
          <h1 className="text-xl font-bold text-navy-950 font-display">
            Cash Register & End-of-Day Reconciliation
          </h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Track opening float, live POS cash payments, cash payouts, drawer variance, and manager sign-off.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={handlePrintCashReport}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white text-slate-800 hover:bg-slate-50"
          >
            <Printer className="w-4 h-4" /> Print Report
          </button>
          <button
            type="button"
            onClick={handleDownloadCashPdf}
            className="inline-flex items-center gap-2 px-4 py-2 text-xs font-bold rounded-lg bg-[#0B162C] text-[#F5B700] hover:bg-[#132347]"
          >
            <Download className="w-4 h-4" /> Download PDF
          </button>
        </div>
      </div>

      {/* Active Shift OR Open New Shift */}
      {!openShift ? (
        <form
          onSubmit={handleOpenShift}
          className="bg-white border border-slate-200 rounded-xl p-6 max-w-xl space-y-4"
        >
          <div className="flex items-center gap-3">
            <div className="w-10 h-10 rounded-lg bg-yolk-100 text-navy-950 flex items-center justify-center">
              <Unlock className="w-5 h-5" />
            </div>
            <div>
              <h2 className="text-base font-bold text-navy-950">Open Cash Register Shift</h2>
              <p className="text-xs text-slate-500">
                No active cash drawer shift in {environment} environment.
              </p>
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Opening Cash Float (AUD)
            </label>
            <input
              type="number"
              step="0.01"
              min="0"
              required
              value={openingBalance}
              onChange={(e) => setOpeningBalance(e.target.value)}
              className="w-full px-3.5 py-2.5 text-base font-semibold border border-slate-300 rounded-lg tabular-nums"
            />
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Shift Notes (Optional)</label>
            <input
              type="text"
              value={openingNotes}
              onChange={(e) => setOpeningNotes(e.target.value)}
              placeholder="e.g. Morning counter drawer #1"
              className="w-full px-3.5 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>

          <button
            type="submit"
            disabled={submitting || !isPosStaff}
            className="w-full py-3 bg-yolk-500 text-navy-950 font-bold text-sm rounded-lg hover:bg-yolk-400 disabled:opacity-50"
          >
            {submitting ? 'Opening...' : 'Open Cash Register Shift'}
          </button>
        </form>
      ) : (
        <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
          {/* Live Drawer Summary */}
          <div className="xl:col-span-2 bg-white border border-slate-200 rounded-xl p-6 space-y-5">
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-emerald-100 text-emerald-700 flex items-center justify-center">
                  <Banknote className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-base font-bold text-navy-950">Active Cash Shift</h2>
                  <p className="text-xs text-slate-500">
                    Opened by {openShift.staffName} · {formatBrisbaneDateTime(openShift.createdAt)}
                  </p>
                </div>
              </div>
              <span className="px-2.5 py-1 text-xs font-bold uppercase rounded bg-emerald-100 text-emerald-800">
                Open
              </span>
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 gap-4">
              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
                <div className="text-xs text-slate-500">Opening Float</div>
                <div className="text-lg font-bold text-navy-950 tabular-nums mt-1">
                  {formatAUD(openShift.openingBalance)}
                </div>
              </div>
              <div className="p-4 rounded-lg bg-emerald-50 border border-emerald-200">
                <div className="text-xs text-emerald-700">Cash Sales (POS)</div>
                <div className="text-lg font-bold text-emerald-800 tabular-nums mt-1">
                  +{formatAUD(openShift.cashSales || 0)}
                </div>
              </div>
              <div className="p-4 rounded-lg bg-red-50 border border-red-200">
                <div className="text-xs text-red-700">Cash Refunds</div>
                <div className="text-lg font-bold text-red-800 tabular-nums mt-1">
                  -{formatAUD(openShift.cashRefunds || 0)}
                </div>
              </div>
              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
                <div className="text-xs text-slate-500">Cash Expenses Paid</div>
                <div className="text-lg font-bold text-navy-950 tabular-nums mt-1">
                  -{formatAUD(openShift.cashExpenses || 0)}
                </div>
              </div>
              <div className="p-4 rounded-lg bg-slate-50 border border-slate-200">
                <div className="text-xs text-slate-500">Safe / Bank Deposits</div>
                <div className="text-lg font-bold text-navy-950 tabular-nums mt-1">
                  -{formatAUD(openShift.cashDeposits || 0)}
                </div>
              </div>
              <div className="p-4 rounded-lg bg-navy-950 text-white">
                <div className="text-xs text-slate-300">Expected Drawer Cash</div>
                <div className="text-lg font-bold text-yolk-400 tabular-nums mt-1">
                  {formatAUD(expectedClosing)}
                </div>
              </div>
            </div>

            {/* Record Cash Movement */}
            <form onSubmit={handleRecordMovement} className="pt-4 border-t border-slate-200 space-y-3">
              <h3 className="text-sm font-bold text-navy-950 flex items-center gap-1.5">
                <Plus className="w-4 h-4 text-yolk-600" /> Record Cash Payout / Bank Drop
              </h3>
              <div className="grid grid-cols-1 sm:grid-cols-4 gap-3">
                <select
                  value={moveType}
                  onChange={(e) => setMoveType(e.target.value as typeof moveType)}
                  className="px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="cashExpenses">Cash Expense Paid Out</option>
                  <option value="cashDeposits">Bank / Safe Drop</option>
                  <option value="cashRefunds">Cash Refund Paid</option>
                </select>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={moveAmount}
                  onChange={(e) => setMoveAmount(e.target.value)}
                  placeholder="Amount (AUD)"
                  className="px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
                />
                <input
                  type="text"
                  value={moveNote}
                  onChange={(e) => setMoveNote(e.target.value)}
                  placeholder="Reason / reference"
                  className="px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
                <button
                  type="submit"
                  disabled={submitting}
                  className="px-4 py-2 bg-navy-950 text-white font-semibold text-sm rounded-lg hover:bg-navy-900 disabled:opacity-50"
                >
                  Record
                </button>
              </div>
            </form>
          </div>

          {/* Close Shift Panel */}
          <form
            onSubmit={handleCloseShift}
            className="bg-white border border-slate-200 rounded-xl p-6 space-y-4 h-fit"
          >
            <div className="flex items-center gap-2 text-navy-950 font-bold text-base">
              <Lock className="w-4 h-4 text-yolk-600" /> Close & Count Drawer
            </div>
            <div className="p-3 rounded-lg bg-cream-50 border border-slate-200 text-sm flex justify-between">
              <span className="text-slate-600">Expected Cash</span>
              <span className="font-bold text-navy-950 tabular-nums">{formatAUD(expectedClosing)}</span>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">
                Actual Counted Cash (AUD)
              </label>
              <input
                type="number"
                step="0.01"
                min="0"
                required
                value={actualCounted}
                onChange={(e) => setActualCounted(e.target.value)}
                placeholder="0.00"
                className="w-full px-3.5 py-2.5 text-base font-bold border border-slate-300 rounded-lg tabular-nums"
              />
            </div>

            {actualCounted !== '' && Number.isFinite(Number(actualCounted)) && (
              <div
                className={`p-3 rounded-lg text-sm flex items-center justify-between ${
                  Math.abs(roundMoney(Number(actualCounted) - expectedClosing)) < 0.01
                    ? 'bg-emerald-50 text-emerald-800 border border-emerald-200'
                    : 'bg-red-50 text-red-800 border border-red-200'
                }`}
              >
                <span className="font-medium flex items-center gap-1.5">
                  {Math.abs(roundMoney(Number(actualCounted) - expectedClosing)) < 0.01 ? (
                    <CheckCircle2 className="w-4 h-4" />
                  ) : (
                    <AlertTriangle className="w-4 h-4" />
                  )}
                  Cash Variance
                </span>
                <span className="font-bold tabular-nums">
                  {formatAUD(roundMoney(Number(actualCounted) - expectedClosing))}
                </span>
              </div>
            )}

            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Closing Notes</label>
              <textarea
                rows={2}
                value={closingNotes}
                onChange={(e) => setClosingNotes(e.target.value)}
                placeholder="Explain any variance or notes for manager..."
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>

            <button
              type="submit"
              disabled={submitting}
              className="w-full py-3 bg-navy-950 text-yolk-400 font-bold text-sm rounded-lg hover:bg-navy-900 disabled:opacity-50"
            >
              Close Register Shift
            </button>
          </form>
        </div>
      )}

      {/* Shift Reconciliation History */}
      <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 bg-cream-50">
          <h2 className="text-sm font-bold text-navy-950">Shift Reconciliation History</h2>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead className="bg-slate-50 text-xs uppercase text-slate-500">
              <tr>
                <th className="px-4 py-3 text-left">Opened</th>
                <th className="px-4 py-3 text-left">Staff</th>
                <th className="px-4 py-3 text-right">Float</th>
                <th className="px-4 py-3 text-right">Cash Sales</th>
                <th className="px-4 py-3 text-right">Expected</th>
                <th className="px-4 py-3 text-right">Counted</th>
                <th className="px-4 py-3 text-right">Variance</th>
                <th className="px-4 py-3 text-left">Status</th>
                <th className="px-4 py-3 text-right">Action</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {cashShifts.length === 0 ? (
                <tr>
                  <td colSpan={9} className="px-4 py-8 text-center text-slate-400">
                    No cash register shifts recorded yet.
                  </td>
                </tr>
              ) : (
                cashShifts.map((s) => (
                  <tr key={s.id}>
                    <td className="px-4 py-3 text-slate-600 tabular-nums">
                      {formatBrisbaneDateTime(s.createdAt)}
                    </td>
                    <td className="px-4 py-3 font-medium text-navy-950">{s.staffName}</td>
                    <td className="px-4 py-3 text-right tabular-nums">{formatAUD(s.openingBalance)}</td>
                    <td className="px-4 py-3 text-right tabular-nums text-emerald-700">
                      {formatAUD(s.cashSales || 0)}
                    </td>
                    <td className="px-4 py-3 text-right tabular-nums">{formatAUD(s.expectedClosing || 0)}</td>
                    <td className="px-4 py-3 text-right tabular-nums">
                      {s.actualCounted != null ? formatAUD(s.actualCounted) : '—'}
                    </td>
                    <td
                      className={`px-4 py-3 text-right font-semibold tabular-nums ${
                        (s.variance || 0) === 0 ? 'text-emerald-700' : 'text-red-600'
                      }`}
                    >
                      {s.variance != null ? formatAUD(s.variance) : '—'}
                    </td>
                    <td className="px-4 py-3">
                      <span
                        className={`px-2 py-0.5 text-xs font-semibold rounded uppercase ${
                          s.status === 'approved'
                            ? 'bg-emerald-100 text-emerald-800'
                            : s.status === 'closed'
                            ? 'bg-amber-100 text-amber-800'
                            : 'bg-sky-100 text-sky-800'
                        }`}
                      >
                        {s.status}
                      </span>
                      {s.approvedByName && (
                        <div className="text-[11px] text-slate-400 mt-0.5">By {s.approvedByName}</div>
                      )}
                    </td>
                    <td className="px-4 py-3 text-right">
                      {s.status === 'closed' && isManagerOrOwner && (
                        <button
                          onClick={() => handleApproveShift(s)}
                          className="inline-flex items-center gap-1 px-2.5 py-1 text-xs font-semibold bg-emerald-600 text-white rounded hover:bg-emerald-700"
                        >
                          <ClipboardCheck className="w-3.5 h-3.5" /> Approve
                        </button>
                      )}
                    </td>
                  </tr>
                ))
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
