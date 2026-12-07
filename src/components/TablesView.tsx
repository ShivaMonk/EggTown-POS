import React, { useEffect, useState } from 'react';
import {
  ArrowRightLeft,
  Merge,
  Plus,
  QrCode,
  ShoppingCart,
  Trash2,
  Users,
  X,
} from 'lucide-react';
import QRCode from 'qrcode';
import { deleteDoc, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { useApp } from '../contexts/AppContext';
import { formatAUD, generateId } from '../lib/calculations';
import { db, handleFirestoreError, OperationType } from '../lib/firebase';
import { cleanPayload } from '../lib/firestoreOps';
import { DiningTable } from '../types';

export const TablesView: React.FC = () => {
  const {
    tables,
    orders,
    isManagerOrOwner,
    setActiveTableForPos,
    setActiveSection,
    addToast,
  } = useApp();

  const [showCreateModal, setShowCreateModal] = useState(false);
  const [tableNumber, setTableNumber] = useState('');
  const [tableLabel, setTableLabel] = useState('');
  const [capacity, setCapacity] = useState(4);
  const [zone, setZone] = useState('Main Dining');

  const [selectedTable, setSelectedTable] = useState<DiningTable | null>(null);
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [transferTargetId, setTransferTargetId] = useState('');
  const [mergeTargetId, setMergeTargetId] = useState('');
  const [reserveName, setReserveName] = useState('');
  const [reserveTime, setReserveTime] = useState('');

  useEffect(() => {
    if (!selectedTable) {
      setQrDataUrl('');
      return;
    }
    const url = `${window.location.origin}/?view=storefront&table=${encodeURIComponent(selectedTable.tableNumber)}`;
    QRCode.toDataURL(url, { width: 240, margin: 2, color: { dark: '#0B162C', light: '#FFFFFF' } })
      .then(setQrDataUrl)
      .catch(() => setQrDataUrl(''));
  }, [selectedTable]);

  const handleCreateTable = async () => {
    if (!tableNumber.trim() || !isManagerOrOwner) return;
    const id = generateId('tbl');
    const col = tables.length % 4;
    const row = Math.floor(tables.length / 4);
    try {
      await setDoc(
        doc(db, 'tables', id),
        cleanPayload({
          tableNumber: tableNumber.trim().toUpperCase(),
          label: tableLabel.trim() || `Table ${tableNumber.trim().toUpperCase()}`,
          capacity,
          status: 'available',
          zone: zone.trim() || 'Main Dining',
          x: col,
          y: row,
          updatedAt: serverTimestamp(),
        })
      );
      addToast('success', `Table ${tableNumber.toUpperCase()} added to floor plan.`);
      setTableNumber('');
      setTableLabel('');
      setShowCreateModal(false);
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `tables/${id}`);
    }
  };

  const handleUpdateTableStatus = async (table: DiningTable, status: 'available' | 'occupied' | 'reserved') => {
    try {
      await updateDoc(
        doc(db, 'tables', table.id),
        cleanPayload({
          status,
          currentOrderId: status === 'available' ? '' : table.currentOrderId || '',
          mergedWith: status === 'available' ? '' : table.mergedWith || '',
          reservationName: status === 'reserved' ? reserveName || 'Reserved Guest' : '',
          reservationTime: status === 'reserved' ? reserveTime || '' : '',
          updatedAt: serverTimestamp(),
        })
      );
      addToast('success', `Table ${table.tableNumber} marked ${status}.`);
      setSelectedTable(null);
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `tables/${table.id}`);
    }
  };

  const handleTransferTable = async () => {
    if (!selectedTable || !transferTargetId) return;
    const target = tables.find((t) => t.id === transferTargetId);
    if (!target) return;
    try {
      if (selectedTable.currentOrderId) {
        await updateDoc(doc(db, 'orders', selectedTable.currentOrderId), {
          tableId: target.id,
          tableNumber: target.tableNumber,
          updatedAt: serverTimestamp(),
        });
      }
      await updateDoc(doc(db, 'tables', target.id), {
        status: 'occupied',
        currentOrderId: selectedTable.currentOrderId || '',
        updatedAt: serverTimestamp(),
      });
      await updateDoc(doc(db, 'tables', selectedTable.id), {
        status: 'available',
        currentOrderId: '',
        updatedAt: serverTimestamp(),
      });
      addToast('success', `Transferred Table ${selectedTable.tableNumber} -> Table ${target.tableNumber}.`);
      setSelectedTable(null);
      setTransferTargetId('');
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `tables/${selectedTable.id}`);
    }
  };

  const handleMergeTable = async () => {
    if (!selectedTable || !mergeTargetId) return;
    const target = tables.find((t) => t.id === mergeTargetId);
    if (!target) return;
    try {
      await updateDoc(doc(db, 'tables', target.id), {
        status: 'occupied',
        mergedWith: selectedTable.tableNumber,
        currentOrderId: selectedTable.currentOrderId || '',
        updatedAt: serverTimestamp(),
      });
      addToast('success', `Merged Table ${target.tableNumber} with Table ${selectedTable.tableNumber}.`);
      setMergeTargetId('');
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `tables/${target.id}`);
    }
  };

  const handleDeleteTable = async (table: DiningTable) => {
    if (!isManagerOrOwner) return;
    try {
      await deleteDoc(doc(db, 'tables', table.id));
      addToast('info', `Removed Table ${table.tableNumber}.`);
      setSelectedTable(null);
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `tables/${table.id}`);
    }
  };

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl font-bold text-[#0B162C]">
            Floor Plan &amp; Table Management
          </h1>
          <p className="text-sm text-slate-500">
            Fully editable dining layout · Generate dine-in table QR codes · Transfer, merge &amp; bill tables
          </p>
        </div>
        {isManagerOrOwner && (
          <button
            type="button"
            onClick={() => setShowCreateModal(true)}
            className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B162C] px-4 py-2.5 text-xs font-bold text-[#F5B700] hover:bg-[#132347]"
          >
            <Plus className="h-4 w-4" />
            Add Table to Floor Plan
          </button>
        )}
      </div>

      {/* Floor Plan Grid */}
      {tables.length === 0 ? (
        <div className="rounded-xl border border-dashed border-slate-300 bg-white p-12 text-center">
          <Users className="h-10 w-10 mx-auto text-slate-400" />
          <h2 className="mt-3 font-display text-lg font-bold text-[#0B162C]">
            Configure Your Restaurant Floor Plan
          </h2>
          <p className="mt-1 text-sm text-slate-500 max-w-md mx-auto">
            No tables have been created yet. Add your actual dining tables, seating capacities, and zones to enable visual floor tracking and Table QR ordering.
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
          {tables.map((t) => {
            const activeOrd = t.currentOrderId ? orders.find((o) => o.id === t.currentOrderId) : null;
            const style =
              t.status === 'occupied'
                ? 'border-[#0B162C] bg-[#0B162C] text-white'
                : t.status === 'reserved'
                ? 'border-amber-400 bg-amber-50 text-amber-950'
                : 'border-emerald-300 bg-white text-slate-900 hover:border-emerald-500';

            return (
              <button
                key={t.id}
                type="button"
                onClick={() => setSelectedTable(t)}
                className={`text-left rounded-xl border-2 p-4 transition flex flex-col justify-between min-h-[140px] ${style}`}
              >
                <div className="flex items-start justify-between">
                  <div>
                    <span className="font-mono text-xl font-extrabold">T{t.tableNumber}</span>
                    <p className={`text-xs ${t.status === 'occupied' ? 'text-slate-300' : 'text-slate-500'}`}>
                      {t.zone || 'Main Dining'}
                    </p>
                  </div>
                  <span className={`text-[11px] font-bold uppercase ${t.status === 'occupied' ? 'text-[#F5B700]' : t.status === 'reserved' ? 'text-amber-700' : 'text-emerald-700'}`}>
                    {t.status}
                  </span>
                </div>

                <div className="mt-4 space-y-1 text-xs">
                  <p className="flex items-center gap-1.5">
                    <Users className="h-3.5 w-3.5 opacity-70" /> {t.capacity} seats
                  </p>
                  {t.mergedWith && <p className="text-[#F5B700] font-semibold">Merged with T{t.mergedWith}</p>}
                  {t.reservationName && t.status === 'reserved' && (
                    <p className="font-semibold truncate">{t.reservationName} {t.reservationTime}</p>
                  )}
                  {activeOrd && (
                    <p className="font-mono font-bold text-[#F5B700]">
                      #{activeOrd.orderNumber} · {formatAUD(activeOrd.total)}
                    </p>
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
          <div className="w-full max-w-md rounded-xl bg-white p-5 space-y-4 shadow-2xl">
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
              <button type="button" onClick={() => setShowCreateModal(false)} className="rounded-lg border px-4 py-2 text-xs">
                Cancel
              </button>
              <button
                type="button"
                onClick={handleCreateTable}
                className="rounded-lg bg-[#0B162C] px-4 py-2 text-xs font-bold text-[#F5B700]"
              >
                Save Table
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Selected Table Actions & QR Code Modal */}
      {selectedTable && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 overflow-y-auto">
          <div className="w-full max-w-xl rounded-xl bg-white shadow-2xl border border-slate-200 overflow-hidden my-auto">
            <div className="flex items-center justify-between bg-[#0B162C] px-5 py-4 text-white">
              <div>
                <h3 className="font-display text-lg font-bold">
                  Table {selectedTable.tableNumber} · {selectedTable.capacity} Seats
                </h3>
                <p className="text-xs text-slate-300">
                  {selectedTable.zone} · Status: <strong className="uppercase text-[#F5B700]">{selectedTable.status}</strong>
                </p>
              </div>
              <button type="button" onClick={() => setSelectedTable(null)}>
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="p-5 grid sm:grid-cols-2 gap-5">
              {/* Left: POS / Transfer / Merge / Reserve */}
              <div className="space-y-3 text-xs">
                <button
                  type="button"
                  onClick={() => {
                    setActiveTableForPos(selectedTable);
                    setSelectedTable(null);
                    setActiveSection('pos');
                  }}
                  className="flex w-full items-center justify-center gap-2 rounded-lg bg-[#F5B700] py-2.5 text-sm font-bold text-[#0B162C] hover:bg-[#FFD13B]"
                >
                  <ShoppingCart className="h-4 w-4" />
                  Open in POS / Add Items
                </button>

                <div className="grid grid-cols-2 gap-2">
                  <button
                    type="button"
                    onClick={() => handleUpdateTableStatus(selectedTable, 'available')}
                    className="rounded-lg border border-emerald-300 bg-emerald-50 py-2 font-bold text-emerald-800"
                  >
                    Mark Available
                  </button>
                  <button
                    type="button"
                    onClick={() => handleUpdateTableStatus(selectedTable, 'occupied')}
                    className="rounded-lg border border-slate-300 bg-slate-100 py-2 font-bold text-slate-800"
                  >
                    Mark Occupied
                  </button>
                </div>

                {/* Reserve */}
                <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                  <p className="font-bold text-slate-700">Reserve Table</p>
                  <input
                    type="text"
                    value={reserveName}
                    onChange={(e) => setReserveName(e.target.value)}
                    placeholder="Guest name"
                    className="w-full rounded border border-slate-300 px-2.5 py-1.5"
                  />
                  <div className="flex gap-2">
                    <input
                      type="time"
                      value={reserveTime}
                      onChange={(e) => setReserveTime(e.target.value)}
                      className="flex-1 rounded border border-slate-300 px-2.5 py-1.5"
                    />
                    <button
                      type="button"
                      onClick={() => handleUpdateTableStatus(selectedTable, 'reserved')}
                      className="rounded bg-amber-600 px-3 py-1.5 font-bold text-white"
                    >
                      Reserve
                    </button>
                  </div>
                </div>

                {/* Transfer / Merge */}
                {tables.length > 1 && (
                  <div className="rounded-lg border border-slate-200 p-3 space-y-2">
                    <div className="flex items-center gap-1.5">
                      <select
                        value={transferTargetId}
                        onChange={(e) => setTransferTargetId(e.target.value)}
                        className="flex-1 rounded border border-slate-300 px-2 py-1.5"
                      >
                        <option value="">Transfer to...</option>
                        {tables
                          .filter((t) => t.id !== selectedTable.id && t.status === 'available')
                          .map((t) => (
                            <option key={t.id} value={t.id}>Table {t.tableNumber}</option>
                          ))}
                      </select>
                      <button
                        type="button"
                        onClick={handleTransferTable}
                        className="inline-flex items-center gap-1 rounded bg-[#0B162C] px-2.5 py-1.5 text-white font-semibold"
                      >
                        <ArrowRightLeft className="h-3 w-3" /> Transfer
                      </button>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <select
                        value={mergeTargetId}
                        onChange={(e) => setMergeTargetId(e.target.value)}
                        className="flex-1 rounded border border-slate-300 px-2 py-1.5"
                      >
                        <option value="">Merge with...</option>
                        {tables
                          .filter((t) => t.id !== selectedTable.id)
                          .map((t) => (
                            <option key={t.id} value={t.id}>Table {t.tableNumber}</option>
                          ))}
                      </select>
                      <button
                        type="button"
                        onClick={handleMergeTable}
                        className="inline-flex items-center gap-1 rounded border border-slate-300 px-2.5 py-1.5 font-semibold"
                      >
                        <Merge className="h-3 w-3" /> Merge
                      </button>
                    </div>
                  </div>
                )}

                {isManagerOrOwner && (
                  <button
                    type="button"
                    onClick={() => handleDeleteTable(selectedTable)}
                    className="inline-flex items-center gap-1 text-red-600 font-semibold hover:underline pt-1"
                  >
                    <Trash2 className="h-3.5 w-3.5" /> Delete Table from Floor Plan
                  </button>
                )}
              </div>

              {/* Right: Table QR Code */}
              <div className="rounded-xl border border-slate-200 bg-[#F8F6F0] p-4 flex flex-col items-center justify-center text-center space-y-2.5">
                <div className="flex items-center gap-1.5 text-xs font-bold text-[#0B162C]">
                  <QrCode className="h-4 w-4" />
                  Dine-In Table QR Code
                </div>
                {qrDataUrl && (
                  <img
                    src={qrDataUrl}
                    alt={`QR code for Table ${selectedTable.tableNumber}`}
                    className="w-44 h-44 rounded-lg border border-slate-200 bg-white p-2"
                  />
                )}
                <p className="text-[11px] text-slate-600">
                  Customers scan to order directly for <strong>Table {selectedTable.tableNumber}</strong>.
                </p>
                {qrDataUrl && (
                  <a
                    href={qrDataUrl}
                    download={`eggtown-table-${selectedTable.tableNumber}-qr.png`}
                    className="rounded-lg bg-[#0B162C] px-4 py-2 text-xs font-bold text-[#F5B700]"
                  >
                    Download QR PNG
                  </a>
                )}
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
