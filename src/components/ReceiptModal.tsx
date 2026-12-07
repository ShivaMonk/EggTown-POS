import React, { useState } from 'react';
import { FileText, Mail, Printer, Receipt, X } from 'lucide-react';
import { formatAUD, formatBrisbaneDateTime } from '../lib/calculations';
import { Order, RestaurantSettings } from '../types';

interface ReceiptModalProps {
  order: Order;
  settings: RestaurantSettings;
  initialMode?: '80mm' | '58mm' | 'a4' | 'kot';
  onClose: () => void;
}

export const ReceiptModal: React.FC<ReceiptModalProps> = ({
  order,
  settings,
  initialMode = '80mm',
  onClose,
}) => {
  const [mode, setMode] = useState<'80mm' | '58mm' | 'a4' | 'kot'>(initialMode);
  const [emailSentNote, setEmailSentNote] = useState('');

  const handlePrint = () => {
    window.print();
  };

  const handleEmailReceipt = () => {
    const recipient = order.customerEmail || '';
    const subject = encodeURIComponent(
      `${settings.gstRegistered ? 'Tax Invoice' : 'Receipt'} #${order.orderNumber} — ${settings.restaurantName}`
    );
    const lines = [
      `${settings.restaurantName}`,
      settings.address,
      `Phone: ${settings.phone}`,
      settings.abn ? `ABN: ${settings.abn}` : '',
      `Order #${order.orderNumber} (${formatBrisbaneDateTime(order.createdAt)})`,
      '--------------------------------',
      ...order.items.map(
        (i) => `${i.quantity}x ${i.productName} — ${formatAUD(i.lineTotal)}`
      ),
      '--------------------------------',
      `Subtotal: ${formatAUD(order.subtotal)}`,
      order.discountAmount > 0 ? `Discount: -${formatAUD(order.discountAmount)}` : '',
      order.deliveryFee > 0 ? `Delivery Fee: ${formatAUD(order.deliveryFee)}` : '',
      settings.gstRegistered ? `GST Included (10%): ${formatAUD(order.gstAmount)}` : '',
      `TOTAL AUD: ${formatAUD(order.total)}`,
      `Payment Status: ${order.paymentStatus.toUpperCase()}`,
      '',
      settings.receiptConfig?.footerText || 'Thank you for ordering with The Egg Town Brisbane!',
    ].filter(Boolean);

    const mailto = `mailto:${encodeURIComponent(recipient)}?subject=${subject}&body=${encodeURIComponent(lines.join('\n'))}`;
    window.location.href = mailto;
    setEmailSentNote(
      recipient
        ? `Opened email client for ${recipient}.`
        : 'Opened email client with pre-filled receipt.'
    );
  };

  const widthClass =
    mode === '58mm'
      ? 'max-w-[240px]'
      : mode === '80mm' || mode === 'kot'
      ? 'max-w-[330px]'
      : 'max-w-[740px]';

  return (
    <div className="fixed inset-0 z-[60] flex items-end sm:items-center justify-center bg-black/65 p-0 sm:p-4 overflow-y-auto">
      <div className="w-full max-w-3xl rounded-t-2xl sm:rounded-xl bg-white shadow-2xl border border-slate-200 overflow-hidden max-h-[92dvh] flex flex-col pb-safe sm:my-auto">
        {/* Controls Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 border-b border-slate-200 bg-[#0B162C] px-4 sm:px-5 py-3.5 text-white shrink-0">
          <div className="flex items-center justify-between gap-2">
            <div className="flex items-center gap-2 min-w-0">
              <Receipt className="h-5 w-5 text-[#F5B700] shrink-0" />
              <span className="font-display text-sm sm:text-base font-bold truncate">
                Receipt · #{order.orderNumber}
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
            <div className="flex items-center rounded-lg bg-[#132347] p-1 text-xs overflow-x-auto no-scrollbar ios-scroll max-w-full">
              {(['80mm', '58mm', 'a4', 'kot'] as const).map((m) => (
                <button
                  key={m}
                  type="button"
                  onClick={() => setMode(m)}
                  className={`rounded-md px-2.5 py-1.5 font-medium transition whitespace-nowrap shrink-0 ${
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

        {/* Printable Document Preview */}
        <div className="bg-[#F8F6F0] p-4 sm:p-6 flex-1 overflow-y-auto ios-scroll flex justify-center">
          <div
            id="eggtown-print-area"
            className={`w-full ${widthClass} bg-white border border-slate-200 shadow-sm text-slate-900 h-fit ${
              mode === 'a4' ? 'p-5 sm:p-8 font-sans text-sm' : 'p-4 font-mono text-xs'
            }`}
          >
            {mode === 'kot' ? (
              <div className="space-y-3">
                <div className="border-b-2 border-dashed border-slate-800 pb-2 text-center">
                  <p className="text-base font-bold uppercase tracking-wide">KITCHEN ORDER TICKET</p>
                  <p className="text-lg font-extrabold mt-0.5">#{order.orderNumber}</p>
                  <p className="text-xs mt-0.5">
                    {order.source.toUpperCase()} · {order.orderType.replace('_', ' ').toUpperCase()}
                    {order.tableNumber ? ` · TABLE ${order.tableNumber}` : ''}
                  </p>
                  <p className="text-[11px]">{formatBrisbaneDateTime(order.createdAt)}</p>
                </div>

                {order.customerName && (
                  <p className="text-xs font-semibold">Customer: {order.customerName}</p>
                )}

                <div className="divide-y divide-dashed divide-slate-400">
                  {order.items.map((item) => (
                    <div key={item.lineId} className="py-2">
                      <div className="flex items-start justify-between gap-2 text-sm font-bold">
                        <span>
                          {item.quantity}x {item.productName}
                        </span>
                      </div>
                      {item.spiceLevel && item.spiceLevel !== 'none' && (
                        <p className="text-xs font-bold uppercase mt-0.5">
                          SPICE: {item.spiceLevel}
                        </p>
                      )}
                      {item.addons.length > 0 && (
                        <p className="text-xs mt-0.5">
                          + {item.addons.map((a) => a.name).join(', ')}
                        </p>
                      )}
                      {item.instructions && (
                        <p className="text-xs font-semibold mt-0.5">
                          NOTE: {item.instructions}
                        </p>
                      )}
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
              </div>
            ) : (
              <div className="space-y-4">
                {/* Header */}
                <div className={mode === 'a4' ? 'flex justify-between items-start border-b border-slate-200 pb-4' : 'text-center border-b border-dashed border-slate-400 pb-3'}>
                  <div>
                    <h2 className={mode === 'a4' ? 'font-display text-2xl font-bold text-[#0B162C]' : 'text-sm font-bold uppercase'}>
                      {settings.restaurantName}
                    </h2>
                    <p className="text-xs text-slate-600 mt-0.5">{settings.tagline}</p>
                    <p className="text-xs text-slate-600 mt-1">{settings.address}</p>
                    <p className="text-xs text-slate-600">Tel: {settings.phone}</p>
                    {settings.abn ? (
                      <p className="text-xs font-semibold text-slate-800 mt-0.5">ABN: {settings.abn}</p>
                    ) : (
                      <p className="text-[11px] text-slate-400 mt-0.5">ABN not configured</p>
                    )}
                  </div>

                  <div className={mode === 'a4' ? 'text-right' : 'mt-2 pt-2 border-t border-dashed border-slate-300'}>
                    <p className={mode === 'a4' ? 'text-lg font-bold text-[#0B162C]' : 'font-bold'}>
                      {settings.gstRegistered ? 'TAX INVOICE' : 'RECEIPT'}
                    </p>
                    <p className="tabular-nums font-semibold">#{order.orderNumber}</p>
                    {order.externalOrderId && (
                      <p className="text-[11px] text-slate-600">Ext ID: {order.externalOrderId}</p>
                    )}
                    <p className="text-[11px] text-slate-600">{formatBrisbaneDateTime(order.createdAt)}</p>
                    <p className="text-[11px] uppercase text-slate-600">
                      {order.orderType.replace('_', ' ')} · {order.source}
                      {order.tableNumber ? ` · T${order.tableNumber}` : ''}
                    </p>
                  </div>
                </div>

                {/* Customer Info */}
                {(order.customerName || order.customerPhone || order.deliveryAddress) && (
                  <div className="border-b border-dashed border-slate-300 pb-2 text-xs space-y-0.5">
                    {order.customerName && <p><strong>Customer:</strong> {order.customerName}</p>}
                    {order.customerPhone && <p><strong>Phone:</strong> {order.customerPhone}</p>}
                    {order.deliveryAddress && <p><strong>Delivery:</strong> {order.deliveryAddress}</p>}
                  </div>
                )}

                {/* Items */}
                <table className="w-full text-left border-collapse">
                  <thead>
                    <tr className="border-b border-slate-300 text-[11px] text-slate-500">
                      <th className="py-1.5 font-semibold">Item</th>
                      <th className="py-1.5 text-center font-semibold">Qty</th>
                      <th className="py-1.5 text-right font-semibold">Amount</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100">
                    {order.items.map((item) => (
                      <tr key={item.lineId}>
                        <td className="py-1.5 pr-2 align-top">
                          <div className="font-medium text-slate-900">
                            {item.productName}
                            {item.gstClassification === 'gst_free' && (
                              <span className="ml-1 text-[10px] text-slate-500">(GST-Free)</span>
                            )}
                          </div>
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

                {/* Totals */}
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
                      <span>
                        Delivery Charge
                        {order.deliveryDistanceKm ? ` (${order.deliveryDistanceKm.toFixed(1)} km)` : ''}
                      </span>
                      <span className="tabular-nums">{formatAUD(order.deliveryFee)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-base font-bold text-slate-950 pt-1.5 border-t border-slate-300">
                    <span>Total (AUD)</span>
                    <span className="tabular-nums">{formatAUD(order.total)}</span>
                  </div>

                  {settings.gstRegistered ? (
                    <div className="flex justify-between text-slate-600 pt-1">
                      <span>Includes GST (10% · Taxable ÷ 11)</span>
                      <span className="tabular-nums">{formatAUD(order.gstAmount)}</span>
                    </div>
                  ) : (
                    <p className="text-[11px] text-slate-500 pt-1">
                      GST not charged (business GST registration disabled in settings).
                    </p>
                  )}

                  <div className="flex justify-between pt-2 text-slate-700 border-t border-slate-200">
                    <span>Payment Status</span>
                    <span className="font-semibold uppercase">{order.paymentStatus.replace('_', ' ')}</span>
                  </div>
                  <div className="flex justify-between text-slate-700">
                    <span>Amount Paid</span>
                    <span className="tabular-nums">{formatAUD(order.paidAmount)}</span>
                  </div>
                  {order.refundedAmount > 0 && (
                    <div className="flex justify-between text-red-600 font-semibold">
                      <span>Refunded</span>
                      <span className="tabular-nums">-{formatAUD(order.refundedAmount)}</span>
                    </div>
                  )}
                </div>

                {/* Footer */}
                <div className="border-t border-dashed border-slate-300 pt-3 text-center text-[11px] text-slate-500 space-y-1">
                  <p>{settings.receiptConfig?.footerText || 'Thank you for dining with The Egg Town Brisbane!'}</p>
                  {order.environment === 'test' && (
                    <p className="font-bold text-amber-700 uppercase">TEST ENVIRONMENT RECEIPT</p>
                  )}
                </div>
              </div>
            )}
          </div>
        </div>

        {/* Action Footer */}
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-slate-200 bg-white px-5 py-3.5">
          <p className="text-xs text-slate-500">
            {emailSentNote || 'Print directly to 58mm/80mm thermal printer or save as A4 PDF via Print dialog.'}
          </p>
          <div className="flex items-center gap-2.5">
            <button
              type="button"
              onClick={handleEmailReceipt}
              className="inline-flex items-center gap-2 rounded-lg border border-slate-300 bg-white px-4 py-2 text-sm font-medium text-slate-700 hover:bg-slate-50"
            >
              <Mail className="h-4 w-4" />
              Email Receipt
            </button>
            <button
              type="button"
              onClick={handlePrint}
              className="inline-flex items-center gap-2 rounded-lg bg-[#0B162C] px-4 py-2 text-sm font-semibold text-white hover:bg-[#132347]"
            >
              {mode === 'a4' ? <FileText className="h-4 w-4 text-[#F5B700]" /> : <Printer className="h-4 w-4 text-[#F5B700]" />}
              Print / Save PDF
            </button>
          </div>
        </div>
      </div>
    </div>
  );
};
