import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  CheckCircle2,
  Download,
  Mail,
  Printer,
  Receipt,
  RotateCcw,
  Send,
  X,
} from 'lucide-react';
import { formatAUD, formatBrisbaneDateTime, roundMoney } from '../lib/calculations';
import {
  buildOrderPrintHtml,
  buildTableBillPrintHtml,
  downloadPdfDocument,
  generateOrderReceiptPdf,
  generateTableBillPdf,
  printDocumentHtml,
  PrintPaperFormat,
  sendReceiptEmail,
} from '../lib/printPdfService';
import { formatSourceLabel, TableLiveSummary } from '../lib/tableSessionHelpers';
import { AppEnvironment, Order, OrderItem, RestaurantSettings } from '../types';

interface ReceiptModalProps {
  order?: Order;
  tableSummary?: TableLiveSummary;
  draftNewItems?: OrderItem[];
  draftNewSubtotal?: number;
  itemsOverride?: OrderItem[];
  settings: RestaurantSettings;
  environment?: AppEnvironment;
  staffName?: string;
  initialMode?: PrintPaperFormat;
  onClose: () => void;
}

export const ReceiptModal: React.FC<ReceiptModalProps> = ({
  order,
  tableSummary,
  draftNewItems = [],
  draftNewSubtotal = 0,
  itemsOverride,
  settings,
  environment,
  staffName,
  initialMode,
  onClose,
}) => {
  const isTableMode = Boolean(tableSummary && !order);
  const defaultMode: PrintPaperFormat =
    initialMode ??
    (settings.printerConfig?.defaultPaperSize as PrintPaperFormat) ??
    (settings.receiptConfig?.paperWidth === '58mm' ? '58mm' : '80mm');

  const [mode, setMode] = useState<PrintPaperFormat>(
    isTableMode && defaultMode === 'kot' ? '80mm' : defaultMode
  );
  const [busyAction, setBusyAction] = useState<null | 'print' | 'pdf' | 'reprint' | 'email'>(null);
  const [feedback, setFeedback] = useState<{ type: 'success' | 'warning' | 'error'; text: string } | null>(null);
  const [showEmailForm, setShowEmailForm] = useState(false);
  const [emailTo, setEmailTo] = useState(
    order?.customerEmail || tableSummary?.activeOrders.find((o) => o.customerEmail)?.customerEmail || ''
  );

  const effectiveEnv: AppEnvironment =
    environment ?? order?.environment ?? tableSummary?.activeOrders[0]?.environment ?? 'production';

  const itemsToRender = useMemo(() => {
    if (order) return itemsOverride && itemsOverride.length > 0 ? itemsOverride : order.items;
    return [];
  }, [order, itemsOverride]);

  const docHeaderTitle = isTableMode
    ? `Table ${tableSummary!.table.tableNumber} Consolidated Bill`
    : `Receipt · #${order!.orderNumber}`;

  const orderOutstanding = order ? roundMoney(Math.max(0, order.total - (order.paidAmount ?? 0))) : 0;
  const orderIsPaid = Boolean(order && orderOutstanding <= 0.01 && order.paymentStatus === 'paid');

  const tableGrandTotal = tableSummary ? roundMoney(tableSummary.totalBill + draftNewSubtotal) : 0;
  const tableGrandDue = tableSummary
    ? roundMoney(Math.max(0, tableSummary.outstandingBalance + draftNewSubtotal))
    : 0;
  const tableIsPaid = Boolean(
    tableSummary && tableGrandDue <= 0.01 && tableSummary.paidAmount > 0 && draftNewItems.length === 0
  );

  const buildPdf = async (isReprint = false) => {
    if (isTableMode && tableSummary) {
      const tableFormat: '80mm' | '58mm' | 'a4' = mode === 'kot' ? '80mm' : mode;
      return generateTableBillPdf({
        summary: tableSummary,
        settings,
        format: tableFormat,
        draftNewItems,
        draftNewSubtotal,
        environment: effectiveEnv,
        staffName,
        isReprint,
      });
    }
    return generateOrderReceiptPdf({
      order: order!,
      settings,
      format: mode,
      itemsOverride,
      isReprint,
      staffName,
    });
  };

  const handlePrint = async (isReprint = false) => {
    setBusyAction(isReprint ? 'reprint' : 'print');
    setFeedback(null);
    try {
      const copies =
        mode === 'kot'
          ? Math.max(1, settings.printerConfig?.kitchenTicketCopies ?? 1)
          : Math.max(1, settings.printerConfig?.receiptCopies ?? 1);
      const marginMm = settings.printerConfig?.printableMarginMm ?? 3;
      const localBridgeUrl = settings.printerConfig?.localBridgeUrl;

      const htmlBody =
        isTableMode && tableSummary
          ? buildTableBillPrintHtml({
              summary: tableSummary,
              settings,
              format: mode === 'kot' ? '80mm' : mode,
              draftNewItems,
              draftNewSubtotal,
              environment: effectiveEnv,
              isReprint,
            })
          : buildOrderPrintHtml({
              order: order!,
              settings,
              format: mode,
              itemsOverride,
              isReprint,
              staffName,
            });

      const res = await printDocumentHtml({
        title: docHeaderTitle,
        htmlBody,
        paperSize: isTableMode && mode === 'kot' ? '80mm' : mode,
        marginMm,
        copies: isReprint ? 1 : copies,
        localBridgeUrl,
      });

      setFeedback({
        type: res.ok ? 'success' : res.blocked ? 'warning' : 'error',
        text: res.message,
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleDownloadPdf = async (isReprint = false) => {
    setBusyAction('pdf');
    setFeedback(null);
    try {
      const { doc, filename } = await buildPdf(isReprint);
      const res = downloadPdfDocument(doc, filename);
      setFeedback({
        type: res.ok ? 'success' : res.blocked ? 'warning' : 'error',
        text: res.message,
      });
    } catch (err) {
      console.error('PDF generation failed:', err);
      setFeedback({
        type: 'error',
        text: 'Could not generate PDF file. Please try again.',
      });
    } finally {
      setBusyAction(null);
    }
  };

  const handleSendEmail = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!emailTo.trim()) {
      setFeedback({ type: 'warning', text: 'Enter a customer email address first.' });
      return;
    }
    setBusyAction('email');
    setFeedback(null);
    try {
      const { doc, filename } = await buildPdf(false);
      const subject = isTableMode && tableSummary
        ? `Table ${tableSummary.table.tableNumber} Bill — ${settings.restaurantName}`
        : `${settings.gstRegistered && orderIsPaid ? 'Tax Invoice' : 'Receipt'} #${order!.orderNumber} — ${settings.restaurantName}`;

      const textBody = isTableMode && tableSummary
        ? [
            settings.restaurantName,
            settings.address,
            `Phone: ${settings.phone}`,
            `Table ${tableSummary.table.tableNumber} Consolidated Bill`,
            `Total Bill: ${formatAUD(tableGrandTotal)} | Paid: ${formatAUD(tableSummary.paidAmount)} | Balance Due: ${formatAUD(tableGrandDue)}`,
            '',
            settings.receiptConfig?.footerText || 'Thank you for dining with The Egg Town Brisbane!',
          ].join('\n')
        : [
            settings.restaurantName,
            settings.address,
            `Phone: ${settings.phone}`,
            settings.abn ? `ABN: ${settings.abn}` : '',
            `Order #${order!.orderNumber}`,
            ...itemsToRender.map((i) => `${i.quantity}x ${i.productName} — ${formatAUD(i.lineTotal)}`),
            `Total (AUD): ${formatAUD(order!.total)}`,
            `Amount Paid: ${formatAUD(order!.paidAmount ?? 0)} | Outstanding: ${formatAUD(orderOutstanding)}`,
            '',
            settings.receiptConfig?.footerText || 'Thank you for dining with The Egg Town Brisbane!',
          ]
            .filter(Boolean)
            .join('\n');

      const res = await sendReceiptEmail({
        to: emailTo.trim(),
        subject,
        textBody,
        filename,
        pdfDoc: doc,
      });

      setFeedback({
        type: res.sent ? 'success' : res.usedDraft ? 'warning' : 'error',
        text: res.message,
      });
      if (res.sent) setShowEmailForm(false);
    } finally {
      setBusyAction(null);
    }
  };

  const widthClass =
    mode === '58mm'
      ? 'max-w-[245px]'
      : mode === '80mm' || mode === 'kot'
      ? 'max-w-[335px]'
      : 'max-w-[740px]';

  const availableModes: PrintPaperFormat[] = isTableMode
    ? ['80mm', '58mm', 'a4']
    : ['80mm', '58mm', 'a4', 'kot'];

  return (
    <div className="fixed inset-0 z-[75] flex items-end sm:items-center justify-center bg-black/65 p-0 sm:p-4 overflow-y-auto">
      <div className="w-full max-w-3xl rounded-t-2xl sm:rounded-xl bg-white shadow-2xl border border-slate-200 overflow-hidden max-h-[93dvh] flex flex-col pb-safe sm:my-auto">
        {/* Controls Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 border-b border-slate-200 bg-[#0B162C] px-4 sm:px-5 py-3.5 text-white shrink-0">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Receipt className="h-5 w-5 text-[#F5B700] shrink-0" />
              <span className="font-display text-sm sm:text-base font-bold truncate">
                {docHeaderTitle}
              </span>
            </div>
            <button
              type="button"
              onClick={onClose}
              className="sm:hidden rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white shrink-0"
              aria-label="Close receipt preview"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
          <div className="flex items-center gap-2 min-w-0">
            <div className="flex items-center rounded-lg bg-[#132347] p-1 text-xs overflow-x-auto no-scrollbar max-w-full">
              {availableModes.map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => {
                    setMode(m);
                    setFeedback(null);
                  }}
                  className={`rounded-md px-2.5 py-1.5 font-semibold transition whitespace-nowrap shrink-0 ${
                    mode === m ? 'bg-[#F5B700] text-[#0B162C]' : 'text-slate-300 hover:text-white'
                  }`}
                >
                  {m === 'a4' ? 'A4 Invoice' : m === 'kot' ? 'Kitchen Ticket' : `${m} Thermal`}
                </button>
              ))}
            </div>
            <button
              type="button"
              onClick={onClose}
              className="hidden sm:block rounded-lg p-1.5 text-slate-300 hover:bg-white/10 hover:text-white shrink-0"
              aria-label="Close receipt preview"
            >
              <X className="h-5 w-5" />
            </button>
          </div>
        </div>

        {/* Status / Warning Banner */}
        {feedback && (
          <div
            className={`px-4 py-2.5 text-xs font-semibold flex items-start gap-2 border-b shrink-0 ${
              feedback.type === 'success'
                ? 'bg-emerald-50 text-emerald-900 border-emerald-200'
                : feedback.type === 'warning'
                ? 'bg-amber-50 text-amber-900 border-amber-200'
                : 'bg-red-50 text-red-900 border-red-200'
            }`}
          >
            {feedback.type === 'success' ? (
              <CheckCircle2 className="h-4 w-4 text-emerald-600 shrink-0 mt-0.5" />
            ) : (
              <AlertTriangle className="h-4 w-4 text-amber-600 shrink-0 mt-0.5" />
            )}
            <span>{feedback.text}</span>
          </div>
        )}

        {/* Optional Email Form Drawer */}
        {showEmailForm && mode !== 'kot' && (
          <form
            onSubmit={handleSendEmail}
            className="px-4 py-3 bg-slate-50 border-b border-slate-200 flex flex-wrap items-center gap-2 shrink-0"
          >
            <input
              type="email"
              required
              value={emailTo}
              onChange={(e) => setEmailTo(e.target.value)}
              placeholder="customer@example.com"
              className="flex-1 min-w-[200px] rounded-lg border border-slate-300 bg-white px-3 py-1.5 text-xs"
            />
            <button
              type="submit"
              disabled={busyAction === 'email'}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B162C] px-3.5 py-1.5 text-xs font-bold text-[#F5B700] hover:bg-[#132347] disabled:opacity-50"
            >
              <Send className="h-3.5 w-3.5" />
              {busyAction === 'email' ? 'Sending...' : 'Send Receipt'}
            </button>
            <button
              type="button"
              onClick={() => setShowEmailForm(false)}
              className="rounded-lg border border-slate-300 bg-white px-2.5 py-1.5 text-xs font-semibold text-slate-600"
            >
              Cancel
            </button>
          </form>
        )}

        {/* Printable Document Preview */}
        <div className="bg-[#F8F6F0] p-4 sm:p-6 flex-1 overflow-y-auto flex justify-center">
          <div
            className={`w-full ${widthClass} bg-white border border-slate-200 shadow-sm text-slate-900 h-fit ${
              mode === 'a4' ? 'p-5 sm:p-8 font-sans text-sm' : 'p-4 font-mono text-xs'
            }`}
          >
            {isTableMode && tableSummary ? (
              <div className="space-y-3.5">
                <div className={mode === 'a4' ? 'flex justify-between items-start border-b border-slate-200 pb-3' : 'text-center border-b border-dashed border-slate-400 pb-3'}>
                  <div>
                    <h2 className={mode === 'a4' ? 'font-display text-2xl font-bold text-[#0B162C]' : 'text-sm font-bold uppercase'}>
                      {settings.restaurantName}
                    </h2>
                    <p className="text-xs text-slate-600 mt-0.5">{settings.address}</p>
                    <p className="text-xs text-slate-600">Tel: {settings.phone}</p>
                    {settings.abn && <p className="text-xs font-semibold text-slate-800">ABN: {settings.abn}</p>}
                  </div>
                  <div className={mode === 'a4' ? 'text-right' : 'mt-2 pt-2 border-t border-dashed border-slate-300'}>
                    <p className="font-extrabold text-[#0B162C]">
                      TABLE {tableSummary.table.tableNumber} BILL
                    </p>
                    <p className={`text-[11px] font-bold uppercase ${tableIsPaid ? 'text-emerald-700' : 'text-red-600'}`}>
                      {tableIsPaid ? 'PAID IN FULL' : 'UNPAID — NOT A PAID RECEIPT'}
                    </p>
                    <p className="text-[11px] text-slate-600">{formatBrisbaneDateTime(new Date())}</p>
                    <p className="text-[10px] text-slate-500">
                      Orders: {tableSummary.activeOrders.map((o) => `#${o.orderNumber}`).join(', ') || 'None'}
                    </p>
                  </div>
                </div>

                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-300 text-[11px] text-slate-500">
                      <th className="py-1 font-semibold">Item</th>
                      <th className="py-1 text-center font-semibold">Qty</th>
                      <th className="py-1 text-right font-semibold">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {tableSummary.activeOrders.flatMap((ord) =>
                      ord.items.map((item) => (
                        <tr key={`${ord.id}_${item.lineId}`}>
                          <td className="py-1.5 pr-2 align-top">
                            <div className="font-medium text-slate-900">{item.productName}</div>
                            <div className="text-[10px] text-slate-500">
                              #{ord.orderNumber} · {formatSourceLabel(ord.source)}
                            </div>
                          </td>
                          <td className="py-1.5 text-center align-top tabular-nums">{item.quantity}</td>
                          <td className="py-1.5 text-right align-top tabular-nums font-semibold">
                            {formatAUD(item.lineTotal)}
                          </td>
                        </tr>
                      ))
                    )}
                    {draftNewItems.map((item) => (
                      <tr key={`draft_${item.lineId}`} className="bg-amber-50/50">
                        <td className="py-1.5 pr-2 align-top">
                          <div className="font-medium text-slate-900">{item.productName}</div>
                          <div className="text-[10px] text-amber-800">Unsent cart item</div>
                        </td>
                        <td className="py-1.5 text-center align-top tabular-nums">{item.quantity}</td>
                        <td className="py-1.5 text-right align-top tabular-nums font-semibold">
                          {formatAUD(item.lineTotal)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <div className="border-t border-dashed border-slate-400 pt-2.5 space-y-1 text-xs">
                  <div className="flex justify-between">
                    <span>Subtotal</span>
                    <span className="tabular-nums">{formatAUD(roundMoney(tableSummary.existingSubtotal + draftNewSubtotal))}</span>
                  </div>
                  {tableSummary.discountsTotal > 0 && (
                    <div className="flex justify-between text-emerald-700">
                      <span>Discount</span>
                      <span className="tabular-nums">-{formatAUD(tableSummary.discountsTotal)}</span>
                    </div>
                  )}
                  {settings.gstRegistered && tableSummary.gstTotal > 0 && (
                    <div className="flex justify-between text-slate-600">
                      <span>Includes GST (10%)</span>
                      <span className="tabular-nums">{formatAUD(tableSummary.gstTotal)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-base font-bold text-slate-950 pt-1.5 border-t border-slate-300">
                    <span>Total Table Bill (AUD)</span>
                    <span className="tabular-nums">{formatAUD(tableGrandTotal)}</span>
                  </div>
                  <div className="flex justify-between text-emerald-700 font-semibold">
                    <span>Amount Paid</span>
                    <span className="tabular-nums">{formatAUD(tableSummary.paidAmount)}</span>
                  </div>
                  <div className={`flex justify-between font-extrabold ${tableGrandDue > 0.01 ? 'text-red-600' : 'text-emerald-700'}`}>
                    <span>Outstanding Balance</span>
                    <span className="tabular-nums">{formatAUD(tableGrandDue)}</span>
                  </div>
                </div>
              </div>
            ) : order && mode === 'kot' ? (
              <div className="space-y-3">
                <div className="border-b-2 border-dashed border-slate-800 pb-2 text-center">
                  <p className="text-base font-bold uppercase tracking-wide">KITCHEN ORDER TICKET</p>
                  {itemsOverride && itemsOverride.length > 0 && (
                    <p className="mt-1 inline-block rounded bg-slate-900 px-2 py-0.5 text-[11px] font-bold text-amber-400">
                      ADDITIONAL ITEMS ONLY
                    </p>
                  )}
                  <p className="text-lg font-extrabold mt-0.5">#{order.orderNumber}</p>
                  <p className="text-xs mt-0.5">
                    {formatSourceLabel(order.source).toUpperCase()} · {order.orderType.replace('_', ' ').toUpperCase()}
                    {order.orderType === 'dine_in'
                      ? order.tableNumber
                        ? ` · TABLE ${order.tableNumber}`
                        : ' · UNASSIGNED TABLE'
                      : ''}
                  </p>
                  <p className="text-[11px]">{formatBrisbaneDateTime(order.createdAt)}</p>
                </div>

                {order.customerName && <p className="text-xs font-semibold">Guest: {order.customerName}</p>}

                <div className="divide-y divide-dashed divide-slate-400">
                  {itemsToRender.map((item) => (
                    <div key={item.lineId} className="py-2">
                      <div className="text-sm font-bold">
                        {item.quantity}x {item.productName}
                      </div>
                      {item.spiceLevel && item.spiceLevel !== 'none' && (
                        <p className="text-xs font-bold uppercase mt-0.5">SPICE: {item.spiceLevel}</p>
                      )}
                      {item.addons.length > 0 && (
                        <p className="text-xs mt-0.5">+ {item.addons.map((a) => a.name).join(', ')}</p>
                      )}
                      {item.instructions && <p className="text-xs font-semibold mt-0.5">NOTE: {item.instructions}</p>}
                      {item.allergensVerified && item.allergens && (
                        <p className="text-xs font-bold uppercase mt-0.5 border border-black px-1 py-0.5">
                          ALLERGY: {item.allergens}
                        </p>
                      )}
                    </div>
                  ))}
                </div>

                {order.notes && (
                  <div className="border-t-2 border-dashed border-slate-800 pt-2">
                    <p className="font-bold">ORDER NOTES:</p>
                    <p>{order.notes}</p>
                  </div>
                )}
                <p className="text-center text-[10px] text-slate-500 pt-1 border-t border-dashed border-slate-300">
                  NO PRICES SHOWN — KITCHEN COPY
                </p>
              </div>
            ) : order ? (
              <div className="space-y-4">
                <div className={mode === 'a4' ? 'flex justify-between items-start border-b border-slate-200 pb-4' : 'text-center border-b border-dashed border-slate-400 pb-3'}>
                  <div>
                    <h2 className={mode === 'a4' ? 'font-display text-2xl font-bold text-[#0B162C]' : 'text-sm font-bold uppercase'}>
                      {settings.restaurantName}
                    </h2>
                    <p className="text-xs text-slate-600 mt-0.5">{settings.tagline}</p>
                    <p className="text-xs text-slate-600 mt-1">{settings.address}</p>
                    <p className="text-xs text-slate-600">Tel: {settings.phone}</p>
                    {settings.abn && <p className="text-xs font-semibold text-slate-800 mt-0.5">ABN: {settings.abn}</p>}
                  </div>
                  <div className={mode === 'a4' ? 'text-right' : 'mt-2 pt-2 border-t border-dashed border-slate-300'}>
                    <p className={mode === 'a4' ? 'text-lg font-bold text-[#0B162C]' : 'font-bold'}>
                      {orderIsPaid
                        ? settings.gstRegistered && settings.abn
                          ? 'TAX INVOICE'
                          : 'CUSTOMER RECEIPT'
                        : 'UNPAID BILL'}
                    </p>
                    <p className={`text-[11px] font-extrabold ${orderIsPaid ? 'text-emerald-700' : 'text-red-600'}`}>
                      {orderIsPaid ? 'PAID IN FULL' : 'NOT A PAID RECEIPT'}
                    </p>
                    <p className="tabular-nums font-semibold">#{order.orderNumber}</p>
                    <p className="text-[11px] text-slate-600">{formatBrisbaneDateTime(order.createdAt)}</p>
                    <p className="text-[11px] uppercase text-slate-600">
                      {order.orderType.replace('_', ' ')} · {formatSourceLabel(order.source)}
                      {order.tableNumber ? ` · Table ${order.tableNumber}` : ''}
                    </p>
                  </div>
                </div>

                {(order.customerName || order.customerPhone || order.deliveryAddress) && (
                  <div className="border-b border-dashed border-slate-300 pb-2 text-xs space-y-0.5">
                    {order.customerName && <p><strong>Customer:</strong> {order.customerName}</p>}
                    {order.customerPhone && <p><strong>Phone:</strong> {order.customerPhone}</p>}
                    {order.deliveryAddress && <p><strong>Delivery:</strong> {order.deliveryAddress}</p>}
                  </div>
                )}

                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-300 text-[11px] text-slate-500">
                      <th className="py-1.5 font-semibold">Item</th>
                      <th className="py-1.5 text-center font-semibold">Qty</th>
                      <th className="py-1.5 text-right font-semibold">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {itemsToRender.map((item) => (
                      <tr key={item.lineId}>
                        <td className="py-1.5 pr-2 align-top">
                          <div className="font-medium text-slate-900">{item.productName}</div>
                          {item.spiceLevel && item.spiceLevel !== 'none' && (
                            <div className="text-[11px] text-slate-500">Spice: {item.spiceLevel}</div>
                          )}
                          {item.addons.length > 0 && (
                            <div className="text-[11px] text-slate-500">
                              + {item.addons.map((a) => `${a.name} (${formatAUD(a.price)})`).join(', ')}
                            </div>
                          )}
                          {item.instructions && (
                            <div className="text-[11px] italic text-slate-500">{item.instructions}</div>
                          )}
                        </td>
                        <td className="py-1.5 text-center align-top tabular-nums">{item.quantity}</td>
                        <td className="py-1.5 text-right align-top tabular-nums font-medium">
                          {formatAUD(item.lineTotal)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>

                <div className="border-t border-dashed border-slate-400 pt-3 space-y-1 text-xs">
                  <div className="flex justify-between">
                    <span>Subtotal</span>
                    <span className="tabular-nums">{formatAUD(order.subtotal)}</span>
                  </div>
                  {order.discountAmount > 0 && (
                    <div className="flex justify-between text-emerald-700">
                      <span>Discount {order.couponCode ? `(${order.couponCode})` : ''}</span>
                      <span className="tabular-nums">-{formatAUD(order.discountAmount)}</span>
                    </div>
                  )}
                  {order.deliveryFee > 0 && (
                    <div className="flex justify-between">
                      <span>Delivery Charge</span>
                      <span className="tabular-nums">{formatAUD(order.deliveryFee)}</span>
                    </div>
                  )}
                  {settings.gstRegistered && order.gstAmount > 0 && (
                    <div className="flex justify-between text-slate-600">
                      <span>Includes GST (10%)</span>
                      <span className="tabular-nums">{formatAUD(order.gstAmount)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-base font-bold text-slate-950 pt-1.5 border-t border-slate-300">
                    <span>Total (AUD)</span>
                    <span className="tabular-nums">{formatAUD(order.total)}</span>
                  </div>
                  <div className="flex justify-between text-emerald-700 font-semibold">
                    <span>Amount Paid</span>
                    <span className="tabular-nums">{formatAUD(order.paidAmount ?? 0)}</span>
                  </div>
                  {orderOutstanding > 0.01 && (
                    <div className="flex justify-between text-red-600 font-extrabold">
                      <span>Outstanding Balance</span>
                      <span className="tabular-nums">{formatAUD(orderOutstanding)}</span>
                    </div>
                  )}
                </div>

                <div className="border-t border-dashed border-slate-300 pt-3 text-center text-[11px] text-slate-500 space-y-1">
                  <p>{settings.receiptConfig?.footerText || 'Thank you for dining with The Egg Town Brisbane!'}</p>
                  {effectiveEnv === 'test' && (
                    <p className="font-bold text-amber-700 uppercase">TEST ENVIRONMENT DOCUMENT</p>
                  )}
                </div>
              </div>
            ) : null}
          </div>
        </div>

        {/* Independent Action Buttons Footer */}
        <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-slate-200 bg-white px-4 sm:px-5 py-3.5 shrink-0">
          <div className="flex flex-wrap items-center gap-2">
            {mode !== 'kot' && (
              <button
                type="button"
                disabled={Boolean(busyAction)}
                onClick={() => setShowEmailForm((v) => !v)}
                className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs sm:text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              >
                <Mail className="h-4 w-4 text-slate-600" />
                Email Receipt
              </button>
            )}
            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={() => handlePrint(true)}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-300 bg-white px-3.5 py-2 text-xs sm:text-sm font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50"
              title="Prints a copy clearly labelled REPRINT without duplicating any database record"
            >
              <RotateCcw className="h-4 w-4 text-slate-600" />
              {busyAction === 'reprint' ? 'Reprinting...' : 'Reprint'}
            </button>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={() => handleDownloadPdf(false)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#F5B700] px-4 py-2 text-xs sm:text-sm font-extrabold text-[#0B162C] hover:bg-[#e5aa00] disabled:opacity-50 shadow-sm"
            >
              <Download className="h-4 w-4" />
              {busyAction === 'pdf' ? 'Generating PDF...' : 'Download PDF'}
            </button>
            <button
              type="button"
              disabled={Boolean(busyAction)}
              onClick={() => handlePrint(false)}
              className="inline-flex items-center gap-1.5 rounded-lg bg-[#0B162C] px-4 py-2 text-xs sm:text-sm font-bold text-white hover:bg-[#132347] disabled:opacity-50 shadow-sm"
            >
              <Printer className="h-4 w-4 text-[#F5B700]" />
              {busyAction === 'print' ? 'Printing...' : 'Print'}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
