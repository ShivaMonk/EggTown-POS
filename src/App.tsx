import React, { useEffect, useMemo, useState } from 'react';
import {
  AlertCircle,
  BarChart3,
  BookOpenCheck,
  ChefHat,
  ChevronLeft,
  ChevronRight,
  ClipboardList,
  FlaskConical,
  Globe,
  LayoutDashboard,
  LogOut,
  Menu,
  Package,
  PlugZap,
  Settings,
  Shield,
  ShoppingCart,
  Store,
  Truck,
  Users,
  UtensilsCrossed,
  Wallet,
  X,
} from 'lucide-react';
import { CashRegisterView } from './components/CashRegisterView';
import { CustomersLoyaltyView } from './components/CustomersLoyaltyView';
import { DashboardView } from './components/DashboardView';
import { DeliveriesView } from './components/DeliveriesView';
import { DPAppView } from './components/DPAppView';
import { ErrorBoundary } from './components/ErrorBoundary';
import { IntegrationsView } from './components/IntegrationsView';
import { InventoryView } from './components/InventoryView';
import { KDSView } from './components/KDSView';
import { LoginScreen } from './components/LoginScreen';
import { MenuManagementView } from './components/MenuManagementView';
import { OfflineIndicator } from './components/OfflineIndicator';
import { OrdersView } from './components/OrdersView';
import { POSTerminalView } from './components/POSTerminalView';
import { PWAInstallButton } from './components/PWAInstallButton';
import { ReportsView } from './components/ReportsView';
import { RoleSwitcherBadge } from './components/RoleSwitcherBadge';
import { SettingsView } from './components/SettingsView';
import { StorefrontView } from './components/StorefrontView';
import { TablesView } from './components/TablesView';
import { UsersRolesView } from './components/UsersRolesView';
import { AppProvider, useApp } from './contexts/AppContext';
import {
  getActiveDeliveries,
  getActiveKitchenOrders,
  getPendingOrders,
} from './lib/tableSessionHelpers';
import { AppSection, UserRole } from './types';

interface NavItem {
  id: AppSection;
  label: string;
  icon: React.FC<{ className?: string }>;
  roles: UserRole[];
  badge?: number;
}

function ToastStack() {
  const { toasts, dismissToast } = useApp();
  if (toasts.length === 0) return null;
  return (
    <div className="fixed bottom-[calc(4.75rem+env(safe-area-inset-bottom))] lg:bottom-4 left-3 right-3 sm:left-auto sm:right-4 z-[60] flex flex-col gap-2 sm:max-w-sm sm:w-full pointer-events-none print:hidden">
      {toasts.map((t) => (
        <div
          key={t.id}
          className={`pointer-events-auto flex items-start justify-between gap-3 rounded-lg px-4 py-3 text-sm font-medium shadow-lg border ${
            t.type === 'success'
              ? 'bg-emerald-950 text-emerald-50 border-emerald-700'
              : t.type === 'error'
              ? 'bg-red-950 text-red-50 border-red-700'
              : t.type === 'warning'
              ? 'bg-amber-950 text-amber-50 border-amber-700'
              : 'bg-navy-950 text-white border-navy-700'
          }`}
        >
          <span>{t.message}</span>
          <button
            type="button"
            onClick={() => dismissToast(t.id)}
            className="opacity-70 hover:opacity-100 shrink-0"
            aria-label="Dismiss notification"
          >
            <X className="w-4 h-4" />
          </button>
        </div>
      ))}
    </div>
  );
}

function EggTownShell() {
  const {
    firebaseUser,
    userAccount,
    authReady,
    logout,
    role,
    isAnyStaff,
    isManagerOrOwner,
    activeSection,
    setActiveSection,
    environment,
    setEnvironment,
    orders,
    kitchenTickets,
    deliveries,
    unassignedDineInCount,
    publicSettings,
  } = useApp();

  const [sidebarCollapsed, setSidebarCollapsed] = useState(false);
  const [mobileMenuOpen, setMobileMenuOpen] = useState(false);
  const [posFullscreen, setPosFullscreen] = useState(false);

  // Auto-exit fullscreen POS when navigating away from POS, and auto-collapse sidebar on landscape tablet widths (1024–1279px) for generous 3-col POS product cards
  useEffect(() => {
    if (activeSection !== 'pos' && posFullscreen) {
      setPosFullscreen(false);
    }
    if (activeSection === 'pos' && typeof window !== 'undefined') {
      if (window.innerWidth >= 1024 && window.innerWidth < 1280) {
        setSidebarCollapsed(true);
      }
    }
  }, [activeSection, posFullscreen]);

  const pendingOrdersCount = useMemo(
    () => getPendingOrders(orders, environment).length,
    [orders, environment]
  );

  const activeKdsCount = useMemo(
    () => getActiveKitchenOrders(orders, kitchenTickets, environment).length,
    [orders, kitchenTickets, environment]
  );

  const activeDeliveriesCount = useMemo(
    () => getActiveDeliveries(deliveries, orders, environment).length,
    [deliveries, orders, environment]
  );

  const navItems: NavItem[] = useMemo(
    () => [
      {
        id: 'dashboard',
        label: 'Dashboard',
        icon: LayoutDashboard,
        roles: ['owner', 'manager', 'accounts'],
      },
      {
        id: 'pos',
        label: 'POS Terminal',
        icon: ShoppingCart,
        roles: ['owner', 'manager', 'cashier'],
        badge: unassignedDineInCount > 0 ? unassignedDineInCount : undefined,
      },
      {
        id: 'orders',
        label: 'Orders',
        icon: ClipboardList,
        roles: ['owner', 'manager', 'cashier', 'accounts'],
        badge: pendingOrdersCount > 0 ? pendingOrdersCount : undefined,
      },
      {
        id: 'kds',
        label: 'Kitchen Display',
        icon: ChefHat,
        roles: ['owner', 'manager', 'cashier', 'kitchen'],
        badge: activeKdsCount > 0 ? activeKdsCount : undefined,
      },
      {
        id: 'tables',
        label: 'Tables & QR',
        icon: UtensilsCrossed,
        roles: ['owner', 'manager', 'cashier'],
        badge: unassignedDineInCount > 0 ? unassignedDineInCount : undefined,
      },
      {
        id: 'menu',
        label: 'Menu (38 Items)',
        icon: BookOpenCheck,
        roles: ['owner', 'manager', 'cashier'],
      },
      {
        id: 'deliveries',
        label: 'Delivery Dispatch',
        icon: Truck,
        roles: ['owner', 'manager', 'cashier'],
        badge: activeDeliveriesCount > 0 ? activeDeliveriesCount : undefined,
      },
      {
        id: 'driver_portal',
        label: 'DP App (Driver)',
        icon: Truck,
        roles: ['owner', 'manager', 'driver'],
        badge: activeDeliveriesCount > 0 ? activeDeliveriesCount : undefined,
      },
      {
        id: 'inventory',
        label: 'Inventory & BOM',
        icon: Package,
        roles: ['owner', 'manager', 'kitchen', 'accounts'],
      },
      {
        id: 'customers',
        label: 'Customers & Coupons',
        icon: Users,
        roles: ['owner', 'manager', 'cashier', 'accounts'],
      },
      {
        id: 'reports',
        label: 'Financial Reports',
        icon: BarChart3,
        roles: ['owner', 'manager', 'accounts'],
      },
      {
        id: 'cash_register',
        label: 'Cash Register',
        icon: Wallet,
        roles: ['owner', 'manager', 'cashier', 'accounts'],
      },
      {
        id: 'users',
        label: 'Users & Audit',
        icon: Shield,
        roles: ['owner', 'manager'],
      },
      {
        id: 'integrations',
        label: 'Integrations',
        icon: PlugZap,
        roles: ['owner', 'manager'],
      },
      {
        id: 'settings',
        label: 'Settings',
        icon: Settings,
        roles: ['owner', 'manager'],
      },
    ],
    [pendingOrdersCount, activeKdsCount, activeDeliveriesCount, unassignedDineInCount]
  );

  const visibleNav = useMemo(
    () => navItems.filter((item) => item.roles.includes(role)),
    [navItems, role]
  );

  // Top 4 most-used quick tabs for the iPhone/mobile admin bottom bar (+ "More" drawer button)
  const mobileQuickTabs = useMemo(() => {
    const priorityOrder: AppSection[] = [
      'dashboard',
      'pos',
      'orders',
      'kds',
      'driver_portal',
      'menu',
      'tables',
      'deliveries',
      'inventory',
      'reports',
    ];
    const picked: NavItem[] = [];
    for (const id of priorityOrder) {
      const found = visibleNav.find((n) => n.id === id);
      if (found) picked.push(found);
      if (picked.length >= 4) break;
    }
    return picked;
  }, [visibleNav]);

  // Loading auth state
  if (!authReady) {
    return (
      <div className="min-h-screen bg-[#0B162C] flex flex-col items-center justify-center text-white gap-4">
        <div className="w-12 h-12 rounded-full border-4 border-[#F5B700]/30 border-t-[#F5B700] animate-spin" />
        <div className="text-center">
          <div className="font-display text-xl font-bold tracking-tight">The Egg Town Brisbane</div>
          <div className="text-xs text-slate-400 mt-1">Connecting to EggTown POS...</div>
        </div>
      </div>
    );
  }

  // Public customer storefront (accessible both logged-out and logged-in)
  if (activeSection === 'storefront') {
    return (
      <>
        <StorefrontView />
        <RoleSwitcherBadge variant="floating" />
        <ToastStack />
        <OfflineIndicator />
      </>
    );
  }

  // Unauthenticated OR customer-role user opening staff/admin portal -> Show Staff Login / Account Switch Screen
  if (!firebaseUser || !userAccount || userAccount.role === 'customer') {
    return (
      <>
        <LoginScreen />
        <RoleSwitcherBadge variant="floating" />
        <ToastStack />
        <OfflineIndicator />
      </>
    );
  }

  // Deactivated staff account guard
  if (!isAnyStaff) {
    return (
      <div className="min-h-screen bg-cream-50 flex items-center justify-center p-6">
        <div className="bg-white border border-slate-200 rounded-xl p-8 max-w-md w-full text-center space-y-4 shadow-sm">
          <AlertCircle className="w-10 h-10 text-red-600 mx-auto" />
          <h1 className="text-lg font-bold text-navy-950 font-display">Staff Account Inactive</h1>
          <p className="text-sm text-slate-600">
            Your account ({userAccount.email}) is currently marked as <strong>{userAccount.status}</strong>. Please contact the restaurant Owner or Manager.
          </p>
          <div className="flex justify-center gap-3 pt-2">
            <button
              onClick={() => setActiveSection('storefront')}
              className="px-4 py-2 text-xs font-semibold rounded-lg border border-slate-300 text-navy-950 hover:bg-slate-50"
            >
              View Customer Menu
            </button>
            <button
              onClick={logout}
              className="px-4 py-2 text-xs font-semibold rounded-lg bg-navy-950 text-white hover:bg-navy-900"
            >
              Sign Out
            </button>
          </div>
        </div>
      </div>
    );
  }

  const currentNav = visibleNav.find((n) => n.id === activeSection) || visibleNav[0];
  const resolvedSection: AppSection = currentNav ? currentNav.id : 'pos';

  const renderSection = () => {
    switch (resolvedSection) {
      case 'dashboard':
        return <DashboardView />;
      case 'pos':
        return (
          <POSTerminalView
            sidebarCollapsed={sidebarCollapsed}
            onToggleSidebar={() => setSidebarCollapsed((c) => !c)}
            isFullscreen={posFullscreen}
            onToggleFullscreen={() => setPosFullscreen((f) => !f)}
          />
        );
      case 'orders':
        return <OrdersView />;
      case 'kds':
        return <KDSView />;
      case 'tables':
        return <TablesView />;
      case 'menu':
        return <MenuManagementView />;
      case 'deliveries':
        return <DeliveriesView portalMode={false} />;
      case 'driver_portal':
        return <DPAppView />;
      case 'inventory':
        return <InventoryView />;
      case 'customers':
        return <CustomersLoyaltyView />;
      case 'reports':
        return <ReportsView />;
      case 'cash_register':
        return <CashRegisterView />;
      case 'users':
        return <UsersRolesView />;
      case 'integrations':
        return <IntegrationsView />;
      case 'settings':
        return <SettingsView />;
      default:
        return <DashboardView />;
    }
  };

  const isPosActive = resolvedSection === 'pos';
  const hideChromeForPos = isPosActive && posFullscreen;

  return (
    <div
      className={`min-h-[100dvh] bg-[#FFF8ED] text-[#0D1729] flex print:block print:min-h-0 print:bg-white ${
        isPosActive ? 'lg:h-[100dvh] lg:overflow-hidden' : ''
      }`}
    >
      {/* Desktop Collapsible Dark Navy Sidebar */}
      <aside
        className={`${
          hideChromeForPos ? 'hidden' : 'hidden lg:flex'
        } flex-col bg-[#0D1729] text-white shrink-0 transition-all duration-200 border-r border-white/10 print:hidden ${
          sidebarCollapsed ? 'w-20' : 'w-64'
        }`}
      >
        {/* Brand Header */}
        <div className="h-16 px-4 flex items-center justify-between border-b border-white/10">
          {!sidebarCollapsed && (
            <div className="min-w-0">
              <div className="font-display font-bold text-base tracking-tight text-white truncate">
                EggTown POS
              </div>
              <div className="text-[11px] text-[#F5B700] truncate">
                {publicSettings.tagline}
              </div>
            </div>
          )}
          <button
            type="button"
            onClick={() => setSidebarCollapsed((c) => !c)}
            className="p-1.5 rounded-lg text-slate-300 hover:bg-white/10 hover:text-white mx-auto lg:mx-0"
            title={sidebarCollapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            {sidebarCollapsed ? <ChevronRight className="w-4 h-4" /> : <ChevronLeft className="w-4 h-4" />}
          </button>
        </div>

        {/* Navigation Items */}
        <nav className="flex-1 overflow-y-auto py-3 px-2.5 space-y-1">
          {visibleNav.map((item) => {
            const Icon = item.icon;
            const active = resolvedSection === item.id;
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveSection(item.id)}
                title={sidebarCollapsed ? item.label : undefined}
                className={`w-full flex items-center justify-between gap-2.5 px-3 py-2.5 rounded-lg text-sm font-medium transition-colors ${
                  active
                    ? 'bg-[#F5B700] text-[#0B162C] font-bold'
                    : 'text-slate-300 hover:bg-white/10 hover:text-white'
                }`}
              >
                <span className="flex items-center gap-3 min-w-0">
                  <Icon className="w-4 h-4 shrink-0" />
                  {!sidebarCollapsed && <span className="truncate">{item.label}</span>}
                </span>
                {!sidebarCollapsed && item.badge ? (
                  <span
                    className={`px-1.5 py-0.5 text-[11px] font-bold rounded tabular-nums ${
                      active ? 'bg-[#0B162C] text-[#F5B700]' : 'bg-[#F5B700] text-[#0B162C]'
                    }`}
                  >
                    {item.badge}
                  </span>
                ) : null}
              </button>
            );
          })}
        </nav>

        {/* Sidebar Footer */}
        <div className="p-3 border-t border-white/10 space-y-2">
          {!sidebarCollapsed && <PWAInstallButton variant="sidebar" />}
          <button
            type="button"
            onClick={() => setActiveSection('storefront')}
            className="w-full flex items-center justify-center gap-2 px-3 py-2 rounded-lg text-xs font-semibold bg-white/10 text-slate-200 hover:bg-white/15 hover:text-white"
            title="Customer Ordering Website"
          >
            <Globe className="w-3.5 h-3.5 shrink-0" />
            {!sidebarCollapsed && <span>Online Ordering Site</span>}
          </button>
          <div className="pt-2 border-t border-white/10 flex items-center justify-between gap-2">
            {!sidebarCollapsed && (
              <div className="min-w-0">
                <div className="text-xs font-semibold text-white truncate">
                  {userAccount.displayName}
                </div>
                <div className="text-[11px] uppercase tracking-wide text-slate-400">
                  {userAccount.role}
                </div>
              </div>
            )}
            <button
              type="button"
              onClick={logout}
              className="p-2 rounded-lg text-slate-300 hover:bg-red-500/20 hover:text-red-300 shrink-0 mx-auto lg:mx-0"
              title="Sign Out"
            >
              <LogOut className="w-4 h-4" />
            </button>
          </div>
        </div>
      </aside>

      {/* Mobile Navigation Drawer (iPhone Safe-Area & 100dvh) */}
      {mobileMenuOpen && (
        <div className="fixed inset-0 z-50 lg:hidden flex">
          <div className="w-[82vw] max-w-xs bg-[#0B162C] text-white flex flex-col h-[100dvh] shadow-2xl pt-safe pb-safe">
            <div className="h-14 px-4 flex items-center justify-between border-b border-white/10 shrink-0">
              <div className="min-w-0">
                <div className="font-display font-bold text-base text-white truncate">EggTown POS</div>
                <div className="text-[11px] text-[#F5B700] truncate">
                  {userAccount.displayName} · <span className="uppercase">{userAccount.role}</span>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setMobileMenuOpen(false)}
                className="h-10 w-10 flex items-center justify-center rounded-lg text-slate-300 hover:text-white hover:bg-white/10 shrink-0"
                aria-label="Close navigation menu"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            {/* Mobile Environment Switcher inside Drawer */}
            {isManagerOrOwner && (
              <div className="px-3 py-2.5 border-b border-white/10 shrink-0">
                <p className="text-[10px] font-bold uppercase tracking-wider text-slate-400 mb-1.5">
                  Workspace Mode
                </p>
                <div className="grid grid-cols-2 gap-1.5 rounded-lg bg-white/10 p-1 text-xs font-bold">
                  <button
                    type="button"
                    onClick={() => setEnvironment('production')}
                    className={`py-2 rounded-md transition-colors ${
                      environment === 'production'
                        ? 'bg-[#F5B700] text-[#0B162C]'
                        : 'text-slate-200 hover:bg-white/10'
                    }`}
                  >
                    Production
                  </button>
                  <button
                    type="button"
                    onClick={() => setEnvironment('test')}
                    className={`inline-flex items-center justify-center gap-1 py-2 rounded-md transition-colors ${
                      environment === 'test'
                        ? 'bg-amber-400 text-[#0B162C]'
                        : 'text-slate-200 hover:bg-white/10'
                    }`}
                  >
                    <FlaskConical className="w-3.5 h-3.5" /> Test Mode
                  </button>
                </div>
              </div>
            )}

            <nav className="flex-1 overflow-y-auto ios-scroll py-2.5 px-3 space-y-1">
              {visibleNav.map((item) => {
                const Icon = item.icon;
                const active = resolvedSection === item.id;
                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      setActiveSection(item.id);
                      setMobileMenuOpen(false);
                    }}
                    className={`w-full min-h-[44px] flex items-center justify-between px-3.5 py-2.5 rounded-xl text-sm font-medium transition ${
                      active
                        ? 'bg-[#F5B700] text-[#0B162C] font-bold'
                        : 'text-slate-200 hover:bg-white/10 active:bg-white/15'
                    }`}
                  >
                    <span className="flex items-center gap-3 min-w-0">
                      <Icon className="w-4 h-4 shrink-0" />
                      <span className="truncate">{item.label}</span>
                    </span>
                    {item.badge ? (
                      <span
                        className={`px-2 py-0.5 text-xs font-bold rounded-full tabular-nums ${
                          active ? 'bg-[#0B162C] text-[#F5B700]' : 'bg-[#F5B700] text-[#0B162C]'
                        }`}
                      >
                        {item.badge}
                      </span>
                    ) : null}
                  </button>
                );
              })}
            </nav>

            <div className="p-3 border-t border-white/10 space-y-2 shrink-0">
              <PWAInstallButton variant="sidebar" />
              <button
                type="button"
                onClick={() => {
                  setActiveSection('storefront');
                  setMobileMenuOpen(false);
                }}
                className="w-full min-h-[44px] flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl text-xs font-bold bg-white/10 text-white active:bg-white/20"
              >
                <Globe className="w-4 h-4 text-[#F5B700]" /> Customer Online Ordering Site
              </button>
              <button
                type="button"
                onClick={logout}
                className="w-full min-h-[44px] flex items-center justify-center gap-2 px-3 py-2.5 rounded-xl text-xs font-bold bg-red-600/20 text-red-200 active:bg-red-600/30"
              >
                <LogOut className="w-4 h-4" /> Sign Out
              </button>
            </div>
          </div>
          <button
            type="button"
            aria-label="Close menu backdrop"
            className="flex-1 bg-black/55 backdrop-blur-[1px]"
            onClick={() => setMobileMenuOpen(false)}
          />
        </div>
      )}

      {/* Main Content Area */}
      <div className={`flex-1 flex flex-col min-w-0 ${isPosActive ? 'lg:min-h-0' : ''}`}>
        {/* Top Utility Header (Responsive & iPhone Notch Safe) */}
        {!hideChromeForPos && (
        <header className="bg-white/95 backdrop-blur-md border-b border-slate-200 sticky top-0 z-30 pt-safe print:hidden shrink-0">
          <div className="h-14 sm:h-16 px-3 sm:px-4 lg:px-6 flex items-center justify-between gap-2 sm:gap-4">
            <div className="flex items-center gap-2 sm:gap-3 min-w-0 flex-1">
              <button
                type="button"
                onClick={() => setMobileMenuOpen(true)}
                className="lg:hidden h-10 w-10 flex items-center justify-center rounded-xl text-navy-950 hover:bg-slate-100 active:bg-slate-200 shrink-0"
                aria-label="Open admin menu"
              >
                <Menu className="w-5 h-5" />
              </button>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <Store className="w-4 h-4 text-[#F5B700] hidden sm:block shrink-0" />
                  <span className="font-display font-bold text-navy-950 text-sm sm:text-base truncate">
                    {currentNav?.label || 'EggTown POS'}
                  </span>
                </div>
                <div className="text-[11px] text-slate-500 hidden sm:block truncate">
                  {publicSettings.restaurantName} · Coopers Plains, QLD 4108
                </div>
              </div>
            </div>

            <div className="flex items-center gap-1.5 sm:gap-2.5 shrink-0">
              {/* Compact Mobile Prod/Test Toggle (< sm) */}
              {isManagerOrOwner && (
                <button
                  type="button"
                  onClick={() =>
                    setEnvironment(environment === 'production' ? 'test' : 'production')
                  }
                  className={`sm:hidden inline-flex items-center gap-1 rounded-lg px-2 py-1.5 text-[11px] font-bold border transition ${
                    environment === 'test'
                      ? 'bg-amber-400 border-amber-500 text-[#0B162C]'
                      : 'bg-slate-100 border-slate-200 text-[#0B162C]'
                  }`}
                  title="Tap to switch between Production and Test environment"
                >
                  <FlaskConical className="w-3 h-3 shrink-0" />
                  <span>{environment === 'test' ? 'Test' : 'Live'}</span>
                </button>
              )}

              {/* Full Desktop/Tablet Production vs Test Switcher (sm+) */}
              {isManagerOrOwner ? (
                <div className="hidden sm:inline-flex items-center rounded-lg border border-slate-200 bg-slate-100 p-0.5 text-xs font-semibold">
                  <button
                    type="button"
                    onClick={() => setEnvironment('production')}
                    className={`px-2.5 py-1 rounded-md transition-colors ${
                      environment === 'production'
                        ? 'bg-[#0B162C] text-white'
                        : 'text-slate-600 hover:text-navy-950'
                    }`}
                  >
                    Production
                  </button>
                  <button
                    type="button"
                    onClick={() => setEnvironment('test')}
                    className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md transition-colors ${
                      environment === 'test'
                        ? 'bg-amber-500 text-navy-950'
                        : 'text-slate-600 hover:text-navy-950'
                    }`}
                  >
                    <FlaskConical className="w-3 h-3" /> Test
                  </button>
                </div>
              ) : environment === 'test' ? (
                <span className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-bold rounded bg-amber-100 text-amber-900">
                  <FlaskConical className="w-3 h-3" /> TEST
                </span>
              ) : null}

              <div className="hidden md:block">
                <PWAInstallButton variant="header" />
              </div>

              <RoleSwitcherBadge variant="inline" />
            </div>
          </div>
        </header>
        )}

        {/* Test Environment Isolation Banner */}
        {environment === 'test' && (
          <div className="bg-amber-400 text-navy-950 px-3 sm:px-4 py-1.5 text-[11px] sm:text-xs font-bold flex items-center justify-center gap-2 text-center shrink-0 print:hidden">
            <FlaskConical className="w-4 h-4 shrink-0" />
            <span>
              TEST MODE ACTIVE — Completely separate from Production orders &amp; reports.
            </span>
          </div>
        )}

        {/* Active Workspace View */}
        <main
          className={
            isPosActive
              ? `flex-1 min-h-0 flex flex-col ${
                  hideChromeForPos
                    ? 'p-2 sm:p-3 h-[100dvh] overflow-y-auto lg:overflow-hidden'
                    : 'p-2.5 sm:p-3 lg:p-4 pb-[calc(6.5rem+env(safe-area-inset-bottom))] lg:pb-4 lg:overflow-hidden'
                } print:p-0 print:pb-0 print:overflow-visible`
              : 'flex-1 p-3 sm:p-4 lg:p-6 pb-[calc(5.25rem+env(safe-area-inset-bottom))] lg:pb-6 overflow-x-hidden print:p-0 print:pb-0 print:overflow-visible'
          }
        >
          {renderSection()}
        </main>
      </div>

      {/* Native-Style Mobile Admin Bottom Tab Bar (iPhone Safe-Area Ready) */}
      {!hideChromeForPos && (
      <nav
        aria-label="Mobile admin navigation"
        className="lg:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 pb-safe shadow-[0_-4px_16px_rgba(11,22,44,0.08)] print:hidden"
      >
        <div className="grid grid-cols-5 h-16 px-1">
          {mobileQuickTabs.map((item) => {
            const Icon = item.icon;
            const active = resolvedSection === item.id;
            const shortLabel =
              item.id === 'dashboard'
                ? 'Home'
                : item.id === 'pos'
                ? 'POS'
                : item.id === 'orders'
                ? 'Orders'
                : item.id === 'kds'
                ? 'Kitchen'
                : item.id === 'driver_portal'
                ? 'DP App'
                : item.id === 'menu'
                ? 'Menu'
                : item.label.split(' ')[0];
            return (
              <button
                key={item.id}
                type="button"
                onClick={() => setActiveSection(item.id)}
                className={`relative flex flex-col items-center justify-center gap-0.5 rounded-xl transition ${
                  active ? 'text-[#0B162C]' : 'text-slate-500 active:text-[#0B162C]'
                }`}
              >
                <span
                  className={`relative flex items-center justify-center h-7 w-11 rounded-full transition ${
                    active ? 'bg-[#F5B700] text-[#0B162C]' : ''
                  }`}
                >
                  <Icon className="w-4 h-4" />
                  {item.badge ? (
                    <span className="absolute -top-1 -right-1 min-w-[16px] h-4 px-1 rounded-full bg-red-600 text-white text-[10px] font-extrabold flex items-center justify-center tabular-nums">
                      {item.badge > 99 ? '99+' : item.badge}
                    </span>
                  ) : null}
                </span>
                <span className={`text-[10px] leading-tight truncate max-w-full px-1 ${active ? 'font-extrabold' : 'font-medium'}`}>
                  {shortLabel}
                </span>
              </button>
            );
          })}

          <button
            type="button"
            onClick={() => setMobileMenuOpen(true)}
            className={`flex flex-col items-center justify-center gap-0.5 rounded-xl transition ${
              !mobileQuickTabs.some((t) => t.id === resolvedSection)
                ? 'text-[#0B162C]'
                : 'text-slate-500 active:text-[#0B162C]'
            }`}
          >
            <span
              className={`flex items-center justify-center h-7 w-11 rounded-full ${
                !mobileQuickTabs.some((t) => t.id === resolvedSection)
                  ? 'bg-[#F5B700] text-[#0B162C]'
                  : ''
              }`}
            >
              <Menu className="w-4 h-4" />
            </span>
            <span className="text-[10px] leading-tight font-semibold">More</span>
          </button>
        </div>
      </nav>
      )}

      <ToastStack />
      <OfflineIndicator />
    </div>
  );
}

export default function App() {
  return (
    <ErrorBoundary>
      <AppProvider>
        <EggTownShell />
      </AppProvider>
    </ErrorBoundary>
  );
}
