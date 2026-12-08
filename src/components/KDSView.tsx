import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  ChefHat,
  Circle,
  Clock,
  Download,
  Eye,
  Flame,
  History,
  Maximize2,
  Minimize2,
  Printer,
  RotateCcw,
  UtensilsCrossed,
} from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import { formatBrisbaneTime, toDate } from '../lib/calculations';
import { formatUserFriendlyError } from '../lib/firebase';
import {
  recallKitchenOrderAtomic,
  syncKitchenItemCompleted,
  updateOrderStatusSynced,
} from '../lib/firestoreOps';
import {
  buildOrderPrintHtml,
  downloadPdfDocument,
  generateOrderReceiptPdf,
  markAutoPrinted,
  printDocumentHtml,
  shouldAutoPrint,
} from '../lib/printPdfService';
import {
  formatSourceLabel,
  getActiveKitchenOrders,
  isOrderUnassignedDineIn,
} from '../lib/tableSessionHelpers';
import { Order, OrderStatus } from '../types';
import { AssignTableModal } from './AssignTableModal';
import { ReceiptModal } from './ReceiptModal';

export const KDSView: React.FC = () => {
  const {
    orders,
    kitchenTickets,
    recipes,
    ingredients,
    publicSettings,
    privateSettings,
    userAccount,
    isPosStaff,
    environment,
    addToast,
  } = useApp();

  const mergedPrintSettings = useMemo(
    () => ({
      ...publicSettings,
      printerConfig: privateSettings?.printerConfig ?? publicSettings.printerConfig,
    }),
    [publicSettings, privateSettings]
  );

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [showCompleted, setShowCompleted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [kotOrder, setKotOrder] = useState<Order | null>(null);
  const [assigningOrder, setAssigningOrder] = useState<Order | null>(null);

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const activeOrders = useMemo(
    () => getActiveKitchenOrders(orders, kitchenTickets, environment),
    [orders, kitchenTickets, environment]
  );

  const completedOrders = useMemo(
    () =>
      orders
        .filter(
          (o) =>
            !o.held &&
            (o.environment || 'production') === environment &&
            ['completed', 'collected', 'served', 'out_for_delivery'].includes(o.status)
        )
        .slice(0, 20),
    [orders, environment]
  );

  const unassignedCount = useMemo(
    () => activeOrders.filter((o) => isOrderUnassignedDineIn(o)).length,
    [activeOrders]
  );

  const toggleFullscreen = async () => {
    try {
      if (!document.fullscreenElement) {
        await document.documentElement.requestFullscreen();
        setIsFullscreen(true);
      } else {
        await document.exitFullscreen();
        setIsFullscreen(false);
      }
    } catch {
      setIsFullscreen((v) => !v);
    }
  };

  const toggleItemCompleted = async (order: Order, lineId: string) => {
    try {
      await syncKitchenItemCompleted({ order, lineId });
    } catch (error) {
      addToast('error', formatUserFriendlyError(error, 'Unable to update item status.'));
    }
  };

  const handleRecallToPreparing = async (order: Order) => {
    if (!userAccount) return;
    try {
      await recallKitchenOrderAtomic({ order, actor: userAccount });
      addToast('success', `#${order.orderNumber} recalled to Preparing on Kitchen Display.`);
    } catch (error) {
      addToast('error', formatUserFriendlyError(error, 'Unable to recall order to preparing.'));
    }
  };

  const handlePrintKot = async (order: Order) => {
    const htmlBody = buildOrderPrintHtml({
      order,
      settings: mergedPrintSettings,
      format: 'kot',
      staffName: userAccount?.displayName,
    });
    const res = await printDocumentHtml({
      title: `KOT #${order.orderNumber}`,
      htmlBody,
      paperSize: 'kot',
      marginMm: mergedPrintSettings.printerConfig?.printableMarginMm ?? 3,
      copies: mergedPrintSettings.printerConfig?.kitchenTicketCopies ?? 1,
      localBridgeUrl: mergedPrintSettings.printerConfig?.localBridgeUrl,
    });
    addToast(res.ok ? 'success' : 'warning', res.message);
  };

  const handleDownloadKotPdf = async (order: Order) => {
    try {
      const { doc: pdfDoc, filename } = await generateOrderReceiptPdf({
        order,
        settings: mergedPrintSettings,
        format: 'kot',
        staffName: userAccount?.displayName,
      });
      const res = downloadPdfDocument(pdfDoc, filename);
      addToast(res.ok ? 'success' : 'warning', res.message);
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Failed to generate KOT PDF.');
    }
  };

  const advanceOrder = async (order: Order, nextStatus: OrderStatus) => {
    if (!userAccount) return;
    try {
      const res = await updateOrderStatusSynced({
        order,
        nextStatus,
        actor: userAccount,
        note:
          order.orderType === 'dine_in' && ['collected', 'served'].includes(nextStatus)
            ? 'Kitchen marked order served (table remains open until paid & closed)'
            : undefined,
        recipes,
        ingredients,
      });
      const label =
        order.orderType === 'dine_in' && ['collected', 'served'].includes(nextStatus)
          ? 'SERVED (Cleared from KDS · Table remains open)'
          : nextStatus.replace('_', ' ').toUpperCase();
      addToast(
        'success',
        `#${order.orderNumber} -> ${label}${
          res.deductedCount > 0 ? ` (${res.deductedCount} ingredients deducted)` : ''
        }`
      );

      // Optional auto-print KOT on Accept (deduplicated per order)
      const pCfg = mergedPrintSettings.printerConfig;
      if (
        order.status === 'new' &&
        nextStatus === 'accepted' &&
        pCfg?.autoPrintKitchenTicket &&
        !pCfg?.manualPrintMode &&
        shouldAutoPrint(`kot_accept_${order.id}`)
      ) {
        markAutoPrinted(`kot_accept_${order.id}`);
        void handlePrintKot(order);
      }
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Kitchen update failed.');
    }
  };

  const formatElapsed = (order: Order) => {
    const createdMs = toDate(order.createdAt).getTime();
    const diffSec = Math.max(0, Math.floor((nowMs - createdMs) / 1000));
    const mins = Math.floor(diffSec / 60);
    const secs = diffSec % 60;
    return {
      mins,
      label: `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`,
      overdue: mins >= (order.prepTimeMins || publicSettings.defaultPrepTimeMins || 18),
    };
  };

  return (
    <div className="min-h-[calc(100dvh-10rem)] lg:min-h-[calc(100dvh-7rem)] rounded-2xl bg-[#060D1A] p-3.5 sm:p-5 text-white space-y-4 sm:space-y-5">
      {/* KDS Top Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-white/10 pb-3.5 sm:pb-4">
        <div className="flex items-center gap-3 min-w-0">
          <div className="h-10 w-10 rounded-lg bg-[#F5B700] text-[#0B162C] flex items-center justify-center shrink-0">
            <ChefHat className="h-6 w-6" />
          </div>
          <div className="min-w-0">
            <h1 className="font-display text-lg sm:text-xl font-bold text-white truncate">
              Kitchen Display · Egg Town
            </h1>
            <p className="text-xs text-slate-300">
              Active Tickets: <strong className="text-[#F5B700] font-mono">{activeOrders.length}</strong> · Tap an item to mark it as ready (tap again to undo)
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2 w-full sm:w-auto">
          {unassignedCount > 0 && (
            <span className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-3 py-2 text-xs font-extrabold text-slate-950">
              <AlertTriangle className="h-4 w-4 shrink-0" />
              {unassignedCount} Unassigned Dine-In
            </span>
          )}
          <button
            type="button"
            onClick={() => setShowCompleted((v) => !v)}
            className={`flex-1 sm:flex-initial inline-flex items-center justify-center gap-2 rounded-lg px-3.5 py-2.5 sm:py-2 text-xs font-bold transition ${
              showCompleted
                ? 'bg-[#F5B700] text-[#0B162C]'
                : 'border border-white/15 bg-[#132347] text-slate-200 hover:bg-[#1E335E]'
            }`}
          >
            <History className="h-4 w-4 shrink-0" />
            {showCompleted ? 'Back to Live Tickets' : `Recall Served / Completed (${completedOrders.length})`}
          </button>
          <button
            type="button"
            onClick={toggleFullscreen}
            className="hidden sm:inline-flex items-center gap-1.5 rounded-lg border border-white/15 bg-[#132347] px-3.5 py-2 text-xs font-semibold text-slate-200 hover:bg-[#1E335E]"
          >
            {isFullscreen ? <Minimize2 className="h-4 w-4" /> : <Maximize2 className="h-4 w-4" />}
            {isFullscreen ? 'Exit Full Screen' : 'Full Screen'}
          </button>
        </div>
      </div>

      {/* Tickets Grid */}
      {!showCompleted ? (
        activeOrders.length === 0 ? (
          <div className="py-24 text-center">
            <ChefHat className="h-12 w-12 mx-auto text-slate-600" />
            <h2 className="mt-3 font-display text-xl font-bold text-slate-300">Kitchen Pass Clear</h2>
            <p className="mt-1 text-sm text-slate-500">
              New POS, table QR, website, and marketplace orders will appear here instantly with audio alerts.
            </p>
          </div>
        ) : (
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-4">
            {activeOrders.map((order) => {
              const timer = formatElapsed(order);
              const unassigned = isOrderUnassignedDineIn(order);
              const readyCount = order.items.filter((i) => i.completed).length;

              const headerBg =
                order.status === 'ready'
                  ? 'bg-emerald-600 text-white'
                  : timer.overdue
                  ? 'bg-red-600 text-white'
                  : order.status === 'preparing'
                  ? 'bg-amber-500 text-[#0B162C]'
                  : 'bg-[#1E335E] text-white';

              const verifiedAllergies = order.items
                .filter((i) => i.allergensVerified && i.allergens)
                .map((i) => `${i.productName}: ${i.allergens}`);

              return (
                <div
                  key={order.id}
                  className={`flex flex-col rounded-xl border bg-[#0F1E3B] overflow-hidden ${
                    unassigned ? 'border-amber-400/80 ring-1 ring-amber-400/40' : 'border-white/15'
                  }`}
                >
                  {/* Ticket Header */}
                  <div className={`px-4 py-3 ${headerBg}`}>
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-mono text-lg font-extrabold">#{order.orderNumber}</span>
                      <span className="inline-flex items-center gap-1 font-mono text-sm font-bold tabular-nums">
                        <Clock className="h-3.5 w-3.5" />
                        {timer.label}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center justify-between gap-2 text-xs">
                      <span className="font-bold uppercase truncate">
                        {formatSourceLabel(order.source)} · {order.orderType.replace('_', ' ')}
                      </span>
                      <span className="shrink-0 opacity-90">In {formatBrisbaneTime(order.createdAt)}</span>
                    </div>
                  </div>

                  {/* Prominent Dine-In Table Allocation Strip */}
                  {order.orderType === 'dine_in' && (
                    <div
                      className={`px-3.5 py-2 flex items-center justify-between gap-2 border-b text-xs ${
                        unassigned
                          ? 'bg-amber-500/20 border-amber-400/40 text-amber-200'
                          : 'bg-[#132347] border-white/10 text-white'
                      }`}
                    >
                      {unassigned ? (
                        <>
                          <span className="inline-flex items-center gap-1.5 font-extrabold uppercase text-amber-300">
                            <AlertTriangle className="h-4 w-4 shrink-0" />
                            UNASSIGNED TABLE
                          </span>
                          {isPosStaff && (
                            <button
                              type="button"
                              onClick={() => setAssigningOrder(order)}
                              className="rounded-md bg-[#F5B700] px-2.5 py-1 text-[11px] font-extrabold text-[#0B162C] hover:bg-[#FFD13B] shrink-0"
                            >
                              Assign Table
                            </button>
                          )}
                        </>
                      ) : (
                        <>
                          <span className="inline-flex items-center gap-1.5 font-extrabold text-[#F5B700]">
                            <UtensilsCrossed className="h-3.5 w-3.5" />
                            TABLE {order.tableNumber}
                          </span>
                          {isPosStaff && (
                            <button
                              type="button"
                              onClick={() => setAssigningOrder(order)}
                              className="text-[11px] font-semibold text-slate-300 hover:text-white underline"
                            >
                              Change
                            </button>
                          )}
                        </>
                      )}
                    </div>
                  )}

                  {/* Guest Name / Progress Hint */}
                  <div className="px-3.5 pt-2 pb-1 flex items-center justify-between text-[11px] text-slate-400">
                    <span className="truncate">
                      {order.customerName ? `Guest: ${order.customerName}` : 'Tap an item to mark it as ready'}
                    </span>
                    <span className="font-mono font-bold text-emerald-400 shrink-0">
                      {readyCount}/{order.items.length} ready
                    </span>
                  </div>

                  {/* Verified Allergy Banner */}
                  {verifiedAllergies.length > 0 && (
                    <div className="mx-3 mt-1 rounded-lg bg-red-950/90 border border-red-500/40 px-3 py-2 text-xs text-red-200 flex items-start gap-2">
                      <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
                      <div>
                        <p className="font-bold uppercase text-red-300">Confirmed Allergy Alert</p>
                        <p>{verifiedAllergies.join(' · ')}</p>
                      </div>
                    </div>
                  )}

                  {/* Line Items — Tap to Mark Ready / Undo */}
                  <div className="flex-1 divide-y divide-white/10 p-3 space-y-1">
                    {order.items.map((item) => (
                      <button
                        key={item.lineId}
                        type="button"
                        onClick={() => toggleItemCompleted(order, item.lineId)}
                        className={`w-full text-left py-2.5 px-2.5 rounded-lg transition ${
                          item.completed
                            ? 'bg-emerald-950/55 border border-emerald-500/40'
                            : 'hover:bg-white/5 border border-transparent'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span
                            className={`text-sm font-bold ${
                              item.completed ? 'text-emerald-200 line-through opacity-80' : 'text-white'
                            }`}
                          >
                            <span className="text-[#F5B700] font-mono mr-1.5">{item.quantity}x</span>
                            {item.productName}
                          </span>
                          {item.completed ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-emerald-500/20 px-2 py-0.5 text-[10px] font-extrabold text-emerald-300 shrink-0">
                              <CheckCircle2 className="h-3.5 w-3.5 text-emerald-400" />
                              Ready
                            </span>
                          ) : (
                            <Circle className="h-4 w-4 text-slate-500 shrink-0 mt-0.5" />
                          )}
                        </div>
                        {item.spiceLevel && item.spiceLevel !== 'none' && (
                          <p className="mt-1 text-xs font-bold uppercase text-amber-300 flex items-center gap-1">
                            <Flame className="h-3 w-3" /> Spice: {item.spiceLevel}
                          </p>
                        )}
                        {item.addons.length > 0 && (
                          <p className="text-xs text-slate-300 mt-0.5">
                            + {item.addons.map((a) => a.name).join(', ')}
                          </p>
                        )}
                        {item.instructions && (
                          <p className="text-xs text-yellow-200 font-semibold mt-0.5">
                            Note: {item.instructions}
                          </p>
                        )}
                      </button>
                    ))}
                  </div>

                  {order.notes && (
                    <div className="mx-3 mb-2 rounded-lg bg-[#132347] px-3 py-2 text-xs text-yellow-200">
                      <strong>Order Note:</strong> {order.notes}
                    </div>
                  )}

                  {/* Action Footer — Kitchen completion is strictly separate from payment & table closure */}
                  <div className="p-3 border-t border-white/10 flex items-center gap-1.5">
                    <button
                      type="button"
                      onClick={() => handlePrintKot(order)}
                      className="rounded-lg border border-white/15 bg-[#132347] p-2.5 text-slate-200 hover:bg-[#1E335E] hover:text-white"
                      title="Print Kitchen Ticket"
                    >
                      <Printer className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadKotPdf(order)}
                      className="rounded-lg border border-white/15 bg-[#132347] p-2.5 text-[#F5B700] hover:bg-[#1E335E]"
                      title="Download Kitchen Ticket PDF"
                    >
                      <Download className="h-4 w-4" />
                    </button>
                    <button
                      type="button"
                      onClick={() => setKotOrder(order)}
                      className="rounded-lg border border-white/15 bg-[#132347] p-2.5 text-slate-300 hover:bg-[#1E335E] hover:text-white"
                      title="Preview KOT / Reprint Options"
                    >
                      <Eye className="h-4 w-4" />
                    </button>

                    {order.status === 'new' && (
                      <button
                        type="button"
                        onClick={() => advanceOrder(order, 'accepted')}
                        className="flex-1 rounded-lg bg-[#F5B700] py-2.5 text-xs font-extrabold text-[#0B162C] hover:bg-[#FFD13B]"
                      >
                        Accept Order
                      </button>
                    )}
                    {order.status === 'accepted' && (
                      <button
                        type="button"
                        onClick={() => advanceOrder(order, 'preparing')}
                        className="flex-1 rounded-lg bg-amber-500 py-2.5 text-xs font-extrabold text-[#0B162C] hover:bg-amber-400"
                      >
                        Start Preparing
                      </button>
                    )}
                    {order.status === 'preparing' && (
                      <button
                        type="button"
                        onClick={() => advanceOrder(order, 'ready')}
                        className="flex-1 rounded-lg bg-emerald-500 py-2.5 text-xs font-extrabold text-[#060D1A] hover:bg-emerald-400"
                      >
                        Mark Order Ready
                      </button>
                    )}
                    {order.status === 'ready' && (
                      <button
                        type="button"
                        onClick={() =>
                          advanceOrder(
                            order,
                            order.orderType === 'dine_in' ? 'collected' : 'completed'
                          )
                        }
                        className="flex-1 rounded-lg bg-white py-2.5 text-xs font-extrabold text-[#0B162C] hover:bg-slate-200"
                      >
                        {order.orderType === 'dine_in'
                          ? 'Mark Served & Clear KDS'
                          : 'Handed Off / Clear KDS'}
                      </button>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        )
      ) : (
        <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-4">
          {completedOrders.length === 0 ? (
            <p className="col-span-full py-12 text-center text-sm text-slate-400">
              No served or completed tickets to recall yet.
            </p>
          ) : (
            completedOrders.map((order) => (
              <div key={order.id} className="rounded-xl border border-white/15 bg-[#0F1E3B] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-base font-bold text-[#F5B700]">
                    #{order.orderNumber}
                    {order.tableNumber ? ` · T${order.tableNumber}` : ''}
                  </span>
                  <span className="text-xs text-slate-400 uppercase">
                    {order.orderType === 'dine_in' && ['collected', 'served'].includes(order.status)
                      ? 'Served'
                      : order.status.replace('_', ' ')}
                  </span>
                </div>
                <div className="text-xs text-slate-300 space-y-1">
                  {order.items.map((i) => (
                    <p key={i.lineId}>
                      {i.quantity}x {i.productName}
                    </p>
                  ))}
                </div>
                <button
                  type="button"
                  onClick={() => handleRecallToPreparing(order)}
                  className="inline-flex w-full items-center justify-center gap-2 rounded-lg border border-amber-400/40 bg-amber-500/15 py-2 text-xs font-bold text-amber-300 hover:bg-amber-500/25"
                >
                  <RotateCcw className="h-3.5 w-3.5" />
                  Recall to Preparing
                </button>
              </div>
            ))
          )}
        </div>
      )}

      {kotOrder && (
        <ReceiptModal
          order={kotOrder}
          settings={mergedPrintSettings}
          environment={environment}
          staffName={userAccount?.displayName}
          initialMode="kot"
          onClose={() => setKotOrder(null)}
        />
      )}

      {assigningOrder && (
        <AssignTableModal
          order={assigningOrder}
          onClose={() => setAssigningOrder(null)}
        />
      )}
    </div>
  );
};
