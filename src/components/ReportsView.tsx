import React, { useEffect, useMemo, useState } from 'react';
import { deleteDoc, doc, serverTimestamp, setDoc } from 'firebase/firestore';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import {
  AlertTriangle,
  Download,
  FileDown,
  FileSpreadsheet,
  Loader2,
  Lock,
  Plus,
  Printer,
  ReceiptText,
  Scale,
  Trash2,
  TrendingUp,
  Wallet,
  X,
} from 'lucide-react';
import { useApp } from '../contexts/AppContext';
import {
  formatAUD,
  formatBrisbaneDateKey,
  generateId,
  roundMoney,
} from '../lib/calculations';
import {
  ExportScope,
  FinancialExportSnapshot,
  FinancialMetrics,
  FinancialReportPreset,
  FinancialReportTab,
  exportFinancialReportCSV,
  exportFinancialReportExcel,
  exportFinancialReportPDF,
} from '../lib/financialExports';
import { db } from '../lib/firebase';
import { cleanPayload, logAudit } from '../lib/firestoreOps';
import { Expense, MarketplaceSettlement } from '../types';
import { FinancialPrintReport } from './FinancialPrintReport';

type ReportPreset = FinancialReportPreset;
type ReportTab = FinancialReportTab;
type ExportingType = 'csv' | 'excel' | 'pdf' | 'print' | null;
type PrintOrientation = 'portrait' | 'landscape';

const EXPENSE_CATEGORIES: Array<{ id: Expense['category']; label: string }> = [
  { id: 'ingredients', label: 'Ingredients & Produce' },
  { id: 'wages', label: 'Staff Wages & Super' },
  { id: 'rent', label: 'Rent & Lease' },
  { id: 'electricity', label: 'Electricity & Gas' },
  { id: 'packaging', label: 'Packaging & Supplies' },
  { id: 'advertising', label: 'Advertising & Marketing' },
  { id: 'delivery', label: 'Delivery & Fuel' },
  { id: 'other', label: 'Other Operating Expense' },
];

export function ReportsView() {
  const {
    orders,
    payments,
    refunds,
    expenses,
    settlements,
    recipes,
    ingredients,
    inventoryTransactions,
    publicSettings,
    environment,
    userAccount,
    isManagerOrOwner,
    isOwner,
    addToast,
  } = useApp();

  const todayKey = formatBrisbaneDateKey(new Date());
  const [preset, setPreset] = useState<ReportPreset>('month');
  const [customStart, setCustomStart] = useState(todayKey);
  const [customEnd, setCustomEnd] = useState(todayKey);
  const [activeTab, setActiveTab] = useState<ReportTab>('pnl');
  const [exportScope, setExportScope] = useState<ExportScope>('current');
  const [printOrientation, setPrintOrientation] = useState<PrintOrientation>('portrait');
  const [exportingType, setExportingType] = useState<ExportingType>(null);
  const [printBlockedNotice, setPrintBlockedNotice] = useState<string | null>(null);

  const hasFinancialAccess = Boolean(
    userAccount && ['owner', 'manager', 'accounts'].includes(userAccount.role)
  );

  useEffect(() => {
    return () => {
      document.body.classList.remove('printing-financial-report');
      const styleEl = document.getElementById('eggtown-print-orientation');
      if (styleEl) styleEl.remove();
    };
  }, []);

  // Expense form state
  const [expCategory, setExpCategory] = useState<Expense['category']>('ingredients');
  const [expDescription, setExpDescription] = useState('');
  const [expVendor, setExpVendor] = useState('');
  const [expAmount, setExpAmount] = useState('');
  const [expDate, setExpDate] = useState(todayKey);
  const [expGstIncluded, setExpGstIncluded] = useState(true);
  const [expMethod, setExpMethod] = useState('bank_transfer');
  const [expFromRegister, setExpFromRegister] = useState(false);
  const [savingExpense, setSavingExpense] = useState(false);

  // Marketplace settlement form state
  const [setProvider, setSetProvider] = useState<'ubereats' | 'doordash'>('ubereats');
  const [setStart, setSetStart] = useState(todayKey);
  const [setEnd, setSetEnd] = useState(todayKey);
  const [setGross, setSetGross] = useState('');
  const [setComm, setSetComm] = useState('');
  const [setFees, setSetFees] = useState('0');
  const [setAdj, setSetAdj] = useState('0');
  const [setOrderCount, setSetOrderCount] = useState('');
  const [setRef, setSetRef] = useState('');
  const [savingSettlement, setSavingSettlement] = useState(false);

  const dateBounds = useMemo(() => {
    const now = new Date();
    const todayStr = formatBrisbaneDateKey(now);
    const [y, m, d] = todayStr.split('-').map(Number);
    const base = new Date(Date.UTC(y, m - 1, d));

    if (preset === 'today') {
      return { start: todayStr, end: todayStr };
    }
    if (preset === 'week') {
      const start = new Date(base);
      start.setUTCDate(start.getUTCDate() - 6);
      return { start: start.toISOString().slice(0, 10), end: todayStr };
    }
    if (preset === 'month') {
      return { start: `${todayStr.slice(0, 7)}-01`, end: todayStr };
    }
    if (preset === 'year') {
      return { start: `${y}-01-01`, end: todayStr };
    }
    return { start: customStart || todayStr, end: customEnd || todayStr };
  }, [preset, customStart, customEnd]);

  const inRangeKey = (key: string) => key >= dateBounds.start && key <= dateBounds.end;

  const filteredOrders = useMemo(
    () =>
      orders.filter((o) => {
        if (o.environment !== environment || o.held) return false;
        const key = formatBrisbaneDateKey(o.createdAt);
        return inRangeKey(key);
      }),
    [orders, environment, dateBounds]
  );

  const validOrders = useMemo(
    () => filteredOrders.filter((o) => !['cancelled', 'rejected'].includes(o.status)),
    [filteredOrders]
  );

  const filteredPayments = useMemo(
    () =>
      payments.filter(
        (p) =>
          p.environment === environment &&
          p.status === 'confirmed' &&
          inRangeKey(formatBrisbaneDateKey(p.createdAt))
      ),
    [payments, environment, dateBounds]
  );

  const filteredRefunds = useMemo(
    () =>
      refunds.filter(
        (r) => r.environment === environment && inRangeKey(formatBrisbaneDateKey(r.createdAt))
      ),
    [refunds, environment, dateBounds]
  );

  const filteredExpenses = useMemo(
    () =>
      expenses
        .filter(
          (e) =>
            e.environment === environment &&
            inRangeKey(e.date || formatBrisbaneDateKey(e.createdAt))
        )
        .sort((a, b) => (b.date || '').localeCompare(a.date || '')),
    [expenses, environment, dateBounds]
  );

  const filteredSettlements = useMemo(
    () =>
      settlements
        .filter(
          (s) =>
            s.environment === environment &&
            s.periodEnd >= dateBounds.start &&
            s.periodStart <= dateBounds.end
        )
        .sort((a, b) => b.periodEnd.localeCompare(a.periodEnd)),
    [settlements, environment, dateBounds]
  );

  const filteredWastage = useMemo(
    () =>
      inventoryTransactions.filter(
        (tx) =>
          tx.environment === environment &&
          ['wastage', 'damaged', 'expired'].includes(tx.type) &&
          inRangeKey(formatBrisbaneDateKey(tx.createdAt))
      ),
    [inventoryTransactions, environment, dateBounds]
  );

  // Recipe unit cost lookup (only admin-entered recipes/costs — zero invented costs)
  const productCostMap = useMemo(() => {
    const map = new Map<string, number>();
    for (const r of recipes) {
      if (r.ingredients.length > 0) {
        const bomCost = r.ingredients.reduce((sum, line) => {
          const ing = ingredients.find((i) => i.id === line.ingredientId);
          return sum + line.quantity * (ing?.unitCost ?? 0);
        }, 0);
        map.set(r.productId, roundMoney(bomCost));
      } else if (typeof r.manualUnitCost === 'number' && r.manualUnitCost > 0) {
        map.set(r.productId, r.manualUnitCost);
      }
    }
    return map;
  }, [recipes, ingredients]);

  const metrics = useMemo<FinancialMetrics>(() => {
    const grossSales = roundMoney(validOrders.reduce((s, o) => s + (o.total || 0), 0));
    const subtotalFood = roundMoney(validOrders.reduce((s, o) => s + (o.subtotal || 0), 0));
    const totalDiscounts = roundMoney(validOrders.reduce((s, o) => s + (o.discountAmount || 0), 0));
    const deliveryRevenue = roundMoney(
      validOrders
        .filter((o) => o.orderType === 'delivery' && o.source !== 'ubereats' && o.source !== 'doordash')
        .reduce((s, o) => s + (o.deliveryFee || 0), 0)
    );
    const gstCollected = roundMoney(validOrders.reduce((s, o) => s + (o.gstAmount || 0), 0));
    const totalRefunds = roundMoney(filteredRefunds.reduce((s, r) => s + (r.amount || 0), 0));

    const uberOrderComm = roundMoney(
      validOrders
        .filter((o) => o.source === 'ubereats')
        .reduce((s, o) => s + (o.marketplaceCommission || 0), 0)
    );
    const uberSettlementComm = roundMoney(
      filteredSettlements
        .filter((st) => st.provider === 'ubereats')
        .reduce((s, st) => s + (st.commissions || 0) + (st.fees || 0), 0)
    );
    const uberEatsCommissions = uberSettlementComm > 0 ? uberSettlementComm : uberOrderComm;

    const ddOrderComm = roundMoney(
      validOrders
        .filter((o) => o.source === 'doordash')
        .reduce((s, o) => s + (o.marketplaceCommission || 0), 0)
    );
    const ddSettlementComm = roundMoney(
      filteredSettlements
        .filter((st) => st.provider === 'doordash')
        .reduce((s, st) => s + (st.commissions || 0) + (st.fees || 0), 0)
    );
    const doorDashCommissions = ddSettlementComm > 0 ? ddSettlementComm : ddOrderComm;

    const marketplaceCommissions = roundMoney(uberEatsCommissions + doorDashCommissions);

    // Ingredient COGS from admin-entered recipes
    let estimatedIngredientCost = 0;
    let itemsWithCost = 0;
    let totalItemsSold = 0;
    for (const o of validOrders) {
      for (const item of o.items) {
        totalItemsSold += item.quantity;
        const unitCost = productCostMap.get(item.productId);
        if (unitCost != null) {
          estimatedIngredientCost += unitCost * item.quantity;
          itemsWithCost += item.quantity;
        }
      }
    }
    estimatedIngredientCost = roundMoney(estimatedIngredientCost);

    const wastageCost = roundMoney(filteredWastage.reduce((s, tx) => s + Math.abs(tx.totalCost || 0), 0));
    const operatingExpenses = roundMoney(filteredExpenses.reduce((s, e) => s + (e.amount || 0), 0));
    const expenseGstCredits = roundMoney(filteredExpenses.reduce((s, e) => s + (e.gstAmount || 0), 0));

    // Net revenue (ex-GST if GST registered, after refunds & commissions)
    const netRevenue = roundMoney(grossSales - totalRefunds - gstCollected - marketplaceCommissions);
    const grossProfit = roundMoney(netRevenue - estimatedIngredientCost - wastageCost);
    const netOperatingProfit = roundMoney(grossProfit - operatingExpenses);
    const netGstPayable = roundMoney(gstCollected - expenseGstCredits);
    const collectedPayments = roundMoney(
      filteredPayments.reduce((s, p) => s + (p.amount || 0), 0)
    );
    const unpaidActiveOrders = validOrders.filter(
      (o) => Math.max(0, roundMoney((o.total || 0) - (o.paidAmount || 0))) > 0.01
    );
    const unpaidOrdersCount = unpaidActiveOrders.length;
    const unpaidOrdersBalance = roundMoney(
      unpaidActiveOrders.reduce(
        (s, o) => s + Math.max(0, (o.total || 0) - (o.paidAmount || 0)),
        0
      )
    );
    const profitMarginPct = netRevenue > 0 ? roundMoney((netOperatingProfit / netRevenue) * 100) : null;
    const missingIngredientCosts = totalItemsSold > 0 && itemsWithCost < totalItemsSold;
    const missingOperatingExpenses = filteredExpenses.length === 0;
    const profitCalculationIncomplete = missingIngredientCosts || missingOperatingExpenses;

    // Channel breakdown
    const channelMap = new Map<
      string,
      { channel: string; orders: number; gross: number; delivery: number; commissions: number }
    >();
    for (const o of validOrders) {
      const curr = channelMap.get(o.source) || {
        channel: o.source,
        orders: 0,
        gross: 0,
        delivery: 0,
        commissions: 0,
      };
      curr.orders += 1;
      curr.gross = roundMoney(curr.gross + o.total);
      curr.delivery = roundMoney(curr.delivery + (o.deliveryFee || 0));
      curr.commissions = roundMoney(curr.commissions + (o.marketplaceCommission || 0));
      channelMap.set(o.source, curr);
    }

    // Payment method breakdown
    const paymentMap = new Map<string, { method: string; count: number; amount: number }>();
    for (const p of filteredPayments) {
      const curr = paymentMap.get(p.method) || { method: p.method, count: 0, amount: 0 };
      curr.count += 1;
      curr.amount = roundMoney(curr.amount + p.amount);
      paymentMap.set(p.method, curr);
    }

    // Product & Category breakdown
    const prodMap = new Map<
      string,
      { productId: string; name: string; category: string; qty: number; revenue: number; estCost: number }
    >();
    const catMap = new Map<string, { category: string; qty: number; revenue: number }>();
    for (const o of validOrders) {
      for (const item of o.items) {
        const pCurr = prodMap.get(item.productId) || {
          productId: item.productId,
          name: item.productName,
          category: item.categoryName,
          qty: 0,
          revenue: 0,
          estCost: 0,
        };
        pCurr.qty += item.quantity;
        pCurr.revenue = roundMoney(pCurr.revenue + item.lineTotal);
        pCurr.estCost = roundMoney(pCurr.estCost + (productCostMap.get(item.productId) ?? 0) * item.quantity);
        prodMap.set(item.productId, pCurr);

        const cCurr = catMap.get(item.categoryName) || { category: item.categoryName, qty: 0, revenue: 0 };
        cCurr.qty += item.quantity;
        cCurr.revenue = roundMoney(cCurr.revenue + item.lineTotal);
        catMap.set(item.categoryName, cCurr);
      }
    }

    // Daily trend for chart
    const dailyMap = new Map<string, { date: string; sales: number; orders: number }>();
    for (const o of validOrders) {
      const dk = formatBrisbaneDateKey(o.createdAt);
      const curr = dailyMap.get(dk) || { date: dk.slice(5), sales: 0, orders: 0 };
      curr.sales = roundMoney(curr.sales + o.total);
      curr.orders += 1;
      dailyMap.set(dk, curr);
    }

    return {
      orderCount: validOrders.length,
      cancelledCount: filteredOrders.filter((o) => ['cancelled', 'rejected'].includes(o.status)).length,
      grossSales,
      subtotalFood,
      totalDiscounts,
      deliveryRevenue,
      gstCollected,
      expenseGstCredits,
      netGstPayable,
      totalRefunds,
      uberEatsCommissions,
      doorDashCommissions,
      marketplaceCommissions,
      estimatedIngredientCost,
      itemsWithCost,
      totalItemsSold,
      wastageCost,
      operatingExpenses,
      netRevenue,
      grossProfit,
      netOperatingProfit,
      collectedPayments,
      unpaidOrdersCount,
      unpaidOrdersBalance,
      profitMarginPct,
      missingIngredientCosts,
      missingOperatingExpenses,
      profitCalculationIncomplete,
      byChannel: Array.from(channelMap.values()).sort((a, b) => b.gross - a.gross),
      byPayment: Array.from(paymentMap.values()).sort((a, b) => b.amount - a.amount),
      byProduct: Array.from(prodMap.values()).sort((a, b) => b.revenue - a.revenue),
      byCategory: Array.from(catMap.values()).sort((a, b) => b.revenue - a.revenue),
      dailySeries: Array.from(dailyMap.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([, v]) => v),
    };
  }, [
    validOrders,
    filteredOrders,
    filteredPayments,
    filteredRefunds,
    filteredExpenses,
    filteredSettlements,
    filteredWastage,
    productCostMap,
  ]);

  const handleAddExpense = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userAccount) return;
    const amt = roundMoney(Number(expAmount));
    if (!expDescription.trim() || !Number.isFinite(amt) || amt <= 0) {
      addToast('warning', 'Enter a valid expense description and amount above $0.');
      return;
    }
    setSavingExpense(true);
    try {
      const id = generateId('exp');
      const gstAmt = expGstIncluded ? roundMoney(amt / 11) : 0;
      await setDoc(
        doc(db, 'expenses', id),
        cleanPayload({
          environment,
          category: expCategory,
          description: expDescription.trim(),
          amount: amt,
          gstIncluded: expGstIncluded,
          gstAmount: gstAmt,
          paymentMethod: expMethod,
          paidFromCashRegister: expFromRegister,
          vendor: expVendor.trim() || undefined,
          date: expDate,
          recordedByUid: userAccount.uid,
          recordedByName: userAccount.displayName,
          createdAt: serverTimestamp(),
        })
      );
      await logAudit({
        actorUid: userAccount.uid,
        actorEmail: userAccount.email,
        actorRole: userAccount.role,
        action: 'EXPENSE_RECORDED',
        resourceType: 'expenses',
        resourceId: id,
        details: `${expCategory}: ${expDescription.trim()} (${formatAUD(amt)})`,
        environment,
      });
      setExpDescription('');
      setExpVendor('');
      setExpAmount('');
      addToast('success', 'Operating expense recorded.');
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Failed to save expense.');
    } finally {
      setSavingExpense(false);
    }
  };

  const handleDeleteExpense = async (exp: Expense) => {
    if (!isManagerOrOwner || !userAccount) return;
    try {
      await deleteDoc(doc(db, 'expenses', exp.id));
      addToast('info', 'Expense removed.');
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Could not delete expense.');
    }
  };

  const handleAddSettlement = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!userAccount) return;
    const gross = roundMoney(Number(setGross));
    const comm = roundMoney(Number(setComm));
    const fees = roundMoney(Number(setFees || 0));
    const adj = roundMoney(Number(setAdj || 0));
    if (!Number.isFinite(gross) || gross < 0 || !Number.isFinite(comm) || comm < 0) {
      addToast('warning', 'Enter valid gross sales and commission figures.');
      return;
    }
    const netSettlement = roundMoney(gross - comm - fees + adj);
    setSavingSettlement(true);
    try {
      const id = generateId('settle');
      await setDoc(
        doc(db, 'settlements', id),
        cleanPayload({
          provider: setProvider,
          environment,
          periodStart: setStart,
          periodEnd: setEnd,
          grossSales: gross,
          commissions: comm,
          fees,
          adjustments: adj,
          netSettlement,
          orderCount: setOrderCount ? Number(setOrderCount) : undefined,
          reference: setRef.trim() || undefined,
          importedByUid: userAccount.uid,
          createdAt: serverTimestamp(),
        })
      );
      await logAudit({
        actorUid: userAccount.uid,
        actorEmail: userAccount.email,
        actorRole: userAccount.role,
        action: 'SETTLEMENT_IMPORTED',
        resourceType: 'settlements',
        resourceId: id,
        details: `${setProvider} settlement ${setStart} to ${setEnd}: net ${formatAUD(netSettlement)}`,
        environment,
      });
      setSetGross('');
      setSetComm('');
      setSetFees('0');
      setSetAdj('0');
      setSetOrderCount('');
      setSetRef('');
      addToast('success', 'Marketplace settlement recorded separately (not double-counted as new sales).');
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Failed to save settlement.');
    } finally {
      setSavingSettlement(false);
    }
  };

  const handleDeleteSettlement = async (st: MarketplaceSettlement) => {
    if (!isOwner) return;
    try {
      await deleteDoc(doc(db, 'settlements', st.id));
      addToast('info', 'Settlement record removed.');
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Failed to delete settlement.');
    }
  };

  const exportSnapshot = useMemo<FinancialExportSnapshot | null>(() => {
    if (!userAccount) return null;
    return {
      publicSettings,
      environment,
      preset,
      dateBounds,
      activeTab,
      scope: exportScope,
      generatedBy: userAccount,
      metrics,
      filteredExpenses,
      filteredSettlements,
      filteredRefunds,
      filteredWastage,
    };
  }, [
    userAccount,
    publicSettings,
    environment,
    preset,
    dateBounds,
    activeTab,
    exportScope,
    metrics,
    filteredExpenses,
    filteredSettlements,
    filteredRefunds,
    filteredWastage,
  ]);

  const recordExportAudit = (format: string, filename: string) => {
    if (!userAccount) return;
    logAudit({
      actorUid: userAccount.uid,
      actorEmail: userAccount.email,
      actorRole: userAccount.role,
      action: `FINANCIAL_REPORT_${format.toUpperCase()}`,
      resourceType: 'reports',
      resourceId: filename,
      details: `Exported ${exportScope === 'all' ? 'all tabs' : activeTab} (${dateBounds.start} to ${dateBounds.end})`,
      environment,
    }).catch(() => {
      // Non-blocking audit log
    });
  };

  const handleExportCSV = async () => {
    if (!hasFinancialAccess || !exportSnapshot) {
      addToast('error', 'You do not have permission to export financial reports.');
      return;
    }
    setExportingType('csv');
    try {
      await new Promise((r) => setTimeout(r, 30));
      const { filename } = exportFinancialReportCSV(exportSnapshot);
      recordExportAudit('csv', filename);
      addToast('success', `CSV downloaded: ${filename}`);
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Failed to generate CSV report.');
    } finally {
      setExportingType(null);
    }
  };

  const handleExportExcel = async () => {
    if (!hasFinancialAccess || !exportSnapshot) {
      addToast('error', 'You do not have permission to export financial reports.');
      return;
    }
    setExportingType('excel');
    try {
      const { filename } = await exportFinancialReportExcel(exportSnapshot);
      recordExportAudit('excel', filename);
      addToast('success', `Excel workbook downloaded: ${filename}`);
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Failed to generate Excel workbook.');
    } finally {
      setExportingType(null);
    }
  };

  const handleDownloadPDF = async () => {
    if (!hasFinancialAccess || !exportSnapshot) {
      addToast('error', 'You do not have permission to export financial reports.');
      return;
    }
    setExportingType('pdf');
    setPrintBlockedNotice(null);
    try {
      const { filename, pageCount } = await exportFinancialReportPDF(exportSnapshot);
      recordExportAudit('pdf', filename);
      addToast(
        'success',
        `PDF downloaded (${pageCount} ${pageCount === 1 ? 'page' : 'pages'}): ${filename}`
      );
    } catch (err) {
      addToast(
        'error',
        err instanceof Error
          ? `PDF generation failed: ${err.message}`
          : 'Failed to generate PDF report.'
      );
    } finally {
      setExportingType(null);
    }
  };

  const handlePrintReport = async () => {
    if (!hasFinancialAccess || !exportSnapshot) {
      addToast('error', 'You do not have permission to print financial reports.');
      return;
    }
    setExportingType('print');
    setPrintBlockedNotice(null);

    const cleanup = () => {
      document.body.classList.remove('printing-financial-report');
      const styleEl = document.getElementById('eggtown-print-orientation');
      if (styleEl) styleEl.remove();
      window.removeEventListener('afterprint', cleanup);
    };

    try {
      let styleEl = document.getElementById('eggtown-print-orientation') as HTMLStyleElement | null;
      if (!styleEl) {
        styleEl = document.createElement('style');
        styleEl.id = 'eggtown-print-orientation';
        document.head.appendChild(styleEl);
      }
      styleEl.textContent = `@media print { @page { size: A4 ${printOrientation}; margin: 10mm; } }`;

      document.body.classList.add('printing-financial-report');
      window.addEventListener('afterprint', cleanup);

      // Give React/browser one frame to apply print classes cleanly
      await new Promise((r) => setTimeout(r, 60));

      const inIframe = (() => {
        try {
          return window.self !== window.top;
        } catch {
          return true;
        }
      })();

      const startedAt = performance.now();
      window.print();
      const elapsedMs = performance.now() - startedAt;

      recordExportAudit('print', `print-${exportScope}-${activeTab}-${printOrientation}`);

      // Sandboxed preview iframes often silently ignore window.print() and return immediately (<120ms)
      if (inIframe && elapsedMs < 120) {
        cleanup();
        setPrintBlockedNotice(
          'Browser printing is restricted inside this embedded preview frame. Click "Download PDF" to save the print-ready A4 report directly, or open the published application to print.'
        );
        addToast(
          'warning',
          'Preview frame blocked direct printing. Use "Download PDF" for a print-ready A4 file.'
        );
      } else {
        addToast('success', `Print layout prepared (A4 ${printOrientation}).`);
        // Fallback cleanup for mobile Safari / browsers that skip afterprint
        setTimeout(cleanup, 3000);
      }
    } catch {
      cleanup();
      setPrintBlockedNotice(
        'Direct browser printing is unavailable in this browser/preview environment. Use "Download PDF" to download the branded A4 report instead.'
      );
      addToast('warning', 'Direct printing unavailable here — use Download PDF instead.');
    } finally {
      setExportingType(null);
    }
  };

  if (!hasFinancialAccess) {
    return (
      <div className="bg-white border border-slate-200 rounded-xl p-8 text-center max-w-lg mx-auto my-8 space-y-3">
        <div className="w-12 h-12 rounded-full bg-navy-950 text-yolk-400 flex items-center justify-center mx-auto">
          <Lock className="w-5 h-5" />
        </div>
        <h1 className="text-lg font-bold text-navy-950 font-display">
          Financial Reports Restricted
        </h1>
        <p className="text-sm text-slate-600">
          Only authorised Owner, Manager, or Accounts staff can view, print, or export financial statements and profit analysis.
        </p>
      </div>
    );
  }

  return (
    <>
      <div className="space-y-6 financial-screen-only print:hidden">
        {/* Header, Date Filters & Independent Export Controls */}
        <div className="bg-white border border-slate-200 rounded-xl p-5 shadow-xs space-y-4">
          <div className="flex flex-col xl:flex-row xl:items-center xl:justify-between gap-4">
            <div>
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="text-xl font-bold text-navy-950 font-display">
                  Financial Reports &amp; Profit Analysis
                </h1>
                <span
                  className={`px-2 py-0.5 rounded text-[10px] font-bold uppercase tracking-wider ${
                    environment === 'test'
                      ? 'bg-amber-100 text-amber-900 border border-amber-300'
                      : 'bg-emerald-100 text-emerald-900 border border-emerald-300'
                  }`}
                >
                  {environment === 'test' ? 'Test Environment' : 'Production'}
                </span>
              </div>
              <p className="text-sm text-slate-600 mt-0.5">
                Live Firestore figures ({dateBounds.start} to {dateBounds.end} · Australia/Brisbane · Currency: AUD)
              </p>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-1">
                {(['today', 'week', 'month', 'year', 'custom'] as ReportPreset[]).map((p) => (
                  <button
                    key={p}
                    type="button"
                    onClick={() => setPreset(p)}
                    className={`px-3 py-1.5 text-xs font-semibold rounded-md capitalize transition-colors ${
                      preset === p
                        ? 'bg-navy-950 text-yolk-400'
                        : 'text-slate-600 hover:text-navy-950'
                    }`}
                  >
                    {p === 'week' ? '7 Days' : p === 'month' ? 'This Month' : p === 'year' ? 'This Year' : p}
                  </button>
                ))}
              </div>

              {preset === 'custom' && (
                <div className="flex items-center gap-2">
                  <input
                    type="date"
                    value={customStart}
                    onChange={(e) => setCustomStart(e.target.value)}
                    aria-label="Custom start date"
                    className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                  />
                  <span className="text-xs text-slate-400">to</span>
                  <input
                    type="date"
                    value={customEnd}
                    onChange={(e) => setCustomEnd(e.target.value)}
                    aria-label="Custom end date"
                    className="px-2.5 py-1.5 text-xs border border-slate-300 rounded-lg bg-white"
                  />
                </div>
              )}
            </div>
          </div>

          {/* Export Scope, Orientation & 4 Independent Action Buttons */}
          <div className="pt-3.5 border-t border-slate-100 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-3">
            <div className="flex flex-wrap items-center gap-3">
              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Export Scope:
                </span>
                <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
                  <button
                    type="button"
                    onClick={() => setExportScope('current')}
                    className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors ${
                      exportScope === 'current'
                        ? 'bg-navy-950 text-yolk-400'
                        : 'text-slate-600 hover:text-navy-950'
                    }`}
                  >
                    Current Tab
                  </button>
                  <button
                    type="button"
                    onClick={() => setExportScope('all')}
                    className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors ${
                      exportScope === 'all'
                        ? 'bg-navy-950 text-yolk-400'
                        : 'text-slate-600 hover:text-navy-950'
                    }`}
                  >
                    All Reports
                  </button>
                </div>
              </div>

              <div className="flex items-center gap-1.5">
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                  Print Layout:
                </span>
                <div className="inline-flex rounded-lg border border-slate-200 bg-slate-50 p-0.5">
                  <button
                    type="button"
                    onClick={() => setPrintOrientation('portrait')}
                    className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors ${
                      printOrientation === 'portrait'
                        ? 'bg-navy-950 text-white'
                        : 'text-slate-600 hover:text-navy-950'
                    }`}
                  >
                    A4 Portrait
                  </button>
                  <button
                    type="button"
                    onClick={() => setPrintOrientation('landscape')}
                    className={`px-2.5 py-1 text-xs font-semibold rounded-md transition-colors ${
                      printOrientation === 'landscape'
                        ? 'bg-navy-950 text-white'
                        : 'text-slate-600 hover:text-navy-950'
                    }`}
                  >
                    A4 Landscape
                  </button>
                </div>
              </div>
            </div>

            <div className="grid grid-cols-2 sm:flex sm:flex-wrap items-center gap-2">
              <button
                type="button"
                disabled={exportingType !== null}
                onClick={handleExportCSV}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-slate-300 bg-white text-navy-950 hover:bg-slate-50 disabled:opacity-50 transition-colors"
              >
                {exportingType === 'csv' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Download className="w-3.5 h-3.5" />
                )}
                Export CSV
              </button>

              <button
                type="button"
                disabled={exportingType !== null}
                onClick={handleExportExcel}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg border border-emerald-300 bg-emerald-50 text-emerald-900 hover:bg-emerald-100 disabled:opacity-50 transition-colors"
              >
                {exportingType === 'excel' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <FileSpreadsheet className="w-3.5 h-3.5" />
                )}
                Export Excel
              </button>

              <button
                type="button"
                disabled={exportingType !== null}
                onClick={handleDownloadPDF}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-bold rounded-lg bg-yolk-400 text-navy-950 hover:bg-yolk-500 disabled:opacity-50 shadow-xs transition-colors"
              >
                {exportingType === 'pdf' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <FileDown className="w-3.5 h-3.5" />
                )}
                Download PDF
              </button>

              <button
                type="button"
                disabled={exportingType !== null}
                onClick={handlePrintReport}
                className="inline-flex items-center justify-center gap-1.5 px-3.5 py-2 text-xs font-semibold rounded-lg bg-navy-950 text-white hover:bg-navy-900 disabled:opacity-50 transition-colors"
              >
                {exportingType === 'print' ? (
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                ) : (
                  <Printer className="w-3.5 h-3.5" />
                )}
                Print Report
              </button>
            </div>
          </div>

          {/* Preview-Iframe Print Blocked Fallback Banner */}
          {printBlockedNotice && (
            <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
              <div className="flex items-start gap-2.5 text-xs text-amber-950">
                <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
                <p>{printBlockedNotice}</p>
              </div>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={handleDownloadPDF}
                  disabled={exportingType !== null}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-navy-950 text-yolk-400 text-xs font-bold hover:bg-navy-900"
                >
                  <FileDown className="w-3.5 h-3.5" /> Download PDF Instead
                </button>
                <button
                  type="button"
                  onClick={() => setPrintBlockedNotice(null)}
                  className="p-1 text-amber-800 hover:text-amber-950 rounded"
                  aria-label="Dismiss notice"
                >
                  <X className="w-4 h-4" />
                </button>
              </div>
            </div>
          )}
        </div>

        {/* Incomplete Cost Data Warning Banner */}
        {metrics.profitCalculationIncomplete && (
          <div className="rounded-xl border border-amber-300 bg-amber-50 px-4 py-3 flex items-start gap-3 text-xs text-amber-950">
            <AlertTriangle className="w-4 h-4 text-amber-700 shrink-0 mt-0.5" />
            <div>
              <span className="font-bold">Incomplete Profit Calculation:</span>{' '}
              {[
                metrics.missingIngredientCosts
                  ? `Ingredient recipe costs are only configured for ${metrics.itemsWithCost} of ${metrics.totalItemsSold} sold items.`
                  : null,
                metrics.missingOperatingExpenses
                  ? 'No operating expenses are recorded for the selected date range.'
                  : null,
              ]
                .filter(Boolean)
                .join(' ')}{' '}
              Missing costs are flagged as incomplete rather than treated as confirmed $0 expenses.
            </div>
          </div>
        )}

        {/* Top Financial KPI Row */}
        <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-500">
              <span>Gross Sales</span>
              <TrendingUp className="w-4 h-4 text-yolk-600" />
            </div>
            <div className="mt-2 text-2xl font-bold text-navy-950 tabular-nums">
              {formatAUD(metrics.grossSales)}
            </div>
            <p className="mt-1 text-xs text-slate-500 tabular-nums">
              {metrics.orderCount} valid orders · {metrics.cancelledCount} cancelled
            </p>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-500">
              <span>Net Revenue</span>
              <ReceiptText className="w-4 h-4 text-emerald-600" />
            </div>
            <div className="mt-2 text-2xl font-bold text-navy-950 tabular-nums">
              {formatAUD(metrics.netRevenue)}
            </div>
            <p className="mt-1 text-xs text-slate-500 tabular-nums">
              After GST ({formatAUD(metrics.gstCollected)}), refunds &amp; commissions
            </p>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-500">
              <span>
                {metrics.missingIngredientCosts ? 'Gross Profit (Incomplete)' : 'Gross Profit'}
              </span>
              <Scale className="w-4 h-4 text-navy-700" />
            </div>
            <div className="mt-2 text-2xl font-bold text-emerald-700 tabular-nums">
              {formatAUD(metrics.grossProfit)}
            </div>
            <p className="mt-1 text-xs text-slate-500 tabular-nums">
              COGS {formatAUD(metrics.estimatedIngredientCost)} · Wastage {formatAUD(metrics.wastageCost)}
            </p>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl p-5">
            <div className="flex items-center justify-between text-xs font-semibold uppercase tracking-wider text-slate-500">
              <span>Net Operating Profit</span>
              <Wallet className="w-4 h-4 text-yolk-600" />
            </div>
            <div
              className={`mt-2 text-2xl font-bold tabular-nums ${
                metrics.netOperatingProfit >= 0 ? 'text-navy-950' : 'text-red-600'
              }`}
            >
              {formatAUD(metrics.netOperatingProfit)}
            </div>
            <p className="mt-1 text-xs text-slate-500 tabular-nums">
              Margin:{' '}
              {metrics.profitMarginPct !== null
                ? `${metrics.profitMarginPct.toFixed(1)}%${metrics.profitCalculationIncomplete ? ' (prelim.)' : ''}`
                : 'N/A'}{' '}
              · OpEx {formatAUD(metrics.operatingExpenses)}
            </p>
          </div>
        </div>

        {/* Sales Revenue vs Collected Payments vs Unpaid Balances */}
        <div className="grid grid-cols-1 md:grid-cols-3 gap-4">
          <div className="bg-white border border-slate-200 rounded-xl px-5 py-3.5 flex items-center justify-between">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-500">
                Sales Revenue (Booked Ex-GST)
              </p>
              <p className="text-lg font-bold text-navy-950 tabular-nums mt-0.5">
                {formatAUD(metrics.netRevenue)}
              </p>
            </div>
            <span className="text-xs text-slate-500 text-right">
              {metrics.orderCount} non-cancelled orders
            </span>
          </div>
          <div className="bg-white border border-emerald-200 rounded-xl px-5 py-3.5 flex items-center justify-between">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-emerald-700">
                Collected Payments (Tenders)
              </p>
              <p className="text-lg font-bold text-emerald-700 tabular-nums mt-0.5">
                {formatAUD(metrics.collectedPayments)}
              </p>
            </div>
            <span className="text-xs text-emerald-700 text-right">
              {filteredPayments.length} confirmed payment(s)
            </span>
          </div>
          <div className="bg-white border border-amber-200 rounded-xl px-5 py-3.5 flex items-center justify-between">
            <div>
              <p className="text-[11px] font-semibold uppercase tracking-wider text-amber-800">
                Unpaid Orders Outstanding
              </p>
              <p className="text-lg font-bold text-amber-800 tabular-nums mt-0.5">
                {formatAUD(metrics.unpaidOrdersBalance)}
              </p>
            </div>
            <span className="text-xs text-amber-800 text-right">
              {metrics.unpaidOrdersCount} unpaid / partial order(s)
            </span>
          </div>
        </div>

      {/* Sub-Tabs */}
      <div className="flex flex-wrap gap-2 border-b border-slate-200 pb-2">
        {[
          { id: 'pnl', label: 'P&L & GST Summary' },
          { id: 'channels', label: 'By Channel & Payment' },
          { id: 'products', label: 'By Product & Category' },
          { id: 'expenses', label: `Operating Expenses (${filteredExpenses.length})` },
          { id: 'settlements', label: `Marketplace Settlements (${filteredSettlements.length})` },
        ].map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id as ReportTab)}
            className={`px-4 py-2 text-sm font-semibold rounded-lg transition-colors ${
              activeTab === tab.id
                ? 'bg-navy-950 text-yolk-400'
                : 'text-slate-600 hover:bg-slate-100 hover:text-navy-950'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* TAB 1: P&L & GST */}
      {activeTab === 'pnl' && (
        <div className="grid grid-cols-1 xl:grid-cols-5 gap-6">
          <div className="xl:col-span-3 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 bg-cream-50 flex items-center justify-between">
              <h2 className="text-sm font-bold text-navy-950 uppercase tracking-wider">
                Profit & Loss Statement (AUD)
              </h2>
              <span className="text-xs text-slate-500">
                {publicSettings.gstRegistered ? 'GST Registered (1/11 inclusive)' : 'GST Not Registered'}
              </span>
            </div>
            <div className="divide-y divide-slate-100 text-sm">
              {[
                { label: 'Gross Sales (All Valid Orders)', value: metrics.grossSales, bold: true },
                { label: '  Food & Beverage Subtotal', value: metrics.subtotalFood, indent: true },
                { label: '  Direct Delivery Revenue (Non-Marketplace)', value: metrics.deliveryRevenue, indent: true },
                { label: 'Less: Discounts & Coupons', value: -metrics.totalDiscounts, negative: true },
                { label: 'Less: Approved Refunds', value: -metrics.totalRefunds, negative: true },
                { label: 'Less: GST Collected on Sales', value: -metrics.gstCollected, negative: true },
                { label: 'Less: Uber Eats Commissions & Fees', value: -metrics.uberEatsCommissions, negative: true },
                { label: 'Less: DoorDash Commissions & Fees', value: -metrics.doorDashCommissions, negative: true },
                { label: 'Net Revenue', value: metrics.netRevenue, highlight: true },
                {
                  label: metrics.missingIngredientCosts
                    ? 'Less: Ingredient COGS (Incomplete — recipes missing)'
                    : 'Less: Ingredient Cost (Admin Recipes)',
                  value: -metrics.estimatedIngredientCost,
                  negative: true,
                },
                { label: 'Less: Food Wastage / Damaged / Expired', value: -metrics.wastageCost, negative: true },
                {
                  label: metrics.missingIngredientCosts ? 'Gross Profit (Incomplete)' : 'Gross Profit',
                  value: metrics.grossProfit,
                  highlight: true,
                },
                {
                  label: metrics.missingOperatingExpenses
                    ? 'Less: Operating Expenses (None recorded in period)'
                    : 'Less: Operating Expenses (Rent, Wages, Utilities, etc.)',
                  value: -metrics.operatingExpenses,
                  negative: true,
                },
                {
                  label: `Net Operating Profit${
                    metrics.profitMarginPct !== null
                      ? ` (${metrics.profitMarginPct.toFixed(1)}% margin${
                          metrics.profitCalculationIncomplete ? ' · preliminary' : ''
                        })`
                      : ''
                  }`,
                  value: metrics.netOperatingProfit,
                  final: true,
                },
              ].map((row) => (
                <div
                  key={row.label}
                  className={`flex items-center justify-between px-5 py-3 ${
                    row.final
                      ? 'bg-navy-950 text-white font-bold'
                      : row.highlight
                      ? 'bg-cream-50 font-bold text-navy-950'
                      : 'text-slate-700'
                  }`}
                >
                  <span className={row.indent ? 'pl-4 text-slate-500' : row.bold ? 'font-semibold text-navy-950' : ''}>
                    {row.label}
                  </span>
                  <span
                    className={`tabular-nums ${
                      row.final
                        ? row.value >= 0
                          ? 'text-yolk-400'
                          : 'text-red-300'
                        : row.negative && row.value < 0
                        ? 'text-red-600'
                        : ''
                    }`}
                  >
                    {formatAUD(row.value)}
                  </span>
                </div>
              ))}
            </div>
          </div>

          <div className="xl:col-span-2 space-y-6">
            {/* Daily Sales Chart */}
            <div className="bg-white border border-slate-200 rounded-xl p-5">
              <h3 className="text-sm font-bold text-navy-950 mb-4">Daily Gross Sales Trend</h3>
              {metrics.dailySeries.length === 0 ? (
                <div className="h-52 flex items-center justify-center text-sm text-slate-400 border border-dashed border-slate-200 rounded-lg">
                  No recorded orders in this date range yet.
                </div>
              ) : (
                <div className="h-52">
                  <ResponsiveContainer width="100%" height="100%">
                    <BarChart data={metrics.dailySeries}>
                      <CartesianGrid strokeDasharray="3 3" stroke="#e2e8f0" />
                      <XAxis dataKey="date" tick={{ fontSize: 11, fill: '#475569' }} />
                      <YAxis tick={{ fontSize: 11, fill: '#475569' }} />
                      <Tooltip formatter={(v) => formatAUD(Number(v ?? 0))} />
                      <Bar dataKey="sales" fill="#F5B700" radius={[4, 4, 0, 0]} />
                    </BarChart>
                  </ResponsiveContainer>
                </div>
              )}
            </div>

            {/* Australian GST / BAS Summary */}
            <div className="bg-white border border-slate-200 rounded-xl p-5 space-y-3">
              <h3 className="text-sm font-bold text-navy-950">Australian GST Summary (BAS Helper)</h3>
              <div className="text-xs text-slate-500">
                ABN: {publicSettings.abn ? publicSettings.abn : 'Not configured (enter in Settings)'}
              </div>
              <div className="space-y-2 text-sm pt-1">
                <div className="flex justify-between">
                  <span className="text-slate-600">GST Collected on Sales (1A)</span>
                  <span className="font-semibold tabular-nums">{formatAUD(metrics.gstCollected)}</span>
                </div>
                <div className="flex justify-between">
                  <span className="text-slate-600">GST Credits on Expenses (1B)</span>
                  <span className="font-semibold tabular-nums">{formatAUD(metrics.expenseGstCredits)}</span>
                </div>
                <div className="flex justify-between border-t border-slate-200 pt-2 font-bold text-navy-950">
                  <span>Estimated Net GST Position</span>
                  <span className="tabular-nums">{formatAUD(metrics.netGstPayable)}</span>
                </div>
              </div>
              <p className="text-xs text-slate-500 pt-1">
                COGS coverage: {metrics.itemsWithCost} of {metrics.totalItemsSold} sold items have admin-entered ingredient recipes. Never rely on unverified estimates for BAS lodgement.
              </p>
            </div>
          </div>
        </div>
      )}

      {/* TAB 2: CHANNELS & PAYMENTS */}
      {activeTab === 'channels' && (
        <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 bg-cream-50">
              <h2 className="text-sm font-bold text-navy-950">Sales by Channel</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3 text-left">Channel</th>
                    <th className="px-4 py-3 text-right">Orders</th>
                    <th className="px-4 py-3 text-right">Gross Sales</th>
                    <th className="px-4 py-3 text-right">Delivery Fee</th>
                    <th className="px-4 py-3 text-right">Commission</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {metrics.byChannel.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                        No channel sales recorded in this period.
                      </td>
                    </tr>
                  ) : (
                    metrics.byChannel.map((row) => (
                      <tr key={row.channel}>
                        <td className="px-4 py-3 font-semibold text-navy-950 uppercase">{row.channel}</td>
                        <td className="px-4 py-3 text-right tabular-nums">{row.orders}</td>
                        <td className="px-4 py-3 text-right font-semibold tabular-nums">{formatAUD(row.gross)}</td>
                        <td className="px-4 py-3 text-right tabular-nums">{formatAUD(row.delivery)}</td>
                        <td className="px-4 py-3 text-right text-red-600 tabular-nums">{formatAUD(row.commissions)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 bg-cream-50">
              <h2 className="text-sm font-bold text-navy-950">Confirmed Payments by Method</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3 text-left">Payment Method</th>
                    <th className="px-4 py-3 text-right">Transactions</th>
                    <th className="px-4 py-3 text-right">Total Collected</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {metrics.byPayment.length === 0 ? (
                    <tr>
                      <td colSpan={3} className="px-4 py-8 text-center text-slate-400">
                        No payments recorded in this period.
                      </td>
                    </tr>
                  ) : (
                    metrics.byPayment.map((row) => (
                      <tr key={row.method}>
                        <td className="px-4 py-3 font-semibold text-navy-950 uppercase">
                          {row.method.replace('_', ' ')}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums">{row.count}</td>
                        <td className="px-4 py-3 text-right font-semibold tabular-nums">{formatAUD(row.amount)}</td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 3: PRODUCTS & CATEGORIES */}
      {activeTab === 'products' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 bg-cream-50">
              <h2 className="text-sm font-bold text-navy-950">Sales by Menu Product</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3 text-left">Product</th>
                    <th className="px-4 py-3 text-left">Category</th>
                    <th className="px-4 py-3 text-right">Qty</th>
                    <th className="px-4 py-3 text-right">Revenue</th>
                    <th className="px-4 py-3 text-right">Est. Cost</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {metrics.byProduct.length === 0 ? (
                    <tr>
                      <td colSpan={5} className="px-4 py-8 text-center text-slate-400">
                        No product sales recorded in this period.
                      </td>
                    </tr>
                  ) : (
                    metrics.byProduct.map((row) => (
                      <tr key={row.productId}>
                        <td className="px-4 py-3 font-semibold text-navy-950">{row.name}</td>
                        <td className="px-4 py-3 text-slate-600">{row.category}</td>
                        <td className="px-4 py-3 text-right tabular-nums">{row.qty}</td>
                        <td className="px-4 py-3 text-right font-semibold tabular-nums">{formatAUD(row.revenue)}</td>
                        <td className="px-4 py-3 text-right text-slate-500 tabular-nums">
                          {row.estCost > 0 ? formatAUD(row.estCost) : '—'}
                        </td>
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>

          <div className="bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 bg-cream-50">
              <h2 className="text-sm font-bold text-navy-950">Sales by Category</h2>
            </div>
            <div className="divide-y divide-slate-100">
              {metrics.byCategory.length === 0 ? (
                <div className="px-4 py-8 text-center text-sm text-slate-400">
                  No category data yet.
                </div>
              ) : (
                metrics.byCategory.map((cat) => (
                  <div key={cat.category} className="px-5 py-3 flex items-center justify-between text-sm">
                    <div>
                      <div className="font-semibold text-navy-950">{cat.category}</div>
                      <div className="text-xs text-slate-500 tabular-nums">{cat.qty} items sold</div>
                    </div>
                    <div className="font-bold text-navy-950 tabular-nums">{formatAUD(cat.revenue)}</div>
                  </div>
                ))
              )}
            </div>
          </div>
        </div>
      )}

      {/* TAB 4: OPERATING EXPENSES */}
      {activeTab === 'expenses' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form
            onSubmit={handleAddExpense}
            className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 h-fit"
          >
            <h2 className="text-sm font-bold text-navy-950 flex items-center gap-2">
              <Plus className="w-4 h-4 text-yolk-600" /> Record Operating Expense
            </h2>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Category</label>
              <select
                value={expCategory}
                onChange={(e) => setExpCategory(e.target.value as Expense['category'])}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                {EXPENSE_CATEGORIES.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.label}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Description</label>
              <input
                type="text"
                required
                value={expDescription}
                onChange={(e) => setExpDescription(e.target.value)}
                placeholder="e.g. Weekly free-range eggs invoice"
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
              />
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Amount (AUD)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0.01"
                  required
                  value={expAmount}
                  onChange={(e) => setExpAmount(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Date</label>
                <input
                  type="date"
                  required
                  value={expDate}
                  onChange={(e) => setExpDate(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Vendor (optional)</label>
                <input
                  type="text"
                  value={expVendor}
                  onChange={(e) => setExpVendor(e.target.value)}
                  placeholder="Supplier name"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Payment Method</label>
                <select
                  value={expMethod}
                  onChange={(e) => setExpMethod(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
                >
                  <option value="bank_transfer">Bank Transfer</option>
                  <option value="business_card">Business Card</option>
                  <option value="cash">Cash</option>
                </select>
              </div>
            </div>
            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={expGstIncluded}
                onChange={(e) => setExpGstIncluded(e.target.checked)}
                className="rounded border-slate-300"
              />
              Includes 10% Australian GST (auto-calculates 1/11 input credit)
            </label>
            <label className="flex items-center gap-2 text-xs text-slate-700 cursor-pointer">
              <input
                type="checkbox"
                checked={expFromRegister}
                onChange={(e) => setExpFromRegister(e.target.checked)}
                className="rounded border-slate-300"
              />
              Paid from Cash Register drawer
            </label>
            <button
              type="submit"
              disabled={savingExpense}
              className="w-full py-2.5 bg-navy-950 text-yolk-400 font-semibold text-sm rounded-lg hover:bg-navy-900 disabled:opacity-50"
            >
              {savingExpense ? 'Saving...' : 'Save Operating Expense'}
            </button>
          </form>

          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 bg-cream-50 flex items-center justify-between">
              <h2 className="text-sm font-bold text-navy-950">Recorded Expenses ({dateBounds.start} to {dateBounds.end})</h2>
              <span className="text-sm font-bold text-navy-950 tabular-nums">
                Total: {formatAUD(metrics.operatingExpenses)}
              </span>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3 text-left">Date</th>
                    <th className="px-4 py-3 text-left">Category</th>
                    <th className="px-4 py-3 text-left">Description</th>
                    <th className="px-4 py-3 text-right">GST</th>
                    <th className="px-4 py-3 text-right">Amount</th>
                    {isManagerOrOwner && <th className="px-4 py-3 text-right">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredExpenses.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                        No operating expenses recorded for this period.
                      </td>
                    </tr>
                  ) : (
                    filteredExpenses.map((exp) => (
                      <tr key={exp.id}>
                        <td className="px-4 py-3 text-slate-600 tabular-nums">{exp.date}</td>
                        <td className="px-4 py-3 font-medium capitalize text-navy-950">{exp.category}</td>
                        <td className="px-4 py-3">
                          <div className="font-medium text-navy-950">{exp.description}</div>
                          {exp.vendor && <div className="text-xs text-slate-500">{exp.vendor}</div>}
                        </td>
                        <td className="px-4 py-3 text-right text-slate-500 tabular-nums">
                          {formatAUD(exp.gstAmount || 0)}
                        </td>
                        <td className="px-4 py-3 text-right font-semibold text-navy-950 tabular-nums">
                          {formatAUD(exp.amount)}
                        </td>
                        {isManagerOrOwner && (
                          <td className="px-4 py-3 text-right">
                            <button
                              onClick={() => handleDeleteExpense(exp)}
                              className="p-1.5 text-slate-400 hover:text-red-600 rounded"
                              title="Delete expense"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* TAB 5: MARKETPLACE SETTLEMENTS */}
      {activeTab === 'settlements' && (
        <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
          <form
            onSubmit={handleAddSettlement}
            className="bg-white border border-slate-200 rounded-xl p-5 space-y-4 h-fit"
          >
            <div>
              <h2 className="text-sm font-bold text-navy-950">Import Marketplace Settlement</h2>
              <p className="text-xs text-slate-500 mt-1">
                Settlement statements reconcile Uber Eats / DoorDash payouts and commissions separately without double-counting sales.
              </p>
            </div>
            <div>
              <label className="block text-xs font-semibold text-slate-600 mb-1">Marketplace</label>
              <select
                value={setProvider}
                onChange={(e) => setSetProvider(e.target.value as 'ubereats' | 'doordash')}
                className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg bg-white"
              >
                <option value="ubereats">Uber Eats</option>
                <option value="doordash">DoorDash</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Period Start</label>
                <input
                  type="date"
                  required
                  value={setStart}
                  onChange={(e) => setSetStart(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Period End</label>
                <input
                  type="date"
                  required
                  value={setEnd}
                  onChange={(e) => setSetEnd(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Gross Sales (AUD)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={setGross}
                  onChange={(e) => setSetGross(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Commissions (AUD)</label>
                <input
                  type="number"
                  step="0.01"
                  min="0"
                  required
                  value={setComm}
                  onChange={(e) => setSetComm(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Other Fees (AUD)</label>
                <input
                  type="number"
                  step="0.01"
                  value={setFees}
                  onChange={(e) => setSetFees(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Adjustments (+/-)</label>
                <input
                  type="number"
                  step="0.01"
                  value={setAdj}
                  onChange={(e) => setSetAdj(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
                />
              </div>
            </div>
            <div className="grid grid-cols-2 gap-3">
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Order Count</label>
                <input
                  type="number"
                  min="0"
                  value={setOrderCount}
                  onChange={(e) => setSetOrderCount(e.target.value)}
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg tabular-nums"
                />
              </div>
              <div>
                <label className="block text-xs font-semibold text-slate-600 mb-1">Statement Ref</label>
                <input
                  type="text"
                  value={setRef}
                  onChange={(e) => setSetRef(e.target.value)}
                  placeholder="Payout ID"
                  className="w-full px-3 py-2 text-sm border border-slate-300 rounded-lg"
                />
              </div>
            </div>
            <button
              type="submit"
              disabled={savingSettlement}
              className="w-full py-2.5 bg-navy-950 text-yolk-400 font-semibold text-sm rounded-lg hover:bg-navy-900 disabled:opacity-50"
            >
              {savingSettlement ? 'Recording...' : 'Record Settlement'}
            </button>
          </form>

          <div className="lg:col-span-2 bg-white border border-slate-200 rounded-xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 bg-cream-50">
              <h2 className="text-sm font-bold text-navy-950">Marketplace Payout Settlements</h2>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-xs uppercase text-slate-500">
                  <tr>
                    <th className="px-4 py-3 text-left">Provider</th>
                    <th className="px-4 py-3 text-left">Period</th>
                    <th className="px-4 py-3 text-right">Gross</th>
                    <th className="px-4 py-3 text-right">Commissions & Fees</th>
                    <th className="px-4 py-3 text-right">Net Payout</th>
                    {isOwner && <th className="px-4 py-3 text-right">Action</th>}
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {filteredSettlements.length === 0 ? (
                    <tr>
                      <td colSpan={6} className="px-4 py-8 text-center text-slate-400">
                        No marketplace settlements recorded for this period.
                      </td>
                    </tr>
                  ) : (
                    filteredSettlements.map((st) => (
                      <tr key={st.id}>
                        <td className="px-4 py-3 font-semibold uppercase text-navy-950">{st.provider}</td>
                        <td className="px-4 py-3 text-slate-600 tabular-nums">
                          {st.periodStart} → {st.periodEnd}
                          {st.reference && <div className="text-xs text-slate-400">Ref: {st.reference}</div>}
                        </td>
                        <td className="px-4 py-3 text-right tabular-nums">{formatAUD(st.grossSales)}</td>
                        <td className="px-4 py-3 text-right text-red-600 tabular-nums">
                          {formatAUD((st.commissions || 0) + (st.fees || 0))}
                        </td>
                        <td className="px-4 py-3 text-right font-bold text-emerald-700 tabular-nums">
                          {formatAUD(st.netSettlement)}
                        </td>
                        {isOwner && (
                          <td className="px-4 py-3 text-right">
                            <button
                              onClick={() => handleDeleteSettlement(st)}
                              className="p-1.5 text-slate-400 hover:text-red-600 rounded"
                              title="Delete settlement"
                            >
                              <Trash2 className="w-4 h-4" />
                            </button>
                          </td>
                        )}
                      </tr>
                    ))
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      </div>

      {/* Dedicated A4 Multi-Page Print Layout (shown only during Print Report) */}
      {exportSnapshot && <FinancialPrintReport snapshot={exportSnapshot} />}
    </>
  );
}
