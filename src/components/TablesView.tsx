import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowRightLeft,
  Ban,
  CheckCircle2,
  Clock,
  CreditCard,
  Download,
  FileText,
  GitMerge,
  History,
  Lock,
  Plus,
  Printer,
  QrCode,
  RefreshCw,
  ShoppingCart,
  Sparkles,
  Split,
  Trash2,
  Users,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import QRCode from 'qrcode';
import { deleteDoc, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { useApp } from '../contexts/AppContext';
import { formatAUD, generateId } from '../lib/calculations';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import {
  cleanPayload,
  markTableCleanedAtomic,
  updateTableQrConfig,
} from '../lib/firestoreOps';
import {
  buildTableQrPrintHtml,
  downloadPdfDocument,
  generateTableBillPdf,
  generateTableQrPdf,
  printDocumentHtml,
} from '../lib/printPdfService';
import {
  buildTableQrUrl,
  computeTableLiveSummary,
  formatKitchenStatusLabel,
  formatOccupancyDuration,
  formatSourceLabel,
  getOrderOutstanding,
  isOrderUnassignedDineIn,
  TABLE_STATUS_META,
  TableLiveSummary,
} from '../lib/tableSessionHelpers';
import { DiningTable, Order, TableStatus } from '../types';
import { AssignTableModal } from './AssignTableModal';
import { ReceiptModal } from './ReceiptModal';
import {
  CloseTableModal,
  MergeTablesModal,
  TableOrderHistoryModal,
  TablePaymentModal,
  TransferTableModal,
} from './TableActionModals';

const ALL_STATUSES: TableStatus[] = [
  'available',
  'occupied',
  'reserved',
  'awaiting_payment',
  'requires_cleaning',
  'disabled',
];

export const TablesView: React.FC = () => {
  const {
    tables,
    orders,
    tableSessions,
    payments,
    publicSettings,
    privateSettings,
    userAccount,
    environment,
    isManagerOrOwner,
    setActiveTableForPos,
    setActiveSection,
    setPosInitialTab,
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
  const [statusFilter, setStatusFilter] = useState<'all' | TableStatus>('all');
  const [showCreateModal, setShowCreateModal] = useState(false);
  const [tableNumber, setTableNumber] = useState('');
  const [tableLabel, setTableLabel] = useState('');
  const [capacity, setCapacity] = useState(4);
  const [zone, setZone] = useState('Main Dining');

  const [selectedTableId, setSelectedTableId] = useState<string | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [reserveName, setReserveName] = useState('');
  const [reserveTime, setReserveTime] = useState('');
  const [qrBusy, setQrBusy] = useState(false);

  // Action Modals
  const [assigningOrder, setAssigningOrder] = useState<Order | null>(null);
  const [showTransferModal, setShowTransferModal] = useState(false);
  const [showMergeModal, setShowMergeModal] = useState(false);
  const [paymentModalMode, setPaymentModalMode] = useState<'full' | 'split' | null>(null);
  const [showCloseModal, setShowCloseModal] = useState(false);
  const [showHistoryModal, setShowHistoryModal] = useState(false);
  const [receiptTableSummary, setReceiptTableSummary] = useState<TableLiveSummary | null>(null);

  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);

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
        nowMs,
      })
    );
  }, [tables, orders, tableSessions, payments, nowMs]);

  const unassignedDineInOrders = useMemo(
    () => orders.filter((o) => isOrderUnassignedDineIn(o)),
    [orders]
  );

  const statusCounts = useMemo(() => {
    const counts: Record<TableStatus, number> = {
      available: 0,
      occupied: 0,
      reserved: 0,
      awaiting_payment: 0,
      requires_cleaning: 0,
      disabled: 0,
    };
    for (const s of tableSummaries) {
      counts[s.effectiveStatus]++;
    }
    return counts;
  }, [tableSummaries]);

  const visibleSummaries = useMemo(
    () =>
      statusFilter === 'all'
        ? tableSummaries
        : tableSummaries.filter((s) => s.effectiveStatus === statusFilter),
    [tableSummaries, statusFilter]
  );

  const selectedSummary: TableLiveSummary | null = useMemo(
    () => (selectedTableId ? tableSummaries.find((s) => s.table.id === selectedTableId) ?? null : null),
    [selectedTableId, tableSummaries]
  );

  const selectedTable: DiningTable | null = selectedSummary?.table ?? null;

  useEffect(() => {
    if (!selectedTable) {
      setQrDataUrl('');
      return;
    }
    const url = buildTableQrUrl(window.location.origin, selectedTable);
    QRCode.toDataURL(url, { width: 280, margin: 2, color: { dark: '#0B162C', light: '#FFFFFF' } })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(''));
  }, [selectedTable]);

  const handleCreateTable = async () => {
    if (!tableNumber.trim() || !isManagerOrOwner) return;
    const normalizedNum = tableNumber.trim().toUpperCase();
    const id = generateId('tbl');
    const col = tables.length % 4;
    const row = Math.floor(tables.length / 4);
    try {
      await setDoc(
        doc(db, 'tables', id),
        cleanPayload({
          tableNumber: normalizedNum,
          label: tableLabel.trim() || `Table ${normalizedNum}`,
          capacity,
          status: 'available',
          zone: zone.trim() || 'Main Dining',
          x: col,
          y: row,
          qrToken: generateId('qr'),
          qrVersion: 1,
          qrEnabled: true,
          updatedAt: serverTimestamp(),
        })
      );
      addToast('success', `Table ${normalizedNum} added to floor plan with unique QR code.`);
      setTableNumber('');
      setTableLabel('');
      setShowCreateModal(false);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `tables/${id}`);
    }
  };

  const handleReserveTable = async (table: DiningTable) => {
    try {
      await updateDoc(
        doc(db, 'tables', table.id),
        cleanPayload({
          status: 'reserved',
          reservationName: reserveName.trim() || 'Reserved Guest',
          reservationTime: reserveTime.trim() || '',
          updatedAt: serverTimestamp(),
        })
      );
      addToast('success', `Table ${table.tableNumber} marked Reserved.`);
      setReserveName('');
      setReserveTime('');
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `tables/${table.id}`);
    }
  };

  const handleClearReservation = async (table: DiningTable) => {
    try {
      await updateDoc(
        doc(db, 'tables', table.id),
        cleanPayload({
          status: 'available',
          reservationName: '',
          reservationTime: '',
          updatedAt: serverTimestamp(),
        })
      );
      addToast('success', `Table ${table.tableNumber} returned to Available.`);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `tables/${table.id}`);
    }
  };

  const handleToggleTableDisabled = async (summary: TableLiveSummary) => {
    if (!isManagerOrOwner) return;
    if (summary.activeOrders.length > 0) {
      addToast('warning', 'Close or transfer active orders before disabling this table.');
      return;
    }
    const nextStatus: TableStatus = summary.effectiveStatus === 'disabled' ? 'available' : 'disabled';
    try {
      await updateDoc(
        doc(db, 'tables', summary.table.id),
        cleanPayload({
          status: nextStatus,
          qrEnabled: nextStatus === 'disabled' ? false : true,
          updatedAt: serverTimestamp(),
        })
      );
      addToast(
        'info',
        `Table ${summary.table.tableNumber} ${nextStatus === 'disabled' ? 'disabled' : 'enabled'}.`
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `tables/${summary.table.id}`);
    }
  };

  const handleMarkCleaned = async (table: DiningTable) => {
    if (!userAccount) return;
    try {
      await markTableCleanedAtomic({ table, actor: userAccount, environment });
      addToast('success', `Table ${table.tableNumber} marked cleaned and Available.`);
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Failed to mark table cleaned.');
    }
  };

  const handleQrAction = async (table: DiningTable, action: 'regenerate' | 'disable' | 'enable') => {
    if (!userAccount || !isManagerOrOwner) return;
    setQrBusy(true);
    try {
      const res = await updateTableQrConfig({ table, action, actor: userAccount, environment });
      addToast(
        'success',
        action === 'regenerate'
          ? `Regenerated QR v${res.qrVersion} for Table ${table.tableNumber}. Previous QR links are now invalid.`
          : action === 'disable'
          ? `Disabled QR ordering for Table ${table.tableNumber}.`
          : `Enabled QR ordering for Table ${table.tableNumber}.`
      );
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'QR update failed.');
    } finally {
      setQrBusy(false);
    }
  };

  const handleDownloadQrCardPdf = async (table: DiningTable, dataUrl: string) => {
    if (!dataUrl) return;
    try {
      const qrUrl = buildTableQrUrl(window.location.origin, table);
      const { doc: pdfDoc, filename } = await generateTableQrPdf({
        table,
        qrDataUrl: dataUrl,
        qrUrl,
        settings: mergedPrintSettings,
      });
      const res = downloadPdfDocument(pdfDoc, filename);
      addToast(res.ok ? 'success' : 'warning', res.message);
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Failed to generate Table QR PDF.');
    }
  };

  const handlePrintQrCard = async (table: DiningTable, dataUrl: string) => {
    if (!dataUrl) return;
    const htmlBody = buildTableQrPrintHtml({
      table,
      qrDataUrl: dataUrl,
      settings: mergedPrintSettings,
    });
    const res = await printDocumentHtml({
      title: `Table ${table.tableNumber} QR Card`,
      htmlBody,
      paperSize: 'a4',
      marginMm: 6,
      copies: 1,
    });
    addToast(res.ok ? 'success' : 'warning', res.message);
  };

  const handlePrintCombinedBill = (summary: TableLiveSummary) => {
    if (summary.activeOrders.length === 0) return;
    setReceiptTableSummary(summary);
  };

  const handleDownloadTableBillPdf = async (summary: TableLiveSummary) => {
    if (summary.activeOrders.length === 0) return;
    try {
      const { doc: pdfDoc, filename } = await generateTableBillPdf({
        summary,
        settings: mergedPrintSettings,
        format: 'a4',
        environment,
        staffName: userAccount?.displayName,
      });
      const res = downloadPdfDocument(pdfDoc, filename);
      addToast(res.ok ? 'success' : 'warning', res.message);
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Failed to generate Table Bill PDF.');
    }
  };

  const handleDeleteTable = async (summary: TableLiveSummary) => {
    if (!isManagerOrOwner) return;
    if (summary.activeOrders.length > 0) {
      addToast('warning', 'Close or transfer active orders before deleting this table.');
      return;
    }
    try {
      await deleteDoc(doc(db, 'tables', summary.table.id));
      addToast('info', `Removed Table ${summary.table.tableNumber}.`);
      setSelectedTableId(null);
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `tables/${summary.table.id}`);
    }
  };

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#0B162C]">
            Floor Plan, Table Sessions &amp; QR Manager
          </h1>
          <p className="text-sm text-slate-500">
            Real-time dining statuses, active table bills, transfers, merges, bill PDFs &amp; table QR codes
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          {unassignedDineInOrders.length > 0 && (
            <button
              type="button"
              onClick={() => {
                setPosInitialTab('unassigned_dine_in');
                setActiveSection('pos');
              }}
              className="inline-flex items-center gap-1.5 rounded-xl bg-amber-500 px-3.5 py-2.5 text-xs font-extrabold text-slate-950 hover:bg-amber-400 shadow-sm"
            >
              <AlertTriangle className="h-4 w-4" />
              {unassignedDineInOrders.length} Unassigned Dine-In
            </button>
          )}
          {isManagerOrOwner && (
            <button
              type="button"
              onClick={() => setShowCreateModal(true)}
              className="inline-flex items-center gap-1.5 rounded-xl bg-[#0B162C] px-4 py-2.5 text-xs font-bold text-[#F5B700] hover:bg-[#132347]"
            >
              <Plus className="h-4 w-4" />
              Add Table
            </button>
          )}
        </div>
      </div>

      {/* Urgent Unassigned Website Dine-In Banner */}
      {unassignedDineInOrders.length > 0 && (
        <div className="rounded-2xl border-2 border-amber-300 bg-amber-50 p-4 space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex items-center gap-2">
              <AlertTriangle className="h-5 w-5 text-amber-700 shrink-0" />
              <div>
                <h2 className="text-sm font-extrabold text-amber-950">
                  Table Allocation Required ({unassignedDineInOrders.length} Website Dine-In Order
                  {unassignedDineInOrders.length > 1 ? 's' : ''})
                </h2>
                <p className="text-xs text-amber-800">
                  Kitchen can begin preparing immediately. Allocate each guest to a table to sync POS &amp; KDS.
                </p>
              </div>
            </div>
          </div>
          <div className="grid sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
            {unassignedDineInOrders.map((order) => (
              <div
                key={order.id}
                className="flex items-center justify-between gap-2 rounded-xl bg-white border border-amber-200 px-3.5 py-2.5 shadow-sm"
              >
                <div className="min-w-0">
                  <div className="flex items-center gap-1.5 flex-wrap">
                    <span className="font-mono text-xs font-black text-[#0B162C]">
                      #{order.orderNumber}
                    </span>
                    <span className="rounded bg-amber-100 px-1.5 py-0.5 text-[10px] font-extrabold text-amber-900 uppercase">
                      {formatSourceLabel(order.source)}
                    </span>
                  </div>
                  <p className="text-xs text-slate-600 truncate mt-0.5">
                    {order.customerName || 'Walk-in Guest'} · {order.items.length} item(s) ·{' '}
                    <strong className="text-slate-900">{formatAUD(order.total)}</strong>
                  </p>
                </div>
                <button
                  type="button"
                  onClick={() => setAssigningOrder(order)}
                  className="shrink-0 rounded-lg bg-[#0B162C] px-3 py-2 text-xs font-extrabold text-[#F5B700] hover:bg-[#132347]"
                >
                  Assign Table
                </button>
              </div>
            ))}
          </div>
        </div>
      )}

      {/* 6-Colour Status Legend & Filter Bar */}
      <div className="flex flex-wrap items-center gap-2 rounded-xl border border-slate-200 bg-white p-3">
        <button
          type="button"
          onClick={() => setStatusFilter('all')}
          className={`rounded-lg px-3 py-1.5 text-xs font-bold transition ${
            statusFilter === 'all'
              ? 'bg-[#0B162C] text-[#F5B700]'
              : 'bg-slate-100 text-slate-700 hover:bg-slate-200'
          }`}
        >
          All Tables ({tableSummaries.length})
        </button>
        {ALL_STATUSES.map((st) => {
          const meta = TABLE_STATUS_META[st];
          const active = statusFilter === st;
          return (
            <button
              key={st}
              type="button"
              onClick={() => setStatusFilter(active ? 'all' : st)}
              className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-xs font-bold transition ${
                active
                  ? 'border-[#0B162C] bg-[#0B162C] text-white'
                  : `${meta.badgeClass} hover:opacity-90`
              }`}
            >
              <span className={`h-2.5 w-2.5 rounded-full ${meta.dotClass}`} />
              {meta.label} ({statusCounts[st]})
            </button>
          );
        })}
      </div>

      {/* Real-Time Visual Floor Plan Grid */}
      {tableSummaries.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-12 text-center">
          <UtensilsCrossed className="h-10 w-10 mx-auto text-slate-400" />
          <h2 className="mt-3 font-display text-lg font-bold text-[#0B162C]">
            Configure Your Restaurant Floor Plan
          </h2>
          <p className="mt-1 text-sm text-slate-500 max-w-md mx-auto">
            Add your dining tables, seating capacities, and zones to enable live table session tracking and QR code ordering.
          </p>
          {isManagerOrOwner && (
            <button
              type="button"
              onClick={() => setShowCreateModal(true)}
              className="mt-5 inline-flex items-center gap-2 rounded-lg bg-[#F5B700] px-5 py-2.5 text-sm font-bold text-[#0B162C] hover:bg-[#FFD13B]"
            >
              <Plus className="h-4 w-4" />
              Create First Table
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 xl:grid-cols-5 gap-4">
          {visibleSummaries.map((summary) => {
            const t = summary.table;
            const meta = TABLE_STATUS_META[summary.effectiveStatus];
            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setSelectedTableId(t.id)}
                className={`text-left rounded-2xl border-2 p-4 transition-all hover:shadow-md active:scale-[0.99] flex flex-col justify-between min-h-[176px] ${meta.cardBorderClass} ${meta.cardBgClass}`}
              >
                <div>
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="font-mono text-xl font-black text-[#0B162C]">
                        Table {t.tableNumber}
                      </span>
                      <p className="text-[11px] font-medium text-slate-500">
                        {t.zone || 'Main Dining'}
                      </p>
                    </div>
                    <span
                      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-extrabold uppercase shrink-0 ${meta.badgeClass}`}
                    >
                      <span className={`h-1.5 w-1.5 rounded-full ${meta.dotClass}`} />
                      {meta.label}
                    </span>
                  </div>

                  <div className="mt-2 flex items-center justify-between text-xs text-slate-600 font-semibold">
                    <span className="inline-flex items-center gap-1">
                      <Users className="h-3.5 w-3.5" />
                      {t.capacity} seats
                    </span>
                    {summary.openedAtMs && summary.activeOrders.length > 0 && (
                      <span className="inline-flex items-center gap-1 text-slate-700 font-mono text-[11px]">
                        <Clock className="h-3 w-3" />
                        {formatOccupancyDuration(summary.occupancyMinutes)}
                      </span>
                    )}
                  </div>
                </div>

                <div className="mt-3 pt-2.5 border-t border-slate-200/80 space-y-1 text-xs">
                  {summary.mergedTables.length > 0 && (
                    <p className="text-[11px] font-bold text-indigo-700">
                      Merged with T{summary.mergedTables.map((m) => m.tableNumber).join(', T')}
                    </p>
                  )}
                  {t.mergedWith && (
                    <p className="text-[11px] font-bold text-indigo-700">
                      Merged into primary table
                    </p>
                  )}
                  {summary.activeOrders.length > 0 ? (
                    <>
                      <div className="flex items-center justify-between">
                        <span className="font-bold text-slate-800">
                          {summary.activeOrders.length} active order
                          {summary.activeOrders.length > 1 ? 's' : ''}
                        </span>
                        <span className="font-mono font-extrabold text-[#0B162C]">
                          {formatAUD(summary.totalBill)}
                        </span>
                      </div>
                      <div className="flex items-center justify-between text-[11px]">
                        <span className="text-slate-600 truncate max-w-[55%]">
                          {summary.customerNames[0] ||
                            summary.activeOrders.map((o) => `#${o.orderNumber}`).join(', ')}
                        </span>
                        <span
                          className={`font-mono font-extrabold ${
                            summary.outstandingBalance > 0.01 ? 'text-red-700' : 'text-emerald-700'
                          }`}
                        >
                          {summary.outstandingBalance > 0.01
                            ? `Due ${formatAUD(summary.outstandingBalance)}`
                            : 'PAID'}
                        </span>
                      </div>
                    </>
                  ) : summary.effectiveStatus === 'reserved' && t.reservationName ? (
                    <p className="font-semibold text-amber-900 truncate">
                      {t.reservationName} {t.reservationTime || ''}
                    </p>
                  ) : summary.effectiveStatus === 'requires_cleaning' ? (
                    <p className="font-bold text-purple-800">Tap to mark table cleaned</p>
                  ) : summary.effectiveStatus === 'disabled' ? (
                    <p className="font-semibold text-slate-500">Disabled from service</p>
                  ) : (
                    <div className="flex items-center justify-between text-[11px] text-slate-500">
                      <span>Ready for guests</span>
                      <span className="inline-flex items-center gap-1 font-semibold">
                        <QrCode className="h-3 w-3" />
                        {t.qrEnabled === false ? 'QR Off' : 'QR On'}
                      </span>
                    </div>
                  )}
                </div>
              </button>
            );
          })}
        </div>
      )}

      {/* Create Table Modal */}
      {showCreateModal && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/60 p-4">
          <div className="w-full max-w-md rounded-2xl bg-white p-5 space-y-4 shadow-2xl">
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-[#0B162C]">Add Dining Table</h3>
              <button type="button" onClick={() => setShowCreateModal(false)}>
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Table Number</label>
                <input
                  type="text"
                  value={tableNumber}
                  onChange={(e) => setTableNumber(e.target.value)}
                  placeholder="e.g. 1, 2, A1"
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
                />
              </div>
              <div>
                <label className="text-xs font-semibold text-slate-700 block mb-1">Seating Capacity</label>
                <input
                  type="number"
                  min="1"
                  max="24"
                  value={capacity}
                  onChange={(e) => setCapacity(parseInt(e.target.value, 10) || 4)}
                  className="w-full rounded-lg border border-slate-300 px-3 py-2 font-mono text-sm"
                />
              </div>
            </div>
            <div>
              <label className="text-xs font-semibold text-slate-700 block mb-1">Zone / Section</label>
              <input
                type="text"
                value={zone}
                onChange={(e) => setZone(e.target.value)}
                placeholder="Main Dining, Patio, Window..."
                className="w-full rounded-lg border border-slate-300 px-3 py-2 text-sm"
              />
            </div>
            <div className="flex justify-end gap-2 pt-2">
              <button
                type="button"
                onClick={() => setShowCreateModal(false)}
                className="rounded-lg border px-4 py-2 text-xs font-semibold"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCreateTable}
                className="rounded-lg bg-[#0B162C] px-4 py-2 text-xs font-bold text-[#F5B700]"
              >
                Save Table &amp; Generate QR
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Selected Table Live Management & QR Modal */}
      {selectedSummary && selectedTable && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/70 p-3 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-4xl max-h-[92dvh] flex flex-col rounded-2xl bg-white shadow-2xl border border-slate-200 overflow-hidden my-auto">
            {/* Modal Header */}
            <div className="flex items-start justify-between gap-3 bg-[#0B162C] px-5 py-4 text-white shrink-0">
              <div>
                <div className="flex items-center gap-2 flex-wrap">
                  <h3 className="font-display text-lg sm:text-xl font-extrabold">
                    Table {selectedTable.tableNumber}
                  </h3>
                  <span
                    className={`inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[11px] font-extrabold uppercase ${
                      TABLE_STATUS_META[selectedSummary.effectiveStatus].badgeClass
                    }`}
                  >
                    <span
                      className={`h-2 w-2 rounded-full ${
                        TABLE_STATUS_META[selectedSummary.effectiveStatus].dotClass
                      }`}
                    />
                    {TABLE_STATUS_META[selectedSummary.effectiveStatus].label}
                  </span>
                  {selectedSummary.openedAtMs && selectedSummary.activeOrders.length > 0 && (
                    <span className="inline-flex items-center gap-1 rounded-md bg-white/15 px-2 py-0.5 text-xs font-mono">
                      <Clock className="h-3.5 w-3.5 text-[#F5B700]" />
                      Seated {formatOccupancyDuration(selectedSummary.occupancyMinutes)}
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-300 mt-1">
                  {selectedTable.capacity} Seats · {selectedTable.zone || 'Main Dining'}
                  {selectedSummary.customerNames.length > 0
                    ? ` · Guest(s): ${selectedSummary.customerNames.join(', ')}`
                    : ''}
                  {selectedSummary.mergedTables.length > 0
                    ? ` · Merged: T${selectedSummary.mergedTables.map((m) => m.tableNumber).join(', T')}`
                    : ''}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setSelectedTableId(null)}
                className="rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            {/* Body */}
            <div className="p-5 overflow-y-auto grid lg:grid-cols-12 gap-5">
              {/* Left 7 cols: Active Session Orders & Table Actions */}
              <div className="lg:col-span-7 space-y-4">
                {/* Bill KPI strip */}
                <div className="grid grid-cols-3 gap-2.5">
                  <div className="rounded-xl border border-slate-200 bg-slate-50 p-3">
                    <p className="text-[10px] font-bold uppercase text-slate-500">Total Table Bill</p>
                    <p className="font-mono text-base font-black text-[#0B162C]">
                      {formatAUD(selectedSummary.totalBill)}
                    </p>
                  </div>
                  <div className="rounded-xl border border-emerald-200 bg-emerald-50/70 p-3">
                    <p className="text-[10px] font-bold uppercase text-emerald-700">Already Paid</p>
                    <p className="font-mono text-base font-black text-emerald-800">
                      {formatAUD(selectedSummary.paidAmount)}
                    </p>
                  </div>
                  <div className="rounded-xl border border-amber-200 bg-amber-50/70 p-3">
                    <p className="text-[10px] font-bold uppercase text-amber-800">Outstanding</p>
                    <p
                      className={`font-mono text-base font-black ${
                        selectedSummary.outstandingBalance > 0.01 ? 'text-red-700' : 'text-emerald-700'
                      }`}
                    >
                      {formatAUD(selectedSummary.outstandingBalance)}
                    </p>
                  </div>
                </div>

                {/* Primary POS & Cleaning Actions */}
                <div className="grid sm:grid-cols-2 gap-2.5">
                  {selectedSummary.effectiveStatus === 'requires_cleaning' ? (
                    <button
                      type="button"
                      onClick={() => handleMarkCleaned(selectedTable)}
                      className="sm:col-span-2 flex items-center justify-center gap-2 rounded-xl bg-purple-600 hover:bg-purple-700 py-3 text-sm font-extrabold text-white shadow-sm"
                    >
                      <Sparkles className="h-4 w-4" />
                      Mark Table Cleaned &amp; Available
                    </button>
                  ) : (
                    <button
                      type="button"
                      disabled={selectedSummary.effectiveStatus === 'disabled'}
                      onClick={() => {
                        setActiveTableForPos(selectedTable);
                        setPosInitialTab('new_order');
                        setSelectedTableId(null);
                        setActiveSection('pos');
                      }}
                      className="flex items-center justify-center gap-2 rounded-xl bg-[#F5B700] hover:bg-[#FFD13B] py-2.5 px-4 text-xs sm:text-sm font-extrabold text-[#0B162C] disabled:opacity-40"
                    >
                      <ShoppingCart className="h-4 w-4" />
                      {selectedSummary.activeOrders.length > 0
                        ? 'Open in POS / Add Items'
                        : 'Start Dine-In Order in POS'}
                    </button>
                  )}

                  {selectedSummary.activeOrders.length > 0 && (
                    <button
                      type="button"
                      disabled={selectedSummary.outstandingBalance <= 0.01}
                      onClick={() => setPaymentModalMode('full')}
                      className="flex items-center justify-center gap-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 py-2.5 px-4 text-xs sm:text-sm font-extrabold text-white disabled:opacity-40"
                    >
                      <CreditCard className="h-4 w-4" />
                      {selectedSummary.outstandingBalance <= 0.01
                        ? 'Paid in Full'
                        : `Collect Payment (${formatAUD(selectedSummary.outstandingBalance)})`}
                    </button>
                  )}
                </div>

                {/* Full Action Grid for Active Tables */}
                {selectedSummary.activeOrders.length > 0 && (
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-xs">
                    <button
                      type="button"
                      disabled={selectedSummary.outstandingBalance <= 0.01}
                      onClick={() => setPaymentModalMode('split')}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 font-bold text-slate-800 hover:bg-slate-50 disabled:opacity-40"
                    >
                      <Split className="h-3.5 w-3.5" /> Split Bill
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowTransferModal(true)}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 font-bold text-slate-800 hover:bg-slate-50"
                    >
                      <ArrowRightLeft className="h-3.5 w-3.5" /> Transfer Table
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowMergeModal(true)}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 font-bold text-slate-800 hover:bg-slate-50"
                    >
                      <GitMerge className="h-3.5 w-3.5" /> Merge Tables
                    </button>
                    <button
                      type="button"
                      onClick={() => handlePrintCombinedBill(selectedSummary)}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 font-bold text-slate-800 hover:bg-slate-50"
                    >
                      <Printer className="h-3.5 w-3.5" /> Print Bill
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDownloadTableBillPdf(selectedSummary)}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 font-bold text-slate-800 hover:bg-slate-50"
                    >
                      <FileText className="h-3.5 w-3.5" /> Download Bill PDF
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowHistoryModal(true)}
                      className="inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-2 font-bold text-slate-800 hover:bg-slate-50"
                    >
                      <History className="h-3.5 w-3.5" /> Order History
                    </button>
                    <button
                      type="button"
                      onClick={() => setShowCloseModal(true)}
                      className="col-span-2 sm:col-span-3 inline-flex items-center justify-center gap-1.5 rounded-xl bg-purple-600 hover:bg-purple-700 px-3 py-2.5 font-extrabold text-white"
                    >
                      <Lock className="h-3.5 w-3.5" /> Close Table &amp; Mark Requires Cleaning
                    </button>
                  </div>
                )}

                {/* Active Orders List */}
                <div className="rounded-xl border border-slate-200 bg-slate-50/70 p-3.5 space-y-2.5">
                  <div className="flex items-center justify-between">
                    <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-600">
                      Active Session Orders ({selectedSummary.activeOrders.length})
                    </h4>
                    {selectedSummary.activeSession && (
                      <span className="font-mono text-[10px] text-slate-400">
                        Session: {selectedSummary.activeSession.id.slice(-8)}
                      </span>
                    )}
                  </div>
                  {selectedSummary.activeOrders.length === 0 ? (
                    <p className="text-xs text-slate-500 py-3 text-center">
                      No active dine-in orders currently on Table {selectedTable.tableNumber}.
                    </p>
                  ) : (
                    <div className="space-y-2 max-h-56 overflow-y-auto pr-1">
                      {selectedSummary.activeOrders.map((ord) => (
                        <div
                          key={ord.id}
                          className="rounded-lg bg-white border border-slate-200 p-2.5 text-xs space-y-1.5"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-1.5">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              <span className="font-mono font-black text-[#0B162C]">
                                #{ord.orderNumber}
                              </span>
                              <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                                {formatSourceLabel(ord.source)}
                              </span>
                              <span className="rounded bg-blue-100 px-1.5 py-0.5 text-[10px] font-bold text-blue-800">
                                {formatKitchenStatusLabel(ord.status)}
                              </span>
                              <span
                                className={`rounded px-1.5 py-0.5 text-[10px] font-bold uppercase ${
                                  getOrderOutstanding(ord) <= 0.01
                                    ? 'bg-emerald-100 text-emerald-800'
                                    : 'bg-amber-100 text-amber-900'
                                }`}
                              >
                                {ord.paymentStatus.replace('_', ' ')}
                              </span>
                            </div>
                            <span className="font-mono font-extrabold text-[#0B162C]">
                              {formatAUD(ord.total)}
                            </span>
                          </div>
                          <div className="text-[11px] text-slate-600 space-y-0.5">
                            {ord.items.map((item) => (
                              <div key={item.lineId} className="flex justify-between gap-2">
                                <span className="truncate">
                                  <strong>{item.quantity}×</strong> {item.productName}
                                  {item.spiceLevel && item.spiceLevel !== 'none'
                                    ? ` (${item.spiceLevel})`
                                    : ''}
                                </span>
                                <span className="font-mono shrink-0">{formatAUD(item.lineTotal)}</span>
                              </div>
                            ))}
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>

                {/* Reservation Controls (Only when empty) */}
                {selectedSummary.activeOrders.length === 0 &&
                  selectedSummary.effectiveStatus !== 'disabled' &&
                  selectedSummary.effectiveStatus !== 'requires_cleaning' && (
                    <div className="rounded-xl border border-slate-200 p-3.5 space-y-2 text-xs">
                      <div className="flex items-center justify-between">
                        <p className="font-bold text-slate-800">Table Reservation</p>
                        {selectedSummary.effectiveStatus === 'reserved' && (
                          <button
                            type="button"
                            onClick={() => handleClearReservation(selectedTable)}
                            className="text-emerald-700 font-bold hover:underline"
                          >
                            Release Reservation
                          </button>
                        )}
                      </div>
                      <div className="grid sm:grid-cols-3 gap-2">
                        <input
                          type="text"
                          value={reserveName}
                          onChange={(e) => setReserveName(e.target.value)}
                          placeholder={selectedTable.reservationName || 'Guest name'}
                          className="rounded-lg border border-slate-300 px-2.5 py-1.5"
                        />
                        <input
                          type="time"
                          value={reserveTime}
                          onChange={(e) => setReserveTime(e.target.value)}
                          className="rounded-lg border border-slate-300 px-2.5 py-1.5"
                        />
                        <button
                          type="button"
                          onClick={() => handleReserveTable(selectedTable)}
                          className="rounded-lg bg-amber-500 hover:bg-amber-600 px-3 py-1.5 font-extrabold text-slate-950"
                        >
                          Mark Reserved
                        </button>
                      </div>
                    </div>
                  )}

                {/* Admin Table Lifecycle Controls */}
                {isManagerOrOwner && (
                  <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-200 text-xs">
                    <button
                      type="button"
                      onClick={() => handleToggleTableDisabled(selectedSummary)}
                      className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 px-3 py-1.5 font-bold text-slate-700 hover:bg-slate-100"
                    >
                      <Ban className="h-3.5 w-3.5" />
                      {selectedSummary.effectiveStatus === 'disabled'
                        ? 'Enable Table'
                        : 'Disable Table'}
                    </button>
                    <button
                      type="button"
                      onClick={() => handleDeleteTable(selectedSummary)}
                      className="inline-flex items-center gap-1 text-red-600 font-semibold hover:underline"
                    >
                      <Trash2 className="h-3.5 w-3.5" /> Delete Table
                    </button>
                  </div>
                )}
              </div>

              {/* Right 5 cols: Table QR Code Manager */}
              <div className="lg:col-span-5 rounded-2xl border border-slate-200 bg-[#F8F6F0] p-4 flex flex-col items-center text-center space-y-3">
                <div className="w-full flex items-center justify-between">
                  <span className="inline-flex items-center gap-1.5 text-xs font-extrabold text-[#0B162C]">
                    <QrCode className="h-4 w-4 text-amber-600" />
                    Table {selectedTable.tableNumber} QR Ordering
                  </span>
                  <span
                    className={`rounded-full px-2 py-0.5 text-[10px] font-extrabold uppercase ${
                      selectedTable.qrEnabled === false
                        ? 'bg-red-100 text-red-700'
                        : 'bg-emerald-100 text-emerald-800'
                    }`}
                  >
                    {selectedTable.qrEnabled === false
                      ? 'QR Disabled'
                      : `Active · v${selectedTable.qrVersion ?? 1}`}
                  </span>
                </div>

                {qrDataUrl ? (
                  <div className="relative">
                    <img
                      src={qrDataUrl}
                      alt={`QR code for Table ${selectedTable.tableNumber}`}
                      className={`w-48 h-48 rounded-xl border border-slate-200 bg-white p-2.5 shadow-sm ${
                        selectedTable.qrEnabled === false ? 'opacity-35 grayscale' : ''
                      }`}
                    />
                    {selectedTable.qrEnabled === false && (
                      <div className="absolute inset-0 flex items-center justify-center">
                        <span className="rounded-lg bg-red-600 px-3 py-1 text-xs font-extrabold text-white shadow">
                          QR DISABLED
                        </span>
                      </div>
                    )}
                  </div>
                ) : (
                  <div className="w-48 h-48 rounded-xl bg-white border border-slate-200 flex items-center justify-center text-xs text-slate-400">
                    Generating QR...
                  </div>
                )}

                <p className="text-[11px] text-slate-600 leading-relaxed">
                  Scanning auto-selects <strong>Dine-In</strong>, locks{' '}
                  <strong>Table {selectedTable.tableNumber}</strong> via backend validation, and routes confirmed orders directly to Kitchen &amp; POS.
                </p>

                <div className="w-full grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    disabled={!qrDataUrl}
                    onClick={() => handlePrintQrCard(selectedTable, qrDataUrl)}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#0B162C] px-3 py-2 text-xs font-bold text-[#F5B700] hover:bg-[#132347] disabled:opacity-40"
                  >
                    <Printer className="h-3.5 w-3.5" /> Print QR
                  </button>
                  <button
                    type="button"
                    disabled={!qrDataUrl}
                    onClick={() => handleDownloadQrCardPdf(selectedTable, qrDataUrl)}
                    className="inline-flex items-center justify-center gap-1.5 rounded-xl bg-[#F5B700] px-3 py-2 text-xs font-extrabold text-[#0B162C] hover:bg-[#FFD13B] disabled:opacity-40"
                  >
                    <Download className="h-3.5 w-3.5" /> Download PDF
                  </button>
                  {qrDataUrl && (
                    <a
                      href={qrDataUrl}
                      download={`eggtown-table-${selectedTable.tableNumber}-qr-v${selectedTable.qrVersion ?? 1}.png`}
                      className="col-span-2 inline-flex items-center justify-center gap-1.5 rounded-xl border border-slate-300 bg-white px-3 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-50"
                    >
                      <Download className="h-3.5 w-3.5" /> Save Raw QR Image (PNG)
                    </a>
                  )}
                </div>

                {isManagerOrOwner && (
                  <div className="w-full grid grid-cols-2 gap-2 pt-2 border-t border-slate-200">
                    <button
                      type="button"
                      disabled={qrBusy}
                      onClick={() => handleQrAction(selectedTable, 'regenerate')}
                      className="inline-flex items-center justify-center gap-1 rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs font-bold text-slate-700 hover:bg-slate-50 disabled:opacity-40"
                    >
                      <RefreshCw className="h-3.5 w-3.5" /> Regenerate
                    </button>
                    <button
                      type="button"
                      disabled={qrBusy}
                      onClick={() =>
                        handleQrAction(
                          selectedTable,
                          selectedTable.qrEnabled === false ? 'enable' : 'disable'
                        )
                      }
                      className={`inline-flex items-center justify-center gap-1 rounded-xl border px-3 py-2 text-xs font-bold disabled:opacity-40 ${
                        selectedTable.qrEnabled === false
                          ? 'border-emerald-300 bg-emerald-50 text-emerald-800 hover:bg-emerald-100'
                          : 'border-red-200 bg-red-50 text-red-700 hover:bg-red-100'
                      }`}
                    >
                      {selectedTable.qrEnabled === false ? (
                        <>
                          <CheckCircle2 className="h-3.5 w-3.5" /> Enable QR
                        </>
                      ) : (
                        <>
                          <Ban className="h-3.5 w-3.5" /> Disable QR
                        </>
                      )}
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Sub-Modals */}
      {assigningOrder && (
        <AssignTableModal order={assigningOrder} onClose={() => setAssigningOrder(null)} />
      )}
      {selectedSummary && showTransferModal && (
        <TransferTableModal
          sourceSummary={selectedSummary}
          onClose={() => setShowTransferModal(false)}
          onTransferred={(newTableId) => setSelectedTableId(newTableId)}
        />
      )}
      {selectedSummary && showMergeModal && (
        <MergeTablesModal
          primarySummary={selectedSummary}
          onClose={() => setShowMergeModal(false)}
        />
      )}
      {selectedSummary && paymentModalMode && (
        <TablePaymentModal
          summary={selectedSummary}
          initialSplitMode={paymentModalMode === 'split'}
          onClose={() => setPaymentModalMode(null)}
        />
      )}
      {selectedSummary && showCloseModal && (
        <CloseTableModal
          summary={selectedSummary}
          onClose={() => setShowCloseModal(false)}
        />
      )}
      {selectedSummary && showHistoryModal && (
        <TableOrderHistoryModal
          summary={selectedSummary}
          onClose={() => setShowHistoryModal(false)}
          onManageInOrders={() => setActiveSection('orders')}
        />
      )}
      {receiptTableSummary && (
        <ReceiptModal
          tableSummary={receiptTableSummary}
          settings={mergedPrintSettings}
          environment={environment}
          staffName={userAccount?.displayName}
          onClose={() => setReceiptTableSummary(null)}
        />
      )}
    </div>
  );
};
