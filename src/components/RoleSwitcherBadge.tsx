import React, { useState } from 'react';
import { ChevronDown, ChevronUp, ShieldCheck, ShoppingBag, UserCheck } from 'lucide-react';
import { BOOTSTRAPPED_OWNER_EMAIL } from '../data/menuSeed';
import { useApp } from '../contexts/AppContext';

interface RoleSwitcherBadgeProps {
  /** 'floating' for Customer Website & Login Screen; 'inline' for Admin Portal top bar */
  variant?: 'floating' | 'inline';
}

export const RoleSwitcherBadge: React.FC<RoleSwitcherBadgeProps> = ({ variant = 'floating' }) => {
  const {
    firebaseUser,
    userAccount,
    isAnyStaff,
    isOwner,
    activeSection,
    setActiveSection,
    signInWithGoogle,
    addToast,
  } = useApp();

  const [minimized, setMinimized] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth < 768 : false
  );

  const isCustomerView = activeSection === 'storefront';
  const isOwnerPortalView = !isCustomerView && isAnyStaff;

  const handleSelectCustomer = () => {
    setActiveSection('storefront');
  };

  const handleSelectOwner = async () => {
    if (isAnyStaff) {
      setActiveSection('dashboard');
      return;
    }

    // Move to admin route so LoginScreen shows if popup is closed, then prompt Google Account Picker
    setActiveSection('dashboard');
    if (userAccount && userAccount.role === 'customer') {
      addToast(
        'info',
        `Select your Owner Google account (${BOOTSTRAPPED_OWNER_EMAIL}) to enter the Admin portal.`
      );
    }
    await signInWithGoogle();
  };

  if (variant === 'inline') {
    return (
      <div
        className="inline-flex items-center rounded-xl border border-[#0D1729]/15 bg-[#0D1729] p-0.5 sm:p-1 shadow-xs shrink-0"
        role="group"
        aria-label="Switch active role view"
      >
        <button
          type="button"
          onClick={handleSelectOwner}
          className={`inline-flex items-center gap-1 sm:gap-1.5 rounded-lg px-2 sm:px-3 py-1.5 text-[11px] sm:text-xs font-bold transition whitespace-nowrap ${
            isOwnerPortalView
              ? 'bg-[#FFC107] text-[#0D1729] shadow-xs'
              : 'text-slate-200 hover:text-white hover:bg-white/10'
          }`}
          title={isOwner ? `Owner (${userAccount?.email})` : 'Owner / Admin Portal'}
        >
          <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
          <span>Owner</span>
        </button>
        <button
          type="button"
          onClick={handleSelectCustomer}
          className={`inline-flex items-center gap-1 sm:gap-1.5 rounded-lg px-2 sm:px-3 py-1.5 text-[11px] sm:text-xs font-bold transition whitespace-nowrap ${
            isCustomerView
              ? 'bg-[#FFC107] text-[#0D1729] shadow-xs'
              : 'text-slate-200 hover:text-white hover:bg-white/10'
          }`}
          title="Switch to Customer Online Ordering Website"
        >
          <ShoppingBag className="h-3.5 w-3.5 shrink-0" />
          <span>Customer</span>
        </button>
      </div>
    );
  }

  // Floating role switcher dock (visible on Customer Website & Login Screen)
  if (minimized) {
    return (
      <div className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] md:bottom-4 left-3 md:left-4 z-30 print:hidden">
        <button
          type="button"
          onClick={() => setMinimized(false)}
          className="inline-flex items-center gap-1.5 rounded-2xl border border-[#FFC107]/50 bg-[#0D1729] px-3 py-2.5 text-xs font-bold text-white shadow-xl hover:bg-[#152440] transition"
          aria-label="Expand role switcher"
        >
          {isCustomerView ? (
            <ShoppingBag className="h-3.5 w-3.5 text-[#FFC107]" />
          ) : (
            <ShieldCheck className="h-3.5 w-3.5 text-[#FFC107]" />
          )}
          <span>{isCustomerView ? 'Customer' : 'Owner'}</span>
          <ChevronUp className="h-3.5 w-3.5 text-slate-300" />
        </button>
      </div>
    );
  }

  return (
    <div
      className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] md:bottom-4 left-3 md:left-4 z-40 print:hidden max-w-[calc(100vw-1.5rem)]"
      role="region"
      aria-label="Quick Role Switcher"
    >
      <div className="rounded-2xl border border-[#FFC107]/35 bg-[#0D1729]/95 backdrop-blur-md text-white shadow-2xl p-2 sm:p-2.5 space-y-1.5 sm:space-y-2">
        {/* Status Header */}
        <div className="flex items-center justify-between gap-3 px-1">
          <div className="flex items-center gap-1.5 min-w-0">
            <span className="h-2 w-2 rounded-full bg-emerald-400 shrink-0" aria-hidden="true" />
            <span className="text-[11px] font-bold uppercase tracking-wider text-[#FFC107] whitespace-nowrap">
              Active View: {isCustomerView ? 'Customer' : isOwnerPortalView ? 'Owner (Admin)' : 'Owner Login'}
            </span>
          </div>
          <button
            type="button"
            onClick={() => setMinimized(true)}
            className="p-0.5 rounded text-slate-400 hover:text-white hover:bg-white/10 transition"
            title="Minimize role switcher"
            aria-label="Minimize role switcher"
          >
            <ChevronDown className="h-3.5 w-3.5" />
          </button>
        </div>

        {/* 2-Role Segmented Switcher: Owner (Admin) vs Customer */}
        <div
          className="grid grid-cols-2 gap-1.5 rounded-xl bg-white/8 p-1"
          role="group"
          aria-label="Switch between Owner and Customer roles"
        >
          <button
            type="button"
            onClick={handleSelectOwner}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-extrabold transition whitespace-nowrap ${
              !isCustomerView
                ? 'bg-[#FFC107] text-[#0D1729] shadow-sm'
                : 'text-slate-200 hover:bg-white/10 hover:text-white'
            }`}
          >
            <ShieldCheck className="h-3.5 w-3.5 shrink-0" />
            <span>Owner (Admin)</span>
          </button>

          <button
            type="button"
            onClick={handleSelectCustomer}
            className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 py-2 text-xs font-extrabold transition whitespace-nowrap ${
              isCustomerView
                ? 'bg-[#FFC107] text-[#0D1729] shadow-sm'
                : 'text-slate-200 hover:bg-white/10 hover:text-white'
            }`}
          >
            <ShoppingBag className="h-3.5 w-3.5 shrink-0" />
            <span>Customer</span>
          </button>
        </div>

        {/* Signed-in identity line */}
        <div className="flex items-center justify-between gap-2 px-1 text-[11px] text-slate-300">
          {firebaseUser && userAccount ? (
            <span className="inline-flex items-center gap-1 truncate max-w-[230px]">
              <UserCheck className="h-3 w-3 text-emerald-400 shrink-0" />
              <span className="truncate">
                {userAccount.email} ({isOwner ? 'Owner' : userAccount.role})
              </span>
            </span>
          ) : (
            <span className="text-slate-400 truncate max-w-[230px]">
              Guest · Tap Owner to sign in as Admin
            </span>
          )}
        </div>
      </div>
    </div>
  );
};
