import { jsPDF } from 'jspdf';
import autoTable from 'jspdf-autotable';
import { EGG_TOWN_LOGO } from '../data/menuSeed';
import {
  AppEnvironment,
  CashRegisterShift,
  DeliveryAssignment,
  DiningTable,
  Ingredient,
  InventoryTransaction,
  Order,
  OrderItem,
  RestaurantSettings,
} from '../types';
import { formatAUD, formatBrisbaneDateTime, roundMoney } from './calculations';
import { formatSourceLabel, TableLiveSummary } from './tableSessionHelpers';

export type PrintPaperFormat = '80mm' | '58mm' | 'a4' | 'kot';

export interface PrintActionResult {
  ok: boolean;
  blocked?: boolean;
  viaBridge?: boolean;
  message: string;
}

export interface EmailReceiptResult {
  sent: boolean;
  configured: boolean;
  usedDraft?: boolean;
  message: string;
}

const NAVY: [number, number, number] = [13, 23, 41];
const YELLOW: [number, number, number] = [255, 193, 7];
const SLATE_TEXT: [number, number, number] = [51, 65, 85];
const MUTED_TEXT: [number, number, number] = [100, 116, 139];
const EMERALD: [number, number, number] = [5, 150, 105];
const RED: [number, number, number] = [220, 38, 38];

const autoPrintedKeys = new Set<string>();

export function shouldAutoPrint(key: string): boolean {
  if (!key) return false;
  if (autoPrintedKeys.has(key)) return false;
  try {
    if (typeof sessionStorage !== 'undefined' && sessionStorage.getItem(`eggtown_autoprint_${key}`)) {
      autoPrintedKeys.add(key);
      return false;
    }
  } catch {
    // ignore storage restriction
  }
  return true;
}

export function markAutoPrinted(key: string): void {
  if (!key) return;
  autoPrintedKeys.add(key);
  try {
    if (typeof sessionStorage !== 'undefined') {
      sessionStorage.setItem(`eggtown_autoprint_${key}`, '1');
    }
  } catch {
    // ignore storage restriction
  }
}

export function sanitizeFilenameSegment(val: string): string {
  return String(val || 'Document')
    .replace(/[^a-zA-Z0-9_-]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 60) || 'Document';
}

export function escapeHtml(input: unknown): string {
  return String(input ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function getBrisbaneDateSlug(): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Australia/Brisbane',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).format(new Date());
  return parts;
}

function getOrderTimestamp(order: Order): string {
  try {
    if (order.createdAt && typeof order.createdAt.toDate === 'function') {
      return formatBrisbaneDateTime(order.createdAt.toDate());
    }
  } catch {
    // fallback
  }
  return formatBrisbaneDateTime(new Date());
}

function getPaymentLabel(status: string): string {
  switch (status) {
    case 'paid':
      return 'PAID IN FULL';
    case 'partially_paid':
      return 'PARTIALLY PAID';
    case 'refunded':
      return 'REFUNDED';
    case 'partially_refunded':
      return 'PARTIALLY REFUNDED';
    default:
      return 'UNPAID';
  }
}

let cachedLogoDataUrl: string | null | undefined = undefined;

export async function loadEggTownLogoDataUrl(): Promise<string | null> {
  if (cachedLogoDataUrl !== undefined) return cachedLogoDataUrl;
  if (typeof window === 'undefined' || typeof document === 'undefined' || typeof Image === 'undefined') {
    cachedLogoDataUrl = null;
    return null;
  }
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    const timer = window.setTimeout(() => {
      cachedLogoDataUrl = null;
      resolve(null);
    }, 2500);

    img.onload = () => {
      window.clearTimeout(timer);
      try {
        const canvas = document.createElement('canvas');
        canvas.width = img.naturalWidth || 160;
        canvas.height = img.naturalHeight || 160;
        const ctx = canvas.getContext('2d');
        if (!ctx) {
          cachedLogoDataUrl = null;
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0);
        cachedLogoDataUrl = canvas.toDataURL('image/png');
        resolve(cachedLogoDataUrl);
      } catch {
        cachedLogoDataUrl = null;
        resolve(null);
      }
    };
    img.onerror = () => {
      window.clearTimeout(timer);
      cachedLogoDataUrl = null;
      resolve(null);
    };
    img.src = EGG_TOWN_LOGO;
  });
}

function drawA4Header(params: {
  doc: jsPDF;
  settings: RestaurantSettings;
  logoDataUrl: string | null;
  title: string;
  subtitle?: string;
  environment?: AppEnvironment;
  rightBadgeText?: string;
  rightBadgeColor?: [number, number, number];
}): number {
  const { doc, settings, logoDataUrl, title, subtitle, environment, rightBadgeText, rightBadgeColor } = params;
  const pageWidth = doc.internal.pageSize.getWidth();

  // Navy top bar
  doc.setFillColor(...NAVY);
  doc.rect(0, 0, pageWidth, 34, 'F');
  // Egg-yolk yellow accent stripe
  doc.setFillColor(...YELLOW);
  doc.rect(0, 34, pageWidth, 2.2, 'F');

  let textStartX = 14;
  if (logoDataUrl) {
    try {
      doc.setFillColor(255, 255, 255);
      doc.roundedRect(12, 5, 24, 24, 3, 3, 'F');
      doc.addImage(logoDataUrl, 'PNG', 13.5, 6.5, 21, 21);
      textStartX = 41;
    } catch {
      textStartX = 14;
    }
  } else {
    // Crisp brand monogram badge fallback
    doc.setFillColor(...YELLOW);
    doc.roundedRect(12, 6, 22, 22, 4, 4, 'F');
    doc.setTextColor(...NAVY);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(12);
    doc.text('ET', 23, 19.5, { align: 'center' });
    textStartX = 39;
  }

  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.text(settings.restaurantName || 'The Egg Town Brisbane', textStartX, 13.5);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(226, 232, 240);
  doc.text(settings.address || '288 Musgrave Road, Coopers Plains, QLD 4108', textStartX, 19.5);
  const contactLine = [
    settings.phone ? `Tel: ${settings.phone}` : '',
    settings.abn ? `ABN: ${settings.abn}` : '',
    `Currency: ${settings.currency || 'AUD'}`,
  ]
    .filter(Boolean)
    .join('  |  ');
  doc.text(contactLine, textStartX, 24.5);
  if (subtitle) {
    doc.setTextColor(...YELLOW);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.text(subtitle, textStartX, 29.8);
  }

  // Right title / badge
  doc.setTextColor(...YELLOW);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(13);
  doc.text(title, pageWidth - 14, 14, { align: 'right' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7.8);
  doc.setTextColor(203, 213, 225);
  doc.text(`Brisbane: ${formatBrisbaneDateTime(new Date())}`, pageWidth - 14, 20, { align: 'right' });

  if (rightBadgeText) {
    const badgeColor = rightBadgeColor ?? YELLOW;
    doc.setFillColor(...badgeColor);
    const badgeW = Math.max(32, Math.min(68, rightBadgeText.length * 2.1 + 10));
    doc.roundedRect(pageWidth - 14 - badgeW, 23, badgeW, 7, 1.5, 1.5, 'F');
    doc.setTextColor(badgeColor === YELLOW ? 13 : 255, badgeColor === YELLOW ? 23 : 255, badgeColor === YELLOW ? 41 : 255);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.5);
    doc.text(rightBadgeText, pageWidth - 14 - badgeW / 2, 27.7, { align: 'center' });
  }

  let nextY = 42;
  if (environment === 'test') {
    doc.setFillColor(254, 243, 199);
    doc.setDrawColor(245, 158, 11);
    doc.roundedRect(14, 39, pageWidth - 28, 7.5, 1.5, 1.5, 'FD');
    doc.setTextColor(146, 64, 14);
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8);
    doc.text('TEST ENVIRONMENT DOCUMENT — NOT A LIVE FINANCIAL / TAX RECORD', pageWidth / 2, 43.9, { align: 'center' });
    nextY = 51;
  }

  return nextY;
}

function stampA4Footers(doc: jsPDF, settings: RestaurantSettings, extraLeft?: string): void {
  const pageCount = doc.getNumberOfPages();
  const pageWidth = doc.internal.pageSize.getWidth();
  const pageHeight = doc.internal.pageSize.getHeight();
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    doc.setDrawColor(226, 232, 240);
    doc.line(14, pageHeight - 13, pageWidth - 14, pageHeight - 13);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...MUTED_TEXT);
    const leftText =
      extraLeft ||
      `${settings.restaurantName || 'The Egg Town Brisbane'} · ${settings.phone || '0478 635 605'} · Australia/Brisbane`;
    doc.text(leftText, 14, pageHeight - 8);
    doc.text(`Page ${i} of ${pageCount}`, pageWidth - 14, pageHeight - 8, { align: 'right' });
  }
}

function getPrintableMarginMm(settings: RestaurantSettings, paperWidthMm: number): number {
  const configured = Number(settings.printerConfig?.printableMarginMm ?? 3);
  const clamped = Number.isFinite(configured) ? Math.min(Math.max(configured, 1.5), 8) : 3;
  return paperWidthMm <= 60 ? Math.min(clamped, 3.5) : clamped;
}

// ============================================================================
// 1. THERMAL RECEIPT PDF (80mm & 58mm) + KITCHEN ORDER TICKET (KOT)
// ============================================================================

interface ThermalBlock {
  type: 'center-bold' | 'center' | 'kv' | 'rule' | 'item' | 'sub' | 'banner' | 'spacer';
  text?: string;
  left?: string;
  right?: string;
  size?: number;
  bold?: boolean;
}

function renderThermalPdf(params: {
  paperWidthMm: 80 | 58;
  marginMm: number;
  blocks: ThermalBlock[];
}): jsPDF {
  const { paperWidthMm, marginMm, blocks } = params;
  const usableW = paperWidthMm - marginMm * 2;
  const baseFont = paperWidthMm === 58 ? 7.6 : 8.8;

  // Pass 1: measure height cleanly using a scratch jsPDF instance
  const measureDoc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: [paperWidthMm, 200] });
  const estimateHeight = (): number => {
    let y = marginMm + 3;
    for (const b of blocks) {
      if (b.type === 'spacer') {
        y += b.size ?? 2.2;
      } else if (b.type === 'rule') {
        y += 3.2;
      } else if (b.type === 'banner') {
        const fs = b.size ?? baseFont;
        measureDoc.setFont('helvetica', 'bold');
        measureDoc.setFontSize(fs);
        const lines = measureDoc.splitTextToSize(b.text || '', usableW - 4);
        y += lines.length * (fs * 0.44) + 5;
      } else if (b.type === 'center-bold' || b.type === 'center') {
        const fs = b.size ?? baseFont;
        measureDoc.setFont('helvetica', b.type === 'center-bold' ? 'bold' : 'normal');
        measureDoc.setFontSize(fs);
        const lines = measureDoc.splitTextToSize(b.text || '', usableW);
        y += lines.length * (fs * 0.43) + 1.2;
      } else if (b.type === 'kv' || b.type === 'item') {
        const fs = b.size ?? baseFont;
        measureDoc.setFont('helvetica', b.bold ? 'bold' : 'normal');
        measureDoc.setFontSize(fs);
        const rightW = b.right ? measureDoc.getTextWidth(b.right) + 2 : 0;
        const leftMax = Math.max(16, usableW - rightW);
        const lines = measureDoc.splitTextToSize(b.left || '', leftMax);
        y += Math.max(1, lines.length) * (fs * 0.44) + 1.1;
      } else if (b.type === 'sub') {
        const fs = b.size ?? (baseFont - 1.1);
        measureDoc.setFont('helvetica', 'normal');
        measureDoc.setFontSize(fs);
        const lines = measureDoc.splitTextToSize(b.text || '', usableW - 3);
        y += lines.length * (fs * 0.43) + 0.8;
      }
    }
    return Math.max(70, Math.ceil(y + marginMm + 5));
  };

  const pageHeightMm = estimateHeight();
  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: [paperWidthMm, pageHeightMm],
  });

  let y = marginMm + 3;
  doc.setTextColor(0, 0, 0);

  for (const b of blocks) {
    if (b.type === 'spacer') {
      y += b.size ?? 2.2;
    } else if (b.type === 'rule') {
      doc.setDrawColor(40, 40, 40);
      doc.setLineDashPattern([1, 1], 0);
      doc.line(marginMm, y + 0.8, paperWidthMm - marginMm, y + 0.8);
      doc.setLineDashPattern([], 0);
      y += 3.2;
    } else if (b.type === 'banner') {
      const fs = b.size ?? baseFont;
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(fs);
      const lines = doc.splitTextToSize(b.text || '', usableW - 4);
      const lineH = fs * 0.44;
      const boxH = lines.length * lineH + 3;
      doc.setFillColor(15, 23, 42);
      doc.roundedRect(marginMm, y - 0.8, usableW, boxH, 1, 1, 'F');
      doc.setTextColor(255, 255, 255);
      for (let i = 0; i < lines.length; i++) {
        doc.text(lines[i], paperWidthMm / 2, y + lineH * (i + 0.85), { align: 'center' });
      }
      doc.setTextColor(0, 0, 0);
      y += boxH + 2;
    } else if (b.type === 'center-bold' || b.type === 'center') {
      const fs = b.size ?? baseFont;
      doc.setFont('helvetica', b.type === 'center-bold' ? 'bold' : 'normal');
      doc.setFontSize(fs);
      const lines = doc.splitTextToSize(b.text || '', usableW);
      const lineH = fs * 0.43;
      for (const line of lines) {
        doc.text(line, paperWidthMm / 2, y + lineH * 0.78, { align: 'center' });
        y += lineH;
      }
      y += 1.2;
    } else if (b.type === 'kv' || b.type === 'item') {
      const fs = b.size ?? baseFont;
      doc.setFont('helvetica', b.bold ? 'bold' : 'normal');
      doc.setFontSize(fs);
      const rightText = b.right || '';
      const rightW = rightText ? doc.getTextWidth(rightText) + 2 : 0;
      const leftMax = Math.max(16, usableW - rightW);
      const lines = doc.splitTextToSize(b.left || '', leftMax);
      const lineH = fs * 0.44;
      for (let i = 0; i < lines.length; i++) {
        doc.text(lines[i], marginMm, y + lineH * 0.8);
        if (i === 0 && rightText) {
          doc.text(rightText, paperWidthMm - marginMm, y + lineH * 0.8, { align: 'right' });
        }
        y += lineH;
      }
      y += 1.1;
    } else if (b.type === 'sub') {
      const fs = b.size ?? (baseFont - 1.1);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(fs);
      doc.setTextColor(55, 65, 81);
      const lines = doc.splitTextToSize(b.text || '', usableW - 3);
      const lineH = fs * 0.43;
      for (const line of lines) {
        doc.text(line, marginMm + 2.5, y + lineH * 0.78);
        y += lineH;
      }
      doc.setTextColor(0, 0, 0);
      y += 0.8;
    }
  }

  return doc;
}

export async function generateOrderReceiptPdf(params: {
  order: Order;
  settings: RestaurantSettings;
  format: PrintPaperFormat;
  itemsOverride?: OrderItem[];
  isReprint?: boolean;
  staffName?: string;
}): Promise<{ doc: jsPDF; filename: string }> {
  const { order, settings, format, itemsOverride, isReprint = false, staffName } = params;
  const safeNum = sanitizeFilenameSegment(order.orderNumber);
  const itemsToRender = itemsOverride && itemsOverride.length > 0 ? itemsOverride : order.items;
  const isUnpaid = roundMoney(order.total - (order.paidAmount ?? 0)) > 0.01;
  const outstanding = roundMoney(Math.max(0, order.total - (order.paidAmount ?? 0)));
  const isPaid = !isUnpaid && order.paymentStatus === 'paid';
  const orderTimeStr = getOrderTimestamp(order);

  // KITCHEN ORDER TICKET (KOT) — 80mm thermal, ZERO financial details
  if (format === 'kot') {
    const marginMm = getPrintableMarginMm(settings, 80);
    const blocks: ThermalBlock[] = [];

    if (order.environment === 'test') {
      blocks.push({ type: 'banner', text: 'TEST ENVIRONMENT TICKET', size: 8.5 });
    }
    if (isReprint) {
      blocks.push({ type: 'banner', text: '*** REPRINT KITCHEN TICKET ***', size: 9 });
    }
    blocks.push({ type: 'center-bold', text: 'KITCHEN ORDER TICKET', size: 12 });
    if (itemsOverride && itemsOverride.length > 0) {
      blocks.push({ type: 'banner', text: 'ADDITIONAL ITEMS ONLY', size: 9.5 });
    }
    blocks.push({ type: 'center-bold', text: `#${order.orderNumber}`, size: 16 });
    blocks.push({
      type: 'center-bold',
      text: `${order.orderType.replace('_', ' ').toUpperCase()} · ${formatSourceLabel(order.source).toUpperCase()}`,
      size: 9.5,
    });
    if (order.orderType === 'dine_in') {
      if (order.tableNumber) {
        blocks.push({ type: 'banner', text: `TABLE ${order.tableNumber}`, size: 13 });
      } else {
        blocks.push({ type: 'banner', text: 'TABLE UNASSIGNED — AWAITING STAFF', size: 9 });
      }
    }
    blocks.push({ type: 'center', text: `Received: ${orderTimeStr}`, size: 8.2 });
    if (order.customerName) {
      blocks.push({ type: 'center', text: `Guest: ${order.customerName}`, size: 8.5 });
    }
    blocks.push({ type: 'rule' });

    const allergyNotes: string[] = [];
    for (const item of itemsToRender) {
      blocks.push({
        type: 'item',
        left: `${item.quantity}x  ${item.productName}`,
        bold: true,
        size: 11,
      });
      if (item.spiceLevel && item.spiceLevel !== 'none') {
        blocks.push({ type: 'sub', text: `SPICE: ${item.spiceLevel.toUpperCase()}`, size: 9 });
      }
      if (item.addons && item.addons.length > 0) {
        blocks.push({
          type: 'sub',
          text: `ADD-ONS: ${item.addons.map((a) => a.name).join(', ')}`,
          size: 8.8,
        });
      }
      if (item.instructions) {
        blocks.push({ type: 'sub', text: `NOTE: ${item.instructions}`, size: 9 });
      }
      if (item.allergensVerified && item.allergens) {
        allergyNotes.push(`${item.productName}: ${item.allergens}`);
      }
      blocks.push({ type: 'spacer', size: 1.5 });
    }

    if (order.notes) {
      blocks.push({ type: 'rule' });
      blocks.push({ type: 'center-bold', text: `ORDER NOTE: ${order.notes}`, size: 9 });
    }
    if (allergyNotes.length > 0) {
      blocks.push({ type: 'rule' });
      blocks.push({ type: 'banner', text: `ALLERGY ALERT: ${allergyNotes.join(' | ')}`, size: 8.5 });
    }
    blocks.push({ type: 'rule' });
    blocks.push({ type: 'center', text: 'NO PRICES SHOWN — KITCHEN COPY', size: 7.5 });

    const doc = renderThermalPdf({ paperWidthMm: 80, marginMm, blocks });
    return { doc, filename: `EggTown_Kitchen_Ticket_${safeNum}.pdf` };
  }

  // THERMAL RECEIPT — 80mm or 58mm
  if (format === '80mm' || format === '58mm') {
    const paperWidthMm: 80 | 58 = format === '58mm' ? 58 : 80;
    const marginMm = getPrintableMarginMm(settings, paperWidthMm);
    const titleSize = paperWidthMm === 58 ? 10 : 12;
    const baseSize = paperWidthMm === 58 ? 7.6 : 8.8;
    const blocks: ThermalBlock[] = [];

    if (order.environment === 'test') {
      blocks.push({ type: 'banner', text: 'TEST ENVIRONMENT — NOT A LIVE RECEIPT', size: baseSize - 0.6 });
    }
    if (isReprint) {
      blocks.push({ type: 'banner', text: 'REPRINT COPY', size: baseSize });
    }

    blocks.push({ type: 'center-bold', text: settings.restaurantName || 'The Egg Town Brisbane', size: titleSize });
    if (settings.tagline) {
      blocks.push({ type: 'center', text: settings.tagline, size: baseSize - 0.8 });
    }
    blocks.push({ type: 'center', text: settings.address || '288 Musgrave Road, Coopers Plains, QLD 4108', size: baseSize - 0.8 });
    blocks.push({ type: 'center', text: `Tel: ${settings.phone || '0478 635 605'}`, size: baseSize - 0.5 });
    if (settings.abn) {
      blocks.push({ type: 'center-bold', text: `ABN: ${settings.abn}`, size: baseSize - 0.4 });
    }

    const heading = isPaid
      ? settings.gstRegistered && settings.abn
        ? 'TAX INVOICE / RECEIPT'
        : 'CUSTOMER RECEIPT'
      : 'UNPAID BILL — NOT A PAID RECEIPT';
    blocks.push({ type: 'spacer', size: 1.5 });
    blocks.push({ type: 'banner', text: heading, size: baseSize - 0.2 });

    blocks.push({ type: 'kv', left: 'Order #:', right: `#${order.orderNumber}`, bold: true, size: baseSize });
    blocks.push({ type: 'kv', left: 'Date:', right: orderTimeStr, size: baseSize - 0.5 });
    blocks.push({
      type: 'kv',
      left: 'Type:',
      right: `${order.orderType.replace('_', ' ').toUpperCase()} (${formatSourceLabel(order.source)})`,
      size: baseSize - 0.5,
    });
    if (order.orderType === 'dine_in') {
      blocks.push({
        type: 'kv',
        left: 'Table:',
        right: order.tableNumber ? `Table ${order.tableNumber}` : 'Unassigned',
        bold: true,
        size: baseSize - 0.4,
      });
    }
    if (order.customerName) {
      blocks.push({ type: 'kv', left: 'Customer:', right: order.customerName, size: baseSize - 0.5 });
    }
    if (order.customerPhone) {
      blocks.push({ type: 'kv', left: 'Phone:', right: order.customerPhone, size: baseSize - 0.5 });
    }
    if (order.deliveryAddress) {
      blocks.push({ type: 'sub', text: `Deliver to: ${order.deliveryAddress}`, size: baseSize - 0.8 });
    }
    if (staffName || order.assignedStaffName) {
      blocks.push({ type: 'kv', left: 'Staff:', right: staffName || order.assignedStaffName || '', size: baseSize - 0.6 });
    }

    blocks.push({ type: 'rule' });

    for (const item of itemsToRender) {
      blocks.push({
        type: 'item',
        left: `${item.quantity}x ${item.productName}`,
        right: formatAUD(item.lineTotal),
        bold: true,
        size: baseSize,
      });
      if (item.quantity > 1) {
        blocks.push({ type: 'sub', text: `@ ${formatAUD(item.unitPrice)} each`, size: baseSize - 1 });
      }
      if (item.spiceLevel && item.spiceLevel !== 'none') {
        blocks.push({ type: 'sub', text: `Spice: ${item.spiceLevel}`, size: baseSize - 1 });
      }
      if (item.addons && item.addons.length > 0) {
        blocks.push({
          type: 'sub',
          text: `+ ${item.addons.map((a) => `${a.name} (${formatAUD(a.price)})`).join(', ')}`,
          size: baseSize - 1,
        });
      }
      if (item.instructions) {
        blocks.push({ type: 'sub', text: `Note: ${item.instructions}`, size: baseSize - 1 });
      }
    }

    blocks.push({ type: 'rule' });
    blocks.push({ type: 'kv', left: 'Subtotal', right: formatAUD(order.subtotal), size: baseSize });
    if (order.discountAmount > 0) {
      blocks.push({
        type: 'kv',
        left: `Discount${order.couponCode ? ` (${order.couponCode})` : ''}`,
        right: `-${formatAUD(order.discountAmount)}`,
        size: baseSize,
      });
    }
    if (order.deliveryFee > 0) {
      blocks.push({ type: 'kv', left: 'Delivery Fee', right: formatAUD(order.deliveryFee), size: baseSize });
    }
    if (settings.gstRegistered && order.gstAmount > 0) {
      blocks.push({ type: 'kv', left: 'GST Included (10%)', right: formatAUD(order.gstAmount), size: baseSize - 0.4 });
    }
    blocks.push({ type: 'rule' });
    blocks.push({
      type: 'kv',
      left: 'TOTAL (AUD)',
      right: formatAUD(order.total),
      bold: true,
      size: baseSize + 1.4,
    });
    blocks.push({
      type: 'kv',
      left: 'Amount Paid',
      right: formatAUD(order.paidAmount ?? 0),
      size: baseSize,
    });
    if (outstanding > 0.01) {
      blocks.push({
        type: 'kv',
        left: 'BALANCE DUE',
        right: formatAUD(outstanding),
        bold: true,
        size: baseSize + 0.6,
      });
    }
    if ((order.refundedAmount ?? 0) > 0) {
      blocks.push({
        type: 'kv',
        left: 'Refunded',
        right: formatAUD(order.refundedAmount),
        size: baseSize - 0.3,
      });
    }
    blocks.push({
      type: 'kv',
      left: 'Status',
      right: getPaymentLabel(order.paymentStatus),
      bold: true,
      size: baseSize,
    });

    blocks.push({ type: 'rule' });
    blocks.push({
      type: 'center',
      text: settings.receiptConfig?.footerText || 'Thank you for dining with The Egg Town Brisbane!',
      size: baseSize - 0.6,
    });

    const doc = renderThermalPdf({ paperWidthMm, marginMm, blocks });
    return { doc, filename: `EggTown_Receipt_${safeNum}_${format}.pdf` };
  }

  // A4 INVOICE / RECEIPT PDF
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const logoDataUrl = await loadEggTownLogoDataUrl();
  const docTitle = isPaid
    ? settings.gstRegistered && settings.abn
      ? 'TAX INVOICE'
      : 'CUSTOMER RECEIPT'
    : 'INVOICE / UNPAID BILL';

  const startY = drawA4Header({
    doc,
    settings,
    logoDataUrl,
    title: docTitle,
    subtitle: isReprint ? 'REPRINT COPY' : settings.tagline,
    environment: order.environment,
    rightBadgeText: isPaid ? 'PAID IN FULL' : 'UNPAID — NOT A PAID RECEIPT',
    rightBadgeColor: isPaid ? EMERALD : RED,
  });

  // Order metadata card
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(14, startY, 182, 28, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(...NAVY);
  doc.text(`Order Number: #${order.orderNumber}`, 18, startY + 7);
  doc.text(`Order Date: ${orderTimeStr}`, 18, startY + 13);
  doc.text(
    `Order Type: ${order.orderType.replace('_', ' ').toUpperCase()} (${formatSourceLabel(order.source)})`,
    18,
    startY + 19
  );
  if (order.orderType === 'dine_in') {
    doc.text(`Table: ${order.tableNumber ? `Table ${order.tableNumber}` : 'Unassigned'}`, 18, startY + 25);
  }

  doc.setFont('helvetica', 'normal');
  doc.setTextColor(...SLATE_TEXT);
  doc.text(`Customer: ${order.customerName || 'Walk-in Guest'}`, 112, startY + 7);
  if (order.customerPhone) doc.text(`Phone: ${order.customerPhone}`, 112, startY + 13);
  if (order.customerEmail) doc.text(`Email: ${order.customerEmail}`, 112, startY + 19);
  doc.text(`Payment Status: ${getPaymentLabel(order.paymentStatus)}`, 112, startY + 25);

  const tableRows = itemsToRender.map((item) => {
    const details: string[] = [];
    if (item.spiceLevel && item.spiceLevel !== 'none') details.push(`Spice: ${item.spiceLevel}`);
    if (item.addons?.length) details.push(`Add-ons: ${item.addons.map((a) => a.name).join(', ')}`);
    if (item.instructions) details.push(`Note: ${item.instructions}`);
    return [
      details.length > 0 ? `${item.productName}\n${details.join(' | ')}` : item.productName,
      String(item.quantity),
      formatAUD(item.unitPrice),
      formatAUD(item.lineTotal),
    ];
  });

  autoTable(doc, {
    startY: startY + 34,
    head: [['Item Description', 'Qty', 'Unit Price (AUD)', 'Line Total (AUD)']],
    body: tableRows,
    theme: 'grid',
    headStyles: { fillColor: NAVY, textColor: [255, 255, 255], fontStyle: 'bold', fontSize: 9 },
    bodyStyles: { fontSize: 8.8, textColor: [15, 23, 42] },
    columnStyles: {
      0: { cellWidth: 102 },
      1: { cellWidth: 18, halign: 'center' },
      2: { cellWidth: 30, halign: 'right' },
      3: { cellWidth: 32, halign: 'right', fontStyle: 'bold' },
    },
    margin: { left: 14, right: 14 },
  });

  const finalY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? startY + 80;
  const summaryY = Math.min(finalY + 8, 230);

  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(114, summaryY, 82, 46, 2, 2, 'FD');

  let sy = summaryY + 7;
  const drawRow = (label: string, value: string, bold = false, color?: [number, number, number]) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(bold ? 10 : 9);
    doc.setTextColor(...(color ?? NAVY));
    doc.text(label, 118, sy);
    doc.text(value, 192, sy, { align: 'right' });
    sy += bold ? 6.8 : 5.6;
  };

  drawRow('Subtotal', formatAUD(order.subtotal));
  if (order.discountAmount > 0) drawRow('Discount', `-${formatAUD(order.discountAmount)}`);
  if (order.deliveryFee > 0) drawRow('Delivery Fee', formatAUD(order.deliveryFee));
  if (settings.gstRegistered && order.gstAmount > 0) drawRow('GST Included (10%)', formatAUD(order.gstAmount));
  drawRow('Total (AUD)', formatAUD(order.total), true);
  drawRow('Amount Paid', formatAUD(order.paidAmount ?? 0), false, EMERALD);
  drawRow('Outstanding Balance', formatAUD(outstanding), true, outstanding > 0.01 ? RED : EMERALD);

  // Notes / unpaid notice on left side
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(...SLATE_TEXT);
  if (isUnpaid) {
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...RED);
    doc.text('NOTICE: Payment is still outstanding. This document is NOT a paid receipt.', 14, summaryY + 8, {
      maxWidth: 94,
    });
  } else {
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...EMERALD);
    doc.text('Payment received in full. Thank you for dining with The Egg Town Brisbane.', 14, summaryY + 8, {
      maxWidth: 94,
    });
  }
  if (settings.receiptConfig?.footerText) {
    doc.setFont('helvetica', 'normal');
    doc.setTextColor(...MUTED_TEXT);
    doc.text(settings.receiptConfig.footerText, 14, summaryY + 22, { maxWidth: 94 });
  }

  stampA4Footers(doc, settings);
  return { doc, filename: `EggTown_Invoice_${safeNum}_A4.pdf` };
}

// ============================================================================
// 2. CONSOLIDATED TABLE BILL PDF (80mm / 58mm / A4)
// ============================================================================

export async function generateTableBillPdf(params: {
  summary: TableLiveSummary;
  settings: RestaurantSettings;
  format: '80mm' | '58mm' | 'a4';
  draftNewItems?: OrderItem[];
  draftNewSubtotal?: number;
  environment?: AppEnvironment;
  staffName?: string;
  isReprint?: boolean;
}): Promise<{ doc: jsPDF; filename: string }> {
  const {
    summary,
    settings,
    format,
    draftNewItems = [],
    draftNewSubtotal = 0,
    environment = 'production',
    staffName,
    isReprint = false,
  } = params;
  const safeTable = sanitizeFilenameSegment(summary.table.tableNumber);
  const grandTotal = roundMoney(summary.totalBill + draftNewSubtotal);
  const grandOutstanding = roundMoney(Math.max(0, summary.outstandingBalance + draftNewSubtotal));
  const isPaid = grandOutstanding <= 0.01 && summary.paidAmount > 0 && draftNewItems.length === 0;
  const orderRefs = summary.activeOrders.map((o) => `#${o.orderNumber}`).join(', ');
  const nowStr = formatBrisbaneDateTime(new Date());

  if (format === '80mm' || format === '58mm') {
    const paperWidthMm: 80 | 58 = format === '58mm' ? 58 : 80;
    const marginMm = getPrintableMarginMm(settings, paperWidthMm);
    const titleSize = paperWidthMm === 58 ? 10 : 12;
    const baseSize = paperWidthMm === 58 ? 7.6 : 8.8;
    const blocks: ThermalBlock[] = [];

    if (environment === 'test') {
      blocks.push({ type: 'banner', text: 'TEST ENVIRONMENT — NOT LIVE', size: baseSize - 0.6 });
    }
    if (isReprint) {
      blocks.push({ type: 'banner', text: 'REPRINT TABLE BILL', size: baseSize });
    }

    blocks.push({ type: 'center-bold', text: settings.restaurantName || 'The Egg Town Brisbane', size: titleSize });
    blocks.push({ type: 'center', text: settings.address || '288 Musgrave Road, Coopers Plains, QLD 4108', size: baseSize - 0.8 });
    blocks.push({ type: 'center', text: `Tel: ${settings.phone || '0478 635 605'}`, size: baseSize - 0.5 });
    if (settings.abn) blocks.push({ type: 'center-bold', text: `ABN: ${settings.abn}`, size: baseSize - 0.4 });

    blocks.push({ type: 'spacer', size: 1.2 });
    blocks.push({
      type: 'banner',
      text: isPaid ? `TABLE ${summary.table.tableNumber} — PAID RECEIPT` : `TABLE ${summary.table.tableNumber} — BILL (UNPAID)`,
      size: baseSize,
    });
    blocks.push({ type: 'kv', left: 'Date:', right: nowStr, size: baseSize - 0.6 });
    if (orderRefs) blocks.push({ type: 'sub', text: `Orders: ${orderRefs}`, size: baseSize - 0.8 });
    if (staffName) blocks.push({ type: 'kv', left: 'Staff:', right: staffName, size: baseSize - 0.6 });
    blocks.push({ type: 'rule' });

    const flattenedItems = summary.activeOrders.flatMap((ord) =>
      ord.items.map((item) => ({
        orderId: ord.id,
        orderNumber: ord.orderNumber,
        orderSource: ord.source,
        item,
      }))
    );

    for (const row of flattenedItems) {
      const item = row.item;
      blocks.push({
        type: 'item',
        left: `${item.quantity}x ${item.productName}`,
        right: formatAUD(item.lineTotal),
        bold: true,
        size: baseSize,
      });
      if (item.spiceLevel && item.spiceLevel !== 'none') {
        blocks.push({ type: 'sub', text: `Spice: ${item.spiceLevel}`, size: baseSize - 1 });
      }
      if (item.addons?.length) {
        blocks.push({ type: 'sub', text: `+ ${item.addons.map((a) => a.name).join(', ')}`, size: baseSize - 1 });
      }
    }

    if (draftNewItems.length > 0) {
      blocks.push({ type: 'rule' });
      blocks.push({ type: 'center-bold', text: 'UNSENT NEW ITEMS IN CART', size: baseSize - 0.4 });
      for (const item of draftNewItems) {
        blocks.push({
          type: 'item',
          left: `${item.quantity}x ${item.productName}`,
          right: formatAUD(item.lineTotal),
          size: baseSize,
        });
      }
    }

    blocks.push({ type: 'rule' });
    blocks.push({ type: 'kv', left: 'Subtotal', right: formatAUD(roundMoney(summary.existingSubtotal + draftNewSubtotal)), size: baseSize });
    if (summary.discountsTotal > 0) {
      blocks.push({ type: 'kv', left: 'Discount', right: `-${formatAUD(summary.discountsTotal)}`, size: baseSize });
    }
    if (settings.gstRegistered && summary.gstTotal > 0) {
      blocks.push({ type: 'kv', left: 'GST Included (10%)', right: formatAUD(summary.gstTotal), size: baseSize - 0.4 });
    }
    blocks.push({ type: 'rule' });
    blocks.push({ type: 'kv', left: 'TOTAL BILL (AUD)', right: formatAUD(grandTotal), bold: true, size: baseSize + 1.2 });
    blocks.push({ type: 'kv', left: 'Amount Paid', right: formatAUD(summary.paidAmount), size: baseSize });
    blocks.push({
      type: 'kv',
      left: grandOutstanding > 0.01 ? 'OUTSTANDING DUE' : 'STATUS',
      right: grandOutstanding > 0.01 ? formatAUD(grandOutstanding) : 'PAID IN FULL',
      bold: true,
      size: baseSize + 0.6,
    });
    if (!isPaid) {
      blocks.push({ type: 'spacer', size: 1 });
      blocks.push({ type: 'center-bold', text: 'NOT A PAID RECEIPT — PAY AT COUNTER', size: baseSize - 0.7 });
    }
    blocks.push({ type: 'rule' });
    blocks.push({
      type: 'center',
      text: settings.receiptConfig?.footerText || 'Thank you for dining with The Egg Town Brisbane!',
      size: baseSize - 0.6,
    });

    const doc = renderThermalPdf({ paperWidthMm, marginMm, blocks });
    return { doc, filename: `EggTown_Table_${safeTable}_Bill.pdf` };
  }

  // A4 Table Bill
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const logoDataUrl = await loadEggTownLogoDataUrl();
  const startY = drawA4Header({
    doc,
    settings,
    logoDataUrl,
    title: `TABLE ${summary.table.tableNumber} BILL`,
    subtitle: isReprint ? 'REPRINT CONSOLIDATED BILL' : 'Consolidated Dine-In Table Statement',
    environment,
    rightBadgeText: isPaid ? 'PAID IN FULL' : 'UNPAID TABLE BILL',
    rightBadgeColor: isPaid ? EMERALD : RED,
  });

  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(226, 232, 240);
  doc.roundedRect(14, startY, 182, 22, 2, 2, 'FD');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9.5);
  doc.setTextColor(...NAVY);
  doc.text(`Table ${summary.table.tableNumber} (${summary.table.capacity} seats)`, 18, startY + 8);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.5);
  doc.setTextColor(...SLATE_TEXT);
  doc.text(`Included Orders (${summary.activeOrders.length}): ${orderRefs || 'None'}`, 18, startY + 15);
  doc.text(`Generated: ${nowStr}`, 192, startY + 8, { align: 'right' });
  doc.text(`Payment Status: ${isPaid ? 'PAID IN FULL' : 'PAYMENT DUE'}`, 192, startY + 15, { align: 'right' });

  const bodyRows = [
    ...summary.activeOrders.flatMap((ord) =>
      ord.items.map((item) => [
        `${item.productName} (#${ord.orderNumber} · ${formatSourceLabel(ord.source)})`,
        String(item.quantity),
        formatAUD(item.unitPrice),
        formatAUD(item.lineTotal),
      ])
    ),
    ...draftNewItems.map((item) => [
      `${item.productName} (Unsent Cart Item)`,
      String(item.quantity),
      formatAUD(item.unitPrice),
      formatAUD(item.lineTotal),
    ]),
  ];

  autoTable(doc, {
    startY: startY + 28,
    head: [['Item & Order Ref', 'Qty', 'Unit Price (AUD)', 'Total (AUD)']],
    body: bodyRows,
    theme: 'grid',
    headStyles: { fillColor: NAVY, textColor: [255, 255, 255], fontSize: 9 },
    bodyStyles: { fontSize: 8.6 },
    columnStyles: {
      0: { cellWidth: 102 },
      1: { cellWidth: 18, halign: 'center' },
      2: { cellWidth: 30, halign: 'right' },
      3: { cellWidth: 32, halign: 'right', fontStyle: 'bold' },
    },
    margin: { left: 14, right: 14 },
  });

  const finalY = (doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? startY + 80;
  const boxY = Math.min(finalY + 8, 234);
  doc.setFillColor(248, 250, 252);
  doc.setDrawColor(203, 213, 225);
  doc.roundedRect(114, boxY, 82, 42, 2, 2, 'FD');

  let y = boxY + 7;
  const row = (l: string, v: string, bold = false, color?: [number, number, number]) => {
    doc.setFont('helvetica', bold ? 'bold' : 'normal');
    doc.setFontSize(bold ? 10 : 9);
    doc.setTextColor(...(color ?? NAVY));
    doc.text(l, 118, y);
    doc.text(v, 192, y, { align: 'right' });
    y += bold ? 6.5 : 5.5;
  };
  row('Subtotal', formatAUD(roundMoney(summary.existingSubtotal + draftNewSubtotal)));
  if (summary.discountsTotal > 0) row('Discount', `-${formatAUD(summary.discountsTotal)}`);
  if (settings.gstRegistered && summary.gstTotal > 0) row('GST Included (10%)', formatAUD(summary.gstTotal));
  row('Total Table Bill', formatAUD(grandTotal), true);
  row('Amount Paid', formatAUD(summary.paidAmount), false, EMERALD);
  row('Outstanding Balance', formatAUD(grandOutstanding), true, grandOutstanding > 0.01 ? RED : EMERALD);

  if (!isPaid) {
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(8.5);
    doc.setTextColor(...RED);
    doc.text('UNPAID TABLE BILL — NOT A PAID RECEIPT. Please settle remaining balance at counter.', 14, boxY + 10, {
      maxWidth: 94,
    });
  }

  stampA4Footers(doc, settings);
  return { doc, filename: `EggTown_Table_${safeTable}_Bill.pdf` };
}

// ============================================================================
// 3. TABLE QR POSTER PDF
// ============================================================================

export async function generateTableQrPdf(params: {
  table: DiningTable;
  qrDataUrl: string;
  qrUrl: string;
  settings: RestaurantSettings;
}): Promise<{ doc: jsPDF; filename: string }> {
  const { table, qrDataUrl, qrUrl, settings } = params;
  const safeTable = sanitizeFilenameSegment(table.tableNumber);
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a5' });
  const w = doc.internal.pageSize.getWidth();
  const h = doc.internal.pageSize.getHeight();

  doc.setFillColor(...NAVY);
  doc.rect(0, 0, w, 38, 'F');
  doc.setFillColor(...YELLOW);
  doc.rect(0, 38, w, 3, 'F');

  doc.setTextColor(...YELLOW);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(17);
  doc.text(settings.restaurantName || 'The Egg Town Brisbane', w / 2, 16, { align: 'center' });
  doc.setTextColor(255, 255, 255);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(9.5);
  doc.text(settings.tagline || 'Har Anda, Ek Naya Swad!', w / 2, 24, { align: 'center' });
  doc.setFontSize(8.5);
  doc.text('SCAN TO VIEW MENU & ORDER DIRECTLY FROM YOUR TABLE', w / 2, 32, { align: 'center' });

  // Table badge
  doc.setFillColor(...YELLOW);
  doc.roundedRect(w / 2 - 34, 48, 68, 16, 3, 3, 'F');
  doc.setTextColor(...NAVY);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(19);
  doc.text(`TABLE ${table.tableNumber}`, w / 2, 59, { align: 'center' });

  // QR Frame
  doc.setDrawColor(...NAVY);
  doc.setLineWidth(1);
  doc.roundedRect(w / 2 - 42, 72, 84, 84, 4, 4, 'S');
  if (qrDataUrl && qrDataUrl.startsWith('data:image/')) {
    doc.addImage(qrDataUrl, 'PNG', w / 2 - 38, 76, 76, 76);
  }

  doc.setTextColor(...NAVY);
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.text('1. Open Camera   2. Scan QR   3. Order Fresh!', w / 2, 168, { align: 'center' });

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(...MUTED_TEXT);
  doc.text(`${table.capacity} Seats${table.zone ? ` · ${table.zone}` : ''} · QR v${table.qrVersion ?? 1}`, w / 2, 176, {
    align: 'center',
  });
  doc.text(settings.address || '288 Musgrave Road, Coopers Plains, QLD 4108', w / 2, 185, { align: 'center' });
  doc.text(`Tel: ${settings.phone || '0478 635 605'}`, w / 2, 191, { align: 'center' });
  doc.setFontSize(6.5);
  doc.text(qrUrl.slice(0, 90), w / 2, h - 8, { align: 'center' });

  return { doc, filename: `EggTown_Table_${safeTable}_QR.pdf` };
}

// ============================================================================
// 4. CASH REGISTER RECONCILIATION PDF
// ============================================================================

export async function generateCashRegisterPdf(params: {
  shifts: CashRegisterShift[];
  openShift: CashRegisterShift | null;
  settings: RestaurantSettings;
  environment: AppEnvironment;
  generatedBy: string;
}): Promise<{ doc: jsPDF; filename: string }> {
  const { shifts, openShift, settings, environment, generatedBy } = params;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const logoDataUrl = await loadEggTownLogoDataUrl();
  const startY = drawA4Header({
    doc,
    settings,
    logoDataUrl,
    title: 'CASH REGISTER RECONCILIATION',
    subtitle: `Prepared by ${generatedBy}`,
    environment,
    rightBadgeText: openShift ? 'OPEN SHIFT ACTIVE' : 'SHIFT AUDIT REPORT',
  });

  const totalCashSales = roundMoney(shifts.reduce((s, sh) => s + (sh.cashSales ?? 0), 0));
  const totalRefunds = roundMoney(shifts.reduce((s, sh) => s + (sh.cashRefunds ?? 0), 0));
  const totalExpenses = roundMoney(shifts.reduce((s, sh) => s + (sh.cashExpenses ?? 0), 0));
  const totalVariance = roundMoney(shifts.reduce((s, sh) => s + (sh.variance ?? 0), 0));

  autoTable(doc, {
    startY,
    head: [['Metric', 'Value (AUD)']],
    body: [
      ['Total Recorded Shifts', String(shifts.length)],
      ['Total Cash Sales', formatAUD(totalCashSales)],
      ['Total Cash Refunds', formatAUD(totalRefunds)],
      ['Total Cash Register Expenses', formatAUD(totalExpenses)],
      ['Cumulative Variance', formatAUD(totalVariance)],
    ],
    theme: 'grid',
    headStyles: { fillColor: NAVY, textColor: [255, 255, 255], fontSize: 9 },
    bodyStyles: { fontSize: 8.8 },
    columnStyles: { 1: { halign: 'right', fontStyle: 'bold' } },
    margin: { left: 14, right: 14 },
  });

  const y2 = ((doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? startY + 45) + 8;
  autoTable(doc, {
    startY: y2,
    head: [['Staff', 'Status', 'Opening', 'Cash Sales', 'Refunds', 'Expected', 'Counted', 'Variance']],
    body:
      shifts.length > 0
        ? shifts.map((s) => [
            s.staffName || 'Staff',
            s.status.toUpperCase(),
            formatAUD(s.openingBalance),
            formatAUD(s.cashSales ?? 0),
            formatAUD(s.cashRefunds ?? 0),
            formatAUD(s.expectedClosing ?? 0),
            s.actualCounted != null ? formatAUD(s.actualCounted) : '—',
            s.variance != null ? formatAUD(s.variance) : '—',
          ])
        : [['No cash register shifts recorded in this environment.', '', '', '', '', '', '', '']],
    theme: 'striped',
    headStyles: { fillColor: NAVY, textColor: [255, 255, 255], fontSize: 8 },
    bodyStyles: { fontSize: 8 },
    margin: { left: 14, right: 14 },
  });

  stampA4Footers(doc, settings);
  return { doc, filename: `EggTown_Cash_Register_Reconciliation_${getBrisbaneDateSlug()}.pdf` };
}

// ============================================================================
// 5. INVENTORY STOCK REPORT PDF
// ============================================================================

export async function generateInventoryReportPdf(params: {
  ingredients: Ingredient[];
  transactions: InventoryTransaction[];
  settings: RestaurantSettings;
  environment: AppEnvironment;
  generatedBy: string;
}): Promise<{ doc: jsPDF; filename: string }> {
  const { ingredients, transactions, settings, environment, generatedBy } = params;
  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const logoDataUrl = await loadEggTownLogoDataUrl();
  const lowStockCount = ingredients.filter((i) => i.currentStock <= i.minStockLevel).length;
  const totalValuation = roundMoney(ingredients.reduce((s, i) => s + Math.max(0, i.currentStock) * i.unitCost, 0));

  const startY = drawA4Header({
    doc,
    settings,
    logoDataUrl,
    title: 'INVENTORY STOCK REPORT',
    subtitle: `Prepared by ${generatedBy} · Stock Valuation: ${formatAUD(totalValuation)}`,
    environment,
    rightBadgeText: lowStockCount > 0 ? `${lowStockCount} LOW STOCK` : 'STOCK HEALTHY',
    rightBadgeColor: lowStockCount > 0 ? RED : EMERALD,
  });

  autoTable(doc, {
    startY,
    head: [['Ingredient', 'Category', 'On Hand', 'Min Level', 'Unit Cost', 'Stock Value', 'Status']],
    body:
      ingredients.length > 0
        ? ingredients.map((i) => {
            const low = i.currentStock <= i.minStockLevel;
            return [
              i.name,
              i.category || 'General',
              `${i.currentStock} ${i.unit}`,
              `${i.minStockLevel} ${i.unit}`,
              formatAUD(i.unitCost),
              formatAUD(roundMoney(Math.max(0, i.currentStock) * i.unitCost)),
              low ? 'LOW STOCK' : 'OK',
            ];
          })
        : [['No ingredients configured yet.', '', '', '', '', '', '']],
    theme: 'grid',
    headStyles: { fillColor: NAVY, textColor: [255, 255, 255], fontSize: 8.2 },
    bodyStyles: { fontSize: 8 },
    margin: { left: 14, right: 14 },
  });

  if (transactions.length > 0) {
    const y2 = ((doc as unknown as { lastAutoTable?: { finalY?: number } }).lastAutoTable?.finalY ?? startY + 60) + 8;
    autoTable(doc, {
      startY: y2,
      head: [['Recent Stock Movements (Last 25)', 'Type', 'Qty Delta', 'Cost', 'Staff']],
      body: transactions.slice(0, 25).map((t) => [
        t.ingredientName,
        t.type.replace('_', ' ').toUpperCase(),
        t.quantityDelta > 0 ? `+${t.quantityDelta}` : String(t.quantityDelta),
        formatAUD(t.totalCost),
        t.performedByName || 'Staff',
      ]),
      theme: 'striped',
      headStyles: { fillColor: NAVY, textColor: [255, 255, 255], fontSize: 8 },
      bodyStyles: { fontSize: 7.8 },
      margin: { left: 14, right: 14 },
    });
  }

  stampA4Footers(doc, settings);
  return { doc, filename: `EggTown_Inventory_Report_${getBrisbaneDateSlug()}.pdf` };
}

// ============================================================================
// 6. DELIVERY DISPATCH SLIP PDF (80mm Thermal)
// ============================================================================

export async function generateDeliverySlipPdf(params: {
  delivery: DeliveryAssignment;
  order?: Order | null;
  settings: RestaurantSettings;
}): Promise<{ doc: jsPDF; filename: string }> {
  const { delivery, order, settings } = params;
  const safeNum = sanitizeFilenameSegment(delivery.orderNumber);
  const marginMm = getPrintableMarginMm(settings, 80);
  const blocks: ThermalBlock[] = [];

  if (delivery.environment === 'test') {
    blocks.push({ type: 'banner', text: 'TEST DELIVERY SLIP', size: 8.5 });
  }
  blocks.push({ type: 'center-bold', text: settings.restaurantName || 'The Egg Town Brisbane', size: 11.5 });
  blocks.push({ type: 'banner', text: `DELIVERY SLIP #${delivery.orderNumber}`, size: 10.5 });
  blocks.push({ type: 'kv', left: 'Status:', right: delivery.status.replace('_', ' ').toUpperCase(), bold: true, size: 8.8 });
  blocks.push({ type: 'kv', left: 'Driver:', right: delivery.driverName || 'Unassigned', bold: true, size: 8.8 });
  blocks.push({ type: 'rule' });
  blocks.push({ type: 'kv', left: 'Customer:', right: delivery.customerName || 'Guest', bold: true, size: 9 });
  if (delivery.customerPhone) {
    blocks.push({ type: 'kv', left: 'Phone:', right: delivery.customerPhone, size: 8.8 });
  }
  blocks.push({ type: 'sub', text: `Address: ${delivery.deliveryAddress}`, size: 9 });
  if (delivery.distanceKm != null) {
    blocks.push({ type: 'kv', left: 'Distance:', right: `${delivery.distanceKm.toFixed(1)} km`, size: 8.4 });
  }
  if (delivery.deliveryNotes) {
    blocks.push({ type: 'sub', text: `Notes: ${delivery.deliveryNotes}`, size: 8.6 });
  }

  if (order) {
    blocks.push({ type: 'rule' });
    for (const item of order.items) {
      blocks.push({
        type: 'item',
        left: `${item.quantity}x ${item.productName}`,
        right: formatAUD(item.lineTotal),
        bold: true,
        size: 8.6,
      });
    }
    blocks.push({ type: 'rule' });
    const due = roundMoney(Math.max(0, order.total - (order.paidAmount ?? 0)));
    blocks.push({ type: 'kv', left: 'Order Total:', right: formatAUD(order.total), bold: true, size: 9.2 });
    blocks.push({
      type: 'banner',
      text: due > 0.01 ? `COLLECT ON DELIVERY: ${formatAUD(due)}` : 'PREPAID — DO NOT COLLECT CASH',
      size: 9,
    });
  }

  blocks.push({ type: 'rule' });
  blocks.push({ type: 'center', text: `Printed: ${formatBrisbaneDateTime(new Date())}`, size: 7.5 });

  const doc = renderThermalPdf({ paperWidthMm: 80, marginMm, blocks });
  return { doc, filename: `EggTown_Delivery_${safeNum}.pdf` };
}

// ============================================================================
// 7. TEST PRINT PDF
// ============================================================================

export async function generateTestPrintPdf(params: {
  settings: RestaurantSettings;
  format: '80mm' | '58mm' | 'a4';
}): Promise<{ doc: jsPDF; filename: string }> {
  const { settings, format } = params;
  const nowStr = formatBrisbaneDateTime(new Date());

  if (format === '80mm' || format === '58mm') {
    const paperWidthMm: 80 | 58 = format === '58mm' ? 58 : 80;
    const marginMm = getPrintableMarginMm(settings, paperWidthMm);
    const blocks: ThermalBlock[] = [
      { type: 'banner', text: `PRINTER TEST (${format.toUpperCase()})`, size: 9.5 },
      { type: 'center-bold', text: settings.restaurantName || 'The Egg Town Brisbane', size: 11 },
      { type: 'center', text: `Printer: ${settings.printerConfig?.receiptPrinterName || 'Default System Printer'}`, size: 8.2 },
      { type: 'center', text: `Margin: ${marginMm} mm · Paper: ${paperWidthMm} mm`, size: 8.2 },
      { type: 'center', text: `Brisbane Time: ${nowStr}`, size: 8 },
      { type: 'rule' },
      { type: 'kv', left: 'Left Alignment Check', right: 'Right Check', bold: true, size: 8.4 },
      { type: 'kv', left: '1x Egg Ghotala (Sample)', right: '$14.99', size: 8.4 },
      { type: 'kv', left: '2x Masala Half Fry (Sample)', right: '$19.98', size: 8.4 },
      { type: 'rule' },
      { type: 'kv', left: 'SAMPLE TOTAL (NOT LIVE)', right: '$34.97', bold: true, size: 9.5 },
      { type: 'rule' },
      { type: 'center', text: 'If all borders & text fit cleanly, alignment is OK.', size: 7.6 },
    ];
    const doc = renderThermalPdf({ paperWidthMm, marginMm, blocks });
    return { doc, filename: `EggTown_Test_Print_${format}.pdf` };
  }

  const doc = new jsPDF({ orientation: 'portrait', unit: 'mm', format: 'a4' });
  const logoDataUrl = await loadEggTownLogoDataUrl();
  const y = drawA4Header({
    doc,
    settings,
    logoDataUrl,
    title: 'A4 PRINTER TEST PAGE',
    subtitle: 'Calibration & Layout Verification',
    rightBadgeText: 'ALIGNMENT OK',
    rightBadgeColor: EMERALD,
  });

  autoTable(doc, {
    startY: y + 4,
    head: [['Setting', 'Configured Value']],
    body: [
      ['Default Paper Format', (settings.printerConfig?.defaultPaperSize || '80mm').toUpperCase()],
      ['Receipt Printer Label', settings.printerConfig?.receiptPrinterName || 'System Default'],
      ['Kitchen Printer Label', settings.printerConfig?.kitchenPrinterName || 'System Default'],
      ['A4 Invoice Printer Label', settings.printerConfig?.a4PrinterName || 'System Default'],
      ['Printable Margin', `${settings.printerConfig?.printableMarginMm ?? 3} mm`],
      ['Receipt Copies / Kitchen Copies', `${settings.printerConfig?.receiptCopies ?? 1} / ${settings.printerConfig?.kitchenTicketCopies ?? 1}`],
      ['Test Timestamp (Australia/Brisbane)', nowStr],
    ],
    theme: 'grid',
    headStyles: { fillColor: NAVY, textColor: [255, 255, 255] },
    margin: { left: 14, right: 14 },
  });
  stampA4Footers(doc, settings);
  return { doc, filename: 'EggTown_Test_Print_a4.pdf' };
}

// ============================================================================
// 8. DIRECT BLOB PDF DOWNLOAD + BASE64 HELPER
// ============================================================================

export function pdfToBase64(doc: jsPDF): string {
  const dataUri = doc.output('datauristring');
  const idx = dataUri.indexOf('base64,');
  return idx >= 0 ? dataUri.slice(idx + 7) : '';
}

export function downloadPdfDocument(doc: jsPDF, filename: string): PrintActionResult {
  const safeName = filename.endsWith('.pdf') ? filename : `${filename}.pdf`;
  try {
    if (typeof window === 'undefined' || typeof document === 'undefined') {
      return { ok: false, message: 'PDF downloads are only available in a browser environment.' };
    }
    const blob = doc.output('blob');
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = safeName;
    link.rel = 'noopener noreferrer';
    link.style.display = 'none';
    document.body.appendChild(link);
    link.click();
    window.setTimeout(() => {
      try {
        document.body.removeChild(link);
        URL.revokeObjectURL(url);
      } catch {
        // ignore cleanup error
      }
    }, 1500);
    return {
      ok: true,
      message: `Downloaded ${safeName}. If the preview frame blocked automatic saving, open the published application to download directly.`,
    };
  } catch (err) {
    console.error('PDF download error:', err);
    return {
      ok: false,
      blocked: true,
      message:
        'Your browser preview blocked the PDF download. Open the published EggTown POS app in Chrome, Safari, or Edge to download PDFs directly.',
    };
  }
}

// ============================================================================
// 9. STANDALONE HIDDEN-IFRAME PRINT ENGINE (ZERO BLANK-PAGE / POPUP BUGS)
// ============================================================================

function isInRestrictedPreviewIframe(): boolean {
  if (typeof window === 'undefined') return false;
  try {
    return window.self !== window.top;
  } catch {
    return true;
  }
}

export async function printDocumentHtml(params: {
  title: string;
  htmlBody: string;
  paperSize: PrintPaperFormat;
  marginMm?: number;
  copies?: number;
  localBridgeUrl?: string;
}): Promise<PrintActionResult> {
  const { title, htmlBody, paperSize, marginMm = 3, copies = 1, localBridgeUrl } = params;

  // Optional local silent thermal print bridge (only if explicitly configured by Owner)
  if (localBridgeUrl && localBridgeUrl.trim().startsWith('http')) {
    try {
      const bridgeRes = await fetch(localBridgeUrl.trim(), {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ title, paperSize, copies, html: htmlBody }),
      });
      if (bridgeRes.ok) {
        return {
          ok: true,
          viaBridge: true,
          message: `Sent ${copies} copy/copies directly to local print bridge.`,
        };
      }
    } catch {
      // Fall through cleanly to browser print dialog without faking bridge success
    }
  }

  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return { ok: false, message: 'Printing is unavailable outside the browser.' };
  }

  const widthCss = paperSize === '58mm' ? '58mm' : paperSize === '80mm' || paperSize === 'kot' ? '80mm' : '210mm';
  const pageRule =
    paperSize === 'a4'
      ? '@page { size: A4 portrait; margin: 12mm; }'
      : `@page { size: ${widthCss} auto; margin: ${Math.max(1, marginMm)}mm; }`;

  const copyBlocks = Array.from({ length: Math.max(1, Math.min(copies, 5)) })
    .map((_, idx) => `<div class="print-copy ${idx > 0 ? 'page-break' : ''}">${htmlBody}</div>`)
    .join('');

  const fullHtml = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8" />
<title>${escapeHtml(title)}</title>
<style>
  ${pageRule}
  * { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
  html, body {
    margin: 0;
    padding: 0;
    background: #ffffff;
    color: #000000;
    font-family: ${paperSize === 'a4' ? "'Inter', 'Helvetica Neue', Arial, sans-serif" : "'Courier New', Courier, monospace"};
    font-size: ${paperSize === '58mm' ? '10.5px' : paperSize === 'a4' ? '12px' : '12px'};
    line-height: 1.35;
  }
  .print-copy {
    width: ${paperSize === 'a4' ? '100%' : widthCss};
    max-width: 100%;
    margin: 0 auto;
    padding: ${paperSize === 'a4' ? '0' : '2mm'};
  }
  .page-break { page-break-before: always; break-before: page; }
  .center { text-align: center; }
  .bold { font-weight: 700; }
  .rule { border-top: 1px dashed #222; margin: 6px 0; }
  .row { display: flex; justify-content: space-between; gap: 6px; align-items: baseline; }
  .banner { background: #0D1729; color: #FFFFFF; padding: 4px 6px; text-align: center; font-weight: 800; margin: 5px 0; border-radius: 3px; }
  .sub { font-size: 0.88em; color: #334155; padding-left: 8px; }
  table { width: 100%; border-collapse: collapse; margin-top: 8px; }
  th, td { border: 1px solid #cbd5e1; padding: 5px 7px; text-align: left; }
  th { background: #0D1729; color: #ffffff; }
  .num { text-align: right; font-variant-numeric: tabular-nums; }
</style>
</head>
<body>${copyBlocks}</body>
</html>`;

  return new Promise((resolve) => {
    try {
      const iframe = document.createElement('iframe');
      iframe.style.position = 'fixed';
      iframe.style.right = '0';
      iframe.style.bottom = '0';
      iframe.style.width = '0';
      iframe.style.height = '0';
      iframe.style.border = '0';
      iframe.setAttribute('aria-hidden', 'true');
      document.body.appendChild(iframe);

      const frameWin = iframe.contentWindow;
      const frameDoc = iframe.contentDocument || frameWin?.document;
      if (!frameWin || !frameDoc) {
        document.body.removeChild(iframe);
        resolve({
          ok: false,
          blocked: true,
          message: 'Print frame could not be initialized. Click "Download PDF" to save and print.',
        });
        return;
      }

      frameDoc.open();
      frameDoc.write(fullHtml);
      frameDoc.close();

      let cleaned = false;
      const cleanup = () => {
        if (cleaned) return;
        cleaned = true;
        window.setTimeout(() => {
          try {
            if (iframe.parentNode) iframe.parentNode.removeChild(iframe);
          } catch {
            // ignore
          }
        }, 600);
      };

      const triggerPrint = () => {
        try {
          const startedAt = Date.now();
          frameWin.focus();
          frameWin.print();
          const elapsed = Date.now() - startedAt;
          cleanup();

          // In sandboxed Google AI Studio Preview iframes without allow-modals, print() returns instantly (< 20ms) as a silent no-op.
          if (isInRestrictedPreviewIframe() && elapsed < 25) {
            resolve({
              ok: false,
              blocked: true,
              message:
                'Browser printing is restricted inside the AI Studio Preview frame. Click "Download PDF" to save and print immediately, or open the published app.',
            });
            return;
          }

          resolve({
            ok: true,
            message: 'Print dialog opened. Select your thermal or A4 printer in your system dialog.',
          });
        } catch (err) {
          cleanup();
          console.error('Print error:', err);
          resolve({
            ok: false,
            blocked: true,
            message:
              'Printing was blocked by browser permissions. Use "Download PDF" to print from your device or open the published app.',
          });
        }
      };

      window.setTimeout(triggerPrint, 180);
    } catch (err) {
      console.error('Print setup error:', err);
      resolve({
        ok: false,
        blocked: true,
        message: 'Could not open print dialog. Please click "Download PDF" instead.',
      });
    }
  });
}

// ============================================================================
// 10. CLEAN HTML BUILDERS FOR PRINT DIALOG
// ============================================================================

export function buildOrderPrintHtml(params: {
  order: Order;
  settings: RestaurantSettings;
  format: PrintPaperFormat;
  itemsOverride?: OrderItem[];
  isReprint?: boolean;
  staffName?: string;
}): string {
  const { order, settings, format, itemsOverride, isReprint, staffName } = params;
  const items = itemsOverride && itemsOverride.length > 0 ? itemsOverride : order.items;
  const outstanding = roundMoney(Math.max(0, order.total - (order.paidAmount ?? 0)));
  const isPaid = outstanding <= 0.01 && order.paymentStatus === 'paid';
  const timeStr = getOrderTimestamp(order);

  if (format === 'kot') {
    const allergies = items
      .filter((i) => i.allergensVerified && i.allergens)
      .map((i) => `${i.productName}: ${i.allergens}`);

    return `
      ${order.environment === 'test' ? '<div class="banner">TEST ENVIRONMENT TICKET</div>' : ''}
      ${isReprint ? '<div class="banner">*** REPRINT KITCHEN TICKET ***</div>' : ''}
      <div class="center bold" style="font-size:15px">KITCHEN ORDER TICKET</div>
      ${itemsOverride?.length ? '<div class="banner">ADDITIONAL ITEMS ONLY</div>' : ''}
      <div class="center bold" style="font-size:20px;margin:4px 0">#${escapeHtml(order.orderNumber)}</div>
      <div class="center bold">${escapeHtml(order.orderType.replace('_', ' ').toUpperCase())} · ${escapeHtml(formatSourceLabel(order.source).toUpperCase())}</div>
      ${
        order.orderType === 'dine_in'
          ? `<div class="banner" style="font-size:15px">${order.tableNumber ? `TABLE ${escapeHtml(order.tableNumber)}` : 'TABLE UNASSIGNED'}</div>`
          : ''
      }
      <div class="center" style="font-size:11px">Received: ${escapeHtml(timeStr)}</div>
      ${order.customerName ? `<div class="center">Guest: ${escapeHtml(order.customerName)}</div>` : ''}
      <div class="rule"></div>
      ${items
        .map(
          (item) => `
        <div style="margin:6px 0">
          <div class="bold" style="font-size:14px">${item.quantity}x ${escapeHtml(item.productName)}</div>
          ${item.spiceLevel && item.spiceLevel !== 'none' ? `<div class="sub bold">SPICE: ${escapeHtml(item.spiceLevel.toUpperCase())}</div>` : ''}
          ${item.addons?.length ? `<div class="sub">ADD-ONS: ${escapeHtml(item.addons.map((a) => a.name).join(', '))}</div>` : ''}
          ${item.instructions ? `<div class="sub bold">NOTE: ${escapeHtml(item.instructions)}</div>` : ''}
        </div>`
        )
        .join('')}
      ${order.notes ? `<div class="rule"></div><div class="bold">ORDER NOTE: ${escapeHtml(order.notes)}</div>` : ''}
      ${allergies.length > 0 ? `<div class="banner">ALLERGY ALERT: ${escapeHtml(allergies.join(' | '))}</div>` : ''}
      <div class="rule"></div>
      <div class="center" style="font-size:10px">NO PRICES — KITCHEN COPY</div>
    `;
  }

  if (format === 'a4') {
    const title = isPaid
      ? settings.gstRegistered && settings.abn
        ? 'TAX INVOICE'
        : 'CUSTOMER RECEIPT'
      : 'INVOICE / UNPAID BILL';
    return `
      <div style="background:#0D1729;color:#fff;padding:16px 20px;border-bottom:4px solid #FFC107;display:flex;justify-content:space-between;align-items:center">
        <div>
          <div style="font-size:20px;font-weight:800">${escapeHtml(settings.restaurantName)}</div>
          <div style="font-size:11px;color:#cbd5e1">${escapeHtml(settings.address)}</div>
          <div style="font-size:11px;color:#cbd5e1">Tel: ${escapeHtml(settings.phone)}${settings.abn ? ` · ABN: ${escapeHtml(settings.abn)}` : ''} · AUD</div>
        </div>
        <div style="text-align:right">
          <div style="font-size:16px;font-weight:800;color:#FFC107">${escapeHtml(title)}</div>
          <div style="font-size:11px">#${escapeHtml(order.orderNumber)}${isReprint ? ' (REPRINT)' : ''}</div>
          <div style="font-size:11px;margin-top:4px;font-weight:700;color:${isPaid ? '#6ee7b7' : '#fca5a5'}">${isPaid ? 'PAID IN FULL' : 'UNPAID — NOT A PAID RECEIPT'}</div>
        </div>
      </div>
      ${order.environment === 'test' ? '<div class="banner" style="background:#fef3c7;color:#92400e">TEST ENVIRONMENT DOCUMENT — NOT A LIVE FINANCIAL RECORD</div>' : ''}
      <div style="display:flex;justify-content:space-between;margin:14px 0;padding:10px 14px;background:#f8fafc;border:1px solid #e2e8f0;border-radius:6px">
        <div>
          <div><strong>Order #:</strong> #${escapeHtml(order.orderNumber)}</div>
          <div><strong>Date (Brisbane):</strong> ${escapeHtml(timeStr)}</div>
          <div><strong>Type:</strong> ${escapeHtml(order.orderType.replace('_', ' ').toUpperCase())} (${escapeHtml(formatSourceLabel(order.source))})</div>
          ${order.orderType === 'dine_in' ? `<div><strong>Table:</strong> ${order.tableNumber ? `Table ${escapeHtml(order.tableNumber)}` : 'Unassigned'}</div>` : ''}
        </div>
        <div style="text-align:right">
          <div><strong>Customer:</strong> ${escapeHtml(order.customerName || 'Walk-in Guest')}</div>
          ${order.customerPhone ? `<div><strong>Phone:</strong> ${escapeHtml(order.customerPhone)}</div>` : ''}
          ${order.customerEmail ? `<div><strong>Email:</strong> ${escapeHtml(order.customerEmail)}</div>` : ''}
          <div><strong>Status:</strong> ${escapeHtml(getPaymentLabel(order.paymentStatus))}</div>
        </div>
      </div>
      <table>
        <thead>
          <tr>
            <th>Item Description</th>
            <th style="width:60px;text-align:center">Qty</th>
            <th style="width:110px" class="num">Unit (AUD)</th>
            <th style="width:110px" class="num">Total (AUD)</th>
          </tr>
        </thead>
        <tbody>
          ${items
            .map(
              (item) => `
            <tr>
              <td>
                <strong>${escapeHtml(item.productName)}</strong>
                ${item.spiceLevel && item.spiceLevel !== 'none' ? `<div style="font-size:11px;color:#475569">Spice: ${escapeHtml(item.spiceLevel)}</div>` : ''}
                ${item.addons?.length ? `<div style="font-size:11px;color:#475569">+ ${escapeHtml(item.addons.map((a) => a.name).join(', '))}</div>` : ''}
                ${item.instructions ? `<div style="font-size:11px;color:#475569">Note: ${escapeHtml(item.instructions)}</div>` : ''}
              </td>
              <td style="text-align:center">${item.quantity}</td>
              <td class="num">${escapeHtml(formatAUD(item.unitPrice))}</td>
              <td class="num bold">${escapeHtml(formatAUD(item.lineTotal))}</td>
            </tr>`
            )
            .join('')}
        </tbody>
      </table>
      <div style="margin-top:14px;margin-left:auto;width:270px;background:#f8fafc;border:1px solid #cbd5e1;border-radius:6px;padding:12px">
        <div class="row"><span>Subtotal</span><span>${escapeHtml(formatAUD(order.subtotal))}</span></div>
        ${order.discountAmount > 0 ? `<div class="row"><span>Discount</span><span>-${escapeHtml(formatAUD(order.discountAmount))}</span></div>` : ''}
        ${order.deliveryFee > 0 ? `<div class="row"><span>Delivery Fee</span><span>${escapeHtml(formatAUD(order.deliveryFee))}</span></div>` : ''}
        ${settings.gstRegistered && order.gstAmount > 0 ? `<div class="row"><span>GST Included (10%)</span><span>${escapeHtml(formatAUD(order.gstAmount))}</span></div>` : ''}
        <div class="rule"></div>
        <div class="row bold" style="font-size:15px"><span>TOTAL (AUD)</span><span>${escapeHtml(formatAUD(order.total))}</span></div>
        <div class="row" style="color:#059669"><span>Amount Paid</span><span>${escapeHtml(formatAUD(order.paidAmount ?? 0))}</span></div>
        <div class="row bold" style="color:${outstanding > 0.01 ? '#dc2626' : '#059669'}"><span>Outstanding Balance</span><span>${escapeHtml(formatAUD(outstanding))}</span></div>
      </div>
      <div style="margin-top:20px;font-size:11px;color:#475569;text-align:center">
        ${escapeHtml(settings.receiptConfig?.footerText || 'Thank you for dining with The Egg Town Brisbane!')}
      </div>
    `;
  }

  // 80mm / 58mm thermal receipt HTML
  return `
    ${order.environment === 'test' ? '<div class="banner">TEST ENVIRONMENT — NOT LIVE</div>' : ''}
    ${isReprint ? '<div class="banner">REPRINT COPY</div>' : ''}
    <div class="center bold" style="font-size:14px">${escapeHtml(settings.restaurantName)}</div>
    <div class="center" style="font-size:10px">${escapeHtml(settings.address)}</div>
    <div class="center" style="font-size:10px">Tel: ${escapeHtml(settings.phone)}</div>
    ${settings.abn ? `<div class="center bold" style="font-size:10px">ABN: ${escapeHtml(settings.abn)}</div>` : ''}
    <div class="banner">${isPaid ? (settings.gstRegistered && settings.abn ? 'TAX INVOICE / RECEIPT' : 'CUSTOMER RECEIPT') : 'UNPAID BILL — NOT A PAID RECEIPT'}</div>
    <div class="row bold"><span>Order #:</span><span>#${escapeHtml(order.orderNumber)}</span></div>
    <div class="row"><span>Date:</span><span>${escapeHtml(timeStr)}</span></div>
    <div class="row"><span>Type:</span><span>${escapeHtml(order.orderType.replace('_', ' ').toUpperCase())}</span></div>
    ${order.orderType === 'dine_in' ? `<div class="row bold"><span>Table:</span><span>${order.tableNumber ? `Table ${escapeHtml(order.tableNumber)}` : 'Unassigned'}</span></div>` : ''}
    ${order.customerName ? `<div class="row"><span>Customer:</span><span>${escapeHtml(order.customerName)}</span></div>` : ''}
    ${staffName || order.assignedStaffName ? `<div class="row"><span>Staff:</span><span>${escapeHtml(staffName || order.assignedStaffName)}</span></div>` : ''}
    <div class="rule"></div>
    ${items
      .map(
        (item) => `
      <div style="margin:3px 0">
        <div class="row bold"><span>${item.quantity}x ${escapeHtml(item.productName)}</span><span>${escapeHtml(formatAUD(item.lineTotal))}</span></div>
        ${item.spiceLevel && item.spiceLevel !== 'none' ? `<div class="sub">Spice: ${escapeHtml(item.spiceLevel)}</div>` : ''}
        ${item.addons?.length ? `<div class="sub">+ ${escapeHtml(item.addons.map((a) => a.name).join(', '))}</div>` : ''}
        ${item.instructions ? `<div class="sub">Note: ${escapeHtml(item.instructions)}</div>` : ''}
      </div>`
      )
      .join('')}
    <div class="rule"></div>
    <div class="row"><span>Subtotal</span><span>${escapeHtml(formatAUD(order.subtotal))}</span></div>
    ${order.discountAmount > 0 ? `<div class="row"><span>Discount</span><span>-${escapeHtml(formatAUD(order.discountAmount))}</span></div>` : ''}
    ${order.deliveryFee > 0 ? `<div class="row"><span>Delivery Fee</span><span>${escapeHtml(formatAUD(order.deliveryFee))}</span></div>` : ''}
    ${settings.gstRegistered && order.gstAmount > 0 ? `<div class="row"><span>GST Included (10%)</span><span>${escapeHtml(formatAUD(order.gstAmount))}</span></div>` : ''}
    <div class="rule"></div>
    <div class="row bold" style="font-size:14px"><span>TOTAL (AUD)</span><span>${escapeHtml(formatAUD(order.total))}</span></div>
    <div class="row"><span>Paid</span><span>${escapeHtml(formatAUD(order.paidAmount ?? 0))}</span></div>
    ${outstanding > 0.01 ? `<div class="row bold"><span>BALANCE DUE</span><span>${escapeHtml(formatAUD(outstanding))}</span></div>` : ''}
    <div class="row bold"><span>Status</span><span>${escapeHtml(getPaymentLabel(order.paymentStatus))}</span></div>
    <div class="rule"></div>
    <div class="center" style="font-size:10px">${escapeHtml(settings.receiptConfig?.footerText || 'Thank you for dining with The Egg Town Brisbane!')}</div>
  `;
}

export function buildTableBillPrintHtml(params: {
  summary: TableLiveSummary;
  settings: RestaurantSettings;
  format: '80mm' | '58mm' | 'a4';
  draftNewItems?: OrderItem[];
  draftNewSubtotal?: number;
  environment?: AppEnvironment;
  isReprint?: boolean;
}): string {
  const { summary, settings, format, draftNewItems = [], draftNewSubtotal = 0, environment, isReprint } = params;
  const grandTotal = roundMoney(summary.totalBill + draftNewSubtotal);
  const grandDue = roundMoney(Math.max(0, summary.outstandingBalance + draftNewSubtotal));
  const isPaid = grandDue <= 0.01 && summary.paidAmount > 0 && draftNewItems.length === 0;
  const nowStr = formatBrisbaneDateTime(new Date());
  const refs = summary.activeOrders.map((o) => `#${o.orderNumber}`).join(', ');

  return `
    ${environment === 'test' ? '<div class="banner">TEST ENVIRONMENT — NOT LIVE</div>' : ''}
    ${isReprint ? '<div class="banner">REPRINT TABLE BILL</div>' : ''}
    <div class="center bold" style="font-size:${format === 'a4' ? '18px' : '14px'}">${escapeHtml(settings.restaurantName)}</div>
    <div class="center" style="font-size:10px">${escapeHtml(settings.address)} · Tel: ${escapeHtml(settings.phone)}</div>
    <div class="banner">TABLE ${escapeHtml(summary.table.tableNumber)} — ${isPaid ? 'PAID RECEIPT' : 'UNPAID BILL (NOT A PAID RECEIPT)'}</div>
    <div class="row"><span>Date (Brisbane):</span><span>${escapeHtml(nowStr)}</span></div>
    <div class="row"><span>Orders:</span><span>${escapeHtml(refs || 'Current Table')}</span></div>
    <div class="rule"></div>
    ${summary.activeOrders
      .flatMap((ord) =>
        ord.items.map(
          (item) => `
      <div class="row bold">
        <span>${item.quantity}x ${escapeHtml(item.productName)}</span>
        <span>${escapeHtml(formatAUD(item.lineTotal))}</span>
      </div>`
        )
      )
      .join('')}
    ${
      draftNewItems.length > 0
        ? `<div class="rule"></div><div class="center bold">UNSENT NEW ITEMS</div>${draftNewItems
            .map(
              (i) =>
                `<div class="row"><span>${i.quantity}x ${escapeHtml(i.productName)}</span><span>${escapeHtml(formatAUD(i.lineTotal))}</span></div>`
            )
            .join('')}`
        : ''
    }
    <div class="rule"></div>
    <div class="row"><span>Subtotal</span><span>${escapeHtml(formatAUD(roundMoney(summary.existingSubtotal + draftNewSubtotal)))}</span></div>
    ${summary.discountsTotal > 0 ? `<div class="row"><span>Discount</span><span>-${escapeHtml(formatAUD(summary.discountsTotal))}</span></div>` : ''}
    ${settings.gstRegistered && summary.gstTotal > 0 ? `<div class="row"><span>GST Included (10%)</span><span>${escapeHtml(formatAUD(summary.gstTotal))}</span></div>` : ''}
    <div class="rule"></div>
    <div class="row bold" style="font-size:14px"><span>TOTAL BILL (AUD)</span><span>${escapeHtml(formatAUD(grandTotal))}</span></div>
    <div class="row"><span>Amount Paid</span><span>${escapeHtml(formatAUD(summary.paidAmount))}</span></div>
    <div class="row bold"><span>${grandDue > 0.01 ? 'OUTSTANDING DUE' : 'STATUS'}</span><span>${grandDue > 0.01 ? escapeHtml(formatAUD(grandDue)) : 'PAID IN FULL'}</span></div>
    <div class="rule"></div>
    <div class="center" style="font-size:10px">${escapeHtml(settings.receiptConfig?.footerText || 'Thank you for dining with The Egg Town Brisbane!')}</div>
  `;
}

export function buildDeliverySlipPrintHtml(params: {
  delivery: DeliveryAssignment;
  order?: Order | null;
  settings: RestaurantSettings;
}): string {
  const { delivery, order, settings } = params;
  const due = order ? roundMoney(Math.max(0, order.total - (order.paidAmount ?? 0))) : 0;
  return `
    <div class="center bold" style="font-size:14px">${escapeHtml(settings.restaurantName)}</div>
    <div class="banner">DELIVERY SLIP #${escapeHtml(delivery.orderNumber)}</div>
    <div class="row bold"><span>Driver:</span><span>${escapeHtml(delivery.driverName || 'Unassigned')}</span></div>
    <div class="row"><span>Status:</span><span>${escapeHtml(delivery.status.replace('_', ' ').toUpperCase())}</span></div>
    <div class="rule"></div>
    <div class="bold">Customer: ${escapeHtml(delivery.customerName || 'Guest')}</div>
    ${delivery.customerPhone ? `<div>Phone: ${escapeHtml(delivery.customerPhone)}</div>` : ''}
    <div>Address: ${escapeHtml(delivery.deliveryAddress)}</div>
    ${delivery.deliveryNotes ? `<div>Notes: ${escapeHtml(delivery.deliveryNotes)}</div>` : ''}
    ${
      order
        ? `<div class="rule"></div>${order.items
            .map(
              (i) =>
                `<div class="row bold"><span>${i.quantity}x ${escapeHtml(i.productName)}</span><span>${escapeHtml(formatAUD(i.lineTotal))}</span></div>`
            )
            .join('')}<div class="rule"></div><div class="banner">${
            due > 0.01 ? `COLLECT ON DELIVERY: ${escapeHtml(formatAUD(due))}` : 'PREPAID — DO NOT COLLECT CASH'
          }</div>`
        : ''
    }
  `;
}

export function buildTableQrPrintHtml(params: {
  table: DiningTable;
  qrDataUrl: string;
  settings: RestaurantSettings;
}): string {
  const { table, qrDataUrl, settings } = params;
  return `
    <div style="max-width:460px;margin:20px auto;border:2px solid #0D1729;border-radius:16px;overflow:hidden;text-align:center">
      <div style="background:#0D1729;color:#fff;padding:18px;border-bottom:4px solid #FFC107">
        <div style="font-size:20px;font-weight:800;color:#FFC107">${escapeHtml(settings.restaurantName)}</div>
        <div style="font-size:12px;margin-top:4px">${escapeHtml(settings.tagline)}</div>
      </div>
      <div style="padding:22px">
        <div style="display:inline-block;background:#FFC107;color:#0D1729;font-size:24px;font-weight:900;padding:8px 24px;border-radius:10px">
          TABLE ${escapeHtml(table.tableNumber)}
        </div>
        <div style="margin:18px auto">
          <img src="${escapeHtml(qrDataUrl)}" alt="Table ${escapeHtml(table.tableNumber)} QR" style="width:240px;height:240px" />
        </div>
        <div style="font-size:14px;font-weight:800;color:#0D1729">Scan to View Menu &amp; Order at Your Table</div>
        <div style="font-size:11px;color:#475569;margin-top:6px">${escapeHtml(settings.address)} · ${escapeHtml(settings.phone)}</div>
      </div>
    </div>
  `;
}

export function buildCashRegisterPrintHtml(params: {
  shifts: CashRegisterShift[];
  settings: RestaurantSettings;
  environment: AppEnvironment;
  generatedBy: string;
}): string {
  const { shifts, settings, environment, generatedBy } = params;
  return `
    <div style="background:#0D1729;color:#fff;padding:14px 18px;border-bottom:4px solid #FFC107">
      <div style="font-size:18px;font-weight:800">${escapeHtml(settings.restaurantName)} — Cash Register Reconciliation</div>
      <div style="font-size:11px;color:#cbd5e1">Environment: ${escapeHtml(environment.toUpperCase())} · Prepared by ${escapeHtml(generatedBy)} · ${escapeHtml(formatBrisbaneDateTime(new Date()))}</div>
    </div>
    <table>
      <thead>
        <tr>
          <th>Staff</th><th>Status</th><th class="num">Opening</th><th class="num">Cash Sales</th><th class="num">Refunds</th><th class="num">Expected</th><th class="num">Counted</th><th class="num">Variance</th>
        </tr>
      </thead>
      <tbody>
        ${
          shifts.length > 0
            ? shifts
                .map(
                  (s) => `
          <tr>
            <td>${escapeHtml(s.staffName)}</td>
            <td>${escapeHtml(s.status.toUpperCase())}</td>
            <td class="num">${escapeHtml(formatAUD(s.openingBalance))}</td>
            <td class="num">${escapeHtml(formatAUD(s.cashSales ?? 0))}</td>
            <td class="num">${escapeHtml(formatAUD(s.cashRefunds ?? 0))}</td>
            <td class="num bold">${escapeHtml(formatAUD(s.expectedClosing ?? 0))}</td>
            <td class="num">${s.actualCounted != null ? escapeHtml(formatAUD(s.actualCounted)) : '—'}</td>
            <td class="num bold">${s.variance != null ? escapeHtml(formatAUD(s.variance)) : '—'}</td>
          </tr>`
                )
                .join('')
            : '<tr><td colspan="8" class="center">No shifts recorded.</td></tr>'
        }
      </tbody>
    </table>
  `;
}

export function buildInventoryPrintHtml(params: {
  ingredients: Ingredient[];
  settings: RestaurantSettings;
  environment: AppEnvironment;
  generatedBy: string;
}): string {
  const { ingredients, settings, environment, generatedBy } = params;
  return `
    <div style="background:#0D1729;color:#fff;padding:14px 18px;border-bottom:4px solid #FFC107">
      <div style="font-size:18px;font-weight:800">${escapeHtml(settings.restaurantName)} — Inventory Stock Report</div>
      <div style="font-size:11px;color:#cbd5e1">Environment: ${escapeHtml(environment.toUpperCase())} · Prepared by ${escapeHtml(generatedBy)} · ${escapeHtml(formatBrisbaneDateTime(new Date()))}</div>
    </div>
    <table>
      <thead>
        <tr><th>Ingredient</th><th>Category</th><th class="num">Stock</th><th class="num">Min</th><th class="num">Unit Cost</th><th class="num">Value</th><th>Status</th></tr>
      </thead>
      <tbody>
        ${
          ingredients.length > 0
            ? ingredients
                .map((i) => {
                  const low = i.currentStock <= i.minStockLevel;
                  return `<tr>
                    <td>${escapeHtml(i.name)}</td>
                    <td>${escapeHtml(i.category || 'General')}</td>
                    <td class="num">${i.currentStock} ${escapeHtml(i.unit)}</td>
                    <td class="num">${i.minStockLevel} ${escapeHtml(i.unit)}</td>
                    <td class="num">${escapeHtml(formatAUD(i.unitCost))}</td>
                    <td class="num bold">${escapeHtml(formatAUD(roundMoney(Math.max(0, i.currentStock) * i.unitCost)))}</td>
                    <td class="bold">${low ? 'LOW STOCK' : 'OK'}</td>
                  </tr>`;
                })
                .join('')
            : '<tr><td colspan="7" class="center">No ingredients configured.</td></tr>'
        }
      </tbody>
    </table>
  `;
}

export function buildTestPrintHtml(params: {
  settings: RestaurantSettings;
  format: '80mm' | '58mm' | 'a4';
}): string {
  const { settings, format } = params;
  const nowStr = formatBrisbaneDateTime(new Date());
  return `
    <div class="banner">PRINTER CALIBRATION TEST (${escapeHtml(format.toUpperCase())})</div>
    <div class="center bold" style="font-size:14px">${escapeHtml(settings.restaurantName)}</div>
    <div class="center" style="font-size:11px">Printer: ${escapeHtml(settings.printerConfig?.receiptPrinterName || 'System Default')}</div>
    <div class="center" style="font-size:11px">Margin: ${settings.printerConfig?.printableMarginMm ?? 3} mm · Brisbane: ${escapeHtml(nowStr)}</div>
    <div class="rule"></div>
    <div class="row bold"><span>Left Edge Check</span><span>Right Edge Check</span></div>
    <div class="row"><span>1x Egg Ghotala (Sample)</span><span>$14.99</span></div>
    <div class="row"><span>2x Masala Half Fry (Sample)</span><span>$19.98</span></div>
    <div class="rule"></div>
    <div class="row bold"><span>SAMPLE TOTAL (NOT LIVE)</span><span>$34.97</span></div>
    <div class="rule"></div>
    <div class="center" style="font-size:10px">Verify clean edges and zero text clipping.</div>
  `;
}

// ============================================================================
// 11. HONEST RECEIPT EMAIL DELIVERY (DIRECT RESEND API OR MAILTO DRAFT)
// ============================================================================

export async function sendReceiptEmail(params: {
  to: string;
  subject: string;
  textBody: string;
  filename: string;
  pdfDoc: jsPDF;
}): Promise<EmailReceiptResult> {
  const { to, subject, textBody, filename, pdfDoc } = params;
  const trimmedTo = to.trim();
  if (!trimmedTo || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(trimmedTo)) {
    return { sent: false, configured: false, message: 'Enter a valid email address first.' };
  }

  try {
    const pdfBase64 = pdfToBase64(pdfDoc);
    const res = await fetch('/api/receipts/email', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        to: trimmedTo,
        subject,
        textBody,
        filename,
        pdfBase64,
      }),
    });
    const data = (await res.json()) as {
      sent?: boolean;
      configured?: boolean;
      message?: string;
      error?: string;
    };

    if (res.ok && data.sent) {
      return {
        sent: true,
        configured: true,
        message: data.message || `Receipt PDF emailed directly to ${trimmedTo}.`,
      };
    }

    if (data.configured === false) {
      // Fall back transparently to opening a mailto draft (never falsely claims email was sent!)
      const mailtoUrl = `mailto:${encodeURIComponent(trimmedTo)}?subject=${encodeURIComponent(
        subject
      )}&body=${encodeURIComponent(textBody)}`;
      if (typeof document !== 'undefined') {
        const a = document.createElement('a');
        a.href = mailtoUrl;
        a.style.display = 'none';
        document.body.appendChild(a);
        a.click();
        window.setTimeout(() => {
          try {
            document.body.removeChild(a);
          } catch {
            // ignore
          }
        }, 500);
      }
      return {
        sent: false,
        configured: false,
        usedDraft: true,
        message:
          'Direct email server (RESEND_API_KEY) is not configured. Opened your email client draft — download the PDF to attach it manually.',
      };
    }

    return {
      sent: false,
      configured: true,
      message: data.error || 'Could not send receipt email right now.',
    };
  } catch {
    return {
      sent: false,
      configured: false,
      message: 'Could not reach email service. Use "Download PDF" to share the receipt.',
    };
  }
}
