import React, { useEffect, useState } from 'react';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import {
  AlertTriangle,
  ChevronDown,
  ChevronUp,
  Clock,
  CreditCard,
  Download,
  Eye,
  Printer,
  Save,
  Store,
  Trash2,
  Truck,
} from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import { db } from '../lib/firebase';
import { cleanPayload, clearTestEnvironmentData, logAudit } from '../lib/firestoreOps';
import {
  buildTestPrintHtml,
  downloadPdfDocument,
  generateTestPrintPdf,
  printDocumentHtml,
} from '../lib/printPdfService';
import { RestaurantSettings } from '../types';

const DAYS = ['monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday', 'sunday'];

export function SettingsView() {
  const { publicSettings, privateSettings, userAccount, isOwner, environment, addToast } = useApp();
  const [form, setForm] = useState<RestaurantSettings>(publicSettings);
  const defaultPrinterCfg = {
    defaultPaperSize: '80mm' as '80mm' | '58mm' | 'a4',
    receiptPrinterName: 'Thermal Counter 80mm',
    kitchenPrinterName: 'Kitchen Pass Printer 80mm',
    a4PrinterName: 'Office A4 Laser Printer',
    printableMarginMm: 3,
    receiptCopies: 1,
    kitchenTicketCopies: 1,
    autoPrintCustomerReceipt: false,
    autoPrintKitchenTicket: false,
    manualPrintMode: true,
    localBridgeUrl: '',
  };
  const [printerForm, setPrinterForm] = useState({
    ...defaultPrinterCfg,
    ...(privateSettings.printerConfig || {}),
  });
  const [showBridgeGuide, setShowBridgeGuide] = useState(false);
  const [showTestPreview, setShowTestPreview] = useState(false);
  const [testingPrint, setTestingPrint] = useState(false);
  const [soundAlerts, setSoundAlerts] = useState(
    privateSettings.notificationsConfig?.soundAlerts !== false
  );
  const [lowStockAlerts, setLowStockAlerts] = useState(
    privateSettings.notificationsConfig?.lowStockThresholdAlerts !== false
  );
  const [postcodesText, setPostcodesText] = useState(
    (publicSettings.deliveryConfig.allowedPostcodes || []).join(', ')
  );
  const [saving, setSaving] = useState(false);
  const [clearing, setClearing] = useState(false);

  useEffect(() => {
    setForm(publicSettings);
    setPostcodesText((publicSettings.deliveryConfig.allowedPostcodes || []).join(', '));
  }, [publicSettings]);

  useEffect(() => {
    if (privateSettings.printerConfig) {
      setPrinterForm((prev) => ({ ...prev, ...privateSettings.printerConfig }));
    }
    if (privateSettings.notificationsConfig) {
      setSoundAlerts(privateSettings.notificationsConfig.soundAlerts !== false);
      setLowStockAlerts(privateSettings.notificationsConfig.lowStockThresholdAlerts !== false);
    }
  }, [privateSettings]);

  const handleTestPrint = async () => {
    setTestingPrint(true);
    try {
      const mergedSettings: RestaurantSettings = { ...form, printerConfig: printerForm };
      const paperSize = printerForm.defaultPaperSize || '80mm';
      const htmlBody = buildTestPrintHtml({ settings: mergedSettings, format: paperSize });
      const res = await printDocumentHtml({
        title: `EggTown Test Print (${paperSize})`,
        htmlBody,
        paperSize,
        marginMm: printerForm.printableMarginMm ?? 3,
        copies: 1,
        localBridgeUrl: printerForm.localBridgeUrl,
      });
      addToast(res.ok ? 'success' : res.blocked ? 'warning' : 'error', res.message);
    } finally {
      setTestingPrint(false);
    }
  };

  const handleDownloadTestPdf = async () => {
    const mergedSettings: RestaurantSettings = { ...form, printerConfig: printerForm };
    const paperSize = printerForm.defaultPaperSize || '80mm';
    const { doc: pdfDoc, filename } = await generateTestPrintPdf({
      settings: mergedSettings,
      format: paperSize,
    });
    const res = downloadPdfDocument(pdfDoc, filename);
    addToast(res.ok ? 'success' : 'warning', res.message);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userAccount) return;
    setSaving(true);
    try {
      const allowedPostcodes = postcodesText
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);

      const { id: _pubId, ...pubRest } = form;
      const updatedPublic = {
        ...pubRest,
        scope: 'public' as const,
        deliveryConfig: {
          ...form.deliveryConfig,
          allowedPostcodes,
        },
        updatedAt: serverTimestamp(),
      };

      const { id: _privId, ...privRest } = privateSettings;
      const updatedPrivate = {
        ...privRest,
        ...pubRest,
        scope: 'private' as const,
        deliveryConfig: {
          ...form.deliveryConfig,
          allowedPostcodes,
        },
        printerConfig: printerForm,
        notificationsConfig: {
          soundAlerts,
          lowStockThresholdAlerts: lowStockAlerts,
        },
        updatedAt: serverTimestamp(),
      };

      await Promise.all([
        setDoc(doc(db, 'restaurant_settings', 'public'), cleanPayload(updatedPublic)),
        setDoc(doc(db, 'restaurant_settings', 'private'), cleanPayload(updatedPrivate)),
      ]);

      await logAudit({
        actorUid: userAccount.uid,
        actorEmail: userAccount.email,
        actorRole: userAccount.role,
        action: 'SETTINGS_UPDATED',
        resourceType: 'restaurant_settings',
        resourceId: 'public',
        details: `Updated settings (GST registered: ${form.gstRegistered}, Base delivery: $${form.deliveryConfig.baseFee})`,
        environment,
      });
      addToast('success', 'Restaurant settings saved and synced live.');
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Failed to save settings.');
    } finally {
      setSaving(false);
    }
  };

  const handleClearTest = async () => {
    if (!userAccount || !isOwner) return;
    setClearing(true);
    try {
      const count = await clearTestEnvironmentData(userAccount);
      addToast('success', `Deleted ${count} Test Environment record(s).`);
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Clear failed.');
    } finally {
      setClearing(false);
    }
  };

  return (
    <form onSubmit={handleSave} className="space-y-6 max-w-5xl">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4 bg-white border border-slate-200 rounded-xl p-5">
        <div>
          <h1 className="text-xl font-bold text-navy-950 font-display">Restaurant & POS Settings</h1>
          <p className="text-sm text-slate-600 mt-0.5">
            Business profile, Australian GST settings, opening hours, delivery pricing formula, payment methods, and receipt configuration.
          </p>
        </div>
        <button
          type="submit"
          disabled={saving}
          className="inline-flex items-center gap-2 px-5 py-2.5 bg-navy-950 text-yolk-400 font-bold text-sm rounded-lg hover:bg-navy-900 disabled:opacity-50"
        >
          <Save className="w-4 h-4" /> {saving ? 'Saving...' : 'Save Settings'}
        </button>
      </div>

      {/* Business & GST */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <h2 className="text-sm font-bold text-navy-950 flex items-center gap-2 uppercase tracking-wider">
          <Store className="w-4 h-4 text-yolk-600" /> Business Details & Australian Tax
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Restaurant Name</label>
            <input
              type="text"
              value={form.restaurantName}
              onChange={(e) => setForm({ ...form, restaurantName: e.target.value })}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Tagline</label>
            <input
              type="text"
              value={form.tagline}
              onChange={(e) => setForm({ ...form, tagline: e.target.value })}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>
          <div className="md:col-span-2">
            <label className="block text-xs font-semibold text-slate-600 mb-1">Street Address</label>
            <input
              type="text"
              value={form.address}
              onChange={(e) => setForm({ ...form, address: e.target.value })}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Phone Number</label>
            <input
              type="text"
              value={form.phone}
              onChange={(e) => setForm({ ...form, phone: e.target.value })}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              ABN (Enter official 11-digit ABN — leave blank until confirmed)
            </label>
            <input
              type="text"
              value={form.abn}
              onChange={(e) => setForm({ ...form, abn: e.target.value })}
              placeholder="XX XXX XXX XXX"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg font-mono"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Default Prep Time (mins)</label>
            <input
              type="number"
              min="5"
              max="120"
              value={form.defaultPrepTimeMins}
              onChange={(e) => setForm({ ...form, defaultPrepTimeMins: Number(e.target.value) })}
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
            />
          </div>
          <div className="flex flex-col justify-center gap-2 pt-2">
            <label className="flex items-center gap-2 text-sm text-navy-950 font-medium cursor-pointer">
              <input
                type="checkbox"
                checked={form.gstRegistered}
                onChange={(e) => setForm({ ...form, gstRegistered: e.target.checked })}
                className="rounded border-slate-300"
              />
              Business is GST-registered (calculates GST = taxable total / 11)
            </label>
            <label className="flex items-center gap-2 text-sm text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={form.gstInclusivePricing}
                onChange={(e) => setForm({ ...form, gstInclusivePricing: e.target.checked })}
                className="rounded border-slate-300"
              />
              Menu prices are GST-inclusive (Australian standard — never adds GST on top)
            </label>
          </div>
        </div>

        {/* Live Ordering Toggles */}
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4 pt-3 border-t border-slate-100">
          <label className="flex items-center gap-2.5 p-3 rounded-lg border border-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={form.onlineOrderingPaused}
              onChange={(e) => setForm({ ...form, onlineOrderingPaused: e.target.checked })}
              className="rounded border-slate-300"
            />
            <div>
              <div className="text-sm font-semibold text-navy-950">Pause Online Ordering</div>
              <div className="text-xs text-slate-500">Temporarily block new website checkouts</div>
            </div>
          </label>
          <label className="flex items-center gap-2.5 p-3 rounded-lg border border-slate-200 cursor-pointer">
            <input
              type="checkbox"
              checked={form.deliveryPaused}
              onChange={(e) => setForm({ ...form, deliveryPaused: e.target.checked })}
              className="rounded border-slate-300"
            />
            <div>
              <div className="text-sm font-semibold text-navy-950">Pause Direct Delivery</div>
              <div className="text-xs text-slate-500">Pickup remains available while delivery is paused</div>
            </div>
          </label>
          <div className="md:col-span-2">
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Temporary Closure / Holiday Banner Message
            </label>
            <input
              type="text"
              value={form.temporaryClosureMessage}
              onChange={(e) => setForm({ ...form, temporaryClosureMessage: e.target.value })}
              placeholder="Leave blank when operating normally"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>
        </div>
      </div>

      {/* Delivery Pricing Formula */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2">
          <h2 className="text-sm font-bold text-navy-950 flex items-center gap-2 uppercase tracking-wider">
            <Truck className="w-4 h-4 text-yolk-600" /> Direct Delivery Pricing Rules
          </h2>
          <span className="text-xs font-mono text-slate-500">
            Fee = Base + MAX(0, Distance - Included km) × Rate/km
          </span>
        </div>

        <div className="grid grid-cols-2 md:grid-cols-4 gap-4">
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Base Fee ($)</label>
            <input
              type="number"
              step="0.01"
              min="0"
              value={form.deliveryConfig.baseFee}
              onChange={(e) =>
                setForm({
                  ...form,
                  deliveryConfig: { ...form.deliveryConfig, baseFee: Number(e.target.value) },
                })
              }
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Included Distance (km)</label>
            <input
              type="number"
              step="0.1"
              min="0"
              value={form.deliveryConfig.includedDistanceKm}
              onChange={(e) =>
                setForm({
                  ...form,
                  deliveryConfig: { ...form.deliveryConfig, includedDistanceKm: Number(e.target.value) },
                })
              }
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Extra Rate ($/km)</label>
            <input
              type="number"
              step="0.01"
              min="0"
              value={form.deliveryConfig.additionalRatePerKm}
              onChange={(e) =>
                setForm({
                  ...form,
                  deliveryConfig: { ...form.deliveryConfig, additionalRatePerKm: Number(e.target.value) },
                })
              }
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Max Radius (km)</label>
            <input
              type="number"
              step="0.5"
              min="1"
              value={form.deliveryConfig.maxRadiusKm}
              onChange={(e) =>
                setForm({
                  ...form,
                  deliveryConfig: { ...form.deliveryConfig, maxRadiusKm: Number(e.target.value) },
                })
              }
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Min Delivery Order ($)</label>
            <input
              type="number"
              step="0.5"
              min="0"
              value={form.deliveryConfig.minDeliveryOrder}
              onChange={(e) =>
                setForm({
                  ...form,
                  deliveryConfig: { ...form.deliveryConfig, minDeliveryOrder: Number(e.target.value) },
                })
              }
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Free Delivery Above ($)
            </label>
            <input
              type="number"
              step="1"
              min="0"
              placeholder="Disabled"
              value={form.deliveryConfig.freeDeliveryAbove ?? ''}
              onChange={(e) =>
                setForm({
                  ...form,
                  deliveryConfig: {
                    ...form.deliveryConfig,
                    freeDeliveryAbove: e.target.value === '' ? null : Number(e.target.value),
                  },
                })
              }
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
            />
          </div>
          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Peak Surcharge ($)</label>
            <input
              type="number"
              step="0.5"
              min="0"
              value={form.deliveryConfig.peakHourSurcharge}
              onChange={(e) =>
                setForm({
                  ...form,
                  deliveryConfig: { ...form.deliveryConfig, peakHourSurcharge: Number(e.target.value) },
                })
              }
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
            />
          </div>
          <div className="flex items-end pb-2">
            <label className="flex items-center gap-2 text-xs font-semibold text-navy-950 cursor-pointer">
              <input
                type="checkbox"
                checked={form.deliveryConfig.peakHourEnabled}
                onChange={(e) =>
                  setForm({
                    ...form,
                    deliveryConfig: { ...form.deliveryConfig, peakHourEnabled: e.target.checked },
                  })
                }
                className="rounded border-slate-300"
              />
              Enable Peak Surcharge
            </label>
          </div>
          <div className="col-span-2 md:col-span-4">
            <label className="block text-xs font-semibold text-slate-600 mb-1">
              Allowed Postcodes (comma-separated, leave blank to allow all within radius)
            </label>
            <input
              type="text"
              value={postcodesText}
              onChange={(e) => setPostcodesText(e.target.value)}
              placeholder="e.g. 4108, 4109, 4110, 4113"
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>
        </div>
      </div>

      {/* Opening Hours */}
      <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
        <h2 className="text-sm font-bold text-navy-950 flex items-center gap-2 uppercase tracking-wider">
          <Clock className="w-4 h-4 text-yolk-600" /> Opening Hours (Australia/Brisbane)
        </h2>
        <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
          {DAYS.map((day) => {
            const cfg = form.openingHours[day] || { open: '11:00', close: '22:00', closed: false };
            return (
              <div
                key={day}
                className="flex items-center justify-between gap-2 p-3 rounded-lg border border-slate-200"
              >
                <span className="capitalize font-semibold text-sm text-navy-950 w-24">{day}</span>
                <div className="flex items-center gap-2">
                  <input
                    type="time"
                    disabled={cfg.closed}
                    value={cfg.open}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        openingHours: {
                          ...form.openingHours,
                          [day]: { ...cfg, open: e.target.value },
                        },
                      })
                    }
                    className="px-2 py-1 text-xs border border-slate-300 rounded disabled:opacity-40"
                  />
                  <span className="text-xs text-slate-400">to</span>
                  <input
                    type="time"
                    disabled={cfg.closed}
                    value={cfg.close}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        openingHours: {
                          ...form.openingHours,
                          [day]: { ...cfg, close: e.target.value },
                        },
                      })
                    }
                    className="px-2 py-1 text-xs border border-slate-300 rounded disabled:opacity-40"
                  />
                </div>
                <label className="flex items-center gap-1 text-xs text-slate-600 cursor-pointer">
                  <input
                    type="checkbox"
                    checked={cfg.closed}
                    onChange={(e) =>
                      setForm({
                        ...form,
                        openingHours: {
                          ...form.openingHours,
                          [day]: { ...cfg, closed: e.target.checked },
                        },
                      })
                    }
                  />
                  Closed
                </label>
              </div>
            );
          })}
        </div>
        <div>
          <label className="block text-xs font-semibold text-slate-600 mb-1">Public Holiday Hours Note</label>
          <input
            type="text"
            value={form.publicHolidayHours}
            onChange={(e) => setForm({ ...form, publicHolidayHours: e.target.value })}
            placeholder="e.g. Open 12:00 PM – 9:30 PM on QLD public holidays"
            className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
          />
        </div>
      </div>

      {/* Payments, Receipt & Printer */}
      <div className="grid grid-cols-1 md:grid-cols-2 gap-6">
        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <h2 className="text-sm font-bold text-navy-950 flex items-center gap-2 uppercase tracking-wider">
            <CreditCard className="w-4 h-4 text-yolk-600" /> Payment Methods & Alerts
          </h2>
          <div className="space-y-2.5 text-sm">
            {(
              [
                ['cash', 'Cash Counter Payments'],
                ['eftpos', 'EFTPOS Terminal'],
                ['card', 'Credit / Debit Card'],
                ['onlineStripe', 'Online Card Checkout (Stripe)'],
                ['voucher', 'Gift Vouchers'],
              ] as const
            ).map(([k, label]) => (
              <label key={k} className="flex items-center gap-2 cursor-pointer">
                <input
                  type="checkbox"
                  checked={form.paymentMethods[k]}
                  onChange={(e) =>
                    setForm({
                      ...form,
                      paymentMethods: { ...form.paymentMethods, [k]: e.target.checked },
                    })
                  }
                />
                <span>{label}</span>
              </label>
            ))}
          </div>
          <div className="pt-3 border-t border-slate-100 space-y-2 text-sm">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={soundAlerts}
                onChange={(e) => setSoundAlerts(e.target.checked)}
              />
              <span>Play sound chime on new incoming orders</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={lowStockAlerts}
                onChange={(e) => setLowStockAlerts(e.target.checked)}
              />
              <span>Show low-stock threshold alerts</span>
            </label>
          </div>
        </div>

        <div className="bg-white border border-slate-200 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between gap-2">
            <h2 className="text-sm font-bold text-navy-950 flex items-center gap-2 uppercase tracking-wider">
              <Printer className="w-4 h-4 text-yolk-600" /> Printer Settings &amp; Thermal Setup
            </h2>
            <span className="inline-flex items-center gap-1 rounded-full bg-slate-100 border border-slate-200 px-2.5 py-0.5 text-[10px] font-bold text-slate-700">
              {printerForm.localBridgeUrl?.trim() ? 'Local Bridge Configured (Unverified)' : 'OS / Browser Print Mode'}
            </span>
          </div>

          <div className="rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-[11px] text-amber-900 flex items-start gap-2">
            <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0 mt-0.5" />
            <span>
              Web browsers print via your device&apos;s OS print dialog (USB, LAN, Bluetooth, AirPrint) and generate direct PDFs. Direct silent thermal printing requires an optional local print bridge.
            </span>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Default Paper Size</label>
              <select
                value={printerForm.defaultPaperSize || '80mm'}
                onChange={(e) => {
                  const val = e.target.value as '80mm' | '58mm' | 'a4';
                  setPrinterForm({ ...printerForm, defaultPaperSize: val });
                  if (val === '80mm' || val === '58mm') {
                    setForm({ ...form, receiptConfig: { ...form.receiptConfig, paperWidth: val } });
                  }
                }}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="80mm">80mm Standard Thermal</option>
                <option value="58mm">58mm Compact Thermal</option>
                <option value="a4">A4 Invoice / Receipt</option>
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Printable Margin (mm)</label>
              <input
                type="number"
                step="0.5"
                min="1.5"
                max="8"
                value={printerForm.printableMarginMm ?? 3}
                onChange={(e) =>
                  setPrinterForm({ ...printerForm, printableMarginMm: Number(e.target.value) || 3 })
                }
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Receipt Printer</label>
              <input
                type="text"
                value={printerForm.receiptPrinterName}
                onChange={(e) => setPrinterForm({ ...printerForm, receiptPrinterName: e.target.value })}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Kitchen Printer (KOT)</label>
              <input
                type="text"
                value={printerForm.kitchenPrinterName}
                onChange={(e) => setPrinterForm({ ...printerForm, kitchenPrinterName: e.target.value })}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">A4 Invoice Printer</label>
              <input
                type="text"
                value={printerForm.a4PrinterName || ''}
                onChange={(e) => setPrinterForm({ ...printerForm, a4PrinterName: e.target.value })}
                className="w-full px-3 py-2 text-xs border border-slate-300 rounded-lg"
              />
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Receipt Copies</label>
              <input
                type="number"
                min="1"
                max="5"
                value={printerForm.receiptCopies ?? 1}
                onChange={(e) =>
                  setPrinterForm({ ...printerForm, receiptCopies: Math.max(1, Math.min(5, Number(e.target.value) || 1)) })
                }
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
              />
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Kitchen Ticket Copies</label>
              <input
                type="number"
                min="1"
                max="5"
                value={printerForm.kitchenTicketCopies ?? 1}
                onChange={(e) =>
                  setPrinterForm({
                    ...printerForm,
                    kitchenTicketCopies: Math.max(1, Math.min(5, Number(e.target.value) || 1)),
                  })
                }
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-semibold text-slate-600 mb-1">Receipt Footer Message</label>
            <input
              type="text"
              value={form.receiptConfig.footerText}
              onChange={(e) =>
                setForm({
                  ...form,
                  receiptConfig: { ...form.receiptConfig, footerText: e.target.value },
                })
              }
              className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
            />
          </div>

          <div className="space-y-2 text-xs pt-1">
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(printerForm.autoPrintCustomerReceipt)}
                onChange={(e) => setPrinterForm({ ...printerForm, autoPrintCustomerReceipt: e.target.checked })}
              />
              <span>Auto-prompt customer receipt print after successful payment</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={Boolean(printerForm.autoPrintKitchenTicket)}
                onChange={(e) => setPrinterForm({ ...printerForm, autoPrintKitchenTicket: e.target.checked })}
              />
              <span>Auto-prompt kitchen ticket (KOT) print on order acceptance / add-ons</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={printerForm.manualPrintMode !== false}
                onChange={(e) => setPrinterForm({ ...printerForm, manualPrintMode: e.target.checked })}
              />
              <span>Manual printing mode (recommended for iPad / Safari / preview)</span>
            </label>
            <label className="flex items-center gap-2 cursor-pointer">
              <input
                type="checkbox"
                checked={form.receiptConfig.showGstBreakdown}
                onChange={(e) =>
                  setForm({
                    ...form,
                    receiptConfig: { ...form.receiptConfig, showGstBreakdown: e.target.checked },
                  })
                }
              />
              <span>Show GST breakdown on thermal &amp; A4 tax invoices</span>
            </label>
          </div>

          <div className="flex flex-wrap items-center gap-2 pt-2 border-t border-slate-100">
            <button
              type="button"
              disabled={testingPrint}
              onClick={handleTestPrint}
              className="inline-flex items-center gap-1.5 rounded-lg bg-navy-950 px-3.5 py-2 text-xs font-bold text-yolk-400 hover:bg-navy-900 disabled:opacity-50"
            >
              <Printer className="w-3.5 h-3.5" />
              {testingPrint ? 'Printing...' : 'Test Print'}
            </button>
            <button
              type="button"
              onClick={handleDownloadTestPdf}
              className="inline-flex items-center gap-1.5 rounded-lg bg-yolk-400 px-3.5 py-2 text-xs font-extrabold text-navy-950 hover:bg-yolk-500"
            >
              <Download className="w-3.5 h-3.5" />
              Download Test PDF
            </button>
            <button
              type="button"
              onClick={() => setShowTestPreview((v) => !v)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3 py-2 text-xs font-semibold text-slate-700 hover:bg-slate-50"
            >
              <Eye className="w-3.5 h-3.5" />
              {showTestPreview ? 'Hide Preview' : 'Print Preview'}
            </button>
          </div>

          {showTestPreview && (
            <div className="rounded-lg border border-slate-300 bg-[#F8F6F0] p-3">
              <div className="mx-auto max-w-[290px] bg-white border border-slate-200 p-3 font-mono text-[11px] space-y-1">
                <p className="text-center font-bold bg-slate-900 text-white py-1 rounded">
                  PRINTER TEST ({(printerForm.defaultPaperSize || '80mm').toUpperCase()})
                </p>
                <p className="text-center font-bold">{form.restaurantName}</p>
                <p className="text-center text-slate-500">Margin: {printerForm.printableMarginMm ?? 3}mm · Copies: {printerForm.receiptCopies ?? 1}</p>
                <div className="border-t border-dashed border-slate-400 my-1" />
                <div className="flex justify-between"><span>1x Egg Ghotala</span><span>$14.99</span></div>
                <div className="flex justify-between"><span>2x Masala Half Fry</span><span>$19.98</span></div>
                <div className="border-t border-dashed border-slate-400 my-1" />
                <div className="flex justify-between font-bold"><span>SAMPLE TOTAL</span><span>$34.97</span></div>
              </div>
            </div>
          )}

          {/* Collapsible Local Print Bridge Instructions */}
          <div className="pt-2 border-t border-slate-100">
            <button
              type="button"
              onClick={() => setShowBridgeGuide((v) => !v)}
              className="flex items-center justify-between w-full text-xs font-bold text-slate-700 hover:text-navy-950"
            >
              <span>Optional: Local Silent Thermal Print Bridge (USB / LAN ESC/POS)</span>
              {showBridgeGuide ? <ChevronUp className="w-4 h-4" /> : <ChevronDown className="w-4 h-4" />}
            </button>
            {showBridgeGuide && (
              <div className="mt-2.5 space-y-2 text-xs text-slate-600 bg-slate-50 border border-slate-200 rounded-lg p-3">
                <p>
                  For silent one-click printing to Epson TM-T82, Star TSP143, or LAN kitchen printers without the OS print dialog, run a local print bridge (e.g. QZ Tray or a local Node ESC/POS endpoint) on your counter terminal and enter its localhost URL below. Leave blank for standard browser/OS printing.
                </p>
                <input
                  type="url"
                  value={printerForm.localBridgeUrl || ''}
                  onChange={(e) => setPrinterForm({ ...printerForm, localBridgeUrl: e.target.value })}
                  placeholder="http://localhost:9100/print (leave blank for browser print)"
                  className="w-full px-3 py-1.5 text-xs border border-slate-300 rounded-lg bg-white font-mono"
                />
              </div>
            )}
          </div>
        </div>
      </div>

      {isOwner && (
        <div className="bg-red-50 border border-red-200 rounded-xl p-5 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
          <div>
            <h3 className="text-sm font-bold text-red-900">Reset Isolated Test Environment</h3>
            <p className="text-xs text-red-700 mt-0.5">
              Permanently deletes ONLY Test Environment orders, payments, shifts, and logs. Production data is never affected.
            </p>
          </div>
          <button
            type="button"
            onClick={handleClearTest}
            disabled={clearing}
            className="inline-flex items-center gap-1.5 px-4 py-2 text-xs font-bold bg-red-600 text-white rounded-lg hover:bg-red-700 disabled:opacity-50"
          >
            <Trash2 className="w-3.5 h-3.5" /> {clearing ? 'Clearing...' : 'Clear Test Data'}
          </button>
        </div>
      )}
    </form>
  );
}
