import React, { useMemo, useState } from 'react';
import {
  AlertTriangle,
  ArrowUpRight,
  Calendar,
  CheckCircle2,
  ClipboardList,
  DollarSign,
  ShoppingBag,
  TrendingUp,
} from 'lucide-react';
import {
  Bar,
  BarChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { useApp } from '../contexts/AppContext';
import {
  formatAUD,
  formatBrisbaneDateKey,
  getBrisbaneHour,
  roundMoney,
  toDate,
} from '../lib/calculations';

type DatePreset = 'today' | 'yesterday' | 'week' | 'month' | 'year' | 'custom';

export const DashboardView: React.FC = () => {
  const {
    orders,
    payments,
    refunds,
    recipes,
    ingredients,
    cashShifts,
    publicSettings,
    navigateToFilteredOrders,
    setActiveSection,
    environment,
  } = useApp();

  const [datePreset, setDatePreset] = useState<DatePreset>('today');
  const [customStart, setCustomStart] = useState(() => formatBrisbaneDateKey(new Date()));
  const [customEnd, setCustomEnd] = useState(() => formatBrisbaneDateKey(new Date()));

  const dateBounds = useMemo(() => {
    const now = new Date();
    const todayKey = formatBrisbaneDateKey(now);
    const todayDate = new Date(`${todayKey}T00:00:00+10:00`);
    const endOfToday = new Date(`${todayKey}T23:59:59+10:00`);

    if (datePreset === 'today') {
      return { start: todayDate, end: endOfToday, label: 'Today (Brisbane)' };
    }
    if (datePreset === 'yesterday') {
      const yStart = new Date(todayDate.getTime() - 86400000);
      const yEnd = new Date(endOfToday.getTime() - 86400000);
      return { start: yStart, end: yEnd, label: 'Yesterday' };
    }
    if (datePreset === 'week') {
      const wStart = new Date(todayDate.getTime() - 6 * 86400000);
      return { start: wStart, end: endOfToday, label: 'Last 7 Days' };
    }
    if (datePreset === 'month') {
      const monthStart = new Date(`${todayKey.slice(0, 7)}-01T00:00:00+10:00`);
      return { start: monthStart, end: endOfToday, label: 'This Month' };
    }
    if (datePreset === 'year') {
      const yearStart = new Date(`${todayKey.slice(0, 4)}-01-01T00:00:00+10:00`);
      return { start: yearStart, end: endOfToday, label: 'This Year' };
    }
    return {
      start: new Date(`${customStart}T00:00:00+10:00`),
      end: new Date(`${customEnd}T23:59:59+10:00`),
      label: `${customStart} to ${customEnd}`,
    };
  }, [datePreset, customStart, customEnd]);

  const metrics = useMemo(() => {
    const inRange = (ts?: unknown) => {
      const d = toDate(ts as never);
      return d >= dateBounds.start && d <= dateBounds.end;
    };

    const filteredOrders = orders.filter((o) => inRange(o.createdAt));
    const filteredPayments = payments.filter((p) => p.status === 'confirmed' && inRange(p.createdAt));
    const filteredRefunds = refunds.filter((r) => inRange(r.createdAt));

    const validOrders = filteredOrders.filter(
      (o) => !['cancelled', 'rejected'].includes(o.status)
    );

    const grossSales = roundMoney(validOrders.reduce((s, o) => s + (o.total || 0), 0));
    const totalOrders = filteredOrders.length;
    const avgOrderValue = validOrders.length > 0 ? roundMoney(grossSales / validOrders.length) : 0;

    // Order Types
    const dineInCount = filteredOrders.filter((o) => o.orderType === 'dine_in').length;
    const pickupCount = filteredOrders.filter((o) => o.orderType === 'pickup').length;
    const deliveryCount = filteredOrders.filter((o) => o.orderType === 'delivery').length;

    // Order Sources
    const uberEatsCount = filteredOrders.filter((o) => o.source === 'ubereats').length;
    const doorDashCount = filteredOrders.filter((o) => o.source === 'doordash').length;
    const websiteCount = filteredOrders.filter((o) => o.source === 'website' || o.source === 'table_qr').length;
    const counterPosCount = filteredOrders.filter((o) => o.source === 'pos' || o.source === 'phone').length;

    // Statuses
    const pendingCount = filteredOrders.filter((o) => o.status === 'new' || o.status === 'accepted').length;
    const preparingCount = filteredOrders.filter((o) => o.status === 'preparing').length;
    const readyCount = filteredOrders.filter((o) => o.status === 'ready' || o.status === 'out_for_delivery').length;
    const completedCount = filteredOrders.filter((o) => o.status === 'completed' || o.status === 'collected' || o.status === 'served').length;
    const cancelledCount = filteredOrders.filter((o) => o.status === 'cancelled' || o.status === 'rejected').length;

    const refundsTotal = roundMoney(
      filteredRefunds.reduce((s, r) => s + (r.amount || 0), 0)
    );

    // Payments
    const cashPayments = roundMoney(
      filteredPayments.filter((p) => p.method === 'cash').reduce((s, p) => s + p.amount, 0)
    );
    const cardPayments = roundMoney(
      filteredPayments.filter((p) => p.method === 'card' || p.method === 'eftpos').reduce((s, p) => s + p.amount, 0)
    );
    const onlinePayments = roundMoney(
      filteredPayments
        .filter((p) => p.method === 'online_stripe' || p.method === 'marketplace_prepaid')
        .reduce((s, p) => s + p.amount, 0)
    );

    const deliveryRevenue = roundMoney(validOrders.reduce((s, o) => s + (o.deliveryFee || 0), 0));
    const marketplaceCommissions = roundMoney(
      validOrders.reduce((s, o) => s + (o.marketplaceCommission || 0), 0)
    );
    const gstCollected = roundMoney(validOrders.reduce((s, o) => s + (o.gstAmount || 0), 0));
    const netRevenue = roundMoney(Math.max(0, grossSales - refundsTotal - marketplaceCommissions - gstCollected));

    // Estimated Gross Profit based strictly on admin-entered Recipe BOMs / ingredient costs (0 if not entered)
    let estimatedIngredientCost = 0;
    const itemSalesMap = new Map<string, { name: string; qty: number; revenue: number }>();

    for (const o of validOrders) {
      for (const item of o.items) {
        const prev = itemSalesMap.get(item.productId) ?? { name: item.productName, qty: 0, revenue: 0 };
        prev.qty += item.quantity;
        prev.revenue = roundMoney(prev.revenue + item.lineTotal);
        itemSalesMap.set(item.productId, prev);

        const recipe = recipes.find((r) => r.productId === item.productId);
        if (recipe) {
          const bomCost =
            recipe.ingredients.length > 0
              ? recipe.ingredients.reduce((acc, line) => {
                  const ing = ingredients.find((i) => i.id === line.ingredientId);
                  return acc + (ing ? ing.unitCost * line.quantity : 0);
                }, 0)
              : recipe.manualUnitCost ?? 0;
          estimatedIngredientCost += bomCost * item.quantity;
        }
      }
    }

    const estimatedGrossProfit = roundMoney(netRevenue - estimatedIngredientCost);

    const bestSellers = Array.from(itemSalesMap.values())
      .sort((a, b) => b.qty - a.qty)
      .slice(0, 8);

    // Hourly sales buckets (10 AM to 11 PM Brisbane)
    const hourlyBuckets = Array.from({ length: 15 }, (_, idx) => {
      const hour = idx + 9;
      return {
        hour,
        label: `${hour > 12 ? hour - 12 : hour}${hour >= 12 ? 'pm' : 'am'}`,
        sales: 0,
        orders: 0,
      };
    });
    for (const o of validOrders) {
      const hr = getBrisbaneHour(o.createdAt);
      const bucket = hourlyBuckets.find((b) => b.hour === hr);
      if (bucket) {
        bucket.sales = roundMoney(bucket.sales + o.total);
        bucket.orders += 1;
      }
    }

    // Remaining Operational Tasks (derived from live state, never fake)
    const tasks: Array<{ title: string; detail: string; actionLabel: string; target: () => void; severity: 'warn' | 'info' }> = [];
    const lowStock = ingredients.filter((i) => i.currentStock <= i.minStockLevel);
    if (lowStock.length > 0) {
      tasks.push({
        title: `${lowStock.length} ingredient(s) at or below minimum stock`,
        detail: lowStock.slice(0, 3).map((i) => i.name).join(', '),
        actionLabel: 'Open Inventory',
        target: () => setActiveSection('inventory'),
        severity: 'warn',
      });
    }
    const openShifts = cashShifts.filter((s) => s.status === 'open');
    if (openShifts.length === 0) {
      tasks.push({
        title: 'No open cash register shift',
        detail: 'Open a shift before recording cash counter sales.',
        actionLabel: 'Open Register',
        target: () => setActiveSection('cash_register'),
        severity: 'info',
      });
    }
    if (!publicSettings.abn) {
      tasks.push({
        title: 'ABN & GST registration not yet configured',
        detail: 'Enter your Australian Business Number and GST status in Settings.',
        actionLabel: 'Configure Settings',
        target: () => setActiveSection('settings'),
        severity: 'info',
      });
    }
    if (pendingCount > 0) {
      tasks.push({
        title: `${pendingCount} incoming order(s) awaiting kitchen preparation`,
        detail: 'Review and accept orders in Central Orders or KDS.',
        actionLabel: 'View Pending',
        target: () => navigateToFilteredOrders({ status: 'new' }),
        severity: 'warn',
      });
    }

    return {
      grossSales,
      totalOrders,
      avgOrderValue,
      dineInCount,
      pickupCount,
      deliveryCount,
      uberEatsCount,
      doorDashCount,
      websiteCount,
      counterPosCount,
      pendingCount,
      preparingCount,
      readyCount,
      completedCount,
      cancelledCount,
      refundsTotal,
      refundCount: filteredRefunds.length,
      cashPayments,
      cardPayments,
      onlinePayments,
      deliveryRevenue,
      marketplaceCommissions,
      gstCollected,
      netRevenue,
      estimatedGrossProfit,
      estimatedIngredientCost: roundMoney(estimatedIngredientCost),
      bestSellers,
      hourlyBuckets,
      tasks,
    };
  }, [orders, payments, refunds, recipes, ingredients, cashShifts, publicSettings, dateBounds, navigateToFilteredOrders, setActiveSection]);

  const KpiCard = ({
    label,
    value,
    sub,
    onClick,
    tone = 'default',
  }: {
    label: string;
    value: string | number;
    sub?: string;
    onClick: () => void;
    tone?: 'default' | 'navy' | 'green' | 'red' | 'amber';
  }) => {
    const toneStyles = {
      default: 'bg-white border-slate-200 hover:border-[#0B162C]/40 text-slate-900',
      navy: 'bg-[#0B162C] border-[#132347] hover:border-[#F5B700] text-white',
      green: 'bg-white border-emerald-200 hover:border-emerald-400 text-slate-900',
      red: 'bg-white border-red-200 hover:border-red-400 text-slate-900',
      amber: 'bg-white border-amber-200 hover:border-amber-400 text-slate-900',
    }[tone];

    return (
      <button
        type="button"
        onClick={onClick}
        className={`group text-left rounded-xl border p-3 sm:p-4 transition-all duration-150 min-w-0 ${toneStyles}`}
      >
        <div className="flex items-center justify-between gap-1.5">
          <span className={`text-[11px] sm:text-xs font-medium truncate ${tone === 'navy' ? 'text-slate-300' : 'text-slate-500'}`}>
            {label}
          </span>
          <ArrowUpRight className={`h-3.5 w-3.5 shrink-0 opacity-40 group-hover:opacity-100 transition ${tone === 'navy' ? 'text-[#F5B700]' : 'text-slate-600'}`} />
        </div>
        <div className={`mt-1.5 sm:mt-2 font-mono text-lg sm:text-xl font-bold tabular-nums truncate ${tone === 'navy' ? 'text-[#F5B700]' : tone === 'green' ? 'text-emerald-700' : tone === 'red' ? 'text-red-600' : ''}`}>
          {value}
        </div>
        {sub && (
          <p className={`mt-1 text-[11px] sm:text-xs truncate ${tone === 'navy' ? 'text-slate-400' : 'text-slate-500'}`}>
            {sub}
          </p>
        )}
      </button>
    );
  };

  return (
    <div className="space-y-6">
      {/* Header & Date Filter Bar */}
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-3 sm:gap-4">
        <div>
          <h1 className="font-display text-xl sm:text-2xl font-bold text-[#0B162C]">
            Operations Dashboard
          </h1>
          <p className="text-xs sm:text-sm text-slate-500 mt-0.5">
            Live figures from Firestore · {dateBounds.label} · {environment === 'test' ? 'Test Environment' : 'Production'}
          </p>
        </div>

        <div className="flex flex-col sm:flex-row sm:flex-wrap sm:items-center gap-2 max-w-full">
          <div className="flex items-center gap-1 rounded-lg bg-white p-1 border border-slate-200 overflow-x-auto no-scrollbar ios-scroll max-w-full">
            {([
              ['today', 'Today'],
              ['yesterday', 'Yesterday'],
              ['week', 'This Week'],
              ['month', 'This Month'],
              ['year', 'This Year'],
              ['custom', 'Custom'],
            ] as const).map(([key, label]) => (
              <button
                key={key}
                type="button"
                onClick={() => setDatePreset(key)}
                className={`rounded-md px-3 py-1.5 text-xs font-semibold transition whitespace-nowrap shrink-0 ${
                  datePreset === key
                    ? 'bg-[#0B162C] text-[#F5B700]'
                    : 'text-slate-600 hover:bg-slate-100'
                }`}
              >
                {label}
              </button>
            ))}
          </div>

          {datePreset === 'custom' && (
            <div className="flex flex-wrap items-center gap-2 rounded-lg border border-slate-200 bg-white px-3 py-2 text-xs">
              <Calendar className="h-3.5 w-3.5 text-slate-400 shrink-0" />
              <input
                type="date"
                value={customStart}
                onChange={(e) => setCustomStart(e.target.value)}
                className="outline-none tabular-nums bg-transparent"
              />
              <span className="text-slate-400">to</span>
              <input
                type="date"
                value={customEnd}
                onChange={(e) => setCustomEnd(e.target.value)}
                className="outline-none tabular-nums bg-transparent"
              />
            </div>
          )}
        </div>
      </div>

      {/* Primary Financial & Volume KPI Strip */}
      <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-3">
        <KpiCard
          label="Sales"
          value={formatAUD(metrics.grossSales)}
          sub={`${metrics.totalOrders} total order(s)`}
          tone="navy"
          onClick={() => navigateToFilteredOrders({})}
        />
        <KpiCard
          label="Total Orders"
          value={metrics.totalOrders}
          sub={`Avg ${formatAUD(metrics.avgOrderValue)}`}
          onClick={() => navigateToFilteredOrders({})}
        />
        <KpiCard
          label="Net Revenue"
          value={formatAUD(metrics.netRevenue)}
          sub="Excl. refunds, GST, comm."
          tone="green"
          onClick={() => setActiveSection('reports')}
        />
        <KpiCard
          label="Est. Gross Profit"
          value={formatAUD(metrics.estimatedGrossProfit)}
          sub={`Food cost ${formatAUD(metrics.estimatedIngredientCost)}`}
          onClick={() => setActiveSection('reports')}
        />
        <KpiCard
          label="GST Collected"
          value={formatAUD(metrics.gstCollected)}
          sub={publicSettings.gstRegistered ? '10% GST-inclusive' : 'GST off in settings'}
          onClick={() => setActiveSection('reports')}
        />
        <KpiCard
          label="Refunds"
          value={formatAUD(metrics.refundsTotal)}
          sub={`${metrics.refundCount} refund(s)`}
          tone={metrics.refundsTotal > 0 ? 'red' : 'default'}
          onClick={() => navigateToFilteredOrders({ status: 'refunded' })}
        />
      </div>

      {/* Order Status Pipeline (Clickable) */}
      <div>
        <h2 className="text-xs font-semibold text-slate-500 mb-2.5">Order Pipeline (Click to Filter)</h2>
        <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-5 gap-3">
          <KpiCard label="Pending" value={metrics.pendingCount} tone={metrics.pendingCount > 0 ? 'amber' : 'default'} onClick={() => navigateToFilteredOrders({ status: 'new' })} />
          <KpiCard label="Preparing" value={metrics.preparingCount} onClick={() => navigateToFilteredOrders({ status: 'preparing' })} />
          <KpiCard label="Ready / Out" value={metrics.readyCount} tone={metrics.readyCount > 0 ? 'green' : 'default'} onClick={() => navigateToFilteredOrders({ status: 'ready' })} />
          <KpiCard label="Completed" value={metrics.completedCount} onClick={() => navigateToFilteredOrders({ status: 'completed' })} />
          <KpiCard label="Cancelled / Rejected" value={metrics.cancelledCount} tone={metrics.cancelledCount > 0 ? 'red' : 'default'} onClick={() => navigateToFilteredOrders({ status: 'cancelled' })} />
        </div>
      </div>

      {/* Channels, Order Types & Payment Breakdown (All Clickable) */}
      <div className="grid lg:grid-cols-3 gap-4">
        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-sm font-bold text-[#0B162C]">Order Channels</h3>
            <ShoppingBag className="h-4 w-4 text-slate-400" />
          </div>
          <div className="grid grid-cols-2 gap-2.5">
            <KpiCard label="Counter POS" value={metrics.counterPosCount} onClick={() => navigateToFilteredOrders({ source: 'pos' })} />
            <KpiCard label="Website / QR" value={metrics.websiteCount} onClick={() => navigateToFilteredOrders({ source: 'website' })} />
            <KpiCard label="Uber Eats" value={metrics.uberEatsCount} onClick={() => navigateToFilteredOrders({ source: 'ubereats' })} />
            <KpiCard label="DoorDash" value={metrics.doorDashCount} onClick={() => navigateToFilteredOrders({ source: 'doordash' })} />
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-sm font-bold text-[#0B162C]">Service Types</h3>
            <ClipboardList className="h-4 w-4 text-slate-400" />
          </div>
          <div className="grid grid-cols-3 gap-2.5">
            <KpiCard label="Dine-In" value={metrics.dineInCount} onClick={() => navigateToFilteredOrders({ orderType: 'dine_in' })} />
            <KpiCard label="Pickup" value={metrics.pickupCount} onClick={() => navigateToFilteredOrders({ orderType: 'pickup' })} />
            <KpiCard label="Delivery" value={metrics.deliveryCount} onClick={() => navigateToFilteredOrders({ orderType: 'delivery' })} />
          </div>
          <div className="grid grid-cols-2 gap-2.5 pt-1">
            <KpiCard label="Delivery Revenue" value={formatAUD(metrics.deliveryRevenue)} onClick={() => setActiveSection('deliveries')} />
            <KpiCard label="Mkt Commissions" value={formatAUD(metrics.marketplaceCommissions)} onClick={() => setActiveSection('reports')} />
          </div>
        </div>

        <div className="rounded-xl border border-slate-200 bg-white p-5 space-y-3">
          <div className="flex items-center justify-between">
            <h3 className="font-display text-sm font-bold text-[#0B162C]">Payment Tenders</h3>
            <DollarSign className="h-4 w-4 text-slate-400" />
          </div>
          <div className="grid grid-cols-1 gap-2.5">
            <KpiCard label="Cash Payments" value={formatAUD(metrics.cashPayments)} onClick={() => setActiveSection('cash_register')} />
            <div className="grid grid-cols-2 gap-2.5">
              <KpiCard label="Card / EFTPOS" value={formatAUD(metrics.cardPayments)} onClick={() => setActiveSection('reports')} />
              <KpiCard label="Online / Prepaid" value={formatAUD(metrics.onlinePayments)} onClick={() => setActiveSection('reports')} />
            </div>
          </div>
        </div>
      </div>

      {/* Hourly Sales Chart + Best Sellers + Remaining Operational Tasks */}
      <div className="grid lg:grid-cols-12 gap-4">
        <div className="lg:col-span-7 rounded-xl border border-slate-200 bg-white p-5">
          <div className="flex items-center justify-between mb-4">
            <div>
              <h3 className="font-display text-base font-bold text-[#0B162C]">Hourly Sales (AUD)</h3>
              <p className="text-xs text-slate-500">Australia/Brisbane trading hours</p>
            </div>
            <TrendingUp className="h-4 w-4 text-slate-400" />
          </div>
          <div className="h-64 w-full">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={metrics.hourlyBuckets}>
                <CartesianGrid strokeDasharray="3 3" stroke="#E2E8F0" vertical={false} />
                <XAxis dataKey="label" tick={{ fontSize: 11, fill: '#64748B' }} axisLine={false} tickLine={false} />
                <YAxis tick={{ fontSize: 11, fill: '#64748B' }} axisLine={false} tickLine={false} tickFormatter={(v) => `$${v}`} />
                <Tooltip
                  formatter={(value: unknown) => [formatAUD(Number(value ?? 0)), 'Sales']}
                  contentStyle={{ borderRadius: 8, borderColor: '#CBD5E1', fontSize: 12 }}
                />
                <Bar dataKey="sales" fill="#0B162C" radius={[4, 4, 0, 0]} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        </div>

        <div className="lg:col-span-5 space-y-4">
          {/* Best-Selling Menu Items */}
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <div className="flex items-center justify-between mb-3">
              <h3 className="font-display text-base font-bold text-[#0B162C]">Best-Selling Items</h3>
              <button
                type="button"
                onClick={() => setActiveSection('menu')}
                className="text-xs font-semibold text-[#0B162C] hover:underline"
              >
                Manage Menu
              </button>
            </div>
            {metrics.bestSellers.length === 0 ? (
              <div className="py-6 text-center text-xs text-slate-500">
                No sales recorded in {dateBounds.label}. Create a real order in POS or switch to Test Environment to test live analytics.
              </div>
            ) : (
              <div className="divide-y divide-slate-100">
                {metrics.bestSellers.map((item, idx) => (
                  <div key={item.name} className="flex items-center justify-between py-2 text-sm">
                    <div className="flex items-center gap-2.5 min-w-0">
                      <span className="font-mono text-xs text-slate-400 w-5">{idx + 1}.</span>
                      <span className="font-medium text-slate-800 truncate">{item.name}</span>
                    </div>
                    <div className="flex items-center gap-4 shrink-0 font-mono text-xs tabular-nums">
                      <span className="text-slate-500">{item.qty} sold</span>
                      <span className="font-semibold text-[#0B162C]">{formatAUD(item.revenue)}</span>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* Remaining Operational Tasks */}
          <div className="rounded-xl border border-slate-200 bg-white p-5">
            <h3 className="font-display text-base font-bold text-[#0B162C] mb-3">
              Remaining Operational Tasks
            </h3>
            {metrics.tasks.length === 0 ? (
              <div className="flex items-center gap-2 text-xs text-emerald-700 py-3">
                <CheckCircle2 className="h-4 w-4" />
                <span>All operational checks are up to date.</span>
              </div>
            ) : (
              <div className="space-y-2.5">
                {metrics.tasks.map((t) => (
                  <div
                    key={t.title}
                    className="flex items-start justify-between gap-3 rounded-lg border border-slate-200 bg-[#F8F6F0] p-3"
                  >
                    <div className="flex items-start gap-2.5">
                      <AlertTriangle className={`h-4 w-4 shrink-0 mt-0.5 ${t.severity === 'warn' ? 'text-amber-600' : 'text-slate-500'}`} />
                      <div>
                        <p className="text-xs font-semibold text-slate-900">{t.title}</p>
                        <p className="text-xs text-slate-500 mt-0.5">{t.detail}</p>
                      </div>
                    </div>
                    <button
                      type="button"
                      onClick={t.target}
                      className="shrink-0 rounded-md bg-[#0B162C] px-2.5 py-1.5 text-xs font-semibold text-white hover:bg-[#132347]"
                    >
                      {t.actionLabel}
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
};
