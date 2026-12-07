import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  CreditCard,
  MapPin,
  MessageSquare,
  Navigation,
  PackageCheck,
  Phone,
  Power,
  Store,
  Truck,
  Utensils,
} from 'lucide-react';
import { doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { useApp } from '../contexts/AppContext';
import {
  formatAUD,
  formatBrisbaneTime,
  playOrderAlertChime,
  roundMoney,
  toDate,
} from '../lib/calculations';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { cleanPayload } from '../lib/firestoreOps';
import { DeliveryAssignment, Order } from '../types';

const QUICK_PROOF_CHIPS = [
  'Handed to customer',
  'Left at front door',
  'Left with reception',
  'Met at driveway / gate',
];

function formatClockFromMs(ms: number): string {
  return new Intl.DateTimeFormat('en-AU', {
    timeZone: 'Australia/Brisbane',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(ms));
}

function getDeliveryTimings(
  del: DeliveryAssignment,
  order: Order | undefined,
  defaultPrepMins: number,
  nowMs: number
) {
  const createdMs = toDate(order?.createdAt ?? del.createdAt).getTime();
  const prepMins = order?.prepTimeMins ?? defaultPrepMins ?? 18;
  const estReadyMs = createdMs + prepMins * 60_000;
  const estDriveMins = del.distanceKm
    ? Math.max(5, Math.round(del.distanceKm * 2.2 + 3))
    : 12;
  const estDropMs = Math.max(nowMs, estReadyMs) + estDriveMins * 60_000;
  const elapsedMins = Math.max(0, Math.floor((nowMs - createdMs) / 60_000));

  const kitchenReady = order
    ? ['ready', 'out_for_delivery', 'collected', 'served', 'completed'].includes(order.status)
    : false;

  const kitchenLabel = !order
    ? `Est. Ready ${formatClockFromMs(estReadyMs)}`
    : kitchenReady
    ? 'READY FOR PICKUP'
    : order.status === 'preparing'
    ? `Cooking · Ready ~${formatClockFromMs(estReadyMs)}`
    : order.status === 'accepted'
    ? `Accepted · Ready ~${formatClockFromMs(estReadyMs)}`
    : `New Order · Ready ~${formatClockFromMs(estReadyMs)}`;

  return {
    placedTime: formatBrisbaneTime(order?.createdAt ?? del.createdAt),
    estReadyTime: formatClockFromMs(estReadyMs),
    estDriveMins,
    estDropTime: formatClockFromMs(estDropMs),
    elapsedMins,
    kitchenReady,
    kitchenLabel,
    scheduledFor: order?.scheduledFor,
  };
}

export const DPAppView: React.FC = () => {
  const {
    deliveries,
    drivers,
    orders,
    publicSettings,
    userAccount,
    addToast,
  } = useApp();

  const [activeTab, setActiveTab] = useState<'active' | 'completed'>('active');
  const [proofInput, setProofInput] = useState<Record<string, string>>({});
  const [driverNotes, setDriverNotes] = useState<Record<string, string>>({});
  const [updatingId, setUpdatingId] = useState<string | null>(null);
  const [nowMs, setNowMs] = useState(() => Date.now());
  const prevActiveCountRef = useRef<number | null>(null);

  // Live minute ticker so elapsed times & ETAs stay current on the DP's phone
  useEffect(() => {
    const t = setInterval(() => setNowMs(Date.now()), 30_000);
    return () => clearInterval(t);
  }, []);

  const myDriverDoc = useMemo(
    () => drivers.find((d) => d.uid === userAccount?.uid) || null,
    [drivers, userAccount]
  );

  // Drivers see their assigned runs; Owners/Managers previewing DP App see all active internal deliveries
  const myDeliveries = useMemo(() => {
    const base =
      userAccount?.role === 'driver'
        ? deliveries.filter((d) => d.driverId === userAccount.uid)
        : deliveries;
    return [...base].sort(
      (a, b) => toDate(b.createdAt).getTime() - toDate(a.createdAt).getTime()
    );
  }, [deliveries, userAccount]);

  const activeRuns = useMemo(
    () =>
      myDeliveries.filter((d) =>
        ['unassigned', 'assigned', 'picked_up', 'out_for_delivery'].includes(d.status)
      ),
    [myDeliveries]
  );

  const completedRuns = useMemo(
    () => myDeliveries.filter((d) => d.status === 'delivered' || d.status === 'failed'),
    [myDeliveries]
  );

  // Play chime alert when a new delivery arrives while DP App is open
  useEffect(() => {
    if (prevActiveCountRef.current !== null && activeRuns.length > prevActiveCountRef.current) {
      playOrderAlertChime();
      addToast('info', 'New delivery assigned! Check pickup & drop-off details.');
    }
    prevActiveCountRef.current = activeRuns.length;
  }, [activeRuns.length, addToast]);

  const toggleDutyStatus = async () => {
    if (!userAccount) return;
    const nextAvail = !(myDriverDoc?.available ?? false);
    try {
      await setDoc(
        doc(db, 'drivers', userAccount.uid),
        cleanPayload({
          uid: userAccount.uid,
          name: userAccount.displayName,
          phone: userAccount.phone || '',
          available: nextAvail,
          updatedAt: serverTimestamp(),
        }),
        { merge: true }
      );
      addToast('success', nextAvail ? 'You are now ON DUTY for deliveries.' : 'You are now OFF DUTY.');
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `drivers/${userAccount.uid}`);
    }
  };

  const advanceRunStatus = async (
    del: DeliveryAssignment,
    nextStatus: 'picked_up' | 'out_for_delivery' | 'delivered'
  ) => {
    setUpdatingId(del.id);
    try {
      const proof = (proofInput[del.id] ?? del.proofOfDeliveryNote ?? '').trim();
      const notes = (driverNotes[del.id] ?? del.deliveryNotes ?? '').trim();

      await updateDoc(
        doc(db, 'deliveries', del.id),
        cleanPayload({
          status: nextStatus,
          deliveryNotes: notes || undefined,
          proofOfDeliveryNote:
            nextStatus === 'delivered'
              ? proof || 'Delivered to customer'
              : proof || undefined,
          updatedAt: serverTimestamp(),
        })
      );

      // Keep linked Order status in sync with DP step
      await updateDoc(doc(db, 'orders', del.orderId), {
        deliveryStatus: nextStatus,
        status: nextStatus === 'delivered' ? 'completed' : 'out_for_delivery',
        updatedAt: serverTimestamp(),
      });

      const msg =
        nextStatus === 'picked_up'
          ? `Order #${del.orderNumber} picked up from kitchen.`
          : nextStatus === 'out_for_delivery'
          ? `Order #${del.orderNumber} is now On The Way.`
          : `Order #${del.orderNumber} marked Delivered!`;
      addToast('success', msg);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `deliveries/${del.id}`);
    } finally {
      setUpdatingId(null);
    }
  };

  const shownRuns = activeTab === 'active' ? activeRuns : completedRuns;
  const shopPhoneClean = (publicSettings.phone || '0478635605').replace(/\s+/g, '');
  const shopAddress =
    publicSettings.address || '288 Musgrave Road, Coopers Plains, QLD 4108, Australia';

  return (
    <div className="mx-auto max-w-xl space-y-4">
      {/* Simple Mobile DP App Header Card */}
      <div className="rounded-2xl bg-[#0B162C] text-white p-4 shadow-md space-y-3.5">
        <div className="flex items-center justify-between gap-3">
          <div className="flex items-center gap-3 min-w-0">
            <div className="h-11 w-11 rounded-xl bg-[#F5B700] text-[#0B162C] flex items-center justify-center shrink-0">
              <Truck className="h-6 w-6" />
            </div>
            <div className="min-w-0">
              <h1 className="font-display text-lg font-extrabold tracking-tight text-white truncate">
                EggTown DP App
              </h1>
              <p className="text-xs text-slate-300 truncate">
                {userAccount?.displayName || 'Delivery Partner'} · Live Delivery Runs
              </p>
            </div>
          </div>

          <a
            href={`tel:${shopPhoneClean}`}
            className="inline-flex items-center gap-1.5 rounded-xl bg-white/10 px-3 py-2 text-xs font-bold text-[#F5B700] hover:bg-white/15 shrink-0"
          >
            <Phone className="h-3.5 w-3.5" />
            Call Shop
          </a>
        </div>

        {/* 1-Tap Duty Toggle */}
        <button
          type="button"
          onClick={toggleDutyStatus}
          className={`w-full min-h-[46px] flex items-center justify-between rounded-xl px-4 py-2.5 text-sm font-extrabold transition ${
            myDriverDoc?.available
              ? 'bg-emerald-600 text-white active:bg-emerald-700'
              : 'bg-white/10 text-slate-200 border border-white/15 active:bg-white/20'
          }`}
        >
          <span className="flex items-center gap-2">
            <Power className="h-4 w-4" />
            {myDriverDoc?.available ? 'ON DUTY · Ready for Runs' : 'OFF DUTY · Tap to Go Online'}
          </span>
          <span className="rounded-full bg-black/20 px-2.5 py-0.5 text-[11px] font-bold uppercase">
            {myDriverDoc?.available ? 'Online' : 'Offline'}
          </span>
        </button>

        {/* Simple Active vs Completed Switcher */}
        <div className="grid grid-cols-2 gap-1.5 rounded-xl bg-white/10 p-1 text-xs font-bold">
          <button
            type="button"
            onClick={() => setActiveTab('active')}
            className={`rounded-lg py-2 transition ${
              activeTab === 'active'
                ? 'bg-[#F5B700] text-[#0B162C]'
                : 'text-slate-200 hover:text-white'
            }`}
          >
            Active Runs ({activeRuns.length})
          </button>
          <button
            type="button"
            onClick={() => setActiveTab('completed')}
            className={`rounded-lg py-2 transition ${
              activeTab === 'completed'
                ? 'bg-[#F5B700] text-[#0B162C]'
                : 'text-slate-200 hover:text-white'
            }`}
          >
            Delivered ({completedRuns.length})
          </button>
        </div>
      </div>

      {/* Delivery Run Cards */}
      {shownRuns.length === 0 ? (
        <div className="rounded-2xl border border-slate-200 bg-white p-8 text-center space-y-2 shadow-xs">
          <Truck className="h-10 w-10 mx-auto text-slate-300" />
          <p className="font-display text-base font-bold text-[#0B162C]">
            {activeTab === 'active' ? 'No Active Deliveries Right Now' : 'No Completed Runs Yet'}
          </p>
          <p className="text-xs text-slate-500 max-w-xs mx-auto">
            {activeTab === 'active'
              ? 'Stay On Duty — when the kitchen sends you a delivery, all pickup timings, items, and maps appear here automatically.'
              : 'Completed deliveries will show up here for your reference.'}
          </p>
        </div>
      ) : (
        <div className="space-y-4">
          {shownRuns.map((del) => {
            const linkedOrder = orders.find((o) => o.id === del.orderId);
            const timing = getDeliveryTimings(
              del,
              linkedOrder,
              publicSettings.defaultPrepTimeMins || 18,
              nowMs
            );

            const googleMapsUrl = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(
              shopAddress
            )}&destination=${encodeURIComponent(del.deliveryAddress)}`;
            const appleMapsUrl = `https://maps.apple.com/?daddr=${encodeURIComponent(
              del.deliveryAddress
            )}&dirflg=d`;

            const custPhoneClean = (del.customerPhone || linkedOrder?.customerPhone || '').replace(
              /\s+/g,
              ''
            );
            const smsBody = encodeURIComponent(
              `Hi ${del.customerName || 'there'}, this is your delivery partner from The Egg Town Brisbane. I'm heading your way with Order #${del.orderNumber} (est. arrival ~${timing.estDropTime}).`
            );

            const balanceDue = linkedOrder
              ? roundMoney(Math.max(0, linkedOrder.total - linkedOrder.paidAmount))
              : 0;
            const isPaid = linkedOrder ? balanceDue <= 0.01 || linkedOrder.paymentStatus === 'paid' : true;

            const statusBadge =
              del.status === 'delivered'
                ? 'bg-emerald-600 text-white'
                : del.status === 'out_for_delivery'
                ? 'bg-blue-600 text-white'
                : del.status === 'picked_up'
                ? 'bg-indigo-600 text-white'
                : del.status === 'assigned'
                ? 'bg-[#F5B700] text-[#0B162C]'
                : 'bg-slate-200 text-slate-700';

            return (
              <div
                key={del.id}
                className="rounded-2xl border border-slate-200 bg-white overflow-hidden shadow-sm"
              >
                {/* Card Top Strip: Order # + Status + Elapsed */}
                <div className="bg-[#0B162C] px-4 py-3 text-white flex items-center justify-between gap-2">
                  <div className="flex items-center gap-2.5 min-w-0">
                    <span className="font-mono text-lg font-extrabold text-[#F5B700]">
                      #{del.orderNumber}
                    </span>
                    <span className={`rounded-md px-2 py-0.5 text-[10px] font-extrabold uppercase ${statusBadge}`}>
                      {del.status.replace(/_/g, ' ')}
                    </span>
                  </div>
                  <span className="inline-flex items-center gap-1 text-xs font-mono font-bold text-slate-200 shrink-0 tabular-nums">
                    <Clock className="h-3.5 w-3.5 text-[#F5B700]" />
                    {timing.elapsedMins}m ago
                  </span>
                </div>

                <div className="p-4 space-y-3.5">
                  {/* 1. TIMINGS BLOCK (Clear at-a-glance schedule for DP) */}
                  <div className="rounded-xl bg-[#FFF8ED] border border-amber-200/80 p-3 space-y-2">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-[11px] font-extrabold uppercase tracking-wider text-[#0B162C] flex items-center gap-1.5">
                        <Clock className="h-3.5 w-3.5 text-[#B91C1C]" />
                        Delivery Timings
                      </span>
                      <span
                        className={`rounded-md px-2 py-0.5 text-[10px] font-extrabold ${
                          timing.kitchenReady
                            ? 'bg-emerald-600 text-white'
                            : 'bg-amber-200 text-[#0B162C]'
                        }`}
                      >
                        {timing.kitchenLabel}
                      </span>
                    </div>

                    <div className="grid grid-cols-3 gap-2 pt-1 text-center">
                      <div className="rounded-lg bg-white border border-slate-200/80 py-1.5 px-1">
                        <p className="text-[10px] font-semibold text-slate-500">Ordered</p>
                        <p className="font-mono text-xs font-extrabold text-[#0B162C] tabular-nums">
                          {timing.placedTime}
                        </p>
                      </div>
                      <div className="rounded-lg bg-white border border-slate-200/80 py-1.5 px-1">
                        <p className="text-[10px] font-semibold text-slate-500">
                          {timing.scheduledFor ? 'Scheduled' : 'Est. Ready'}
                        </p>
                        <p className="font-mono text-xs font-extrabold text-[#B91C1C] tabular-nums">
                          {timing.scheduledFor || timing.estReadyTime}
                        </p>
                      </div>
                      <div className="rounded-lg bg-white border border-slate-200/80 py-1.5 px-1">
                        <p className="text-[10px] font-semibold text-slate-500">Est. Drop</p>
                        <p className="font-mono text-xs font-extrabold text-emerald-700 tabular-nums">
                          ~{timing.estDropTime}
                        </p>
                      </div>
                    </div>
                  </div>

                  {/* 2. PICKUP & DROP-OFF DETAILS */}
                  <div className="space-y-2.5 text-sm">
                    <div className="flex items-start gap-2.5 text-xs text-slate-600">
                      <Store className="h-4 w-4 text-[#F5B700] shrink-0 mt-0.5" />
                      <div>
                        <span className="font-bold text-[#0B162C]">Pickup:</span> The Egg Town Brisbane · 288 Musgrave Rd, Coopers Plains
                      </div>
                    </div>

                    <div className="rounded-xl border border-slate-200 bg-slate-50 p-3 space-y-1.5">
                      <div className="flex items-start justify-between gap-2">
                        <div className="flex items-start gap-2 min-w-0">
                          <MapPin className="h-4 w-4 text-[#B91C1C] shrink-0 mt-0.5" />
                          <div className="min-w-0">
                            <p className="text-sm font-extrabold text-[#0B162C]">
                              {del.customerName || linkedOrder?.customerName || 'Customer'}
                            </p>
                            <p className="text-xs font-medium text-slate-700 leading-snug mt-0.5">
                              {del.deliveryAddress}
                            </p>
                          </div>
                        </div>
                        {del.distanceKm != null && (
                          <span className="shrink-0 rounded-lg bg-white border border-slate-200 px-2 py-1 font-mono text-[11px] font-bold text-[#0B162C] tabular-nums">
                            {del.distanceKm.toFixed(1)} km · ~{timing.estDriveMins}m
                          </span>
                        )}
                      </div>

                      {/* 1-Tap Maps & Call/SMS Buttons (iPhone + Android Friendly) */}
                      <div className="grid grid-cols-2 sm:grid-cols-4 gap-2 pt-2">
                        <a
                          href={appleMapsUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#0B162C] px-2.5 py-2 text-xs font-bold text-[#F5B700] active:opacity-90"
                        >
                          <Navigation className="h-3.5 w-3.5 shrink-0" />
                          Apple Maps
                        </a>
                        <a
                          href={googleMapsUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-xs font-bold text-[#0B162C] active:bg-slate-100"
                        >
                          <Navigation className="h-3.5 w-3.5 shrink-0 text-blue-600" />
                          Google Maps
                        </a>
                        {custPhoneClean && (
                          <>
                            <a
                              href={`tel:${custPhoneClean}`}
                              className="min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-2.5 py-2 text-xs font-bold text-white active:bg-emerald-700"
                            >
                              <Phone className="h-3.5 w-3.5 shrink-0" />
                              Call
                            </a>
                            <a
                              href={`sms:${custPhoneClean}?body=${smsBody}`}
                              className="min-h-[42px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-2.5 py-2 text-xs font-bold text-slate-700 active:bg-slate-100"
                            >
                              <MessageSquare className="h-3.5 w-3.5 shrink-0" />
                              SMS ETA
                            </a>
                          </>
                        )}
                      </div>
                    </div>
                  </div>

                  {/* 3. PAYMENT CHECK + BAG ITEMS */}
                  <div className="space-y-2">
                    <div
                      className={`rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2 text-xs font-extrabold ${
                        isPaid
                          ? 'bg-emerald-50 border border-emerald-200 text-emerald-800'
                          : 'bg-red-50 border border-red-200 text-red-800'
                      }`}
                    >
                      <span className="flex items-center gap-1.5">
                        <CreditCard className="h-4 w-4 shrink-0" />
                        {isPaid
                          ? 'PAID ONLINE — Do Not Collect Cash'
                          : `COLLECT PAYMENT AT DOOR: ${formatAUD(balanceDue)}`}
                      </span>
                      {linkedOrder && (
                        <span className="font-mono tabular-nums">{formatAUD(linkedOrder.total)}</span>
                      )}
                    </div>

                    {linkedOrder && linkedOrder.items.length > 0 && (
                      <div className="rounded-xl border border-slate-200 p-3 space-y-1.5">
                        <p className="text-[11px] font-bold uppercase tracking-wider text-slate-500 flex items-center gap-1.5">
                          <Utensils className="h-3.5 w-3.5 text-[#0B162C]" />
                          Bag Check ({linkedOrder.items.reduce((s, i) => s + i.quantity, 0)} items)
                        </p>
                        <div className="divide-y divide-slate-100 text-xs">
                          {linkedOrder.items.map((item) => (
                            <div key={item.lineId} className="py-1 flex items-start justify-between gap-2">
                              <span className="text-slate-800">
                                <strong className="font-mono text-[#0B162C]">{item.quantity}×</strong>{' '}
                                {item.productName}
                                {item.addons?.length
                                  ? ` (+${item.addons.map((a) => a.name).join(', ')})`
                                  : ''}
                              </span>
                            </div>
                          ))}
                        </div>
                        {linkedOrder.notes && (
                          <p className="rounded-lg bg-amber-50 border border-amber-200 px-2.5 py-1.5 text-xs text-amber-900 font-medium">
                            <strong>Order Note:</strong> {linkedOrder.notes}
                          </p>
                        )}
                      </div>
                    )}
                  </div>

                  {/* 4. SIMPLE 1-TAP STEP PROGRESS */}
                  {del.status !== 'delivered' && del.status !== 'failed' ? (
                    <div className="space-y-2.5 pt-2 border-t border-slate-100">
                      {del.status === 'out_for_delivery' && (
                        <div className="space-y-2">
                          <p className="text-[11px] font-bold text-slate-600">
                            Quick Drop-Off Note (optional):
                          </p>
                          <div className="flex flex-wrap gap-1.5">
                            {QUICK_PROOF_CHIPS.map((chip) => (
                              <button
                                key={chip}
                                type="button"
                                onClick={() => setProofInput((p) => ({ ...p, [del.id]: chip }))}
                                className={`rounded-lg px-2.5 py-1.5 text-[11px] font-bold border transition ${
                                  (proofInput[del.id] ?? del.proofOfDeliveryNote) === chip
                                    ? 'bg-[#0B162C] text-[#F5B700] border-[#0B162C]'
                                    : 'bg-slate-50 border-slate-200 text-slate-700'
                                }`}
                              >
                                {chip}
                              </button>
                            ))}
                          </div>
                          <input
                            type="text"
                            value={proofInput[del.id] ?? del.proofOfDeliveryNote ?? ''}
                            onChange={(e) =>
                              setProofInput((p) => ({ ...p, [del.id]: e.target.value }))
                            }
                            placeholder="Recipient name or drop-off note..."
                            className="w-full rounded-xl border border-slate-300 px-3 py-2 text-xs"
                          />
                        </div>
                      )}

                      {del.status !== 'out_for_delivery' && (
                        <input
                          type="text"
                          value={driverNotes[del.id] ?? del.deliveryNotes ?? ''}
                          onChange={(e) =>
                            setDriverNotes((p) => ({ ...p, [del.id]: e.target.value }))
                          }
                          placeholder="Add quick delivery note (optional)..."
                          className="w-full rounded-xl border border-slate-200 bg-slate-50 px-3 py-2 text-xs"
                        />
                      )}

                      {(del.status === 'assigned' || del.status === 'unassigned') && (
                        <button
                          type="button"
                          disabled={updatingId === del.id}
                          onClick={() => advanceRunStatus(del, 'picked_up')}
                          className="w-full min-h-[48px] flex items-center justify-center gap-2 rounded-xl bg-[#F5B700] py-3 text-sm font-extrabold text-[#0B162C] active:scale-[0.99] disabled:opacity-50 transition shadow-sm"
                        >
                          <PackageCheck className="h-5 w-5" />
                          {updatingId === del.id ? 'Updating...' : '1. Confirm Picked Up from Kitchen'}
                        </button>
                      )}

                      {del.status === 'picked_up' && (
                        <button
                          type="button"
                          disabled={updatingId === del.id}
                          onClick={() => advanceRunStatus(del, 'out_for_delivery')}
                          className="w-full min-h-[48px] flex items-center justify-center gap-2 rounded-xl bg-blue-600 py-3 text-sm font-extrabold text-white active:scale-[0.99] disabled:opacity-50 transition shadow-sm"
                        >
                          <Truck className="h-5 w-5" />
                          {updatingId === del.id ? 'Updating...' : '2. Start Delivery (On The Way)'}
                        </button>
                      )}

                      {del.status === 'out_for_delivery' && (
                        <button
                          type="button"
                          disabled={updatingId === del.id}
                          onClick={() => advanceRunStatus(del, 'delivered')}
                          className="w-full min-h-[48px] flex items-center justify-center gap-2 rounded-xl bg-emerald-600 py-3 text-sm font-extrabold text-white active:scale-[0.99] disabled:opacity-50 transition shadow-sm"
                        >
                          <CheckCircle2 className="h-5 w-5" />
                          {updatingId === del.id ? 'Completing...' : '3. Mark Delivered'}
                        </button>
                      )}
                    </div>
                  ) : (
                    <div className="rounded-xl bg-emerald-50 border border-emerald-200 px-3.5 py-2.5 text-xs text-emerald-800 flex items-center justify-between gap-2">
                      <span className="flex items-center gap-1.5 font-bold">
                        <CheckCircle2 className="h-4 w-4 shrink-0" />
                        Completed {del.proofOfDeliveryNote ? `· ${del.proofOfDeliveryNote}` : ''}
                      </span>
                      <span className="font-mono text-[11px] shrink-0">
                        {formatBrisbaneTime(del.updatedAt)}
                      </span>
                    </div>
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
