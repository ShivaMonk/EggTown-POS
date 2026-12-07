import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  Check,
  ChefHat,
  Clock,
  Flame,
  History,
  Maximize2,
  Minimize2,
  Printer,
  RotateCcw,
} from 'lucide-react';
import { doc, serverTimestamp, updateDoc } from 'firebase/firestore';
import { useApp } from '../contexts/AppContext';
import { formatBrisbaneTime, toDate } from '../lib/calculations';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { updateOrderStatusSynced } from '../lib/firestoreOps';
import { Order } from '../types';
import { ReceiptModal } from './ReceiptModal';

export const KDSView: React.FC = () => {
  const {
    orders,
    recipes,
    ingredients,
    publicSettings,
    userAccount,
    addToast,
  } = useApp();

  const [nowMs, setNowMs] = useState(() => Date.now());
  const [showCompleted, setShowCompleted] = useState(false);
  const [isFullscreen, setIsFullscreen] = useState(false);
  const [kotOrder, setKotOrder] = useState<Order | null>(null);

  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(t);
  }, []);

  const activeOrders = useMemo(
    () =>
      orders
        .filter((o) => !o.held && ['new', 'accepted', 'preparing', 'ready'].includes(o.status))
        .sort((a, b) => (a.createdAt?.toMillis?.() ?? 0) - (b.createdAt?.toMillis?.() ?? 0)),
    [orders]
  );

  const completedOrders = useMemo(
    () =>
      orders
        .filter((o) => ['completed', 'collected', 'out_for_delivery'].includes(o.status))
        .slice(0, 20),
    [orders]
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
    const nextItems = order.items.map((item) =>
      item.lineId === lineId ? { ...item, completed: !item.completed } : item
    );
    try {
      await updateDoc(doc(db, 'orders', order.id), {
        items: nextItems,
        updatedAt: serverTimestamp(),
      });
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `orders/${order.id}`);
    }
  };

  const advanceOrder = async (order: Order, nextStatus: 'accepted' | 'preparing' | 'ready' | 'completed') => {
    if (!userAccount) return;
    try {
      const res = await updateOrderStatusSynced({
        order,
        nextStatus,
        actor: userAccount,
        recipes,
        ingredients,
      });
      addToast(
        'success',
        `#${order.orderNumber} -> ${nextStatus.toUpperCase()}${
          res.deductedCount > 0 ? ` (${res.deductedCount} ingredients deducted)` : ''
        }`
      );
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
            <p className="text-xs text-slate-400">
              Active Tickets: <strong className="text-[#F5B700] font-mono">{activeOrders.length}</strong> · Tap items to bump
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2 w-full sm:w-auto">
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
            {showCompleted ? 'Back to Live Tickets' : `Recall Completed (${completedOrders.length})`}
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
                  className="flex flex-col rounded-xl border border-white/15 bg-[#0F1E3B] overflow-hidden"
                >
                  {/* Ticket Header */}
                  <div className={`px-4 py-3 ${headerBg}`}>
                    <div className="flex items-center justify-between">
                      <span className="font-mono text-lg font-extrabold">#{order.orderNumber}</span>
                      <span className="inline-flex items-center gap-1 font-mono text-sm font-bold tabular-nums">
                        <Clock className="h-3.5 w-3.5" />
                        {timer.label}
                      </span>
                    </div>
                    <div className="mt-1 flex items-center justify-between text-xs opacity-90">
                      <span className="font-bold uppercase">
                        {order.source} · {order.orderType.replace('_', ' ')}
                        {order.tableNumber ? ` · T${order.tableNumber}` : ''}
                      </span>
                      <span>In {formatBrisbaneTime(order.createdAt)}</span>
                    </div>
                  </div>

                  {/* Verified Allergy Banner (Only confirmed allergies!) */}
                  {verifiedAllergies.length > 0 && (
                    <div className="bg-red-950/90 border-b border-red-500/40 px-4 py-2 text-xs text-red-200 flex items-start gap-2">
                      <AlertTriangle className="h-4 w-4 text-red-400 shrink-0 mt-0.5" />
                      <div>
                        <p className="font-bold uppercase text-red-300">Confirmed Allergy Alert</p>
                        <p>{verifiedAllergies.join(' · ')}</p>
                      </div>
                    </div>
                  )}

                  {/* Line Items */}
                  <div className="flex-1 divide-y divide-white/10 p-3 space-y-1">
                    {order.items.map((item) => (
                      <button
                        key={item.lineId}
                        type="button"
                        onClick={() => toggleItemCompleted(order, item.lineId)}
                        className={`w-full text-left py-2 px-2 rounded-lg transition ${
                          item.completed ? 'opacity-45 line-through bg-emerald-950/30' : 'hover:bg-white/5'
                        }`}
                      >
                        <div className="flex items-start justify-between gap-2">
                          <span className="text-sm font-bold text-white">
                            <span className="text-[#F5B700] font-mono mr-1.5">{item.quantity}x</span>
                            {item.productName}
                          </span>
                          {item.completed && <Check className="h-4 w-4 text-emerald-400 shrink-0" />}
                        </div>
                        {item.spiceLevel && item.spiceLevel !== 'none' && (
                          <p className="mt-0.5 text-xs font-bold uppercase text-amber-300 flex items-center gap-1">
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

                  {/* Action Footer */}
                  <div className="p-3 border-t border-white/10 flex items-center gap-2">
                    <button
                      type="button"
                      onClick={() => setKotOrder(order)}
                      className="rounded-lg border border-white/15 bg-[#132347] p-2.5 text-slate-300 hover:text-white"
                      title="Print Kitchen Ticket"
                    >
                      <Printer className="h-4 w-4" />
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
                        onClick={() => advanceOrder(order, 'completed')}
                        className="flex-1 rounded-lg bg-white py-2.5 text-xs font-extrabold text-[#0B162C] hover:bg-slate-200"
                      >
                        Bump / Complete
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
              No completed tickets to recall yet.
            </p>
          ) : (
            completedOrders.map((order) => (
              <div key={order.id} className="rounded-xl border border-white/15 bg-[#0F1E3B] p-4 space-y-3">
                <div className="flex items-center justify-between">
                  <span className="font-mono text-base font-bold text-[#F5B700]">#{order.orderNumber}</span>
                  <span className="text-xs text-slate-400 uppercase">{order.status}</span>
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
                  onClick={() => advanceOrder(order, 'preparing')}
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
          settings={publicSettings}
          initialMode="kot"
          onClose={() => setKotOrder(null)}
        />
      )}
    </div>
  );
};
