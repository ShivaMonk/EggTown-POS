import type { jsPDF as JsPDFType } from 'jspdf';
import type * as XLSXType from 'xlsx';
import { EGG_TOWN_LOGO } from '../data/menuSeed';
import {
  AppEnvironment,
  Expense,
  InventoryTransaction,
  MarketplaceSettlement,
  RefundRecord,
  RestaurantSettings,
  UserAccount,
} from '../types';
import { formatAUD, formatBrisbaneDateTime, roundMoney } from './calculations';

export type FinancialReportPreset = 'today' | 'week' | 'month' | 'year' | 'custom';
export type FinancialReportTab = 'pnl' | 'channels' | 'products' | 'expenses' | 'settlements';
export type ExportScope = 'current' | 'all';

export interface FinancialMetrics {
  orderCount: number;
  cancelledCount: number;
  grossSales: number;
  subtotalFood: number;
  totalDiscounts: number;
  deliveryRevenue: number;
  gstCollected: number;
  expenseGstCredits: number;
  netGstPayable: number;
  totalRefunds: number;
  uberEatsCommissions: number;
  doorDashCommissions: number;
  marketplaceCommissions: number;
  estimatedIngredientCost: number;
  itemsWithCost: number;
  totalItemsSold: number;
  wastageCost: number;
  operatingExpenses: number;
  netRevenue: number;
  grossProfit: number;
  netOperatingProfit: number;
  collectedPayments: number;
  unpaidOrdersCount: number;
  unpaidOrdersBalance: number;
  profitMarginPct: number | null;
  missingIngredientCosts: boolean;
  missingOperatingExpenses: boolean;
  profitCalculationIncomplete: boolean;
  byChannel: Array<{
    channel: string;
    orders: number;
    gross: number;
    delivery: number;
    commissions: number;
  }>;
  byPayment: Array<{
    method: string;
    count: number;
    amount: number;
  }>;
  byProduct: Array<{
    productId: string;
    name: string;
    category: string;
    qty: number;
    revenue: number;
    estCost: number;
  }>;
  byCategory: Array<{
    category: string;
    qty: number;
    revenue: number;
  }>;
  dailySeries: Array<{
    date: string;
    sales: number;
    orders: number;
  }>;
}

export interface FinancialExportSnapshot {
  publicSettings: RestaurantSettings;
  environment: AppEnvironment;
  preset: FinancialReportPreset;
  dateBounds: { start: string; end: string };
  activeTab: FinancialReportTab;
  scope: ExportScope;
  generatedBy: UserAccount;
  metrics: FinancialMetrics;
  filteredExpenses: Expense[];
  filteredSettlements: MarketplaceSettlement[];
  filteredRefunds: RefundRecord[];
  filteredWastage: InventoryTransaction[];
}

const MONTH_NAMES = [
  'January',
  'February',
  'March',
  'April',
  'May',
  'June',
  'July',
  'August',
  'September',
  'October',
  'November',
  'December',
];

export const TAB_TITLES: Record<FinancialReportTab, string> = {
  pnl: 'Profit & Loss and GST Summary',
  channels: 'Sales by Channel & Payment Method',
  products: 'Sales by Product & Category',
  expenses: 'Operating Expenses Ledger',
  settlements: 'Marketplace Settlements Reconciliation',
};

const TAB_FILE_SLUGS: Record<FinancialReportTab, string> = {
  pnl: 'Profit_and_Loss',
  channels: 'Channel_and_Payment_Sales',
  products: 'Product_and_Category_Sales',
  expenses: 'Operating_Expenses',
  settlements: 'Marketplace_Settlements',
};

export function formatPeriodLabel(
  preset: FinancialReportPreset,
  dateBounds: { start: string; end: string }
): string {
  if (preset === 'today' || dateBounds.start === dateBounds.end) {
    return dateBounds.start;
  }
  const [sy, sm] = dateBounds.start.split('-').map(Number);
  const [ey, em] = dateBounds.end.split('-').map(Number);
  if (preset === 'month' && sy === ey && sm === em && MONTH_NAMES[sm - 1]) {
    return `${MONTH_NAMES[sm - 1]} ${sy} (${dateBounds.start} to ${dateBounds.end})`;
  }
  if (preset === 'year' && sy === ey) {
    return `Year ${sy} (${dateBounds.start} to ${dateBounds.end})`;
  }
  if (preset === 'week') {
    return `Last 7 Days (${dateBounds.start} to ${dateBounds.end})`;
  }
  return `${dateBounds.start} to ${dateBounds.end}`;
}

export function buildReportFilename(
  snapshot: Pick<FinancialExportSnapshot, 'scope' | 'activeTab' | 'preset' | 'dateBounds' | 'environment'>,
  ext: 'pdf' | 'xlsx' | 'csv'
): string {
  const { scope, activeTab, preset, dateBounds, environment } = snapshot;
  const envTag = environment === 'test' ? '_TEST' : '';

  let periodSlug = `${dateBounds.start}_to_${dateBounds.end}`;
  const [sy, sm] = dateBounds.start.split('-').map(Number);
  const [ey, em] = dateBounds.end.split('-').map(Number);

  if (preset === 'today' || dateBounds.start === dateBounds.end) {
    periodSlug = dateBounds.start;
  } else if (preset === 'month' && sy === ey && sm === em && MONTH_NAMES[sm - 1]) {
    periodSlug = `${MONTH_NAMES[sm - 1]}_${sy}`;
  } else if (preset === 'year' && sy === ey) {
    periodSlug = `${sy}`;
  }

  let reportSlug =
    scope === 'all' ? 'Complete_Financial_Report' : TAB_FILE_SLUGS[activeTab];

  // Friendly daily sales slug when exporting today's P&L
  if (scope === 'current' && activeTab === 'pnl' && preset === 'today') {
    reportSlug = 'Daily_Sales';
  }

  return `EggTown_${reportSlug}_${periodSlug}${envTag}.${ext}`;
}

/**
 * Cross-browser direct file download compatible with Chrome, Safari, Edge,
 * iPhone/iPad (iOS Safari), Android, and sandboxed preview iframes (no window.open/print).
 */
export function triggerBlobDownload(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  link.rel = 'noopener noreferrer';
  link.style.display = 'none';
  document.body.appendChild(link);
  link.click();

  // Keep object URL alive briefly for iOS Safari / macOS Safari to finish grabbing the stream
  window.setTimeout(() => {
    try {
      document.body.removeChild(link);
    } catch {
      // ignore if already removed
    }
    URL.revokeObjectURL(url);
  }, 2500);
}

function getCompletenessMessage(metrics: FinancialMetrics): string | null {
  if (!metrics.profitCalculationIncomplete) return null;
  const gaps: string[] = [];
  if (metrics.missingIngredientCosts) {
    gaps.push(
      `ingredient recipe costs (${metrics.itemsWithCost}/${metrics.totalItemsSold} sold items configured)`
    );
  }
  if (metrics.missingOperatingExpenses) {
    gaps.push('operating expenses (none recorded for this period)');
  }
  return `Incomplete Cost Data Notice: Profit figures are preliminary because ${gaps.join(
    ' and '
  )} have not been fully configured. Missing costs are not treated as confirmed $0 expenses.`;
}

function formatChannelName(channel: string): string {
  const map: Record<string, string> = {
    pos: 'POS Terminal',
    website: 'Online Website',
    table_qr: 'Table QR Ordering',
    ubereats: 'Uber Eats',
    doordash: 'DoorDash',
    phone: 'Phone Order',
  };
  return map[channel] || channel.replace(/_/g, ' ').toUpperCase();
}

function formatPaymentName(method: string): string {
  const map: Record<string, string> = {
    cash: 'Cash',
    eftpos: 'EFTPOS',
    card: 'Card',
    online_stripe: 'Online (Stripe)',
    voucher: 'Voucher',
    marketplace_prepaid: 'Marketplace Prepaid',
  };
  return map[method] || method.replace(/_/g, ' ').toUpperCase();
}

function buildPnlRows(snapshot: FinancialExportSnapshot): Array<[string, string, number | string, string]> {
  const { metrics, publicSettings, filteredRefunds, filteredWastage, filteredExpenses } = snapshot;
  const marginText =
    metrics.profitMarginPct !== null
      ? `${metrics.profitMarginPct.toFixed(1)}%${metrics.profitCalculationIncomplete ? ' (Incomplete)' : ''}`
      : 'N/A';

  return [
    ['Gross Sales (Valid Orders)', 'Revenue', metrics.grossSales, `${metrics.orderCount} valid orders (${metrics.cancelledCount} cancelled)`],
    ['Food & Beverage Revenue', 'Revenue', metrics.subtotalFood, 'Menu item subtotal'],
    ['Direct Delivery Revenue', 'Revenue', metrics.deliveryRevenue, 'Internal delivery fees only'],
    ['Discounts & Coupons', 'Deduction', -metrics.totalDiscounts, 'Auto-applied & promo codes'],
    ['Approved Refunds', 'Deduction', -metrics.totalRefunds, `${filteredRefunds.length} refund(s)`],
    ['GST Collected on Sales (1A)', 'Tax', -metrics.gstCollected, publicSettings.gstRegistered ? 'GST Registered (1/11 inclusive)' : 'Not GST Registered'],
    ['Uber Eats Commissions & Fees', 'Commission', -metrics.uberEatsCommissions, 'Uber Eats orders / settlements'],
    ['DoorDash Commissions & Fees', 'Commission', -metrics.doorDashCommissions, 'DoorDash orders / settlements'],
    ['Total Marketplace Commissions', 'Commission', -metrics.marketplaceCommissions, 'Combined marketplace deductions'],
    ['Net Revenue', 'Summary', metrics.netRevenue, 'Gross sales less refunds, GST & commissions'],
    [
      'Cost of Goods Sold (Ingredient Costs)',
      'COGS',
      -metrics.estimatedIngredientCost,
      metrics.missingIngredientCosts
        ? `INCOMPLETE: ${metrics.itemsWithCost}/${metrics.totalItemsSold} sold items have recipes`
        : `${metrics.itemsWithCost}/${metrics.totalItemsSold} sold items matched to recipes`,
    ],
    ['Food Wastage / Damaged / Expired', 'COGS', -metrics.wastageCost, `${filteredWastage.length} wastage log(s)`],
    [
      'Gross Profit',
      'Summary',
      metrics.grossProfit,
      metrics.missingIngredientCosts ? 'Incomplete (missing recipe costs)' : 'Net revenue minus COGS & wastage',
    ],
    [
      'Operating Expenses',
      'Expenses',
      -metrics.operatingExpenses,
      metrics.missingOperatingExpenses
        ? 'INCOMPLETE: No operating expenses recorded in period'
        : `${filteredExpenses.length} expense record(s)`,
    ],
    [
      'Net Operating Profit',
      'Summary',
      metrics.netOperatingProfit,
      metrics.profitCalculationIncomplete ? 'Incomplete cost configuration' : 'Gross profit minus operating expenses',
    ],
    ['Profit Margin (%)', 'Ratio', marginText, 'Net operating profit / Net revenue'],
    ['Collected Payments (Confirmed Tenders)', 'Cash Flow', metrics.collectedPayments, 'Actual settled payments across Cash, EFTPOS, Card, Online & Marketplace'],
    ['Unpaid / Open Order Balances', 'Receivables', metrics.unpaidOrdersBalance, `${metrics.unpaidOrdersCount} unpaid or partially paid active order(s)`],
    ['GST Credits on Expenses (1B)', 'Tax', metrics.expenseGstCredits, '1/11 on GST-inclusive expenses'],
    ['Estimated Net GST Position (BAS)', 'Tax', metrics.netGstPayable, 'GST collected (1A) minus GST credits (1B)'],
  ];
}

// ============================================================================
// 1. CSV EXPORT (Accurate, multi-tab or single-tab, UTF-8 BOM for Excel/Safari)
// ============================================================================
export function exportFinancialReportCSV(snapshot: FinancialExportSnapshot): { filename: string } {
  const { publicSettings, environment, preset, dateBounds, generatedBy, activeTab, scope, metrics } = snapshot;
  const generatedAt = formatBrisbaneDateTime(new Date());
  const sections: FinancialReportTab[] =
    scope === 'all' ? ['pnl', 'channels', 'products', 'expenses', 'settlements'] : [activeTab];

  const lines: Array<Array<string | number>> = [
    ['Restaurant', publicSettings.restaurantName || 'The Egg Town Brisbane'],
    ['Address', publicSettings.address || '288 Musgrave Road, Coopers Plains, QLD 4108, Australia'],
    ['Phone', publicSettings.phone || '0478 635 605'],
    ['ABN', publicSettings.abn || 'Not Configured'],
    ['Report', scope === 'all' ? 'All Financial Reports' : TAB_TITLES[activeTab]],
    ['Period', `${dateBounds.start} to ${dateBounds.end} (Australia/Brisbane)`],
    ['Environment', environment.toUpperCase()],
    ['Currency', 'AUD'],
    ['Generated At', generatedAt],
    ['Generated By', `${generatedBy.displayName} (${generatedBy.email})`],
  ];

  const warning = getCompletenessMessage(metrics);
  if (warning) {
    lines.push(['Notice', warning]);
  }
  lines.push([]);

  for (const sec of sections) {
    if (sec === 'pnl') {
      lines.push(['=== PROFIT & LOSS AND GST SUMMARY (AUD) ===']);
      lines.push(['Line Item', 'Category', 'Amount (AUD)', 'Notes']);
      for (const row of buildPnlRows(snapshot)) {
        lines.push(row);
      }
      lines.push([]);
    }

    if (sec === 'channels') {
      lines.push(['=== SALES BY CHANNEL (AUD) ===']);
      lines.push(['Channel', 'Orders', 'Gross Sales (AUD)', 'Delivery Fees (AUD)', 'Commissions (AUD)']);
      if (metrics.byChannel.length === 0) {
        lines.push(['No channel sales recorded in this period', 0, 0, 0, 0]);
      } else {
        for (const r of metrics.byChannel) {
          lines.push([formatChannelName(r.channel), r.orders, r.gross, r.delivery, r.commissions]);
        }
      }
      lines.push([]);
      lines.push(['=== CONFIRMED PAYMENTS BY METHOD (AUD) ===']);
      lines.push(['Payment Method', 'Transactions', 'Total Collected (AUD)']);
      if (metrics.byPayment.length === 0) {
        lines.push(['No confirmed payments recorded in this period', 0, 0]);
      } else {
        for (const r of metrics.byPayment) {
          lines.push([formatPaymentName(r.method), r.count, r.amount]);
        }
      }
      lines.push([]);
    }

    if (sec === 'products') {
      lines.push(['=== SALES BY MENU PRODUCT (AUD) ===']);
      lines.push(['Product', 'Category', 'Quantity Sold', 'Revenue (AUD)', 'Est. Ingredient Cost (AUD)']);
      if (metrics.byProduct.length === 0) {
        lines.push(['No product sales recorded in this period', '', 0, 0, 0]);
      } else {
        for (const r of metrics.byProduct) {
          lines.push([r.name, r.category, r.qty, r.revenue, r.estCost > 0 ? r.estCost : 'Not Configured']);
        }
      }
      lines.push([]);
      lines.push(['=== SALES BY CATEGORY (AUD) ===']);
      lines.push(['Category', 'Items Sold', 'Revenue (AUD)']);
      if (metrics.byCategory.length === 0) {
        lines.push(['No category sales recorded in this period', 0, 0]);
      } else {
        for (const c of metrics.byCategory) {
          lines.push([c.category, c.qty, c.revenue]);
        }
      }
      lines.push([]);
    }

    if (sec === 'expenses') {
      lines.push(['=== OPERATING EXPENSES (AUD) ===']);
      lines.push(['Date', 'Category', 'Vendor', 'Description', 'Payment Method', 'GST Credit (AUD)', 'Amount (AUD)']);
      if (snapshot.filteredExpenses.length === 0) {
        lines.push(['No operating expenses recorded in this period', '', '', '', '', 0, 0]);
      } else {
        for (const exp of snapshot.filteredExpenses) {
          lines.push([
            exp.date,
            exp.category,
            exp.vendor || '',
            exp.description,
            exp.paymentMethod || '',
            roundMoney(exp.gstAmount || 0),
            roundMoney(exp.amount),
          ]);
        }
        lines.push([
          'TOTAL',
          '',
          '',
          `${snapshot.filteredExpenses.length} expense(s)`,
          '',
          metrics.expenseGstCredits,
          metrics.operatingExpenses,
        ]);
      }
      lines.push([]);
    }

    if (sec === 'settlements') {
      lines.push(['=== MARKETPLACE SETTLEMENTS (AUD) ===']);
      lines.push([
        'Provider',
        'Period Start',
        'Period End',
        'Orders',
        'Gross Sales (AUD)',
        'Commissions (AUD)',
        'Other Fees (AUD)',
        'Adjustments (AUD)',
        'Net Payout (AUD)',
        'Reference',
      ]);
      if (snapshot.filteredSettlements.length === 0) {
        lines.push(['No marketplace settlements recorded in this period', '', '', 0, 0, 0, 0, 0, 0, '']);
      } else {
        for (const st of snapshot.filteredSettlements) {
          lines.push([
            st.provider === 'ubereats' ? 'Uber Eats' : 'DoorDash',
            st.periodStart,
            st.periodEnd,
            st.orderCount ?? '',
            roundMoney(st.grossSales),
            roundMoney(st.commissions),
            roundMoney(st.fees || 0),
            roundMoney(st.adjustments || 0),
            roundMoney(st.netSettlement),
            st.reference || '',
          ]);
        }
      }
      lines.push([]);
    }
  }

  const escapeCell = (val: string | number | undefined) => {
    const str = String(val ?? '');
    if (/[",\n\r]/.test(str)) {
      return `"${str.replace(/"/g, '""')}"`;
    }
    return str;
  };

  const csvBody = '\uFEFF' + lines.map((row) => row.map(escapeCell).join(',')).join('\r\n');
  const blob = new Blob([csvBody], { type: 'text/csv;charset=utf-8;' });
  const filename = buildReportFilename({ scope, activeTab, preset, dateBounds, environment }, 'csv');
  triggerBlobDownload(blob, filename);
  return { filename };
}

// ============================================================================
// 2. REAL .XLSX EXCEL WORKBOOK EXPORT (SheetJS — Opens natively in Excel/Numbers)
// ============================================================================
function buildMetaSheetHeader(snapshot: FinancialExportSnapshot, sheetTitle: string): Array<Array<string | number>> {
  const { publicSettings, dateBounds, environment, generatedBy, metrics } = snapshot;
  const rows: Array<Array<string | number>> = [
    [publicSettings.restaurantName || 'The Egg Town Brisbane', '', '', sheetTitle],
    [publicSettings.address || '288 Musgrave Road, Coopers Plains, QLD 4108, Australia', '', '', `Phone: ${publicSettings.phone || '0478 635 605'}`],
    [
      `ABN: ${publicSettings.abn || 'Not Configured'}`,
      `Period: ${dateBounds.start} to ${dateBounds.end} (Brisbane)`,
      `Environment: ${environment.toUpperCase()}`,
      `Currency: AUD`,
    ],
    [
      `Generated: ${formatBrisbaneDateTime(new Date())}`,
      `Generated By: ${generatedBy.displayName} (${generatedBy.email})`,
      '',
      '',
    ],
  ];
  const warning = getCompletenessMessage(metrics);
  if (warning) {
    rows.push([warning]);
  }
  rows.push([]);
  return rows;
}

function autoFitSheet(sheet: XLSXType.WorkSheet, rows: Array<Array<string | number | null | undefined>>) {
  const colWidths: number[] = [];
  for (const row of rows) {
    row.forEach((cell, idx) => {
      const len = String(cell ?? '').length;
      colWidths[idx] = Math.min(54, Math.max(colWidths[idx] || 12, len + 3));
    });
  }
  sheet['!cols'] = colWidths.map((wch) => ({ wch }));
}

export async function exportFinancialReportExcel(
  snapshot: FinancialExportSnapshot
): Promise<{ filename: string }> {
  const XLSX = await import('xlsx');
  const wb = XLSX.utils.book_new();
  const { scope, activeTab, preset, dateBounds, environment, metrics } = snapshot;
  const sections: FinancialReportTab[] =
    scope === 'all' ? ['pnl', 'channels', 'products', 'expenses', 'settlements'] : [activeTab];

  for (const sec of sections) {
    if (sec === 'pnl') {
      const rows: Array<Array<string | number>> = [
        ...buildMetaSheetHeader(snapshot, 'Profit & Loss and GST Summary (AUD)'),
        ['Line Item', 'Category', 'Amount (AUD)', 'Notes'],
        ...buildPnlRows(snapshot),
      ];
      if (metrics.dailySeries.length > 0) {
        rows.push([]);
        rows.push(['Daily Gross Sales Trend (Australia/Brisbane)']);
        rows.push(['Date (MM-DD)', 'Orders', 'Gross Sales (AUD)']);
        for (const d of metrics.dailySeries) {
          rows.push([d.date, d.orders, d.sales]);
        }
      }
      const ws = XLSX.utils.aoa_to_sheet(rows);
      autoFitSheet(ws, rows);
      XLSX.utils.book_append_sheet(wb, ws, 'P&L & GST');
    }

    if (sec === 'channels') {
      const rows: Array<Array<string | number>> = [
        ...buildMetaSheetHeader(snapshot, 'Sales by Channel & Payment Method (AUD)'),
        ['SALES BY CHANNEL'],
        ['Channel', 'Orders', 'Gross Sales (AUD)', 'Delivery Fees (AUD)', 'Commissions (AUD)'],
        ...(metrics.byChannel.length > 0
          ? metrics.byChannel.map((r) => [formatChannelName(r.channel), r.orders, r.gross, r.delivery, r.commissions])
          : [['No channel sales recorded in this period', 0, 0, 0, 0]]),
        [],
        ['CONFIRMED PAYMENTS BY METHOD'],
        ['Payment Method', 'Transactions', 'Total Collected (AUD)'],
        ...(metrics.byPayment.length > 0
          ? metrics.byPayment.map((r) => [formatPaymentName(r.method), r.count, r.amount])
          : [['No confirmed payments recorded in this period', 0, 0]]),
      ];
      const ws = XLSX.utils.aoa_to_sheet(rows);
      autoFitSheet(ws, rows);
      XLSX.utils.book_append_sheet(wb, ws, 'Channels & Payments');
    }

    if (sec === 'products') {
      const rows: Array<Array<string | number>> = [
        ...buildMetaSheetHeader(snapshot, 'Sales by Product & Category (AUD)'),
        ['SALES BY MENU PRODUCT'],
        ['Product', 'Category', 'Qty Sold', 'Revenue (AUD)', 'Est. Ingredient Cost (AUD)'],
        ...(metrics.byProduct.length > 0
          ? metrics.byProduct.map((r) => [
              r.name,
              r.category,
              r.qty,
              r.revenue,
              r.estCost > 0 ? r.estCost : 'Not Configured',
            ])
          : [['No product sales recorded in this period', '', 0, 0, 0]]),
        [],
        ['SALES BY CATEGORY'],
        ['Category', 'Items Sold', 'Revenue (AUD)'],
        ...(metrics.byCategory.length > 0
          ? metrics.byCategory.map((c) => [c.category, c.qty, c.revenue])
          : [['No category sales recorded in this period', 0, 0]]),
      ];
      const ws = XLSX.utils.aoa_to_sheet(rows);
      autoFitSheet(ws, rows);
      XLSX.utils.book_append_sheet(wb, ws, 'Products & Categories');
    }

    if (sec === 'expenses') {
      const rows: Array<Array<string | number>> = [
        ...buildMetaSheetHeader(snapshot, 'Operating Expenses Ledger (AUD)'),
        ['Date', 'Category', 'Vendor', 'Description', 'Payment Method', 'GST Credit (AUD)', 'Amount (AUD)'],
        ...(snapshot.filteredExpenses.length > 0
          ? [
              ...snapshot.filteredExpenses.map((e) => [
                e.date,
                e.category,
                e.vendor || '',
                e.description,
                e.paymentMethod || '',
                roundMoney(e.gstAmount || 0),
                roundMoney(e.amount),
              ]),
              [
                'TOTAL',
                '',
                '',
                `${snapshot.filteredExpenses.length} expense(s)`,
                '',
                metrics.expenseGstCredits,
                metrics.operatingExpenses,
              ],
            ]
          : [['No operating expenses recorded in this period', '', '', '', '', 0, 0]]),
      ];
      const ws = XLSX.utils.aoa_to_sheet(rows);
      autoFitSheet(ws, rows);
      XLSX.utils.book_append_sheet(wb, ws, 'Operating Expenses');
    }

    if (sec === 'settlements') {
      const rows: Array<Array<string | number>> = [
        ...buildMetaSheetHeader(snapshot, 'Marketplace Settlements Reconciliation (AUD)'),
        [
          'Provider',
          'Period Start',
          'Period End',
          'Orders',
          'Gross Sales (AUD)',
          'Commissions (AUD)',
          'Other Fees (AUD)',
          'Adjustments (AUD)',
          'Net Payout (AUD)',
          'Reference',
        ],
        ...(snapshot.filteredSettlements.length > 0
          ? snapshot.filteredSettlements.map((st) => [
              st.provider === 'ubereats' ? 'Uber Eats' : 'DoorDash',
              st.periodStart,
              st.periodEnd,
              st.orderCount ?? '',
              roundMoney(st.grossSales),
              roundMoney(st.commissions),
              roundMoney(st.fees || 0),
              roundMoney(st.adjustments || 0),
              roundMoney(st.netSettlement),
              st.reference || '',
            ])
          : [['No marketplace settlements recorded in this period', '', '', 0, 0, 0, 0, 0, 0, '']]),
      ];
      const ws = XLSX.utils.aoa_to_sheet(rows);
      autoFitSheet(ws, rows);
      XLSX.utils.book_append_sheet(wb, ws, 'Marketplace Settlements');
    }
  }

  wb.Props = {
    Title: `${snapshot.publicSettings.restaurantName} Financial Report`,
    Subject: `${dateBounds.start} to ${dateBounds.end} (${environment})`,
    Author: snapshot.generatedBy.displayName,
    CreatedDate: new Date(),
  };

  const xlsxArray = XLSX.write(wb, { bookType: 'xlsx', type: 'array' });
  const blob = new Blob([xlsxArray], {
    type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  });
  const filename = buildReportFilename({ scope, activeTab, preset, dateBounds, environment }, 'xlsx');
  triggerBlobDownload(blob, filename);
  return { filename };
}

// ============================================================================
// 3. EXECUTIVE A4 PDF REPORT GENERATOR (jsPDF + jspdf-autotable)
// ============================================================================
const BRAND_NAVY: [number, number, number] = [13, 23, 41]; // #0D1729
const BRAND_YELLOW: [number, number, number] = [255, 193, 7]; // #FFC107
const BRAND_SAFFRON: [number, number, number] = [245, 158, 11]; // #F59E0B
const BRAND_CREAM: [number, number, number] = [255, 248, 237]; // #FFF8ED
const BRAND_RED: [number, number, number] = [185, 28, 28]; // #B91C1C
const BRAND_EMERALD: [number, number, number] = [4, 120, 87]; // #047857
const SLATE_TEXT: [number, number, number] = [51, 65, 85];
const SLATE_MUTED: [number, number, number] = [100, 116, 139];
const BORDER_LIGHT: [number, number, number] = [226, 232, 240];

async function loadLogoPngDataUrl(src: string): Promise<{ dataUrl: string; aspect: number } | null> {
  if (typeof window === 'undefined' || typeof document === 'undefined') return null;
  try {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    await new Promise<void>((resolve, reject) => {
      img.onload = () => resolve();
      img.onerror = () => reject(new Error('Logo failed to load'));
      img.src = src;
    });
    const w = img.naturalWidth || 200;
    const h = img.naturalHeight || 200;
    const canvas = document.createElement('canvas');
    canvas.width = w;
    canvas.height = h;
    const ctx = canvas.getContext('2d');
    if (!ctx) return null;
    ctx.drawImage(img, 0, 0, w, h);
    return { dataUrl: canvas.toDataURL('image/png'), aspect: w / h };
  } catch {
    return null;
  }
}

function getLastTableY(doc: JsPDFType, fallback: number): number {
  const withTable = doc as JsPDFType & { lastAutoTable?: { finalY?: number } };
  return withTable.lastAutoTable?.finalY ?? fallback;
}

function drawSectionHeading(doc: JsPDFType, y: number, title: string, subtitle?: string): number {
  let nextY = y;
  if (nextY > 258) {
    doc.addPage();
    nextY = 22;
  }
  doc.setFillColor(...BRAND_YELLOW);
  doc.rect(14, nextY, 3, 6.5, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11.5);
  doc.setTextColor(...BRAND_NAVY);
  doc.text(title, 19.5, nextY + 4.8);
  if (subtitle) {
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(8);
    doc.setTextColor(...SLATE_MUTED);
    doc.text(subtitle, 196, nextY + 4.5, { align: 'right' });
  }
  return nextY + 9.5;
}

function drawVerticalBarChart(
  doc: JsPDFType,
  startY: number,
  title: string,
  items: Array<{ label: string; value: number }>
): number {
  if (items.length === 0) return startY;
  let y = startY;
  const chartHeight = 46;
  if (y + chartHeight + 16 > 276) {
    doc.addPage();
    y = 22;
  }

  // Container box
  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(...BORDER_LIGHT);
  doc.roundedRect(14, y, 182, chartHeight + 12, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(...BRAND_NAVY);
  doc.text(title, 18, y + 6);

  const visible = items.slice(-14);
  const maxVal = Math.max(1, ...visible.map((i) => i.value));
  const plotX = 32;
  const plotY = y + 11;
  const plotW = 158;
  const plotH = chartHeight - 10;

  // Gridlines & Y labels
  doc.setDrawColor(235, 240, 246);
  doc.setLineWidth(0.2);
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(7);
  doc.setTextColor(...SLATE_MUTED);
  for (let step = 0; step <= 3; step++) {
    const gy = plotY + plotH - (plotH * step) / 3;
    doc.line(plotX, gy, plotX + plotW, gy);
    const val = (maxVal * step) / 3;
    doc.text(`$${Math.round(val)}`, plotX - 2, gy + 1.5, { align: 'right' });
  }

  // Bars
  const slotW = plotW / visible.length;
  const barW = Math.min(12, Math.max(3.5, slotW * 0.62));
  visible.forEach((pt, idx) => {
    const h = Math.max(1.2, (pt.value / maxVal) * plotH);
    const bx = plotX + idx * slotW + (slotW - barW) / 2;
    const by = plotY + plotH - h;
    doc.setFillColor(...BRAND_YELLOW);
    doc.roundedRect(bx, by, barW, h, 0.8, 0.8, 'F');
    doc.setFillColor(...BRAND_NAVY);
    doc.setFontSize(6.5);
    doc.setTextColor(...SLATE_TEXT);
    doc.text(pt.label.slice(0, 6), bx + barW / 2, plotY + plotH + 4.5, { align: 'center' });
  });

  return y + chartHeight + 16;
}

function drawHorizontalBarChart(
  doc: JsPDFType,
  startY: number,
  title: string,
  items: Array<{ label: string; value: number; rightText: string }>
): number {
  if (items.length === 0) return startY;
  const visible = items.slice(0, 6);
  const rowH = 7.5;
  const boxH = 12 + visible.length * rowH + 3;
  let y = startY;
  if (y + boxH > 276) {
    doc.addPage();
    y = 22;
  }

  doc.setFillColor(255, 255, 255);
  doc.setDrawColor(...BORDER_LIGHT);
  doc.roundedRect(14, y, 182, boxH, 2, 2, 'FD');

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(9);
  doc.setTextColor(...BRAND_NAVY);
  doc.text(title, 18, y + 6.5);

  const maxVal = Math.max(1, ...visible.map((i) => i.value));
  const labelW = 48;
  const barStartX = 18 + labelW;
  const maxBarW = 92;

  visible.forEach((item, idx) => {
    const ry = y + 12 + idx * rowH;
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.5);
    doc.setTextColor(...SLATE_TEXT);
    doc.text(item.label.slice(0, 26), 18, ry + 3.5);

    // Track
    doc.setFillColor(241, 245, 249);
    doc.roundedRect(barStartX, ry + 0.5, maxBarW, 4, 1, 1, 'F');

    // Fill
    const bw = Math.max(2, (item.value / maxVal) * maxBarW);
    doc.setFillColor(...(idx === 0 ? BRAND_NAVY : BRAND_SAFFRON));
    doc.roundedRect(barStartX, ry + 0.5, bw, 4, 1, 1, 'F');

    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...BRAND_NAVY);
    doc.text(item.rightText, 192, ry + 3.5, { align: 'right' });
  });

  return y + boxH + 5;
}

export async function exportFinancialReportPDF(
  snapshot: FinancialExportSnapshot
): Promise<{ filename: string; pageCount: number }> {
  const {
    publicSettings,
    environment,
    preset,
    dateBounds,
    activeTab,
    scope,
    generatedBy,
    metrics,
    filteredExpenses,
    filteredSettlements,
  } = snapshot;

  const [{ jsPDF }, { default: autoTable }] = await Promise.all([
    import('jspdf'),
    import('jspdf-autotable'),
  ]);

  const doc = new jsPDF({
    orientation: 'portrait',
    unit: 'mm',
    format: 'a4',
    compress: true,
  });

  const generatedAt = formatBrisbaneDateTime(new Date());
  const reportTitle =
    scope === 'all' ? 'Complete Financial & Profit Analysis Report' : TAB_TITLES[activeTab];
  const periodLabel = formatPeriodLabel(preset, dateBounds);
  const logo = await loadLogoPngDataUrl(EGG_TOWN_LOGO);

  // ---- Page 1 Executive Branded Header ----
  doc.setFillColor(...BRAND_NAVY);
  doc.rect(0, 0, 210, 40, 'F');
  doc.setFillColor(...BRAND_YELLOW);
  doc.rect(0, 40, 210, 2, 'F');

  let textStartX = 14;
  if (logo) {
    const logoH = 22;
    const logoW = Math.min(28, logoH * logo.aspect);
    doc.addImage(logo.dataUrl, 'PNG', 14, 8.5, logoW, logoH);
    textStartX = 14 + logoW + 4.5;
  }

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(15);
  doc.setTextColor(255, 255, 255);
  doc.text(publicSettings.restaurantName || 'The Egg Town Brisbane', textStartX, 15);

  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8.2);
  doc.setTextColor(226, 232, 240);
  doc.text(
    publicSettings.address || '288 Musgrave Road, Coopers Plains, QLD 4108, Australia',
    textStartX,
    20.5
  );
  doc.text(
    `Phone: ${publicSettings.phone || '0478 635 605'}  |  ABN: ${publicSettings.abn || 'Not Configured'}  |  Currency: AUD`,
    textStartX,
    25.5
  );

  // Environment pill on top-right
  const isTestEnv = environment === 'test';
  doc.setFillColor(...(isTestEnv ? BRAND_SAFFRON : BRAND_EMERALD));
  doc.roundedRect(160, 8, 36, 6.2, 1.5, 1.5, 'F');
  doc.setFont('helvetica', 'bold');
  doc.setFontSize(7.2);
  const pillTextRgb: [number, number, number] = isTestEnv ? BRAND_NAVY : [255, 255, 255];
  doc.setTextColor(...pillTextRgb);
  doc.text(isTestEnv ? 'TEST ENVIRONMENT' : 'PRODUCTION', 178, 12.2, { align: 'center' });

  doc.setFont('helvetica', 'bold');
  doc.setFontSize(11);
  doc.setTextColor(...BRAND_YELLOW);
  doc.text(reportTitle, 196, 22, { align: 'right' });
  doc.setFont('helvetica', 'normal');
  doc.setFontSize(8);
  doc.setTextColor(226, 232, 240);
  doc.text(`Period: ${periodLabel}`, 196, 27.5, { align: 'right' });

  // Sub-meta bar directly inside header bottom
  doc.setFontSize(7.5);
  doc.setTextColor(190, 204, 220);
  doc.text(
    `Generated: ${generatedAt} (Australia/Brisbane)   |   Generated By: ${generatedBy.displayName} (${generatedBy.email})`,
    14,
    35.5
  );

  let cursorY = 47;

  // ---- Incomplete Cost Disclosure Banner (if applicable) ----
  const warningText = getCompletenessMessage(metrics);
  if (warningText) {
    const wrapped = doc.splitTextToSize(warningText, 174);
    const boxH = 6 + wrapped.length * 3.8;
    doc.setFillColor(254, 243, 199);
    doc.setDrawColor(217, 119, 6);
    doc.setLineWidth(0.35);
    doc.roundedRect(14, cursorY, 182, boxH, 2, 2, 'FD');
    doc.setFont('helvetica', 'bold');
    doc.setFontSize(7.8);
    doc.setTextColor(146, 64, 14);
    doc.text(wrapped, 18, cursorY + 4.8);
    cursorY += boxH + 4.5;
  }

  // ---- Top KPI Summary Strip ----
  const kpis = [
    {
      label: 'GROSS SALES',
      value: formatAUD(metrics.grossSales),
      sub: `${metrics.orderCount} orders · ${metrics.cancelledCount} cancelled`,
    },
    {
      label: 'NET REVENUE',
      value: formatAUD(metrics.netRevenue),
      sub: `GST: ${formatAUD(metrics.gstCollected)}`,
    },
    {
      label: 'GROSS PROFIT',
      value: formatAUD(metrics.grossProfit),
      sub: `COGS ${formatAUD(metrics.estimatedIngredientCost)} · Waste ${formatAUD(metrics.wastageCost)}`,
    },
    {
      label: 'NET OPERATING PROFIT',
      value: formatAUD(metrics.netOperatingProfit),
      sub:
        metrics.profitMarginPct !== null
          ? `Margin: ${metrics.profitMarginPct.toFixed(1)}%${metrics.profitCalculationIncomplete ? ' *' : ''}`
          : 'Margin: N/A',
    },
  ];
  const cardW = 43.25;
  kpis.forEach((k, idx) => {
    const cx = 14 + idx * (cardW + 3);
    doc.setFillColor(...BRAND_CREAM);
    doc.setDrawColor(...BORDER_LIGHT);
    doc.setLineWidth(0.25);
    doc.roundedRect(cx, cursorY, cardW, 20, 2, 2, 'FD');

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(6.5);
    doc.setTextColor(...SLATE_MUTED);
    doc.text(k.label, cx + 3, cursorY + 5);

    doc.setFont('helvetica', 'bold');
    doc.setFontSize(11);
    doc.setTextColor(
      ...(idx === 3 && metrics.netOperatingProfit < 0 ? BRAND_RED : BRAND_NAVY)
    );
    doc.text(k.value, cx + 3, cursorY + 12.2);

    doc.setFont('helvetica', 'normal');
    doc.setFontSize(6.4);
    doc.setTextColor(...SLATE_TEXT);
    doc.text(k.sub.slice(0, 32), cx + 3, cursorY + 17.2);
  });
  cursorY += 25;

  const sections: FinancialReportTab[] =
    scope === 'all' ? ['pnl', 'channels', 'products', 'expenses', 'settlements'] : [activeTab];

  const baseTableStyles = {
    font: 'helvetica',
    fontSize: 8.2,
    cellPadding: { top: 2.3, right: 3, bottom: 2.3, left: 3 },
    textColor: SLATE_TEXT,
    lineColor: BORDER_LIGHT,
    lineWidth: 0.15,
  };

  const baseHeadStyles = {
    fillColor: BRAND_NAVY,
    textColor: [255, 255, 255] as [number, number, number],
    fontStyle: 'bold' as const,
    fontSize: 8,
  };

  for (const sec of sections) {
    // 1. P&L & GST
    if (sec === 'pnl') {
      cursorY = drawSectionHeading(
        doc,
        cursorY,
        'Profit & Loss Statement & Australian GST Summary',
        publicSettings.gstRegistered ? 'GST Registered (1/11 Inclusive)' : 'GST Not Registered'
      );

      const pnlData = buildPnlRows(snapshot).map(([item, cat, val, note]) => [
        item,
        cat,
        typeof val === 'number' ? formatAUD(val) : val,
        note,
      ]);

      autoTable(doc, {
        startY: cursorY,
        margin: { left: 14, right: 14, top: 20, bottom: 18 },
        showHead: 'everyPage',
        head: [['Line Item', 'Category', 'Amount (AUD)', 'Notes']],
        body: pnlData,
        styles: baseTableStyles,
        headStyles: baseHeadStyles,
        alternateRowStyles: { fillColor: [252, 250, 245] },
        columnStyles: {
          0: { cellWidth: 62 },
          1: { cellWidth: 24 },
          2: { cellWidth: 32, halign: 'right', fontStyle: 'bold' },
          3: { cellWidth: 64 },
        },
        didParseCell(hookData) {
          if (hookData.section === 'body') {
            const rawRow = hookData.row.raw;
            const label = Array.isArray(rawRow) ? String(rawRow[0] ?? '') : '';
            if (label === 'Net Operating Profit') {
              hookData.cell.styles.fillColor = BRAND_NAVY;
              hookData.cell.styles.textColor =
                hookData.column.index === 2 ? BRAND_YELLOW : [255, 255, 255];
              hookData.cell.styles.fontStyle = 'bold';
            } else if (
              label === 'Net Revenue' ||
              label === 'Gross Profit' ||
              label === 'Estimated Net GST Position (BAS)'
            ) {
              hookData.cell.styles.fillColor = BRAND_CREAM;
              hookData.cell.styles.textColor = BRAND_NAVY;
              hookData.cell.styles.fontStyle = 'bold';
            }
          }
        },
      });
      cursorY = getLastTableY(doc, cursorY + 40) + 6;

      if (metrics.dailySeries.length > 0) {
        cursorY = drawVerticalBarChart(
          doc,
          cursorY,
          'Daily Gross Sales Trend (AUD)',
          metrics.dailySeries.map((d) => ({ label: d.date, value: d.sales }))
        );
      }
    }

    // 2. Channels & Payments
    if (sec === 'channels') {
      cursorY = drawSectionHeading(
        doc,
        cursorY,
        'Sales by Channel & Payment Method',
        `${metrics.orderCount} valid orders`
      );

      if (metrics.byChannel.length > 0) {
        cursorY = drawHorizontalBarChart(
          doc,
          cursorY,
          'Gross Sales Distribution by Channel',
          metrics.byChannel.map((c) => ({
            label: formatChannelName(c.channel),
            value: c.gross,
            rightText: `${formatAUD(c.gross)} (${c.orders})`,
          }))
        );
      }

      autoTable(doc, {
        startY: cursorY,
        margin: { left: 14, right: 14, top: 20, bottom: 18 },
        showHead: 'everyPage',
        head: [['Channel', 'Orders', 'Gross Sales', 'Delivery Fees', 'Commissions']],
        body:
          metrics.byChannel.length > 0
            ? metrics.byChannel.map((r) => [
                formatChannelName(r.channel),
                String(r.orders),
                formatAUD(r.gross),
                formatAUD(r.delivery),
                formatAUD(r.commissions),
              ])
            : [['No channel sales recorded in this period', '0', '$0.00', '$0.00', '$0.00']],
        styles: baseTableStyles,
        headStyles: baseHeadStyles,
        alternateRowStyles: { fillColor: [252, 250, 245] },
        columnStyles: {
          1: { halign: 'right' },
          2: { halign: 'right', fontStyle: 'bold' },
          3: { halign: 'right' },
          4: { halign: 'right', textColor: BRAND_RED },
        },
      });
      cursorY = getLastTableY(doc, cursorY + 30) + 6;

      autoTable(doc, {
        startY: cursorY,
        margin: { left: 14, right: 14, top: 20, bottom: 18 },
        showHead: 'everyPage',
        head: [['Confirmed Payment Method', 'Transactions', 'Total Collected (AUD)']],
        body:
          metrics.byPayment.length > 0
            ? metrics.byPayment.map((r) => [
                formatPaymentName(r.method),
                String(r.count),
                formatAUD(r.amount),
              ])
            : [['No confirmed payments recorded in this period', '0', '$0.00']],
        styles: baseTableStyles,
        headStyles: baseHeadStyles,
        alternateRowStyles: { fillColor: [252, 250, 245] },
        columnStyles: {
          1: { halign: 'right' },
          2: { halign: 'right', fontStyle: 'bold' },
        },
      });
      cursorY = getLastTableY(doc, cursorY + 30) + 8;
    }

    // 3. Products & Categories
    if (sec === 'products') {
      cursorY = drawSectionHeading(
        doc,
        cursorY,
        'Sales by Product & Category',
        `${metrics.totalItemsSold} total items sold`
      );

      if (metrics.byCategory.length > 0) {
        cursorY = drawHorizontalBarChart(
          doc,
          cursorY,
          'Revenue by Menu Category',
          metrics.byCategory.map((c) => ({
            label: c.category,
            value: c.revenue,
            rightText: `${formatAUD(c.revenue)} (${c.qty} qty)`,
          }))
        );
      }

      autoTable(doc, {
        startY: cursorY,
        margin: { left: 14, right: 14, top: 20, bottom: 18 },
        showHead: 'everyPage',
        head: [['Category', 'Items Sold', 'Revenue (AUD)']],
        body:
          metrics.byCategory.length > 0
            ? metrics.byCategory.map((c) => [c.category, String(c.qty), formatAUD(c.revenue)])
            : [['No category sales recorded in this period', '0', '$0.00']],
        styles: baseTableStyles,
        headStyles: baseHeadStyles,
        alternateRowStyles: { fillColor: [252, 250, 245] },
        columnStyles: {
          1: { halign: 'right' },
          2: { halign: 'right', fontStyle: 'bold' },
        },
      });
      cursorY = getLastTableY(doc, cursorY + 30) + 6;

      autoTable(doc, {
        startY: cursorY,
        margin: { left: 14, right: 14, top: 20, bottom: 18 },
        showHead: 'everyPage',
        head: [['Menu Product', 'Category', 'Qty', 'Revenue (AUD)', 'Est. Cost (AUD)']],
        body:
          metrics.byProduct.length > 0
            ? metrics.byProduct.map((p) => [
                p.name,
                p.category,
                String(p.qty),
                formatAUD(p.revenue),
                p.estCost > 0 ? formatAUD(p.estCost) : 'Not Set',
              ])
            : [['No product sales recorded in this period', '-', '0', '$0.00', '-']],
        styles: baseTableStyles,
        headStyles: baseHeadStyles,
        alternateRowStyles: { fillColor: [252, 250, 245] },
        columnStyles: {
          2: { halign: 'right' },
          3: { halign: 'right', fontStyle: 'bold' },
          4: { halign: 'right' },
        },
      });
      cursorY = getLastTableY(doc, cursorY + 30) + 8;
    }

    // 4. Operating Expenses
    if (sec === 'expenses') {
      cursorY = drawSectionHeading(
        doc,
        cursorY,
        'Operating Expenses Ledger',
        `${filteredExpenses.length} expense(s) · Total ${formatAUD(metrics.operatingExpenses)}`
      );

      autoTable(doc, {
        startY: cursorY,
        margin: { left: 14, right: 14, top: 20, bottom: 18 },
        showHead: 'everyPage',
        head: [['Date', 'Category', 'Description / Vendor', 'Method', 'GST Credit', 'Amount (AUD)']],
        body:
          filteredExpenses.length > 0
            ? [
                ...filteredExpenses.map((e) => [
                  e.date,
                  e.category.toUpperCase(),
                  e.vendor ? `${e.description} (${e.vendor})` : e.description,
                  (e.paymentMethod || '-').replace(/_/g, ' '),
                  formatAUD(e.gstAmount || 0),
                  formatAUD(e.amount),
                ]),
                [
                  'TOTAL',
                  '',
                  `${filteredExpenses.length} operating expense(s)`,
                  '',
                  formatAUD(metrics.expenseGstCredits),
                  formatAUD(metrics.operatingExpenses),
                ],
              ]
            : [['-', '-', 'No operating expenses recorded in this period (incomplete cost data)', '-', '$0.00', '$0.00']],
        styles: baseTableStyles,
        headStyles: baseHeadStyles,
        alternateRowStyles: { fillColor: [252, 250, 245] },
        columnStyles: {
          0: { cellWidth: 22 },
          1: { cellWidth: 24 },
          4: { halign: 'right', cellWidth: 24 },
          5: { halign: 'right', fontStyle: 'bold', cellWidth: 28 },
        },
        didParseCell(hookData) {
          const rawRow = hookData.row.raw;
          if (hookData.section === 'body' && Array.isArray(rawRow) && String(rawRow[0] ?? '') === 'TOTAL') {
            hookData.cell.styles.fillColor = BRAND_CREAM;
            hookData.cell.styles.textColor = BRAND_NAVY;
            hookData.cell.styles.fontStyle = 'bold';
          }
        },
      });
      cursorY = getLastTableY(doc, cursorY + 30) + 8;
    }

    // 5. Marketplace Settlements
    if (sec === 'settlements') {
      cursorY = drawSectionHeading(
        doc,
        cursorY,
        'Marketplace Settlements Reconciliation',
        `${filteredSettlements.length} statement(s)`
      );

      autoTable(doc, {
        startY: cursorY,
        margin: { left: 14, right: 14, top: 20, bottom: 18 },
        showHead: 'everyPage',
        head: [['Provider', 'Period', 'Orders', 'Gross Sales', 'Commissions & Fees', 'Adj.', 'Net Payout']],
        body:
          filteredSettlements.length > 0
            ? filteredSettlements.map((st) => [
                st.provider === 'ubereats' ? 'Uber Eats' : 'DoorDash',
                `${st.periodStart} to ${st.periodEnd}`,
                st.orderCount != null ? String(st.orderCount) : '-',
                formatAUD(st.grossSales),
                formatAUD((st.commissions || 0) + (st.fees || 0)),
                formatAUD(st.adjustments || 0),
                formatAUD(st.netSettlement),
              ])
            : [['-', 'No marketplace settlements recorded in this period', '-', '$0.00', '$0.00', '$0.00', '$0.00']],
        styles: baseTableStyles,
        headStyles: baseHeadStyles,
        alternateRowStyles: { fillColor: [252, 250, 245] },
        columnStyles: {
          2: { halign: 'right' },
          3: { halign: 'right' },
          4: { halign: 'right', textColor: BRAND_RED },
          5: { halign: 'right' },
          6: { halign: 'right', fontStyle: 'bold', textColor: BRAND_EMERALD },
        },
      });
      cursorY = getLastTableY(doc, cursorY + 30) + 8;
    }
  }

  // ---- Add Running Page Header (Page 2+) & Page Numbers Footer (All Pages) ----
  const pageCount = doc.getNumberOfPages();
  for (let i = 1; i <= pageCount; i++) {
    doc.setPage(i);
    if (i > 1) {
      doc.setFillColor(...BRAND_NAVY);
      doc.rect(0, 0, 210, 12, 'F');
      doc.setFillColor(...BRAND_YELLOW);
      doc.rect(0, 12, 210, 1, 'F');
      doc.setFont('helvetica', 'bold');
      doc.setFontSize(8.5);
      doc.setTextColor(255, 255, 255);
      doc.text(`${publicSettings.restaurantName || 'The Egg Town Brisbane'} — ${reportTitle}`, 14, 7.8);
      doc.setFont('helvetica', 'normal');
      doc.setFontSize(7.5);
      doc.setTextColor(...BRAND_YELLOW);
      doc.text(`${dateBounds.start} to ${dateBounds.end} · ${environment.toUpperCase()}`, 196, 7.8, {
        align: 'right',
      });
    }

    // Footer line + Page X of Y
    doc.setDrawColor(...BORDER_LIGHT);
    doc.setLineWidth(0.25);
    doc.line(14, 285, 196, 285);
    doc.setFont('helvetica', 'normal');
    doc.setFontSize(7.2);
    doc.setTextColor(...SLATE_MUTED);
    doc.text(
      `${publicSettings.restaurantName || 'The Egg Town Brisbane'} · Currency: AUD · ${environment.toUpperCase()} · Generated ${generatedAt}`,
      14,
      290
    );
    doc.setFont('helvetica', 'bold');
    doc.setTextColor(...BRAND_NAVY);
    doc.text(`Page ${i} of ${pageCount}`, 196, 290, { align: 'right' });
  }

  const filename = buildReportFilename({ scope, activeTab, preset, dateBounds, environment }, 'pdf');
  const pdfBlob = doc.output('blob');
  triggerBlobDownload(pdfBlob, filename);
  return { filename, pageCount };
}
