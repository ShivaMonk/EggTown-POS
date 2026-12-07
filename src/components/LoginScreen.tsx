import React from 'react';
import { ArrowRight, MapPin, Phone, ShieldCheck, ShoppingBag, UtensilsCrossed } from 'lucide-react';
import { EGG_TOWN_LOGO, MENU_HERO_IMAGE } from '../data/menuSeed';
import { useApp } from '../contexts/AppContext';
import { PWAInstallButton } from './PWAInstallButton';

export const LoginScreen: React.FC = () => {
  const { signInWithGoogle, logout, userAccount, setActiveSection, publicSettings } = useApp();

  return (
    <div className="min-h-[100dvh] bg-[#0D1729] text-white flex flex-col pb-24 md:pb-12">
      {/* Clean 3-Zone Top Bar */}
      <header className="flex items-center justify-between gap-3 sm:gap-8 px-4 sm:px-6 lg:px-10 py-3.5 sm:py-4 pt-[calc(0.875rem+env(safe-area-inset-top))] border-b border-white/10">
        <span className="inline-flex items-center gap-2 sm:gap-2.5 font-display text-sm sm:text-lg font-bold tracking-tight text-white min-w-0">
          <img src={EGG_TOWN_LOGO} alt="The Egg Town Brisbane logo" className="h-8 sm:h-10 w-auto object-contain shrink-0" />
          <span className="truncate">The Egg Town Brisbane</span>
        </span>
        <nav className="hidden md:flex items-center gap-6 text-sm font-medium text-slate-300">
          <button
            type="button"
            onClick={() => setActiveSection('storefront')}
            className="hover:text-[#FFC107] transition-colors whitespace-nowrap shrink-0"
          >
            Online Menu
          </button>
          <a href="#roles" className="hover:text-[#FFC107] transition-colors whitespace-nowrap shrink-0">
            Staff Portals
          </a>
          <a href="#location" className="hover:text-[#FFC107] transition-colors whitespace-nowrap shrink-0">
            Location
          </a>
        </nav>
        <div className="flex items-center gap-2 sm:gap-3 shrink-0">
          <div className="hidden sm:block">
            <PWAInstallButton variant="header" />
          </div>
          <button
            type="button"
            onClick={() => setActiveSection('storefront')}
            className="inline-flex items-center gap-1.5 sm:gap-2 rounded-lg bg-[#FFC107] px-3 sm:px-4 py-2 text-xs sm:text-sm font-bold text-[#0D1729] hover:bg-[#FFD13B] transition whitespace-nowrap shrink-0"
          >
            <ShoppingBag className="h-4 w-4" />
            Order Online
          </button>
        </div>
      </header>

      {/* Main 2-Column Split */}
      <main className="flex-1 mx-auto w-full max-w-7xl px-4 sm:px-6 lg:px-10 py-8 sm:py-12 lg:py-16 grid lg:grid-cols-12 gap-8 lg:gap-10 items-stretch">
        {/* Left: Login & Role Access */}
        <div className="lg:col-span-6 flex flex-col justify-between space-y-8">
          <div className="space-y-5">
            <p className="text-sm font-semibold tracking-wide text-[#FFC107]">
              {publicSettings.tagline} · Coopers Plains, Brisbane
            </p>
            <h1 className="font-display text-4xl lg:text-5xl font-extrabold tracking-tight leading-[1.08] text-white">
              EggTown POS &amp; Restaurant Command Centre
            </h1>
            <p className="text-base text-slate-300 leading-relaxed max-w-xl">
              Unified touchscreen POS terminal, Kitchen Display System, floor plan, delivery dispatch,
              ingredient inventory, Australian GST receipts, and live customer online ordering — synced in real time.
            </p>
          </div>

          {/* Sign-In Card */}
          <div className="rounded-xl border border-white/15 bg-[#132347] p-6 lg:p-8 space-y-5">
            <div>
              <h2 className="font-display text-xl font-bold text-white">
                Sign in to Staff, Kitchen, Driver or Admin Portal
              </h2>
              <p className="mt-1.5 text-sm text-slate-300">
                Role-based access enforced by Firebase Authentication and Firestore Security Rules.
                New sign-ins default to Customer access until promoted by an Owner or Manager.
              </p>
            </div>

            {userAccount && userAccount.role === 'customer' && (
              <div className="rounded-lg border border-amber-400/40 bg-amber-500/15 p-3.5 text-xs text-amber-100 space-y-2">
                <p>
                  Currently signed in as <strong>{userAccount.email}</strong> (Customer account).
                  To open the Owner/Admin portal, switch to your Owner or Staff Google account.
                </p>
                <button
                  type="button"
                  onClick={logout}
                  className="text-[#FFC107] font-bold hover:underline"
                >
                  Sign out of {userAccount.email}
                </button>
              </div>
            )}

            <button
              type="button"
              onClick={signInWithGoogle}
              className="flex w-full items-center justify-center gap-3 rounded-lg bg-[#FFC107] px-5 py-3.5 text-base font-extrabold text-[#0D1729] hover:bg-[#FFD13B] transition shadow-sm"
            >
              <ShieldCheck className="h-5 w-5" />
              {userAccount && userAccount.role === 'customer'
                ? 'Switch to Owner / Staff Google Account'
                : 'Continue with Google Account'}
            </button>

            <div className="flex items-center justify-between pt-2 border-t border-white/10 text-xs text-slate-300">
              <span>Ordering takeaway or dine-in?</span>
              <button
                type="button"
                onClick={() => setActiveSection('storefront')}
                className="inline-flex items-center gap-1 font-semibold text-[#FFC107] hover:underline"
              >
                Open Customer Website <ArrowRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>

          {/* Role Directory */}
          <div id="roles" className="grid sm:grid-cols-3 gap-4 text-xs text-slate-300">
            <div className="rounded-lg border border-white/10 bg-[#0F1E3B] p-4">
              <p className="font-semibold text-white">POS &amp; Admin</p>
              <p className="mt-1 text-slate-400">Counter terminal, tables, menu, cash shifts, financial reports.</p>
            </div>
            <div className="rounded-lg border border-white/10 bg-[#0F1E3B] p-4">
              <p className="font-semibold text-white">Kitchen Display</p>
              <p className="mt-1 text-slate-400">Full-screen order tickets, live timers, spice &amp; allergy alerts.</p>
            </div>
            <div className="rounded-lg border border-white/10 bg-[#0F1E3B] p-4">
              <p className="font-semibold text-white">Delivery Portal</p>
              <p className="mt-1 text-slate-400">Assigned internal runs, navigation links, proof of delivery.</p>
            </div>
          </div>
        </div>

        {/* Right: Authentic Uploaded Restaurant Menu Visual */}
        <div className="lg:col-span-6 flex flex-col justify-between rounded-xl border border-white/15 bg-[#132347] overflow-hidden">
          <div className="relative flex-1 min-h-[340px] bg-[#091224]">
            <img
              src={MENU_HERO_IMAGE}
              alt="The Egg Town Brisbane official menu featuring Starter, Street Style, Surti Special, Chef Special, and Sides"
              referrerPolicy="no-referrer"
              className="h-full w-full object-cover"
            />
            <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-[#0B162C] via-[#0B162C]/75 to-transparent p-6">
              <div className="flex items-center gap-2 text-xs font-semibold text-[#F5B700]">
                <UtensilsCrossed className="h-4 w-4" />
                <span>38 Authentic Dishes · Starter · Street Style · Surti Special · Chef Special · Sides</span>
              </div>
              <p className="mt-1 text-sm text-slate-200">
                Menu items and AUD prices imported directly from The Egg Town Brisbane menu.
              </p>
            </div>
          </div>

          <div id="location" className="grid sm:grid-cols-2 gap-4 p-5 bg-[#0F1E3B] border-t border-white/10 text-xs text-slate-300">
            <div className="flex items-start gap-2.5">
              <MapPin className="h-4 w-4 text-[#F5B700] shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-white">Restaurant Address</p>
                <p className="mt-0.5 text-slate-400">{publicSettings.address}</p>
              </div>
            </div>
            <div className="flex items-start gap-2.5">
              <Phone className="h-4 w-4 text-[#F5B700] shrink-0 mt-0.5" />
              <div>
                <p className="font-semibold text-white">Contact &amp; Takeaway</p>
                <p className="mt-0.5 text-slate-400 tabular-nums">{publicSettings.phone} · AUD · Australia/Brisbane</p>
              </div>
            </div>
          </div>
        </div>
      </main>
    </div>
  );
};
