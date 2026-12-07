import { Timestamp } from 'firebase/firestore';
import { Coupon, DeliveryConfig, OrderItem, OrderSource } from '../types';

export const BRISBANE_TZ = 'Australia/Brisbane';

export function roundMoney(n: number): number {
  return Math.round((n + Number.EPSILON) * 100) / 100;
}

export function formatAUD(amount: number): string {
  const safe = Number.isFinite(amount) ? amount : 0;
  return new Intl.NumberFormat('en-AU', {
    style: 'currency',
    currency: 'AUD',
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  }).format(safe);
}

export function toDate(value?: Timestamp | Date | string | null): Date {
  if (!value) return new Date();
  if (value instanceof Date) return value;
  if (typeof value === 'string') return new Date(value);
  if (typeof (value as Timestamp).toDate === 'function') {
    return (value as Timestamp).toDate();
  }
  return new Date();
}

export function formatBrisbaneDateTime(value?: Timestamp | Date | string | null): string {
  const date = toDate(value);
  return new Intl.DateTimeFormat('en-AU', {
    timeZone: BRISBANE_TZ,
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

export function formatBrisbaneTime(value?: Timestamp | Date | string | null): string {
  const date = toDate(value);
  return new Intl.DateTimeFormat('en-AU', {
    timeZone: BRISBANE_TZ,
    hour: '2-digit',
    minute: '2-digit',
    hour12: true,
  }).format(date);
}

export function formatBrisbaneDateKey(value?: Timestamp | Date | string | null): string {
  const date = toDate(value);
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: BRISBANE_TZ,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const y = parts.find((p) => p.type === 'year')?.value ?? '2026';
  const m = parts.find((p) => p.type === 'month')?.value ?? '01';
  const d = parts.find((p) => p.type === 'day')?.value ?? '01';
  return `${y}-${m}-${d}`;
}

export function getBrisbaneHour(value?: Timestamp | Date | string | null): number {
  const date = toDate(value);
  const hourStr = new Intl.DateTimeFormat('en-AU', {
    timeZone: BRISBANE_TZ,
    hour: '2-digit',
    hour12: false,
  }).format(date);
  return Number(hourStr) % 24;
}

/**
 * Australian GST-inclusive pricing calculator.
 * For GST-inclusive taxable items when business is GST-registered:
 *   GST = inclusive taxable total / 11
 * Never adds GST again on top of GST-inclusive prices.
 * Supports mixed-tax transactions (e.g., gst_free Salad + gst_inclusive dishes).
 */
export function calculateOrderTotals(params: {
  items: OrderItem[];
  discountAmount?: number;
  deliveryFee?: number;
  gstRegistered: boolean;
}) {
  const { items, gstRegistered } = params;
  const deliveryFee = Math.max(0, Number(params.deliveryFee ?? 0));

  let subtotal = 0;
  let taxableItemsTotal = 0;

  for (const item of items) {
    const line = Math.max(0, Number(item.lineTotal ?? 0));
    subtotal += line;
    if (item.gstClassification === 'gst_inclusive') {
      taxableItemsTotal += line;
    }
  }

  const discountAmount = Math.min(subtotal, Math.max(0, Number(params.discountAmount ?? 0)));
  const discountedSubtotal = Math.max(0, subtotal - discountAmount);
  const taxableProportion = subtotal > 0 ? taxableItemsTotal / subtotal : 0;
  const taxableInclusiveTotal = discountedSubtotal * taxableProportion + deliveryFee;
  const gstAmount = gstRegistered ? roundMoney(taxableInclusiveTotal / 11) : 0;
  const total = roundMoney(discountedSubtotal + deliveryFee);

  return {
    subtotal: roundMoney(subtotal),
    discountAmount: roundMoney(discountAmount),
    deliveryFee: roundMoney(deliveryFee),
    gstAmount,
    total,
  };
}

export function calculateDeliveryFeeFormula(
  distanceKm: number,
  subtotal: number,
  config: DeliveryConfig,
  source: OrderSource = 'website',
  postcode?: string
): { eligible: boolean; fee: number; error?: string; breakdown?: string } {
  if (source === 'ubereats' || source === 'doordash') {
    return { eligible: true, fee: 0, breakdown: 'Marketplace-managed delivery ($0 restaurant fee).' };
  }
  if (!Number.isFinite(distanceKm) || distanceKm < 0) {
    return { eligible: false, fee: 0, error: 'Enter a valid driving distance (km).' };
  }
  if (distanceKm > config.maxRadiusKm) {
    return {
      eligible: false,
      fee: 0,
      error: `Distance ${distanceKm.toFixed(1)} km exceeds maximum delivery radius of ${config.maxRadiusKm} km.`,
    };
  }
  if (config.allowedPostcodes.length > 0 && postcode && !config.allowedPostcodes.includes(postcode.trim())) {
    return {
      eligible: false,
      fee: 0,
      error: `Postcode ${postcode} is outside allowed delivery postcodes.`,
    };
  }
  if (subtotal < config.minDeliveryOrder) {
    return {
      eligible: false,
      fee: 0,
      error: `Minimum delivery order is ${formatAUD(config.minDeliveryOrder)}.`,
    };
  }
  if (config.freeDeliveryAbove && subtotal >= config.freeDeliveryAbove) {
    return {
      eligible: true,
      fee: 0,
      breakdown: `Free delivery applied (order >= ${formatAUD(config.freeDeliveryAbove)}).`,
    };
  }
  const extraKm = Math.max(0, distanceKm - config.includedDistanceKm);
  const peak = config.peakHourEnabled ? config.peakHourSurcharge : 0;
  const fee = roundMoney(config.baseFee + extraKm * config.additionalRatePerKm + peak);
  return {
    eligible: true,
    fee,
    breakdown: `Base ${formatAUD(config.baseFee)} + ${extraKm.toFixed(2)} km × ${formatAUD(config.additionalRatePerKm)}/km${peak > 0 ? ` + ${formatAUD(peak)} peak` : ''}`,
  };
}

export function evaluateCoupon(
  coupon: Coupon,
  subtotal: number,
  deliveryFee: number,
  channel: OrderSource
): { valid: boolean; discount: number; freeDelivery: boolean; reason?: string } {
  if (!coupon.active) return { valid: false, discount: 0, freeDelivery: false, reason: 'Coupon is inactive.' };
  const nowIso = new Date().toISOString();
  if (coupon.startsAt && nowIso < coupon.startsAt) {
    return { valid: false, discount: 0, freeDelivery: false, reason: 'Coupon has not started yet.' };
  }
  if (coupon.endsAt && nowIso > coupon.endsAt) {
    return { valid: false, discount: 0, freeDelivery: false, reason: 'Coupon has expired.' };
  }
  if (coupon.maxUses && (coupon.usageCount ?? 0) >= coupon.maxUses) {
    return { valid: false, discount: 0, freeDelivery: false, reason: 'Coupon usage limit reached.' };
  }
  if (coupon.channels && coupon.channels.length > 0 && !coupon.channels.includes(channel)) {
    return { valid: false, discount: 0, freeDelivery: false, reason: `Not valid for ${channel} orders.` };
  }
  if (subtotal < coupon.minOrderAmount) {
    return {
      valid: false,
      discount: 0,
      freeDelivery: false,
      reason: `Minimum order of ${formatAUD(coupon.minOrderAmount)} required.`,
    };
  }
  if (coupon.type === 'free_delivery') {
    return { valid: true, discount: 0, freeDelivery: deliveryFee > 0 };
  }
  if (coupon.type === 'percentage' || coupon.type === 'first_order') {
    return {
      valid: true,
      discount: roundMoney(subtotal * (Math.min(100, coupon.value) / 100)),
      freeDelivery: false,
    };
  }
  return {
    valid: true,
    discount: roundMoney(Math.min(subtotal, coupon.value)),
    freeDelivery: false,
  };
}

export function playOrderAlertChime() {
  try {
    const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtx) return;
    const ctx = new AudioCtx();
    const now = ctx.currentTime;
    const notes = [880, 1174.66, 1318.51];
    notes.forEach((freq, idx) => {
      const osc = ctx.createOscillator();
      const gain = ctx.createGain();
      osc.type = 'triangle';
      osc.frequency.setValueAtTime(freq, now + idx * 0.11);
      gain.gain.setValueAtTime(0.18, now + idx * 0.11);
      gain.gain.exponentialRampToValueAtTime(0.001, now + idx * 0.11 + 0.35);
      osc.connect(gain);
      gain.connect(ctx.destination);
      osc.start(now + idx * 0.11);
      osc.stop(now + idx * 0.11 + 0.36);
    });
  } catch {
    // Ignore audio context autoplay restrictions cleanly
  }
}

export function downloadCSV(filename: string, headers: string[], rows: Array<Array<string | number | boolean | null | undefined>>) {
  const escapeCell = (val: string | number | boolean | null | undefined) => {
    const str = String(val ?? '');
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };
  const csv = '\uFEFF' + [headers.map(escapeCell).join(','), ...rows.map((r) => r.map(escapeCell).join(','))].join('\n');
  const blob = new Blob([csv], { type: 'text/csv;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}

export function downloadExcelXml(filename: string, sheetName: string, headers: string[], rows: Array<Array<string | number | boolean | null | undefined>>) {
  const esc = (v: unknown) =>
    String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;');
  const rowXml = (cells: Array<unknown>, isHeader = false) =>
    `<Row>${cells
      .map((c) => {
        const isNum = !isHeader && typeof c === 'number' && Number.isFinite(c);
        return `<Cell><Data ss:Type="${isNum ? 'Number' : 'String'}">${esc(c)}</Data></Cell>`;
      })
      .join('')}</Row>`;
  const xml = `<?xml version="1.0"?><?mso-application progid="Excel.Sheet"?>
<Workbook xmlns="urn:schemas-microsoft-com:office:spreadsheet" xmlns:ss="urn:schemas-microsoft-com:office:spreadsheet">
<Worksheet ss:Name="${esc(sheetName.slice(0, 30))}"><Table>
${rowXml(headers, true)}
${rows.map((r) => rowXml(r, false)).join('\n')}
</Table></Worksheet></Workbook>`;
  const blob = new Blob([xml], { type: 'application/vnd.ms-excel;charset=utf-8;' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename.endsWith('.xls') ? filename : `${filename}.xls`;
  a.click();
  URL.revokeObjectURL(url);
}

export function generateId(prefix: string): string {
  const rand = Math.random().toString(36).slice(2, 8);
  return `${prefix}_${Date.now().toString(36)}_${rand}`;
}
