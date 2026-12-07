import React, { useMemo, useState } from 'react';
import {
  CheckCircle2,
  Clock,
  Copy,
  Download,
  MapPin,
  MessageSquare,
  Navigation,
  Phone,
  Printer,
  Send,
  Share2,
  Smartphone,
  Truck,
  UserCheck,
  X,
} from 'lucide-react';
import { doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { useApp } from '../contexts/AppContext';
import {
  formatAUD,
  formatBrisbaneDateTime,
  formatBrisbaneTime,
  roundMoney,
  toDate,
} from '../lib/calculations';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { cleanPayload } from '../lib/firestoreOps';
import {
  buildDeliverySlipPrintHtml,
  downloadPdfDocument,
  generateDeliverySlipPdf,
  printDocumentHtml,
} from '../lib/printPdfService';
import { DeliveryAssignment, Order } from '../types';

function formatClock(ms: number): string {
  return new Intl.DateTimeFormat('en-AU', {
    timeZone: 'Australia/Brisbane',
    hour: 'numeric',
    minute: '2-digit',
    hour12: true,
  }).format(new Date(ms));
}

export const DeliveriesView: React.FC<{ portalMode?: boolean }> = ({ portalMode = false }) => {
  const {
    deliveries,
    drivers,
    users,
    orders,
    publicSettings,
    privateSettings,
    userAccount,
    isPosStaff,
    setActiveSection,
    addToast,
  } = useApp();

  const mergedPrintSettings = useMemo(
    () => ({
      ...publicSettings,
      printerConfig: privateSettings?.printerConfig ?? publicSettings.printerConfig,
    }),
    [publicSettings, privateSettings]
  );

  const handlePrintDeliverySlip = async (del: DeliveryAssignment, linkedOrder?: Order) => {
    const htmlBody = buildDeliverySlipPrintHtml({
      delivery: del,
      order: linkedOrder ?? null,
      settings: mergedPrintSettings,
    });
    const res = await printDocumentHtml({
      title: `Delivery Slip #${del.orderNumber}`,
      htmlBody,
      paperSize: mergedPrintSettings.printerConfig?.defaultPaperSize === '58mm' ? '58mm' : '80mm',
      marginMm: mergedPrintSettings.printerConfig?.printableMarginMm ?? 3,
      copies: mergedPrintSettings.printerConfig?.receiptCopies ?? 1,
      localBridgeUrl: mergedPrintSettings.printerConfig?.localBridgeUrl,
    });
    addToast(res.ok ? 'success' : 'warning', res.message);
  };

  const handleDownloadDeliverySlipPdf = async (del: DeliveryAssignment, linkedOrder?: Order) => {
    try {
      const { doc: pdfDoc, filename } = await generateDeliverySlipPdf({
        delivery: del,
        order: linkedOrder ?? null,
        settings: mergedPrintSettings,
      });
      const res = downloadPdfDocument(pdfDoc, filename);
      addToast(res.ok ? 'success' : 'warning', res.message);
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Failed to generate delivery slip PDF.');
    }
  };

  const [proofInput, setProofInput] = useState<Record<string, string>>({});
  const [driverNotes, setDriverNotes] = useState<Record<string, string>>({});
  const [selectedDriverForDelivery, setSelectedDriverForDelivery] = useState<Record<string, string>>({});
  const [sharingDelivery, setSharingDelivery] = useState<DeliveryAssignment | null>(null);
  const [dpPhoneInput, setDpPhoneInput] = useState('');

  const myDriverDoc = useMemo(
    () => drivers.find((d) => d.uid === userAccount?.uid) || null,
    [drivers, userAccount]
  );

  // Merge driver profiles from /drivers and staff with role==='driver'
  const availableDrivers = useMemo(() => {
    const map = new Map<string, { uid: string; name: string; available: boolean; phone?: string }>();
    for (const d of drivers) {
      map.set(d.uid, { uid: d.uid, name: d.name, available: d.available, phone: d.phone });
    }
    for (const u of users.filter((x) => x.role === 'driver' && x.status === 'active')) {
      if (!map.has(u.uid)) {
        map.set(u.uid, {
          uid: u.uid,
          name: u.displayName,
          available: Boolean(u.driverAvailable ?? true),
          phone: u.phone,
        });
      }
    }
    return Array.from(map.values());
  }, [drivers, users]);

  const marketplaceDeliveries = useMemo(
    () =>
      orders.filter(
        (o) => o.orderType === 'delivery' && (o.source === 'ubereats' || o.source === 'doordash')
      ),
    [orders]
  );

  const visibleDeliveries = useMemo(() => {
    if (portalMode && userAccount?.role === 'driver') {
      return deliveries.filter((d) => d.driverId === userAccount.uid);
    }
    return deliveries;
  }, [deliveries, portalMode, userAccount]);

  const buildDPDispatchMessage = (del: DeliveryAssignment, linkedOrder?: Order) => {
    const prepMins = linkedOrder?.prepTimeMins ?? publicSettings.defaultPrepTimeMins ?? 18;
    const createdMs = toDate(linkedOrder?.createdAt ?? del.createdAt).getTime();
    const estReadyTime = formatClock(createdMs + prepMins * 60_000);
    const estDriveMins = del.distanceKm ? Math.max(5, Math.round(del.distanceKm * 2.2 + 3)) : 12;
    const estDropTime = formatClock(
      Math.max(Date.now(), createdMs + prepMins * 60_000) + estDriveMins * 60_000
    );

    const balanceDue = linkedOrder
      ? roundMoney(Math.max(0, linkedOrder.total - linkedOrder.paidAmount))
      : 0;
    const paymentLine =
      !linkedOrder || balanceDue <= 0.01 || linkedOrder.paymentStatus === 'paid'
        ? 'PAID ONLINE (Do not collect cash)'
        : `COLLECT AT DOOR: ${formatAUD(balanceDue)}`;

    const itemsLine = linkedOrder?.items?.length
      ? linkedOrder.items.map((i) => `${i.quantity}x ${i.productName}`).join(', ')
      : 'Check counter bag';

    const appleMaps = `https://maps.apple.com/?daddr=${encodeURIComponent(del.deliveryAddress)}&dirflg=d`;
    const googleMaps = `https://www.google.com/maps/dir/?api=1&destination=${encodeURIComponent(
      del.deliveryAddress
    )}`;
    const dpAppLink =
      typeof window !== 'undefined' ? `${window.location.origin}/?view=dp` : '';

    return [
      `THE EGG TOWN BRISBANE — DELIVERY #${del.orderNumber}`,
      `Pickup: 288 Musgrave Rd, Coopers Plains`,
      `Ordered: ${formatBrisbaneTime(linkedOrder?.createdAt ?? del.createdAt)} | Pickup Ready: ${
        linkedOrder && ['ready', 'out_for_delivery'].includes(linkedOrder.status)
          ? 'READY NOW'
          : `~${estReadyTime}`
      }${linkedOrder?.scheduledFor ? ` | Scheduled: ${linkedOrder.scheduledFor}` : ''}`,
      `Est. Drop-Off: ~${estDropTime}${del.distanceKm ? ` (${del.distanceKm.toFixed(1)} km)` : ''}`,
      ``,
      `Customer: ${del.customerName || linkedOrder?.customerName || 'Customer'}`,
      `Phone: ${del.customerPhone || linkedOrder?.customerPhone || 'N/A'}`,
      `Address: ${del.deliveryAddress}`,
      `Items: ${itemsLine}`,
      `Payment: ${paymentLine}`,
      linkedOrder?.notes ? `Note: ${linkedOrder.notes}` : '',
      ``,
      `Apple Maps: ${appleMaps}`,
      `Google Maps: ${googleMaps}`,
      dpAppLink ? `Open DP App: ${dpAppLink}` : '',
    ]
      .filter(Boolean)
      .join('\n');
  };

  const openSendToDP = (del: DeliveryAssignment) => {
    const assignedDriver = availableDrivers.find((d) => d.uid === del.driverId);
    setDpPhoneInput(assignedDriver?.phone || '');
    setSharingDelivery(del);
  };

  const toggleMyAvailability = async () => {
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
      addToast('success', `Driver status updated to ${nextAvail ? 'Available' : 'Unavailable'}.`);
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `drivers/${userAccount.uid}`);
    }
  };

  const assignDriver = async (delivery: DeliveryAssignment) => {
    const driverUid = selectedDriverForDelivery[delivery.id];
    const drv = availableDrivers.find((d) => d.uid === driverUid);
    if (!drv) {
      addToast('warning', 'Choose a driver first.');
      return;
    }
    try {
      await updateDoc(doc(db, 'deliveries', delivery.id), {
        driverId: drv.uid,
        driverName: drv.name,
        status: 'assigned',
        updatedAt: serverTimestamp(),
      });
      await updateDoc(doc(db, 'orders', delivery.orderId), {
        driverId: drv.uid,
        driverName: drv.name,
        deliveryStatus: 'assigned',
        updatedAt: serverTimestamp(),
      });
      addToast('success', `Assigned #${delivery.orderNumber} to ${drv.name}.`);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `deliveries/${delivery.id}`);
    }
  };

  const updateDeliveryStatus = async (
    delivery: DeliveryAssignment,
    nextStatus: 'picked_up' | 'out_for_delivery' | 'delivered'
  ) => {
    try {
      await updateDoc(
        doc(db, 'deliveries', delivery.id),
        cleanPayload({
          status: nextStatus,
          deliveryNotes: driverNotes[delivery.id] ?? delivery.deliveryNotes,
          proofOfDeliveryNote: proofInput[delivery.id] ?? delivery.proofOfDeliveryNote,
          updatedAt: serverTimestamp(),
        })
      );
      await updateDoc(doc(db, 'orders', delivery.orderId), {
        deliveryStatus: nextStatus,
        status: nextStatus === 'delivered' ? 'completed' : 'out_for_delivery',
        updatedAt: serverTimestamp(),
      });
      addToast('success', `Delivery #${delivery.orderNumber} marked ${nextStatus.replace('_', ' ')}.`);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `deliveries/${delivery.id}`);
    }
  };

  const activeShareOrder = sharingDelivery
    ? orders.find((o) => o.id === sharingDelivery.orderId)
    : undefined;
  const activeShareMessage = sharingDelivery
    ? buildDPDispatchMessage(sharingDelivery, activeShareOrder)
    : '';

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-xl sm:text-2xl font-bold text-[#0B162C]">
            Delivery Dispatch &amp; DP Handover
          </h1>
          <p className="text-xs sm:text-sm text-slate-500">
            Assign drivers &amp; send live timings, address &amp; map links straight to the DP&apos;s phone
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => setActiveSection('driver_portal')}
            className="inline-flex items-center gap-2 rounded-xl bg-[#F5B700] px-4 py-2.5 text-xs font-extrabold text-[#0B162C] hover:bg-[#FFD13B] transition shadow-xs"
          >
            <Smartphone className="h-4 w-4" />
            Open DP App View
          </button>

          <button
            type="button"
            onClick={toggleMyAvailability}
            className={`inline-flex items-center gap-2 rounded-xl px-4 py-2.5 text-xs font-bold transition ${
              myDriverDoc?.available
                ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                : 'bg-[#0B162C] text-[#F5B700] hover:bg-[#132347]'
            }`}
          >
            <UserCheck className="h-4 w-4" />
            {myDriverDoc?.available ? 'Driver: Online' : 'Go Online as Driver'}
          </button>
        </div>
      </div>

      {/* Internal Restaurant Deliveries */}
      <div className="space-y-3">
        <h2 className="font-display text-base font-bold text-[#0B162C]">
          Internal Restaurant Deliveries ({visibleDeliveries.length})
        </h2>

        {visibleDeliveries.length === 0 ? (
          <div className="rounded-xl border border-slate-200 bg-white p-10 text-center text-sm text-slate-500">
            <Truck className="h-8 w-8 mx-auto mb-2 text-slate-300" />
            No internal delivery orders currently queued.
          </div>
        ) : (
          <div className="grid md:grid-cols-2 xl:grid-cols-3 gap-4">
            {visibleDeliveries.map((del) => {
              const linkedOrder = orders.find((o) => o.id === del.orderId);
              const prepMins = linkedOrder?.prepTimeMins ?? publicSettings.defaultPrepTimeMins ?? 18;
              const createdMs = toDate(linkedOrder?.createdAt ?? del.createdAt).getTime();
              const estReady = formatClock(createdMs + prepMins * 60_000);
              const balanceDue = linkedOrder
                ? roundMoney(Math.max(0, linkedOrder.total - linkedOrder.paidAmount))
                : 0;
              const isPaid = !linkedOrder || balanceDue <= 0.01 || linkedOrder.paymentStatus === 'paid';
              const navUrl = `https://www.google.com/maps/dir/?api=1&origin=${encodeURIComponent(
                '288 Musgrave Road, Coopers Plains, QLD 4108, Australia'
              )}&destination=${encodeURIComponent(del.deliveryAddress)}`;

              return (
                <div key={del.id} className="rounded-xl border border-slate-200 bg-white p-4 space-y-3">
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="font-mono text-base font-bold text-[#0B162C]">
                        #{del.orderNumber}
                      </span>
                      <p className="text-xs text-slate-500">{formatBrisbaneDateTime(del.createdAt)}</p>
                    </div>
                    <span
                      className={`text-xs font-bold uppercase ${
                        del.status === 'delivered'
                          ? 'text-emerald-700'
                          : del.status === 'out_for_delivery'
                          ? 'text-blue-700'
                          : 'text-amber-700'
                      }`}
                    >
                      {del.status.replace('_', ' ')}
                    </span>
                  </div>

                  {/* Quick Timing & Payment Strip */}
                  <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-[#FFF8ED] border border-amber-200/70 px-3 py-2 text-[11px]">
                    <span className="inline-flex items-center gap-1 font-bold text-[#0B162C]">
                      <Clock className="h-3.5 w-3.5 text-[#B91C1C]" />
                      {linkedOrder && ['ready', 'out_for_delivery'].includes(linkedOrder.status)
                        ? 'Kitchen Ready Now'
                        : `Est. Ready ~${estReady}`}
                    </span>
                    <span
                      className={`font-extrabold ${isPaid ? 'text-emerald-700' : 'text-[#B91C1C]'}`}
                    >
                      {isPaid ? 'PAID ONLINE' : `COLLECT ${formatAUD(balanceDue)}`}
                    </span>
                  </div>

                  <div className="space-y-1 text-xs text-slate-700">
                    <p className="font-semibold text-slate-900">{del.customerName || 'Customer'}</p>
                    {del.customerPhone && (
                      <p className="flex items-center gap-1.5">
                        <Phone className="h-3.5 w-3.5 text-slate-400" /> {del.customerPhone}
                      </p>
                    )}
                    <p className="flex items-start gap-1.5">
                      <MapPin className="h-3.5 w-3.5 text-slate-400 shrink-0 mt-0.5" />
                      {del.deliveryAddress}
                    </p>
                    <p className="text-slate-500 font-mono">
                      {del.distanceKm ? `${del.distanceKm.toFixed(1)} km · ` : ''}
                      Fee {formatAUD(del.deliveryFee ?? 0)}
                    </p>
                  </div>

                  {/* Admin Driver Assignment */}
                  {isPosStaff && del.status === 'unassigned' && (
                    <div className="flex gap-2 pt-2 border-t border-slate-100">
                      <select
                        value={selectedDriverForDelivery[del.id] || ''}
                        onChange={(e) =>
                          setSelectedDriverForDelivery((p) => ({ ...p, [del.id]: e.target.value }))
                        }
                        className="flex-1 rounded-lg border border-slate-300 px-2.5 py-2 text-xs bg-white"
                      >
                        <option value="">Assign Internal Driver...</option>
                        {availableDrivers.map((d) => (
                          <option key={d.uid} value={d.uid}>
                            {d.name} ({d.available ? 'Available' : 'Offline'})
                          </option>
                        ))}
                      </select>
                      <button
                        type="button"
                        onClick={() => assignDriver(del)}
                        className="rounded-lg bg-[#0B162C] px-3 py-2 text-xs font-bold text-[#F5B700]"
                      >
                        Assign
                      </button>
                    </div>
                  )}

                  <div className="flex items-center justify-between gap-2 pt-1">
                    <p className="text-xs text-slate-600 truncate">
                      DP:{' '}
                      <strong className="text-[#0B162C]">
                        {del.driverName || 'Unassigned'}
                      </strong>
                    </p>
                    <button
                      type="button"
                      onClick={() => openSendToDP(del)}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B162C] px-3 py-1.5 text-[11px] font-bold text-[#F5B700] hover:bg-[#132347] shrink-0"
                    >
                      <Send className="h-3.5 w-3.5" />
                      Send to DP Phone
                    </button>
                  </div>

                  {/* Delivery Slip Print & PDF Actions */}
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <button
                      type="button"
                      onClick={() => handlePrintDeliverySlip(del, linkedOrder)}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-50"
                    >
                      <Printer className="h-3.5 w-3.5" />
                      Print Slip
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadDeliverySlipPdf(del, linkedOrder)}
                      className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-slate-300 bg-slate-50 px-2.5 py-1.5 text-[11px] font-bold text-[#0B162C] hover:bg-slate-100"
                    >
                      <Download className="h-3.5 w-3.5" />
                      Download PDF
                    </button>
                  </div>

                  {/* Driver Actions */}
                  {del.status !== 'delivered' && (
                    <div className="space-y-2 pt-2 border-t border-slate-100 text-xs">
                      <input
                        type="text"
                        value={driverNotes[del.id] ?? del.deliveryNotes ?? ''}
                        onChange={(e) =>
                          setDriverNotes((p) => ({ ...p, [del.id]: e.target.value }))
                        }
                        placeholder="Delivery notes (e.g. gate code, left at porch)"
                        className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                      />
                      <input
                        type="text"
                        value={proofInput[del.id] ?? del.proofOfDeliveryNote ?? ''}
                        onChange={(e) =>
                          setProofInput((p) => ({ ...p, [del.id]: e.target.value }))
                        }
                        placeholder="Proof of delivery (recipient name / note)"
                        className="w-full rounded-lg border border-slate-200 px-2.5 py-1.5"
                      />

                      <div className="flex flex-wrap gap-2">
                        <a
                          href={navUrl}
                          target="_blank"
                          rel="noreferrer"
                          className="inline-flex items-center gap-1 rounded-lg border border-slate-300 px-3 py-2 font-semibold text-slate-700 hover:bg-slate-50"
                        >
                          <Navigation className="h-3.5 w-3.5" /> Maps
                        </a>

                        {del.status === 'assigned' && (
                          <button
                            type="button"
                            onClick={() => updateDeliveryStatus(del, 'picked_up')}
                            className="flex-1 rounded-lg bg-[#0B162C] py-2 font-bold text-[#F5B700]"
                          >
                            Confirm Pickup
                          </button>
                        )}
                        {del.status === 'picked_up' && (
                          <button
                            type="button"
                            onClick={() => updateDeliveryStatus(del, 'out_for_delivery')}
                            className="flex-1 rounded-lg bg-blue-600 py-2 font-bold text-white"
                          >
                            Out for Delivery
                          </button>
                        )}
                        {(del.status === 'out_for_delivery' || del.status === 'assigned') && (
                          <button
                            type="button"
                            onClick={() => updateDeliveryStatus(del, 'delivered')}
                            className="flex-1 inline-flex items-center justify-center gap-1 rounded-lg bg-emerald-600 py-2 font-bold text-white"
                          >
                            <CheckCircle2 className="h-3.5 w-3.5" /> Delivered
                          </button>
                        )}
                      </div>
                    </div>
                  )}

                  {del.status === 'delivered' && del.proofOfDeliveryNote && (
                    <p className="text-xs text-emerald-700 bg-emerald-50 rounded-lg p-2">
                      <strong>Proof of Delivery:</strong> {del.proofOfDeliveryNote}
                    </p>
                  )}
                </div>
              );
            })}
          </div>
        )}
      </div>

      {/* Separate Marketplace-Managed Deliveries Section */}
      {!portalMode && (
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <h2 className="font-display text-base font-bold text-[#0B162C]">
            Marketplace-Managed Deliveries (Uber Eats &amp; DoorDash — {marketplaceDeliveries.length})
          </h2>
          <p className="text-xs text-slate-500">
            Fulfilled by external marketplace couriers; excluded from internal driver assignments and direct delivery fees.
          </p>
          {marketplaceDeliveries.length === 0 ? (
            <p className="text-xs text-slate-400 py-3">No marketplace delivery orders recorded.</p>
          ) : (
            <div className="divide-y divide-slate-100 text-xs">
              {marketplaceDeliveries.map((o) => (
                <div key={o.id} className="py-2 flex items-center justify-between">
                  <div>
                    <span className="font-mono font-bold text-[#0B162C]">#{o.orderNumber}</span>
                    <span className="ml-2 uppercase font-semibold text-slate-600">{o.source}</span>
                    {o.externalOrderId && (
                      <span className="ml-2 text-slate-400">({o.externalOrderId})</span>
                    )}
                  </div>
                  <span className="uppercase font-semibold text-slate-700">{o.status}</span>
                </div>
              ))}
            </div>
          )}
        </div>
      )}

      {/* Send Delivery Details & Timings to DP Phone Modal */}
      {sharingDelivery && (
        <div
          className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/65 p-0 sm:p-4"
          onClick={() => setSharingDelivery(null)}
        >
          <div
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-lg rounded-t-2xl sm:rounded-2xl bg-white shadow-2xl overflow-hidden max-h-[92dvh] flex flex-col pb-safe"
          >
            <div className="bg-[#0B162C] px-4 sm:px-5 py-4 text-white flex items-center justify-between gap-2 shrink-0">
              <div>
                <h3 className="font-display text-base font-bold">
                  Send Delivery #{sharingDelivery.orderNumber} to DP Phone
                </h3>
                <p className="text-[11px] text-[#F5B700]">
                  Includes timings, address, items, payment check &amp; Apple/Google Maps links
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSharingDelivery(null)}
                className="p-2 rounded-lg hover:bg-white/10"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-4 sm:p-5 space-y-4 overflow-y-auto ios-scroll text-xs">
              <div>
                <label className="block font-bold text-[#0B162C] mb-1">
                  DP Mobile Number (optional — for direct SMS / WhatsApp)
                </label>
                <input
                  type="tel"
                  value={dpPhoneInput}
                  onChange={(e) => setDpPhoneInput(e.target.value)}
                  placeholder="e.g. 0412 345 678"
                  className="w-full rounded-xl border border-slate-300 px-3 py-2.5 text-sm"
                />
              </div>

              <div className="rounded-xl bg-[#FFF8ED] border border-slate-200 p-3 font-mono text-[11px] whitespace-pre-wrap text-slate-800 max-h-56 overflow-y-auto ios-scroll">
                {activeShareMessage}
              </div>

              <div className="grid grid-cols-2 gap-2.5">
                <a
                  href={`sms:${dpPhoneInput.replace(/\s+/g, '')}?body=${encodeURIComponent(
                    activeShareMessage
                  )}`}
                  className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#0B162C] px-3 py-2.5 font-extrabold text-[#F5B700] hover:bg-[#132347]"
                >
                  <MessageSquare className="h-4 w-4" />
                  Send SMS
                </a>
                <a
                  href={`https://wa.me/${dpPhoneInput
                    .replace(/[^\d+]/g, '')
                    .replace(/^0/, '61')}?text=${encodeURIComponent(activeShareMessage)}`}
                  target="_blank"
                  rel="noreferrer"
                  className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-emerald-600 px-3 py-2.5 font-extrabold text-white hover:bg-emerald-700"
                >
                  <Send className="h-4 w-4" />
                  WhatsApp DP
                </a>
                <button
                  type="button"
                  onClick={async () => {
                    try {
                      await navigator.clipboard.writeText(activeShareMessage);
                      addToast('success', 'Delivery details copied — paste to your DP!');
                    } catch {
                      addToast('info', 'Copy from the box above to share with your DP.');
                    }
                  }}
                  className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2.5 font-bold text-[#0B162C] hover:bg-slate-50"
                >
                  <Copy className="h-4 w-4" />
                  Copy Details
                </button>
                <button
                  type="button"
                  onClick={async () => {
                    if (navigator.share) {
                      try {
                        await navigator.share({
                          title: `Egg Town Delivery #${sharingDelivery.orderNumber}`,
                          text: activeShareMessage,
                        });
                      } catch {
                        // User dismissed native share sheet
                      }
                    } else {
                      try {
                        await navigator.clipboard.writeText(activeShareMessage);
                        addToast('success', 'Delivery details copied to clipboard.');
                      } catch {
                        addToast('info', 'Use SMS, WhatsApp, or Copy above.');
                      }
                    }
                  }}
                  className="min-h-[44px] inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#F5B700] px-3 py-2.5 font-extrabold text-[#0B162C] hover:bg-[#FFD13B]"
                >
                  <Share2 className="h-4 w-4" />
                  Share Sheet
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
