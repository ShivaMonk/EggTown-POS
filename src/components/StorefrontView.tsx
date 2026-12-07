import React, { useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowLeft,
  ArrowRight,
  Award,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  Clock,
  ExternalLink,
  Flame,
  Gift,
  Info,
  LogOut,
  MapPin,
  Menu as MenuIcon,
  Minus,
  Navigation,
  Phone,
  Plus,
  RotateCcw,
  Search,
  ShieldCheck,
  ShoppingBag,
  SlidersHorizontal,
  Sparkles,
  Store,
  Tag,
  Trash2,
  Truck,
  User,
  UtensilsCrossed,
  X,
} from 'lucide-react';
import { doc, serverTimestamp, setDoc } from 'firebase/firestore';
import { EGG_TOWN_LOGO } from '../data/menuSeed';
import { useApp } from '../contexts/AppContext';
import {
  calculateOrderTotals,
  evaluateCoupon,
  formatAUD,
  formatBrisbaneDateTime,
  generateId,
  roundMoney,
} from '../lib/calculations';
import { db } from '../lib/firebase';
import { cleanPayload, createOrderAtomic, recordOrderPayment } from '../lib/firestoreOps';
import { MenuProduct, Order, OrderItem, SelectedAddon, SpiceLevel } from '../types';
import { PWAInstallButton } from './PWAInstallButton';

interface BrisbaneOpenStatus {
  isOpen: boolean;
  label: string;
  sublabel: string;
  todayName: string;
}

function getBrisbaneOpenStatus(
  openingHours: Record<string, { open: string; close: string; closed: boolean }> | undefined,
  paused?: boolean
): BrisbaneOpenStatus {
  const now = new Date();
  let weekday = 'Monday';
  let nowMins = 12 * 60;
  try {
    const parts = new Intl.DateTimeFormat('en-AU', {
      timeZone: 'Australia/Brisbane',
      weekday: 'long',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).formatToParts(now);

    weekday = parts.find((p) => p.type === 'weekday')?.value || 'Monday';
    const hour = parseInt(parts.find((p) => p.type === 'hour')?.value || '12', 10);
    const minute = parseInt(parts.find((p) => p.type === 'minute')?.value || '0', 10);
    nowMins = (hour === 24 ? 0 : hour) * 60 + minute;
  } catch {
    // fallback defaults
  }

  if (paused) {
    return {
      isOpen: false,
      label: 'Temporarily Paused',
      sublabel: 'Online orders paused',
      todayName: weekday,
    };
  }

  const todayHours = openingHours?.[weekday];
  if (!todayHours || todayHours.closed) {
    return {
      isOpen: false,
      label: 'Closed Now',
      sublabel: `Closed ${weekday}`,
      todayName: weekday,
    };
  }

  const [openH, openM] = todayHours.open.split(':').map((v) => parseInt(v, 10) || 0);
  const [closeH, closeM] = todayHours.close.split(':').map((v) => parseInt(v, 10) || 0);
  const openMins = openH * 60 + openM;
  const closeMins = closeH * 60 + closeM;

  if (nowMins >= openMins && nowMins < closeMins) {
    return {
      isOpen: true,
      label: 'Open Now',
      sublabel: `Until ${todayHours.close}`,
      todayName: weekday,
    };
  }
  if (nowMins < openMins) {
    return {
      isOpen: false,
      label: 'Closed Now',
      sublabel: `Opens ${todayHours.open}`,
      todayName: weekday,
    };
  }
  return {
    isOpen: false,
    label: 'Closed Now',
    sublabel: `Opens tomorrow`,
    todayName: weekday,
  };
}


interface DishCardProps {
  product: MenuProduct;
  qtyInCart: number;
  soldCount?: number;
  darkSurface?: boolean;
  onQuickAdd: (product: MenuProduct) => void;
  onDecrement: (productId: string) => void;
  onCustomize: (product: MenuProduct) => void;
}

const RestaurantDishCard: React.FC<DishCardProps> = ({
  product,
  qtyInCart,
  soldCount,
  darkSurface = false,
  onQuickAdd,
  onDecrement,
  onCustomize,
}) => {
  const [imgFailed, setImgFailed] = useState(false);
  const webPrice = product.channelPrices?.website ?? product.price;
  const fallbackSrc = `/images/menu/${product.id}.webp`;
  const resolvedImg = !imgFailed && product.imageUrl ? product.imageUrl : fallbackSrc;

  return (
    <article
      className={`group rounded-2xl overflow-hidden flex flex-col justify-between transition-all duration-200 hover:-translate-y-0.5 ${
        darkSurface
          ? 'bg-[#13213B] border border-white/10 hover:border-[#FFC107]/40 hover:shadow-xl'
          : 'bg-white border border-[#0D1729]/8 shadow-xs hover:shadow-lg hover:border-[#0D1729]/15'
      } ${!product.available ? 'opacity-65' : ''}`}
    >
      {/* Dish Photography */}
      <div>
        <div className="relative aspect-[4/3] w-full overflow-hidden bg-[#162238]">
          <img
            src={resolvedImg}
            alt={product.imageAlt || `${product.name} — The Egg Town Brisbane`}
            loading="lazy"
            decoding="async"
            referrerPolicy="no-referrer"
            onError={() => setImgFailed(true)}
            className="h-full w-full object-cover transition-transform duration-300 ease-out group-hover:scale-105"
          />

          {/* Subtle warm scrim at bottom-right/top-right only when overlay tag exists */}
          {(product.isHot || product.isNew) && (
            <div className="absolute top-2.5 right-2.5 flex items-center gap-1.5">
              {product.isHot && (
                <span className="inline-flex items-center gap-1 rounded-md bg-[#B91C1C] px-2 py-0.5 text-[10px] font-bold tracking-wide text-white shadow-sm">
                  <Flame className="h-3 w-3 fill-current" />
                  Spicy
                </span>
              )}
              {product.isNew && (
                <span className="rounded-md bg-[#FFC107] px-2 py-0.5 text-[10px] font-extrabold tracking-wide text-[#0D1729] shadow-sm">
                  New
                </span>
              )}
            </div>
          )}

          {!product.available && (
            <div className="absolute inset-0 bg-[#0D1729]/65 flex items-center justify-center">
              <span className="rounded-md bg-white px-3 py-1 text-xs font-extrabold uppercase tracking-wider text-[#0D1729]">
                Sold Out
              </span>
            </div>
          )}
        </div>

        {/* Dish Details */}
        <div className="p-3.5 sm:p-4 pb-2.5">
          <div className="flex items-start justify-between gap-2">
            <h3
              className={`font-display text-sm sm:text-base font-bold leading-snug line-clamp-2 ${
                darkSurface ? 'text-white' : 'text-[#0D1729]'
              }`}
            >
              {product.name}
            </h3>
            <span
              className={`font-mono text-sm sm:text-[15px] font-extrabold tabular-nums shrink-0 ${
                darkSurface ? 'text-[#FFC107]' : 'text-[#0D1729]'
              }`}
            >
              {formatAUD(webPrice)}
            </span>
          </div>

          {/* Short description if set by admin, otherwise clean unboxed category & prep metadata */}
          {product.description ? (
            <p
              className={`mt-1.5 text-xs leading-relaxed line-clamp-2 ${
                darkSurface ? 'text-slate-300' : 'text-slate-600'
              }`}
            >
              {product.description}
            </p>
          ) : (
            <p
              className={`mt-1.5 text-[11px] sm:text-xs ${
                darkSurface ? 'text-slate-400' : 'text-slate-500'
              }`}
            >
              {product.categoryName.charAt(0) + product.categoryName.slice(1).toLowerCase()}
              <span aria-hidden="true"> · </span>
              Freshly cooked (~{product.prepTimeMins ?? 14} min)
              {soldCount != null && soldCount > 0 ? ` · ${soldCount} ordered` : ''}
            </p>
          )}

          {product.description && (
            <p
              className={`mt-1.5 text-[11px] tabular-nums ${
                darkSurface ? 'text-slate-400' : 'text-slate-500'
              }`}
            >
              ~{product.prepTimeMins ?? 14} min prep
              {soldCount != null && soldCount > 0 ? ` · ${soldCount} ordered` : ''}
            </p>
          )}

          {product.allergensVerified && product.allergens && (
            <p className="mt-1 text-[10px] font-medium text-[#F59E0B]">
              Allergens: {product.allergens}
            </p>
          )}
        </div>
      </div>

      {/* Actions: Customise + Yellow Add to Bag or Quantity Selector */}
      <div className="px-3.5 sm:px-4 pb-3.5 sm:pb-4 pt-2 flex items-center gap-2">
        {product.available && (
          <button
            type="button"
            onClick={() => onCustomize(product)}
            title="Customise spice and add-ons"
            className={`inline-flex items-center justify-center gap-1 rounded-xl px-2.5 sm:px-3 py-2.5 text-[11px] sm:text-xs font-semibold transition shrink-0 ${
              darkSurface
                ? 'border border-white/15 bg-white/5 text-slate-200 hover:bg-white/15'
                : 'border border-[#0D1729]/15 bg-[#FFF8ED] text-[#0D1729] hover:border-[#0D1729]/35 hover:bg-[#FFC107]/15'
            }`}
          >
            <SlidersHorizontal className="h-3.5 w-3.5" />
            <span className="hidden sm:inline">Customise</span>
          </button>
        )}

        {!product.available ? (
          <button
            type="button"
            disabled
            className="flex-1 rounded-xl bg-slate-200 py-2.5 text-xs font-bold text-slate-500 cursor-not-allowed"
          >
            Sold Out
          </button>
        ) : qtyInCart > 0 ? (
          <div className="flex-1 flex items-center justify-between rounded-xl bg-[#0D1729] px-1.5 py-1 text-white border border-[#FFC107]/30">
            <button
              type="button"
              onClick={() => onDecrement(product.id)}
              aria-label={`Remove one ${product.name}`}
              className="h-8 w-8 rounded-lg bg-white/10 hover:bg-white/20 flex items-center justify-center transition"
            >
              <Minus className="h-3.5 w-3.5 text-[#FFC107]" />
            </button>
            <span className="font-mono text-xs sm:text-sm font-extrabold tabular-nums px-1">
              {qtyInCart}
            </span>
            <button
              type="button"
              onClick={() => onQuickAdd(product)}
              aria-label={`Add one more ${product.name}`}
              className="h-8 w-8 rounded-lg bg-[#FFC107] text-[#0D1729] hover:bg-[#F59E0B] flex items-center justify-center transition"
            >
              <Plus className="h-3.5 w-3.5 stroke-[2.5]" />
            </button>
          </div>
        ) : (
          <button
            type="button"
            onClick={() => onQuickAdd(product)}
            className="flex-1 inline-flex items-center justify-center gap-1 rounded-xl bg-[#FFC107] py-2.5 px-3 text-xs font-extrabold text-[#0D1729] hover:bg-[#F59E0B] active:scale-[0.98] transition shadow-xs whitespace-nowrap"
          >
            <Plus className="h-3.5 w-3.5 stroke-[2.5]" />
            <span>Add to Bag</span>
          </button>
        )}
      </div>
    </article>
  );
};

export const StorefrontView: React.FC = () => {
  const {
    categories,
    products,
    modifiers,
    coupons,
    orders,
    customers,
    publicSettings,
    firebaseUser,
    userAccount,
    isAnyStaff,
    signInWithGoogle,
    logout,
    setActiveSection,
    environment,
    addToast,
  } = useApp();

  // Detect Table QR query parameters (?table=T1&tid=...&token=...)
  const qrParams = useMemo(() => {
    if (typeof window === 'undefined') return { table: '', tid: '', token: '' };
    const p = new URLSearchParams(window.location.search);
    return {
      table: (p.get('table') || '').trim(),
      tid: (p.get('tid') || '').trim(),
      token: (p.get('token') || '').trim(),
    };
  }, []);

  const hasQrParam = Boolean(qrParams.table || qrParams.tid);
  const [verifiedQrTable, setVerifiedQrTable] = useState<{
    id: string;
    tableNumber: string;
    label?: string;
    capacity?: number;
    zone?: string;
    activeSessionId?: string | null;
  } | null>(null);
  const [qrValidating, setQrValidating] = useState<boolean>(hasQrParam);
  const [qrValidationError, setQrValidationError] = useState<string>('');
  const [activeQrSessionId, setActiveQrSessionId] = useState<string | null>(null);

  const scannedTable = verifiedQrTable?.tableNumber || '';

  const [activeCategory, setActiveCategory] = useState('all');
  const [search, setSearch] = useState('');
  const [cart, setCart] = useState<OrderItem[]>([]);
  const [cartOpen, setCartOpen] = useState(false);
  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [accountMenuOpen, setAccountMenuOpen] = useState(false);

  const menuSectionRef = useRef<HTMLElement | null>(null);
  const categoryScrollRef = useRef<HTMLDivElement | null>(null);
  const accountMenuRef = useRef<HTMLDivElement | null>(null);

  // Customization modal
  const [customizing, setCustomizing] = useState<MenuProduct | null>(null);
  const [spice, setSpice] = useState<SpiceLevel>('medium');
  const [addons, setAddons] = useState<SelectedAddon[]>([]);
  const [instructions, setInstructions] = useState('');

  // Checkout state
  const [fulfillment, setFulfillment] = useState<'pickup' | 'delivery' | 'dine_in'>(
    hasQrParam ? 'dine_in' : 'pickup'
  );
  const [scheduleType, setScheduleType] = useState<'asap' | 'scheduled'>('asap');
  const [scheduledTime, setScheduledTime] = useState('');
  const [custName, setCustName] = useState(firebaseUser?.displayName || '');
  const [custPhone, setCustPhone] = useState('');

  // Validate scanned Table QR against backend (/api/tables/validate-qr)
  useEffect(() => {
    if (!hasQrParam) return;
    let cancelled = false;
    setQrValidating(true);
    setQrValidationError('');
    fetch('/api/tables/validate-qr', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        tableId: qrParams.tid || undefined,
        tableNumber: qrParams.table || undefined,
        token: qrParams.token || undefined,
      }),
    })
      .then((r) => r.json())
      .then((data) => {
        if (cancelled) return;
        if (data?.valid && data?.table) {
          setVerifiedQrTable(data.table);
          setActiveQrSessionId(data.table.activeSessionId || null);
          setFulfillment('dine_in');
        } else {
          setVerifiedQrTable(null);
          setQrValidationError(
            data?.error || 'This table QR code could not be verified. Please ask staff for assistance.'
          );
        }
      })
      .catch(() => {
        if (cancelled) return;
        setQrValidationError('Could not verify table QR code. Please order as standard dine-in or ask staff.');
      })
      .finally(() => {
        if (!cancelled) setQrValidating(false);
      });
    return () => {
      cancelled = true;
    };
  }, [hasQrParam, qrParams.table, qrParams.tid, qrParams.token]);
  const [custEmail, setCustEmail] = useState(firebaseUser?.email || '');
  const [marketingConsent, setMarketingConsent] = useState(false);

  // Delivery address & server quote
  const [deliveryAddress, setDeliveryAddress] = useState('');
  const [addressSuggestions, setAddressSuggestions] = useState<Array<{ description: string; placeId: string }>>([]);
  const [simDistanceKm, setSimDistanceKm] = useState('4.2');
  const [deliveryQuote, setDeliveryQuote] = useState<{
    eligible: boolean;
    fee: number;
    distanceKm?: number;
    breakdown?: string;
    error?: string;
    requiresManualQuote?: boolean;
    simulated?: boolean;
  } | null>(null);

  // Coupon & Loyalty (supports auto-apply of highest eligible offer + optional manual code)
  const [couponCode, setCouponCode] = useState('');
  const [manualCouponCode, setManualCouponCode] = useState<string | null>(null);
  const [redeemPoints, setRedeemPoints] = useState(false);

  const [placingOrder, setPlacingOrder] = useState(false);
  const [confirmedOrderId, setConfirmedOrderId] = useState<string | null>(null);
  const [showOrderHistory, setShowOrderHistory] = useState(false);
  const [showPoliciesModal, setShowPoliciesModal] = useState(false);
  const [showStoreInfo, setShowStoreInfo] = useState(false);
  const [showOffersModal, setShowOffersModal] = useState(false);

  // Close account dropdown on outside click
  useEffect(() => {
    const handleClick = (e: MouseEvent) => {
      if (accountMenuRef.current && !accountMenuRef.current.contains(e.target as Node)) {
        setAccountMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClick);
    return () => document.removeEventListener('mousedown', handleClick);
  }, []);

  useEffect(() => {
    if (firebaseUser) {
      if (!custName) setCustName(firebaseUser.displayName || '');
      if (!custEmail) setCustEmail(firebaseUser.email || '');
    }
  }, [firebaseUser, custName, custEmail]);

  const openStatus = useMemo(
    () => getBrisbaneOpenStatus(publicSettings.openingHours, publicSettings.onlineOrderingPaused),
    [publicSettings.openingHours, publicSettings.onlineOrderingPaused]
  );

  const myCustomerProfile = useMemo(
    () => customers.find((c) => c.uid === firebaseUser?.uid) || null,
    [customers, firebaseUser]
  );

  const myOrders = useMemo(
    () => orders.filter((o) => firebaseUser && o.customerUid === firebaseUser.uid),
    [orders, firebaseUser]
  );

  const trackedOrder: Order | null = useMemo(
    () => myOrders.find((o) => o.id === confirmedOrderId) || myOrders[0] || null,
    [myOrders, confirmedOrderId]
  );

  // Real non-cancelled sales counts per dish (never fabricated)
  const productSalesMap = useMemo(() => {
    const counts: Record<string, number> = {};
    for (const order of orders) {
      if (order.status === 'cancelled') continue;
      for (const item of order.items || []) {
        counts[item.productId] = (counts[item.productId] || 0) + (item.quantity || 1);
      }
    }
    return counts;
  }, [orders]);

  // Live availability & current updated price preview for past-order reordering
  const getReorderPreview = (pastOrder: Order) => {
    let availableCount = 0;
    let unavailableCount = 0;
    let updatedSubtotal = 0;
    let originalSubtotal = 0;
    const unavailableNames: string[] = [];

    for (const oldItem of pastOrder.items || []) {
      const qty = Math.max(1, oldItem.quantity || 1);
      originalSubtotal = roundMoney(originalSubtotal + Number(oldItem.lineTotal || oldItem.unitPrice * qty));

      const liveProduct =
        products.find((p) => p.id === oldItem.productId) ||
        products.find((p) => p.name.trim().toLowerCase() === oldItem.productName.trim().toLowerCase());

      if (!liveProduct || !liveProduct.available) {
        unavailableCount += qty;
        unavailableNames.push(oldItem.productName);
        continue;
      }

      const addonsSum = (oldItem.addons || []).reduce((sum, oldAddon) => {
        const liveMod = modifiers.find((m) => m.id === oldAddon.id && m.available);
        return sum + (liveMod ? liveMod.price : 0);
      }, 0);

      const liveBasePrice = liveProduct.channelPrices?.website ?? liveProduct.price;
      const liveUnitPrice = roundMoney(liveBasePrice + addonsSum);
      availableCount += qty;
      updatedSubtotal = roundMoney(updatedSubtotal + liveUnitPrice * qty);
    }

    return {
      availableCount,
      unavailableCount,
      unavailableNames,
      updatedSubtotal,
      priceChanged: unavailableCount === 0 && Math.abs(updatedSubtotal - originalSubtotal) >= 0.01,
    };
  };

  const hasActiveLiveOrder = useMemo(
    () => myOrders.some((o) => !['completed', 'delivered', 'cancelled'].includes(o.status)),
    [myOrders]
  );

  const activeWebsiteCoupons = useMemo(
    () =>
      coupons.filter(
        (c) =>
          c.active &&
          (!c.channels || c.channels.length === 0 || c.channels.includes('website'))
      ),
    [coupons]
  );

  const cartQtyByProduct = useMemo(() => {
    const map: Record<string, number> = {};
    for (const item of cart) {
      map[item.productId] = (map[item.productId] || 0) + item.quantity;
    }
    return map;
  }, [cart]);

  const totalBagCount = useMemo(
    () => cart.reduce((s, i) => s + i.quantity, 0),
    [cart]
  );

  const filteredProducts = useMemo(() => {
    const q = search.trim().toLowerCase();
    return products.filter((p) => {
      if (activeCategory !== 'all' && p.categoryId !== activeCategory) return false;
      if (
        q &&
        !p.name.toLowerCase().includes(q) &&
        !p.categoryName.toLowerCase().includes(q) &&
        !(p.description || '').toLowerCase().includes(q)
      ) {
        return false;
      }
      return true;
    });
  }, [products, activeCategory, search]);

  const rawCartSubtotal = useMemo(
    () => roundMoney(cart.reduce((s, item) => s + Number(item.lineTotal || 0), 0)),
    [cart]
  );

  const rawDeliveryFee =
    fulfillment === 'delivery' && deliveryQuote?.eligible ? deliveryQuote.fee : 0;

  // Evaluate every active website offer & automatically identify the highest-savings eligible offer
  const offerEvaluations = useMemo(() => {
    const isReturningCustomer = myOrders.length > 0;
    return activeWebsiteCoupons.map((coupon) => {
      if (coupon.type === 'first_order' && isReturningCustomer) {
        return {
          coupon,
          valid: false,
          discount: 0,
          freeDelivery: false,
          benefit: 0,
          reason: 'Available for first online order only.',
        };
      }
      if (coupon.type === 'free_delivery' && (fulfillment !== 'delivery' || rawDeliveryFee <= 0)) {
        return {
          coupon,
          valid: false,
          discount: 0,
          freeDelivery: false,
          benefit: 0,
          reason: 'Applies to eligible delivery orders.',
        };
      }
      const res = evaluateCoupon(coupon, rawCartSubtotal, rawDeliveryFee, 'website');
      const benefit = res.valid
        ? roundMoney(res.discount + (res.freeDelivery ? rawDeliveryFee : 0))
        : 0;
      return {
        coupon,
        valid: res.valid && benefit > 0,
        discount: res.valid ? res.discount : 0,
        freeDelivery: res.valid ? res.freeDelivery : false,
        benefit,
        reason: res.reason,
      };
    });
  }, [activeWebsiteCoupons, myOrders.length, fulfillment, rawCartSubtotal, rawDeliveryFee]);

  const bestAutoOffer = useMemo(() => {
    if (cart.length === 0 || rawCartSubtotal <= 0) return null;
    const eligible = offerEvaluations
      .filter((o) => o.valid && o.benefit > 0)
      .sort((a, b) => b.benefit - a.benefit);
    return eligible[0] ?? null;
  }, [cart.length, rawCartSubtotal, offerEvaluations]);

  // Active applied offer: honours manual code ONLY while eligible; otherwise auto-applies highest eligible offer (or cleanly skips if none qualify)
  const activeOffer = useMemo(() => {
    if (cart.length === 0 || rawCartSubtotal <= 0) return null;
    if (manualCouponCode) {
      const manualMatch = offerEvaluations.find(
        (o) => o.coupon.code.toUpperCase() === manualCouponCode.toUpperCase() && o.valid && o.benefit > 0
      );
      if (manualMatch) {
        return { ...manualMatch, source: 'manual' as const };
      }
    }
    if (bestAutoOffer) {
      return { ...bestAutoOffer, source: 'auto' as const };
    }
    return null;
  }, [cart.length, rawCartSubtotal, manualCouponCode, offerEvaluations, bestAutoOffer]);

  const appliedCoupon = activeOffer?.coupon.code ?? '';
  const discountAmount = activeOffer?.discount ?? 0;
  const freeDeliveryCoupon = activeOffer?.freeDelivery ?? false;

  const loyaltyDiscount = useMemo(() => {
    if (!redeemPoints || !myCustomerProfile || myCustomerProfile.loyaltyPoints < 100) return 0;
    const rate = publicSettings.loyaltyConfig?.dollarsPer100Points ?? 5;
    return Math.floor(myCustomerProfile.loyaltyPoints / 100) * rate;
  }, [redeemPoints, myCustomerProfile, publicSettings]);

  const effectiveDeliveryFee =
    fulfillment === 'delivery' && deliveryQuote?.eligible && !freeDeliveryCoupon
      ? deliveryQuote.fee
      : 0;

  const totals = useMemo(() => {
    return calculateOrderTotals({
      items: cart,
      discountAmount: roundMoney(discountAmount + loyaltyDiscount),
      deliveryFee: effectiveDeliveryFee,
      gstRegistered: publicSettings.gstRegistered,
    });
  }, [cart, discountAmount, loyaltyDiscount, effectiveDeliveryFee, publicSettings.gstRegistered]);

  // Places autocomplete proxy
  useEffect(() => {
    if (fulfillment !== 'delivery' || deliveryAddress.trim().length < 3) {
      setAddressSuggestions([]);
      return;
    }
    const timer = setTimeout(async () => {
      try {
        const res = await fetch('/api/delivery/autocomplete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ input: deliveryAddress }),
        });
        const data = await res.json();
        setAddressSuggestions(Array.isArray(data.suggestions) ? data.suggestions : []);
      } catch {
        setAddressSuggestions([]);
      }
    }, 350);
    return () => clearTimeout(timer);
  }, [deliveryAddress, fulfillment]);

  const checkDeliveryQuote = async (useTestSimulator = false) => {
    try {
      const res = await fetch('/api/delivery/calculate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          destinationAddress: deliveryAddress,
          subtotal: totals.subtotal,
          source: 'website',
          mode: useTestSimulator ? 'test_simulator' : 'live',
          manualDistanceKm: useTestSimulator ? parseFloat(simDistanceKm) : undefined,
          rules: publicSettings.deliveryConfig,
        }),
      });
      const data = await res.json();
      setDeliveryQuote({
        eligible: Boolean(data.eligible),
        fee: Number(data.fee ?? 0),
        distanceKm: data.distanceKm,
        breakdown: data.breakdown,
        error: data.error,
        requiresManualQuote: data.requiresManualQuote,
        simulated: data.simulated,
      });
    } catch {
      setDeliveryQuote({ eligible: false, fee: 0, error: 'Delivery calculator temporarily unavailable.' });
    }
  };

  const scrollToMenu = (categoryId?: string) => {
    if (categoryId) {
      setActiveCategory(categoryId);
      setSearch('');
    }
    requestAnimationFrame(() => {
      menuSectionRef.current?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    });
  };

  const scrollCategoriesBy = (direction: 'left' | 'right') => {
    const el = categoryScrollRef.current;
    if (!el) return;
    el.scrollBy({ left: direction === 'left' ? -240 : 240, behavior: 'smooth' });
  };

  const startOrderMode = (mode: 'dine_in' | 'pickup' | 'delivery', shouldScroll = true) => {
    if (mode === 'delivery' && publicSettings.deliveryPaused) {
      addToast('warning', 'Direct delivery is temporarily paused. Takeaway is available now.');
      setFulfillment('pickup');
      if (shouldScroll) scrollToMenu();
      return;
    }
    setFulfillment(mode);
    if (shouldScroll) {
      addToast(
        'info',
        mode === 'dine_in'
          ? 'Dine-In selected — freshly served hot at 288 Musgrave Rd, Coopers Plains.'
          : mode === 'pickup'
          ? 'Takeaway selected — Free pickup at 288 Musgrave Rd, Coopers Plains.'
          : 'Delivery selected — add dishes to calculate your Brisbane delivery fee.'
      );
      scrollToMenu();
    }
  };

  const openStaffPortal = () => {
    setAccountMenuOpen(false);
    setMobileNavOpen(false);
    setActiveSection('dashboard');
    window.scrollTo({ top: 0 });
  };

  const addItemToCart = (
    product: MenuProduct,
    selectedSpice: SpiceLevel,
    selectedAddons: SelectedAddon[],
    note: string
  ) => {
    if (!product.available) return;
    const base = product.channelPrices?.website ?? product.price;
    const unit = roundMoney(base + selectedAddons.reduce((s, a) => s + a.price, 0));
    const trimmedNote = note.trim();

    setCart((prev) => {
      if (selectedAddons.length === 0 && !trimmedNote) {
        const matchIdx = prev.findIndex(
          (i) =>
            i.productId === product.id &&
            i.addons.length === 0 &&
            !i.instructions &&
            i.spiceLevel === selectedSpice
        );
        if (matchIdx >= 0) {
          return prev.map((item, idx) =>
            idx === matchIdx
              ? {
                  ...item,
                  quantity: item.quantity + 1,
                  lineTotal: roundMoney((item.quantity + 1) * item.unitPrice),
                }
              : item
          );
        }
      }
      return [
        ...prev,
        {
          lineId: generateId('web'),
          productId: product.id,
          productName: product.name,
          categoryName: product.categoryName,
          quantity: 1,
          unitPrice: unit,
          addons: selectedAddons,
          spiceLevel: selectedSpice,
          instructions: trimmedNote || undefined,
          allergens: product.allergens,
          allergensVerified: product.allergensVerified,
          gstClassification: product.gstClassification,
          lineTotal: unit,
        },
      ];
    });
    addToast('success', `Added ${product.name} to bag.`);
  };

  const quickAddProduct = (product: MenuProduct) => {
    addItemToCart(product, product.spiceLevel ?? 'none', [], '');
  };

  const decrementProductInCart = (productId: string) => {
    setCart((prev) => {
      let targetIdx = -1;
      for (let i = prev.length - 1; i >= 0; i--) {
        if (prev[i].productId === productId) {
          targetIdx = i;
          break;
        }
      }
      if (targetIdx < 0) return prev;
      const target = prev[targetIdx];
      if (target.quantity > 1) {
        return prev.map((item, idx) =>
          idx === targetIdx
            ? {
                ...item,
                quantity: item.quantity - 1,
                lineTotal: roundMoney((item.quantity - 1) * item.unitPrice),
              }
            : item
        );
      }
      return prev.filter((_, idx) => idx !== targetIdx);
    });
  };

  const openCustomizeModal = (product: MenuProduct) => {
    setCustomizing(product);
    setSpice(product.spiceLevel ?? (product.supportsSpiceSelection ? 'medium' : 'none'));
    setAddons([]);
    setInstructions('');
  };

  const handleApplyCoupon = (overrideCode?: string) => {
    const code = (overrideCode ?? couponCode).trim().toUpperCase();
    if (!code) {
      setManualCouponCode(null);
      return;
    }
    const evaluated = offerEvaluations.find((o) => o.coupon.code.toUpperCase() === code);
    if (!evaluated) {
      // Do not block checkout — keep auto-offer intact if one applies
      addToast('info', 'Offer code not found — continuing with best available offer.');
      return;
    }
    if (!evaluated.valid) {
      // Gracefully avoid ineligible offer so order continues smoothly
      setManualCouponCode(null);
      addToast(
        'info',
        evaluated.reason
          ? `${evaluated.coupon.code} not eligible right now (${evaluated.reason}) — skipped so your order goes smoothly.`
          : `${evaluated.coupon.code} is not eligible for your current bag — skipped smoothly.`
      );
      return;
    }
    setCouponCode(evaluated.coupon.code);
    setManualCouponCode(evaluated.coupon.code);
    addToast('success', `Offer ${evaluated.coupon.code} applied (-${formatAUD(evaluated.benefit)})!`);
  };

  /**
   * Smart Reorder from Past Order:
   * - Includes only items currently available in live catalog
   * - Updates dish prices and available add-on prices to current menu rates
   * - Resets manual coupon override so the highest eligible current offer auto-applies
   */
  const handleReorder = (pastOrder: Order) => {
    const rebuiltItems: OrderItem[] = [];
    const skippedUnavailable: string[] = [];
    let priceChangedCount = 0;

    for (const oldItem of pastOrder.items || []) {
      const liveProduct =
        products.find((p) => p.id === oldItem.productId) ||
        products.find((p) => p.name.trim().toLowerCase() === oldItem.productName.trim().toLowerCase());

      if (!liveProduct || !liveProduct.available) {
        skippedUnavailable.push(oldItem.productName);
        continue;
      }

      const updatedAddons: SelectedAddon[] = [];
      for (const oldAddon of oldItem.addons || []) {
        const liveMod = modifiers.find((m) => m.id === oldAddon.id && m.available);
        if (liveMod) {
          updatedAddons.push({ id: liveMod.id, name: liveMod.name, price: liveMod.price });
        }
      }

      const liveBasePrice = liveProduct.channelPrices?.website ?? liveProduct.price;
      const updatedUnitPrice = roundMoney(
        liveBasePrice + updatedAddons.reduce((s, a) => s + a.price, 0)
      );
      if (Math.abs(updatedUnitPrice - oldItem.unitPrice) >= 0.01) {
        priceChangedCount++;
      }

      const qty = Math.max(1, oldItem.quantity || 1);
      rebuiltItems.push({
        lineId: generateId('reord'),
        productId: liveProduct.id,
        productName: liveProduct.name,
        categoryName: liveProduct.categoryName,
        quantity: qty,
        unitPrice: updatedUnitPrice,
        addons: updatedAddons,
        spiceLevel: oldItem.spiceLevel ?? liveProduct.spiceLevel ?? 'none',
        instructions: oldItem.instructions,
        allergens: liveProduct.allergens,
        allergensVerified: liveProduct.allergensVerified,
        gstClassification: liveProduct.gstClassification,
        lineTotal: roundMoney(updatedUnitPrice * qty),
      });
    }

    if (rebuiltItems.length === 0) {
      addToast(
        'warning',
        `None of the items from Order #${pastOrder.orderNumber} are currently available.`
      );
      return;
    }

    // Preserve previous order type if currently allowed
    if (pastOrder.orderType === 'delivery' && !publicSettings.deliveryPaused) {
      setFulfillment('delivery');
    } else if (pastOrder.orderType === 'dine_in') {
      setFulfillment('dine_in');
    } else {
      setFulfillment('pickup');
    }

    setCart(rebuiltItems);
    setManualCouponCode(null); // Auto-apply highest eligible current offer
    setCouponCode('');
    setShowOrderHistory(false);
    setCartOpen(true);

    const totalQty = rebuiltItems.reduce((s, i) => s + i.quantity, 0);
    const parts = [
      `Loaded ${totalQty} ${totalQty === 1 ? 'item' : 'items'} from #${pastOrder.orderNumber}`,
    ];
    if (priceChangedCount > 0) parts.push('updated to current menu prices');
    if (skippedUnavailable.length > 0) {
      parts.push(`skipped unavailable: ${skippedUnavailable.join(', ')}`);
    }
    addToast('success', `${parts.join(' · ')}. Best eligible offer auto-applied!`);
  };

  const handlePlaceOrder = async (simulateTestOnlinePayment = false) => {
    if (publicSettings.onlineOrderingPaused) {
      addToast('error', 'Online ordering is temporarily paused by the restaurant.');
      return;
    }
    if (fulfillment === 'delivery' && publicSettings.deliveryPaused) {
      addToast('error', 'Direct delivery is temporarily paused. Please choose Pickup.');
      return;
    }
    if (cart.length === 0) return;

    if (!firebaseUser) {
      await signInWithGoogle();
      return;
    }

    if (!custName.trim() || !custPhone.trim()) {
      addToast('warning', 'Please enter your name and mobile number.');
      return;
    }
    if (fulfillment === 'delivery') {
      if (!deliveryAddress.trim()) {
        addToast('warning', 'Please enter your delivery address.');
        return;
      }
      if (!deliveryQuote?.eligible) {
        addToast('error', deliveryQuote?.error || 'Please verify delivery eligibility first.');
        return;
      }
    }

    setPlacingOrder(true);
    try {
      const profilePayload = myCustomerProfile
        ? cleanPayload({
            name: custName.trim().slice(0, 120),
            phone: custPhone.trim().slice(0, 40),
            email: (custEmail.trim() || firebaseUser.email || '').slice(0, 200),
            defaultAddress: (deliveryAddress.trim() || myCustomerProfile.defaultAddress || '').slice(0, 300),
            marketingConsent,
            marketingConsentAt: marketingConsent ? new Date().toISOString() : undefined,
            updatedAt: serverTimestamp(),
          })
        : cleanPayload({
            uid: firebaseUser.uid,
            name: custName.trim().slice(0, 120),
            phone: custPhone.trim().slice(0, 40),
            email: (custEmail.trim() || firebaseUser.email || '').slice(0, 200),
            defaultAddress: deliveryAddress.trim().slice(0, 300),
            loyaltyPoints: 0,
            totalOrders: 1,
            totalSpent: roundMoney(totals.total),
            marketingConsent,
            marketingConsentAt: marketingConsent ? new Date().toISOString() : undefined,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });

      await setDoc(doc(db, 'customers', firebaseUser.uid), profilePayload, { merge: true }).catch(() => {});

      const isVerifiedQrDineIn = Boolean(verifiedQrTable && fulfillment === 'dine_in');
      const { orderId, orderNumber, total, tableSessionId } = await createOrderAtomic({
        environment,
        source: isVerifiedQrDineIn ? 'table_qr' : 'website',
        orderType: fulfillment,
        items: cart,
        discountAmount: totals.discountAmount,
        couponCode: appliedCoupon || undefined,
        deliveryFee: effectiveDeliveryFee,
        deliveryAddress: fulfillment === 'delivery' ? deliveryAddress.trim() : undefined,
        deliveryDistanceKm: fulfillment === 'delivery' ? deliveryQuote?.distanceKm : undefined,
        gstRegistered: publicSettings.gstRegistered,
        tableId: isVerifiedQrDineIn ? verifiedQrTable!.id : undefined,
        tableNumber: isVerifiedQrDineIn ? verifiedQrTable!.tableNumber : undefined,
        tableSessionId: isVerifiedQrDineIn
          ? activeQrSessionId || verifiedQrTable!.activeSessionId || undefined
          : undefined,
        customerUid: firebaseUser.uid,
        customerName: custName.trim(),
        customerPhone: custPhone.trim(),
        customerEmail: custEmail.trim() || firebaseUser.email || undefined,
        scheduledFor: scheduleType === 'scheduled' ? scheduledTime : 'ASAP',
        actor: userAccount,
      });

      if (isVerifiedQrDineIn && tableSessionId) {
        setActiveQrSessionId(tableSessionId);
      }

      if (simulateTestOnlinePayment && environment === 'test' && userAccount) {
        await recordOrderPayment({
          order: {
            id: orderId,
            orderNumber,
            environment: 'test',
            source: isVerifiedQrDineIn ? 'table_qr' : 'website',
            orderType: fulfillment,
            status: 'new',
            paymentStatus: 'unpaid',
            tableId: isVerifiedQrDineIn ? verifiedQrTable!.id : undefined,
            tableNumber: isVerifiedQrDineIn ? verifiedQrTable!.tableNumber : undefined,
            tableSessionId: tableSessionId || undefined,
            items: cart,
            subtotal: totals.subtotal,
            discountAmount: totals.discountAmount,
            deliveryFee: effectiveDeliveryFee,
            gstAmount: totals.gstAmount,
            total,
            paidAmount: 0,
            refundedAmount: 0,
            idempotencyKey: generateId('testpay'),
          },
          method: 'online_stripe',
          amount: total,
          reference: `TEST-ONLINE-${orderNumber}`,
          actor: userAccount,
        });
      } else if (!simulateTestOnlinePayment && publicSettings.paymentMethods?.onlineStripe) {
        try {
          const stripeRes = await fetch('/api/payments/stripe/create-checkout', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
              orderNumber,
              totalAud: total,
              customerEmail: custEmail || firebaseUser.email,
              returnUrl: window.location.origin,
            }),
          });
          if (stripeRes.ok) {
            const stripeData = await stripeRes.json();
            if (stripeData.configured && stripeData.checkoutUrl) {
              window.location.href = stripeData.checkoutUrl;
              return;
            }
          }
        } catch {
          // Stripe is optional; order is already saved in Firestore and confirmed below
        }
      }

      setConfirmedOrderId(orderId);
      setCart([]);
      setCartOpen(false);
      setShowOrderHistory(true);
      addToast('success', `Order #${orderNumber} confirmed! Thank you for ordering from The Egg Town Brisbane.`);
    } catch (err) {
      let message = 'Order could not be placed. Please try again.';
      if (err instanceof Error) {
        try {
          const parsed = JSON.parse(err.message);
          message = parsed?.error || err.message;
        } catch {
          message = err.message;
        }
      }
      addToast('error', message);
    } finally {
      setPlacingOrder(false);
    }
  };

  const mapsDirectionUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
    publicSettings.address || '288 Musgrave Road, Coopers Plains, QLD 4108, Australia'
  )}`;

  const appleMapsUrl = `https://maps.apple.com/?q=${encodeURIComponent(
    publicSettings.address || '288 Musgrave Road, Coopers Plains, QLD 4108, Australia'
  )}`;

  const scrollToTopMenu = () => {
    setSearch('');
    setActiveCategory('all');
    window.scrollTo({ top: 0, behavior: 'smooth' });
  };

  const firstName =
    firebaseUser?.displayName?.split(' ')[0] ||
    userAccount?.displayName?.split(' ')[0] ||
    'Account';

  return (
    <div id="top" className="min-h-[100dvh] bg-[#FFF8ED] text-[#0D1729] flex flex-col">
      {/* 1. Modern Sticky Restaurant App Navigation Bar (No QR Codes in Customer Nav) */}
      <header className="sticky top-0 z-40 pt-safe bg-[#0D1729]/98 backdrop-blur-md text-white border-b border-white/10">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 h-16 sm:h-[72px] flex items-center justify-between gap-4 lg:gap-8">
          {/* Original Egg Town Brisbane Logo */}
          <button
            type="button"
            onClick={scrollToTopMenu}
            className="flex items-center gap-3 whitespace-nowrap shrink-0 text-left"
          >
            <img
              src={EGG_TOWN_LOGO}
              alt="The Egg Town Brisbane logo"
              className="h-10 w-auto sm:h-12 object-contain drop-shadow-sm"
            />
            <span className="font-display text-base sm:text-lg font-extrabold tracking-tight text-white">
              The Egg Town
            </span>
          </button>

          {/* Primary Navigation Links */}
          <nav className="hidden lg:flex items-center gap-7 text-sm font-medium text-slate-200">
            <button
              type="button"
              onClick={scrollToTopMenu}
              className={`hover:text-[#FFC107] transition-colors whitespace-nowrap shrink-0 ${
                activeCategory === 'all' && !showOffersModal && !showStoreInfo && !showOrderHistory
                  ? 'text-[#FFC107] font-semibold'
                  : ''
              }`}
            >
              Menu
            </button>
            <button
              type="button"
              onClick={() => scrollToMenu('cat_chef_special')}
              className={`hover:text-[#FFC107] transition-colors whitespace-nowrap shrink-0 ${
                activeCategory === 'cat_chef_special' ? 'text-[#FFC107] font-semibold' : ''
              }`}
            >
              Chef Specials
            </button>
            <button
              type="button"
              onClick={() => setShowOffersModal(true)}
              className="inline-flex items-center gap-1.5 hover:text-[#FFC107] transition-colors whitespace-nowrap shrink-0"
            >
              <span>Offers</span>
              {activeOffer && (
                <span className="h-2 w-2 rounded-full bg-emerald-400" aria-label="Offer applied" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setShowOrderHistory(true)}
              className="inline-flex items-center gap-1.5 hover:text-[#FFC107] transition-colors whitespace-nowrap shrink-0"
            >
              <span>Orders</span>
              {hasActiveLiveOrder && (
                <span className="h-2 w-2 rounded-full bg-[#FFC107]" aria-label="Live order active" />
              )}
            </button>
            <button
              type="button"
              onClick={() => setShowStoreInfo(true)}
              className="hover:text-[#FFC107] transition-colors whitespace-nowrap shrink-0"
            >
              Hours &amp; Info
            </button>
          </nav>

          {/* Right Actions: My Account + Shopping Bag + Mobile Menu Trigger */}
          <div className="flex items-center gap-2 sm:gap-3 shrink-0">
            {/* My Account Dropdown */}
            <div ref={accountMenuRef} className="relative">
              <button
                type="button"
                onClick={() => setAccountMenuOpen((v) => !v)}
                className="inline-flex items-center gap-2 rounded-xl border border-white/15 bg-white/5 px-3 py-2 text-xs sm:text-sm font-semibold text-white hover:bg-white/12 transition whitespace-nowrap shrink-0"
              >
                <User className="h-4 w-4 text-[#FFC107]" />
                <span className="hidden sm:inline">{firebaseUser ? firstName : 'My Account'}</span>
              </button>

              {accountMenuOpen && (
                <div className="absolute right-0 mt-2 w-64 rounded-2xl border border-[#0D1729]/15 bg-white text-[#0D1729] shadow-2xl overflow-hidden z-50">
                  {firebaseUser ? (
                    <div className="p-4 border-b border-slate-100 bg-[#FFF8ED]">
                      <p className="font-display text-sm font-bold truncate">
                        {firebaseUser.displayName || userAccount?.displayName}
                      </p>
                      <p className="text-xs text-slate-500 truncate">{firebaseUser.email}</p>
                      <p className="mt-1.5 text-xs font-bold text-[#B91C1C] tabular-nums">
                        {myCustomerProfile?.loyaltyPoints ?? 0} Loyalty Points
                      </p>
                    </div>
                  ) : (
                    <div className="p-4 border-b border-slate-100 bg-[#FFF8ED]">
                      <p className="font-display text-sm font-bold">Welcome to The Egg Town</p>
                      <p className="text-xs text-slate-600 mt-0.5">
                        Sign in to earn loyalty points and track orders.
                      </p>
                    </div>
                  )}

                  <div className="p-2 text-xs font-semibold space-y-0.5">
                    {!firebaseUser && (
                      <button
                        type="button"
                        onClick={() => {
                          setAccountMenuOpen(false);
                          signInWithGoogle();
                        }}
                        className="w-full text-left flex items-center gap-2.5 rounded-xl px-3 py-2.5 bg-[#FFC107] text-[#0D1729] font-extrabold hover:bg-[#F59E0B] transition"
                      >
                        <ShieldCheck className="h-4 w-4" />
                        Sign In with Google
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setAccountMenuOpen(false);
                        setShowOrderHistory(true);
                      }}
                      className="w-full text-left flex items-center gap-2.5 rounded-xl px-3 py-2.5 hover:bg-[#FFF8ED]"
                    >
                      <Clock className="h-4 w-4 text-[#F59E0B]" />
                      My Profile &amp; Past Orders
                    </button>

                    <button
                      type="button"
                      onClick={openStaffPortal}
                      className="w-full text-left flex items-center gap-2.5 rounded-xl px-3 py-2.5 hover:bg-[#FFF8ED]"
                    >
                      {isAnyStaff ? (
                        <>
                          <ArrowLeft className="h-4 w-4 text-[#0D1729]" />
                          Return to Owner / POS Portal
                        </>
                      ) : (
                        <>
                          <ShieldCheck className="h-4 w-4 text-[#0D1729]" />
                          Owner &amp; Staff Portal Login
                        </>
                      )}
                    </button>

                    {firebaseUser && (
                      <button
                        type="button"
                        onClick={() => {
                          setAccountMenuOpen(false);
                          logout();
                        }}
                        className="w-full text-left flex items-center gap-2.5 rounded-xl px-3 py-2.5 text-[#B91C1C] hover:bg-red-50"
                      >
                        <LogOut className="h-4 w-4" />
                        Sign Out
                      </button>
                    )}
                  </div>
                </div>
              )}
            </div>

            {/* Shopping Bag Button */}
            <button
              type="button"
              onClick={() => setCartOpen(true)}
              className="inline-flex items-center gap-2 rounded-xl bg-[#FFC107] px-3.5 sm:px-4 py-2 text-xs sm:text-sm font-extrabold text-[#0D1729] hover:bg-[#F59E0B] transition whitespace-nowrap shrink-0 shadow-xs"
            >
              <ShoppingBag className="h-4 w-4" />
              <span className="tabular-nums">
                Bag ({totalBagCount})
                {totalBagCount > 0 ? ` · ${formatAUD(totals.total)}` : ''}
              </span>
            </button>

            {/* Mobile Nav Hamburger */}
            <button
              type="button"
              onClick={() => setMobileNavOpen((v) => !v)}
              aria-label="Toggle navigation menu"
              className="lg:hidden rounded-xl border border-white/15 p-2 text-white hover:bg-white/10"
            >
              {mobileNavOpen ? <X className="h-5 w-5" /> : <MenuIcon className="h-5 w-5" />}
            </button>
          </div>
        </div>

        {/* Mobile Dropdown Drawer */}
        {mobileNavOpen && (
          <div className="lg:hidden border-t border-white/10 bg-[#0D1729] px-5 py-4 space-y-1.5 text-sm font-semibold text-slate-200 shadow-2xl">
            <button
              type="button"
              onClick={() => {
                setMobileNavOpen(false);
                scrollToTopMenu();
              }}
              className="block w-full text-left py-2 hover:text-[#FFC107]"
            >
              Full Menu ({products.length} Dishes)
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileNavOpen(false);
                scrollToMenu('cat_chef_special');
              }}
              className="block w-full text-left py-2 hover:text-[#FFC107]"
            >
              Chef Specials
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileNavOpen(false);
                setShowOffersModal(true);
              }}
              className="block w-full text-left py-2 hover:text-[#FFC107]"
            >
              Offers &amp; Loyalty Rewards
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileNavOpen(false);
                setShowOrderHistory(true);
              }}
              className="block w-full text-left py-2 hover:text-[#FFC107]"
            >
              My Profile &amp; Orders
            </button>
            <button
              type="button"
              onClick={() => {
                setMobileNavOpen(false);
                setShowStoreInfo(true);
              }}
              className="block w-full text-left py-2 hover:text-[#FFC107]"
            >
              Hours, Location &amp; Contact
            </button>
            <div className="pt-2 border-t border-white/10 flex items-center justify-between gap-2">
              <button
                type="button"
                onClick={() => {
                  setMobileNavOpen(false);
                  openStaffPortal();
                }}
                className="text-xs font-semibold text-[#FFC107]"
              >
                {isAnyStaff ? '← Return to Owner / POS Portal' : 'Owner & Staff Portal Login'}
              </button>
              <PWAInstallButton variant="header" />
            </div>
          </div>
        )}
      </header>

      {/* Pause Banner (only if restaurant paused online orders) */}
      {(publicSettings.onlineOrderingPaused || publicSettings.temporaryClosureMessage) && (
        <div className="bg-[#B91C1C] text-white px-4 py-2.5 text-center text-xs sm:text-sm font-semibold">
          {publicSettings.temporaryClosureMessage ||
            'Online ordering is temporarily paused. Please call us directly on 0478 635 605.'}
        </div>
      )}

      {/* 2. Fixed Search, Dine-In / Takeaway / Delivery & Horizontal Category Bar directly below header */}
      <div className="sticky top-16 sm:top-[72px] z-30 bg-[#FFF8ED]/98 backdrop-blur-md border-b border-[#0D1729]/12 shadow-xs">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-3 space-y-2.5">
          {/* Row 1: Search Bar + Dine-In / Takeaway / Delivery Selector */}
          <div className="flex flex-col md:flex-row md:items-center gap-2.5">
            {/* Search Input */}
            <div className="relative flex-1 min-w-0">
              <Search className="h-4 w-4 text-slate-400 absolute left-3.5 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="Search 38 Surti dishes (e.g. Gotaro, Bhurji, Butter Pav, Omelette)..."
                aria-label="Search menu items"
                className="w-full rounded-xl border border-[#0D1729]/15 bg-white pl-10 pr-9 py-2.5 text-sm text-[#0D1729] placeholder:text-slate-400 outline-none focus:border-[#0D1729] focus:ring-2 focus:ring-[#FFC107]/50 shadow-2xs"
              />
              {search && (
                <button
                  type="button"
                  onClick={() => setSearch('')}
                  aria-label="Clear search"
                  className="absolute right-3 top-1/2 -translate-y-1/2 rounded-md p-0.5 text-slate-400 hover:text-[#0D1729] hover:bg-slate-100"
                >
                  <X className="h-4 w-4" />
                </button>
              )}
            </div>

            {/* 3-Option Fulfillment Selector: Dine-In | Takeaway | Delivery */}
            <div
              className="grid grid-cols-3 md:inline-flex items-center gap-1 rounded-xl bg-white p-1 border border-[#0D1729]/12 shadow-2xs shrink-0"
              role="group"
              aria-label="Order type"
            >
              <button
                type="button"
                onClick={() => startOrderMode('dine_in', false)}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 sm:px-3.5 py-2 text-xs sm:text-sm font-bold transition whitespace-nowrap ${
                  fulfillment === 'dine_in'
                    ? 'bg-[#0D1729] text-[#FFC107] shadow-2xs'
                    : 'text-slate-600 hover:text-[#0D1729] hover:bg-[#FFF8ED]'
                }`}
              >
                <UtensilsCrossed className="h-3.5 w-3.5 shrink-0" />
                <span>{verifiedQrTable ? `Table ${verifiedQrTable.tableNumber}` : 'Dine-In'}</span>
              </button>
              <button
                type="button"
                disabled={Boolean(verifiedQrTable)}
                onClick={() => startOrderMode('pickup', false)}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 sm:px-3.5 py-2 text-xs sm:text-sm font-bold transition whitespace-nowrap ${
                  fulfillment === 'pickup'
                    ? 'bg-[#0D1729] text-[#FFC107] shadow-2xs'
                    : verifiedQrTable
                    ? 'text-slate-300 cursor-not-allowed'
                    : 'text-slate-600 hover:text-[#0D1729] hover:bg-[#FFF8ED]'
                }`}
              >
                <Store className="h-3.5 w-3.5 shrink-0" />
                <span>Takeaway</span>
              </button>
              <button
                type="button"
                disabled={Boolean(verifiedQrTable)}
                onClick={() => startOrderMode('delivery', false)}
                className={`inline-flex items-center justify-center gap-1.5 rounded-lg px-3 sm:px-3.5 py-2 text-xs sm:text-sm font-bold transition whitespace-nowrap ${
                  fulfillment === 'delivery'
                    ? 'bg-[#0D1729] text-[#FFC107] shadow-2xs'
                    : verifiedQrTable
                    ? 'text-slate-300 cursor-not-allowed'
                    : 'text-slate-600 hover:text-[#0D1729] hover:bg-[#FFF8ED]'
                }`}
              >
                <Truck className="h-3.5 w-3.5 shrink-0" />
                <span>Delivery</span>
              </button>
            </div>
          </div>

          {/* Verified Table QR Banner or Validation Notice */}
          {verifiedQrTable && (
            <div className="mt-2 flex items-center justify-between gap-2 rounded-xl bg-[#0D1729] text-white px-3.5 py-2 text-xs border border-[#FFC107]/40 shadow-sm">
              <div className="flex items-center gap-2 min-w-0">
                <span className="inline-flex h-6 items-center rounded-md bg-[#FFC107] px-2 font-black text-[#0D1729] shrink-0">
                  TABLE {verifiedQrTable.tableNumber}
                </span>
                <span className="font-semibold truncate">
                  QR Dine-In Verified{verifiedQrTable.zone ? ` · ${verifiedQrTable.zone}` : ''} — Orders go directly to your table
                </span>
              </div>
              <span className="hidden sm:inline text-[11px] text-amber-200 font-medium shrink-0">
                Ask staff to change tables
              </span>
            </div>
          )}
          {qrValidating && (
            <div className="mt-2 rounded-xl bg-amber-50 border border-amber-200 px-3.5 py-2 text-xs font-semibold text-amber-900">
              Verifying table QR code...
            </div>
          )}
          {qrValidationError && !verifiedQrTable && (
            <div className="mt-2 rounded-xl bg-red-50 border border-red-200 px-3.5 py-2 text-xs font-semibold text-red-700">
              {qrValidationError}
            </div>
          )}

          {/* Row 2: Horizontal Left-to-Right Scrollable Category Bar */}
          <div className="relative flex items-center gap-1.5">
            <button
              type="button"
              onClick={() => scrollCategoriesBy('left')}
              aria-label="Scroll categories left"
              className="hidden sm:inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#0D1729]/12 bg-white text-[#0D1729] hover:bg-[#0D1729] hover:text-[#FFC107] transition shrink-0"
            >
              <ChevronLeft className="h-4 w-4" />
            </button>

            <div
              ref={categoryScrollRef}
              className="flex-1 flex items-center gap-2 overflow-x-auto scroll-smooth py-0.5 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
              role="tablist"
              aria-label="Menu categories"
            >
              <button
                type="button"
                role="tab"
                aria-selected={activeCategory === 'all'}
                onClick={() => setActiveCategory('all')}
                className={`rounded-xl px-4 py-2 text-xs sm:text-[13px] font-bold transition whitespace-nowrap shrink-0 ${
                  activeCategory === 'all'
                    ? 'bg-[#0D1729] text-[#FFC107] shadow-xs'
                    : 'bg-white border border-[#0D1729]/12 text-[#0D1729] hover:border-[#0D1729]/35 hover:bg-white'
                }`}
              >
                All Items ({products.length})
              </button>
              {categories.map((cat) => {
                const count = products.filter((p) => p.categoryId === cat.id).length;
                const active = activeCategory === cat.id;
                return (
                  <button
                    key={cat.id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    onClick={() => setActiveCategory(cat.id)}
                    className={`rounded-xl px-4 py-2 text-xs sm:text-[13px] font-bold transition whitespace-nowrap shrink-0 ${
                      active
                        ? 'bg-[#0D1729] text-[#FFC107] shadow-xs'
                        : 'bg-white border border-[#0D1729]/12 text-[#0D1729] hover:border-[#0D1729]/35 hover:bg-white'
                    }`}
                  >
                    {cat.name.charAt(0) + cat.name.slice(1).toLowerCase()} ({count})
                  </button>
                );
              })}
            </div>

            <button
              type="button"
              onClick={() => scrollCategoriesBy('right')}
              aria-label="Scroll categories right"
              className="hidden sm:inline-flex h-8 w-8 items-center justify-center rounded-lg border border-[#0D1729]/12 bg-white text-[#0D1729] hover:bg-[#0D1729] hover:text-[#FFC107] transition shrink-0"
            >
              <ChevronRight className="h-4 w-4" />
            </button>
          </div>
        </div>
      </div>

      {/* 3. Compact Native App Status Bar (Taps open Store Info / Offers sheets) */}
      <section aria-label="Restaurant status" className="bg-white border-b border-[#0D1729]/10">
        <div className="mx-auto max-w-7xl px-4 sm:px-6 lg:px-8 py-2">
          <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-1.5 text-xs text-[#0D1729]">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <button
                type="button"
                onClick={() => setShowStoreInfo(true)}
                className="inline-flex items-center gap-1.5 font-bold hover:underline"
              >
                <span
                  className={`h-2 w-2 rounded-full shrink-0 ${
                    openStatus.isOpen ? 'bg-emerald-500' : 'bg-[#B91C1C]'
                  }`}
                />
                <span className={openStatus.isOpen ? 'text-emerald-700' : 'text-[#B91C1C]'}>
                  {openStatus.label}
                </span>
                <span className="font-normal text-slate-500 hidden sm:inline">
                  · {openStatus.sublabel}
                </span>
              </button>
              <span className="text-slate-300" aria-hidden="true">·</span>
              <span className="inline-flex items-center gap-1 font-medium text-slate-700 tabular-nums">
                <Clock className="h-3.5 w-3.5 text-[#F59E0B]" />
                ~{publicSettings.defaultPrepTimeMins || 18}m prep
              </span>
              <span className="hidden md:inline text-slate-300" aria-hidden="true">·</span>
              <span className="hidden md:inline font-semibold text-[#0D1729]">
                {fulfillment === 'dine_in'
                  ? scannedTable
                    ? `Dine-In (Table ${scannedTable})`
                    : 'Dine-In'
                  : fulfillment === 'delivery'
                  ? 'Direct Delivery'
                  : 'Free Takeaway'}
              </span>
            </div>

            <div className="flex items-center gap-2 text-slate-700">
              {activeOffer ? (
                <button
                  type="button"
                  onClick={() => setShowOffersModal(true)}
                  className="inline-flex items-center gap-1 rounded-lg bg-emerald-50 border border-emerald-200 px-2.5 py-1 text-[11px] font-bold text-emerald-800 hover:bg-emerald-100 transition"
                >
                  <Sparkles className="h-3 w-3 text-emerald-600" />
                  <span>{activeOffer.coupon.code} (-{formatAUD(activeOffer.benefit)})</span>
                </button>
              ) : (
                <button
                  type="button"
                  onClick={() => setShowOffersModal(true)}
                  className="inline-flex items-center gap-1 rounded-lg bg-[#FFF8ED] border border-[#F59E0B]/35 px-2.5 py-1 text-[11px] font-bold text-[#0D1729] hover:bg-[#FFC107]/25 transition"
                >
                  <Tag className="h-3 w-3 text-[#B91C1C]" />
                  <span>
                    Offers{activeWebsiteCoupons.length > 0 ? ` (${activeWebsiteCoupons.length})` : ''}
                  </span>
                </button>
              )}

              <button
                type="button"
                onClick={() => setShowStoreInfo(true)}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1 text-[11px] font-bold text-[#0D1729] hover:bg-slate-100 transition"
              >
                <Info className="h-3 w-3 text-[#0D1729]" />
                <span>Store Info</span>
              </button>
            </div>
          </div>
        </div>
      </section>

      {/* 4. Focused Native App Menu Grid (Clean viewport-fitted scroll, zero website bloat) */}
      <section
        id="menu"
        ref={menuSectionRef}
        aria-labelledby="full-menu-heading"
        className="flex-1 mx-auto w-full max-w-7xl px-3.5 sm:px-6 lg:px-8 pt-5 sm:pt-7 pb-[calc(9.5rem+env(safe-area-inset-bottom))] md:pb-16 space-y-6 scroll-mt-44"
      >
        <div className="flex flex-wrap items-end justify-between gap-3">
          <div>
            <p className="text-xs font-bold uppercase tracking-[0.14em] text-[#B91C1C]">
              The Egg Town Brisbane · Har Anda, Ek Naya Swad!
            </p>
            <h1 id="full-menu-heading" className="font-display text-2xl sm:text-3xl font-extrabold text-[#0D1729] mt-0.5">
              {search.trim()
                ? `Search Results for "${search.trim()}"`
                : activeCategory === 'all'
                ? 'Fresh Surti Egg Menu'
                : (() => {
                    const n = categories.find((c) => c.id === activeCategory)?.name || 'Menu';
                    return n.charAt(0) + n.slice(1).toLowerCase();
                  })()}
            </h1>
          </div>
          <span className="text-xs sm:text-sm font-semibold text-slate-500 tabular-nums">
            Showing {filteredProducts.length} {filteredProducts.length === 1 ? 'dish' : 'dishes'}
          </span>
        </div>

        {/* Menu Product Cards Grid */}
        {filteredProducts.length === 0 ? (
          <div className="rounded-2xl border border-[#0D1729]/10 bg-white p-12 text-center space-y-3">
            <p className="font-display text-lg font-bold text-[#0D1729]">No matching dishes found</p>
            <p className="text-sm text-slate-500">
              Try searching for Gotaro, Egg Bhurji, Butter Masala Pav, or Omelette.
            </p>
            <button
              type="button"
              onClick={() => {
                setSearch('');
                setActiveCategory('all');
              }}
              className="rounded-xl bg-[#FFC107] px-5 py-2.5 text-xs font-extrabold text-[#0D1729]"
            >
              Show All {products.length} Dishes
            </button>
          </div>
        ) : activeCategory === 'all' && search.trim() === '' ? (
          <div className="space-y-10">
            {categories.map((cat) => {
              const catProducts = products.filter((p) => p.categoryId === cat.id);
              if (catProducts.length === 0) return null;
              return (
                <div key={cat.id} className="space-y-4">
                  <div className="flex items-baseline justify-between border-b border-[#0D1729]/12 pb-2">
                    <h2 className="font-display text-xl sm:text-2xl font-extrabold text-[#0D1729]">
                      {cat.name.charAt(0) + cat.name.slice(1).toLowerCase()}
                    </h2>
                    <span className="text-xs font-semibold text-slate-500 tabular-nums">
                      {catProducts.length} {catProducts.length === 1 ? 'dish' : 'dishes'}
                    </span>
                  </div>

                  <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5 sm:gap-5">
                    {catProducts.map((p) => (
                      <RestaurantDishCard
                        key={p.id}
                        product={p}
                        qtyInCart={cartQtyByProduct[p.id] || 0}
                        soldCount={productSalesMap[p.id]}
                        onQuickAdd={quickAddProduct}
                        onDecrement={decrementProductInCart}
                        onCustomize={openCustomizeModal}
                      />
                    ))}
                  </div>
                </div>
              );
            })}
          </div>
        ) : (
          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-4 gap-3.5 sm:gap-5">
            {filteredProducts.map((p) => (
              <RestaurantDishCard
                key={p.id}
                product={p}
                qtyInCart={cartQtyByProduct[p.id] || 0}
                soldCount={productSalesMap[p.id]}
                onQuickAdd={quickAddProduct}
                onDecrement={decrementProductInCart}
                onCustomize={openCustomizeModal}
              />
            ))}
          </div>
        )}

        {/* Compact 1-line App Footnote (Details live in Store Info & Offers sheets) */}
        <div className="pt-4 border-t border-[#0D1729]/10 flex flex-wrap items-center justify-between gap-2 text-[11px] text-slate-500">
          <span>The Egg Town Brisbane · Coopers Plains</span>
          <div className="flex items-center gap-3 font-semibold text-slate-600">
            <button type="button" onClick={() => setShowStoreInfo(true)} className="hover:text-[#0D1729]">
              Hours &amp; Contact
            </button>
            <button type="button" onClick={() => setShowOffersModal(true)} className="hover:text-[#0D1729]">
              Offers
            </button>
            <button type="button" onClick={() => setShowPoliciesModal(true)} className="hover:text-[#0D1729]">
              Policies
            </button>
          </div>
        </div>
      </section>

      {/* Floating Shopping Bag Pill (Sits cleanly above mobile bottom tab bar & never overlaps role chip) */}
      {totalBagCount > 0 && !cartOpen && (
        <div className="fixed bottom-[calc(4.5rem+env(safe-area-inset-bottom))] right-3 md:bottom-5 md:right-6 z-40">
          <button
            type="button"
            onClick={() => setCartOpen(true)}
            className="inline-flex items-center gap-2.5 sm:gap-4 rounded-2xl bg-[#FFC107] px-3.5 sm:px-5 py-2.5 sm:py-3 text-[#0D1729] shadow-2xl border border-[#0D1729]/15 hover:bg-[#F59E0B] transition"
          >
            <span className="h-6 min-w-6 sm:h-7 sm:min-w-7 px-1.5 rounded-lg bg-[#0D1729] text-[#FFC107] font-mono text-xs font-extrabold flex items-center justify-center tabular-nums">
              {totalBagCount}
            </span>
            <div className="text-left leading-tight">
              <span className="block text-xs sm:text-sm font-extrabold">View Bag</span>
              <span className="hidden sm:block text-[11px] font-semibold text-[#0D1729]/75 capitalize">
                {fulfillment === 'dine_in'
                  ? scannedTable
                    ? `Table ${scannedTable}`
                    : 'Dine-In'
                  : fulfillment === 'pickup'
                  ? 'Takeaway'
                  : 'Delivery'}
              </span>
            </div>
            <span className="font-mono text-xs sm:text-base font-extrabold tabular-nums">
              {formatAUD(totals.total)}
            </span>
          </button>
        </div>
      )}

      {/* Native Customer Mobile Bottom App Tab Bar (iPhone Safe-Area Ready) */}
      <nav
        aria-label="Customer app navigation"
        className="md:hidden fixed bottom-0 inset-x-0 z-40 bg-white/95 backdrop-blur-md border-t border-slate-200 pb-safe shadow-[0_-4px_20px_rgba(13,23,41,0.08)]"
      >
        <div className="grid grid-cols-4 h-16">
          <button
            type="button"
            onClick={() => {
              setShowOffersModal(false);
              setShowOrderHistory(false);
              setShowStoreInfo(false);
              scrollToTopMenu();
            }}
            className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-bold transition ${
              !showOffersModal && !showOrderHistory && !showStoreInfo
                ? 'text-[#0D1729]'
                : 'text-slate-500'
            }`}
          >
            <UtensilsCrossed
              className={`h-5 w-5 ${
                !showOffersModal && !showOrderHistory && !showStoreInfo ? 'text-[#B91C1C]' : ''
              }`}
            />
            <span>Menu</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setShowOrderHistory(false);
              setShowStoreInfo(false);
              setShowOffersModal(true);
            }}
            className={`relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-bold transition ${
              showOffersModal ? 'text-[#0D1729]' : 'text-slate-500'
            }`}
          >
            <div className="relative">
              <Tag className={`h-5 w-5 ${showOffersModal ? 'text-[#B91C1C]' : ''}`} />
              {(activeOffer || activeWebsiteCoupons.length > 0) && (
                <span
                  className={`absolute -top-0.5 -right-1 h-2 w-2 rounded-full ${
                    activeOffer ? 'bg-emerald-500' : 'bg-[#F59E0B]'
                  }`}
                />
              )}
            </div>
            <span>Offers</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setShowOffersModal(false);
              setShowStoreInfo(false);
              setShowOrderHistory(true);
            }}
            className={`relative flex flex-col items-center justify-center gap-0.5 text-[11px] font-bold transition ${
              showOrderHistory ? 'text-[#0D1729]' : 'text-slate-500'
            }`}
          >
            <div className="relative">
              <Clock className={`h-5 w-5 ${showOrderHistory ? 'text-[#B91C1C]' : ''}`} />
              {hasActiveLiveOrder && (
                <span className="absolute -top-0.5 -right-1 h-2 w-2 rounded-full bg-emerald-500" />
              )}
            </div>
            <span>Orders</span>
          </button>

          <button
            type="button"
            onClick={() => {
              setShowOffersModal(false);
              setShowOrderHistory(false);
              setShowStoreInfo(true);
            }}
            className={`flex flex-col items-center justify-center gap-0.5 text-[11px] font-bold transition ${
              showStoreInfo ? 'text-[#0D1729]' : 'text-slate-500'
            }`}
          >
            <Info className={`h-5 w-5 ${showStoreInfo ? 'text-[#B91C1C]' : ''}`} />
            <span>Store Info</span>
          </button>
        </div>
      </nav>

      {/* Customization Modal */}
      {customizing && (
        <div className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/65 p-0 sm:p-4 overflow-y-auto">
          <div className="w-full max-w-md rounded-t-2xl sm:rounded-2xl bg-white shadow-2xl overflow-hidden max-h-[92dvh] overflow-y-auto ios-scroll pb-safe sm:my-auto">
            <div className="relative aspect-[4/3] w-full bg-[#0D1729] overflow-hidden">
              <img
                src={customizing.imageUrl || `/images/menu/${customizing.id}.webp`}
                alt={customizing.imageAlt || customizing.name}
                className="h-full w-full object-cover"
              />
              <div className="absolute inset-0 bg-gradient-to-t from-[#0D1729]/85 via-transparent to-[#0D1729]/30" />
              <button
                type="button"
                onClick={() => setCustomizing(null)}
                aria-label="Close"
                className="absolute top-3 right-3 h-8 w-8 rounded-full bg-[#0D1729]/80 text-white flex items-center justify-center hover:bg-[#0D1729]"
              >
                <X className="h-4 w-4" />
              </button>
              <div className="absolute bottom-3 left-4 right-4 flex items-end justify-between gap-2 text-white">
                <div>
                  <span className="text-[10px] font-bold uppercase tracking-wider text-[#FFC107]">
                    {customizing.categoryName}
                  </span>
                  <h3 className="font-display text-lg font-extrabold leading-tight">{customizing.name}</h3>
                </div>
                <span className="font-mono text-base font-extrabold text-[#FFC107] tabular-nums">
                  {formatAUD(customizing.channelPrices?.website ?? customizing.price)}
                </span>
              </div>
            </div>

            <div className="p-5 space-y-4">
              {customizing.description && (
                <p className="text-xs text-slate-600 leading-relaxed">{customizing.description}</p>
              )}

              {customizing.supportsSpiceSelection && (
                <div>
                  <label className="text-xs font-bold text-[#0D1729] block mb-2">Spice Level</label>
                  <div className="grid grid-cols-3 gap-2">
                    {(['mild', 'medium', 'hot'] as const).map((lvl) => (
                      <button
                        key={lvl}
                        type="button"
                        onClick={() => setSpice(lvl)}
                        className={`rounded-xl py-2.5 text-xs font-bold capitalize border transition ${
                          spice === lvl
                            ? 'bg-[#0D1729] text-[#FFC107] border-[#0D1729]'
                            : 'border-slate-200 text-slate-700 hover:bg-[#FFF8ED]'
                        }`}
                      >
                        {lvl}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <label className="text-xs font-bold text-[#0D1729] block mb-2">Add-ons</label>
                <div className="grid grid-cols-2 gap-2">
                  {modifiers
                    .filter((m) => m.available)
                    .map((m) => {
                      const active = addons.some((a) => a.id === m.id);
                      return (
                        <button
                          key={m.id}
                          type="button"
                          onClick={() =>
                            setAddons((prev) =>
                              active
                                ? prev.filter((a) => a.id !== m.id)
                                : [...prev, { id: m.id, name: m.name, price: m.price }]
                            )
                          }
                          className={`flex justify-between rounded-xl border px-3 py-2.5 text-xs font-semibold transition ${
                            active
                              ? 'border-[#0D1729] bg-[#FFC107]/25 text-[#0D1729]'
                              : 'border-slate-200 text-slate-700 hover:bg-slate-50'
                          }`}
                        >
                          <span>{m.name}</span>
                          <span className="font-mono tabular-nums">+{formatAUD(m.price)}</span>
                        </button>
                      );
                    })}
                </div>
              </div>

              <input
                type="text"
                value={instructions}
                onChange={(e) => setInstructions(e.target.value)}
                placeholder="Special cooking notes..."
                className="w-full rounded-xl border border-slate-300 px-3.5 py-2.5 text-sm outline-none focus:border-[#0D1729]"
              />

              <button
                type="button"
                onClick={() => {
                  addItemToCart(customizing, spice, addons, instructions);
                  setCustomizing(null);
                }}
                className="w-full rounded-xl bg-[#FFC107] py-3 text-sm font-extrabold text-[#0D1729] hover:bg-[#F59E0B] transition shadow-xs"
              >
                Add to Bag ·{' '}
                {formatAUD(
                  roundMoney(
                    (customizing.channelPrices?.website ?? customizing.price) +
                      addons.reduce((s, a) => s + a.price, 0)
                  )
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Slide-Over Cart & Checkout Drawer */}
      {cartOpen && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/60">
          <div className="w-full max-w-lg bg-white h-[100dvh] flex flex-col shadow-2xl overflow-hidden pt-safe pb-safe">
            <div className="flex items-center justify-between bg-[#0D1729] px-5 py-4 text-white shrink-0">
              <div>
                <h3 className="font-display text-lg font-bold">Your Shopping Bag</h3>
                <p className="text-[11px] text-[#FFC107] tabular-nums">
                  {totalBagCount} {totalBagCount === 1 ? 'item' : 'items'} · {formatAUD(totals.total)}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setCartOpen(false)}
                className="rounded-lg p-2 hover:bg-white/10"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto ios-scroll p-4 sm:p-5 space-y-5 text-sm">
              {cart.length === 0 ? (
                <div className="py-16 text-center space-y-3">
                  <ShoppingBag className="h-10 w-10 text-slate-300 mx-auto" />
                  <p className="text-slate-500 font-medium">Your bag is empty.</p>
                  <button
                    type="button"
                    onClick={() => setCartOpen(false)}
                    className="rounded-xl bg-[#FFC107] px-5 py-2.5 text-xs font-extrabold text-[#0D1729]"
                  >
                    Browse Menu
                  </button>
                </div>
              ) : (
                <>
                  {/* Fulfillment Mode: Dine-In | Takeaway | Delivery */}
                  <div className="space-y-2">
                    <div className="grid grid-cols-3 gap-2">
                      {([
                        ['dine_in', verifiedQrTable ? `Table ${verifiedQrTable.tableNumber}` : 'Dine-In'],
                        ['pickup', 'Takeaway ($0)'],
                        ['delivery', 'Delivery'],
                      ] as const).map(([f, lbl]) => {
                        const lockedOut = Boolean(verifiedQrTable && f !== 'dine_in');
                        return (
                          <button
                            key={f}
                            type="button"
                            disabled={lockedOut}
                            onClick={() => setFulfillment(f)}
                            className={`rounded-xl py-2.5 text-xs font-bold border transition ${
                              fulfillment === f
                                ? 'bg-[#0D1729] text-[#FFC107] border-[#0D1729]'
                                : lockedOut
                                ? 'border-slate-200 text-slate-300 cursor-not-allowed'
                                : 'border-slate-200 text-slate-700 hover:bg-[#FFF8ED]'
                            }`}
                          >
                            {lbl}
                          </button>
                        );
                      })}
                    </div>

                    {fulfillment === 'dine_in' && (
                      verifiedQrTable ? (
                        <div className="flex items-center justify-between gap-2 rounded-xl border border-[#FFC107] bg-[#0D1729] text-white px-3.5 py-2.5 text-xs">
                          <div className="flex items-center gap-2">
                            <UtensilsCrossed className="h-4 w-4 text-[#FFC107] shrink-0" />
                            <div>
                              <p className="font-extrabold text-[#FFC107]">
                                Table {verifiedQrTable.tableNumber} (QR Assigned &amp; Locked)
                              </p>
                              <p className="text-[11px] text-slate-300">
                                {activeQrSessionId
                                  ? 'Additional order will be added to your current table bill.'
                                  : 'Sent directly to the kitchen for your table. Ask staff to change tables.'}
                              </p>
                            </div>
                          </div>
                        </div>
                      ) : (
                        <div className="flex items-start gap-2 rounded-xl border border-amber-300 bg-[#FFF8ED] px-3 py-2.5 text-xs text-[#0D1729]">
                          <UtensilsCrossed className="h-4 w-4 text-[#B91C1C] shrink-0 mt-0.5" />
                          <div>
                            <p className="font-bold">Dine-In — Table Assigned by Staff</p>
                            <p className="text-[11px] text-slate-600 mt-0.5">
                              Your order will go straight to our kitchen and staff will allocate your table upon seating. For instant table linking, scan the QR code on your table.
                            </p>
                          </div>
                        </div>
                      )
                    )}
                  </div>

                  {/* ASAP or Scheduled */}
                  <div className="flex items-center gap-2 text-xs">
                    <button
                      type="button"
                      onClick={() => setScheduleType('asap')}
                      className={`flex-1 rounded-xl border py-2 font-semibold ${
                        scheduleType === 'asap' ? 'border-[#0D1729] bg-[#FFF8ED]' : 'border-slate-200'
                      }`}
                    >
                      ASAP (~{publicSettings.defaultPrepTimeMins} mins)
                    </button>
                    <button
                      type="button"
                      onClick={() => setScheduleType('scheduled')}
                      className={`flex-1 rounded-xl border py-2 font-semibold ${
                        scheduleType === 'scheduled' ? 'border-[#0D1729] bg-[#FFF8ED]' : 'border-slate-200'
                      }`}
                    >
                      Schedule Time
                    </button>
                    {scheduleType === 'scheduled' && (
                      <input
                        type="time"
                        value={scheduledTime}
                        onChange={(e) => setScheduledTime(e.target.value)}
                        className="rounded-xl border border-slate-300 px-2 py-1.5"
                      />
                    )}
                  </div>

                  {/* Delivery Address & Backend Driving Distance Quote */}
                  {fulfillment === 'delivery' && (
                    <div className="rounded-xl border border-[#0D1729]/15 bg-[#FFF8ED] p-4 space-y-2.5 text-xs">
                      <p className="font-bold text-[#0D1729] flex items-center gap-1.5">
                        <Truck className="h-4 w-4" /> Delivery Address &amp; Driving Distance Fee
                      </p>
                      <div className="relative">
                        <input
                          type="text"
                          value={deliveryAddress}
                          onChange={(e) => setDeliveryAddress(e.target.value)}
                          placeholder="Enter Brisbane street address..."
                          className="w-full rounded-xl border border-slate-300 bg-white px-3 py-2 text-xs"
                        />
                        {addressSuggestions.length > 0 && (
                          <div className="absolute z-10 mt-1 w-full rounded-xl border border-slate-200 bg-white shadow-lg divide-y">
                            {addressSuggestions.map((s) => (
                              <button
                                key={s.placeId}
                                type="button"
                                onClick={() => {
                                  setDeliveryAddress(s.description);
                                  setAddressSuggestions([]);
                                }}
                                className="w-full text-left px-3 py-2 hover:bg-slate-50"
                              >
                                {s.description}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => checkDeliveryQuote(false)}
                        className="w-full rounded-xl bg-[#0D1729] py-2 font-bold text-[#FFC107]"
                      >
                        Calculate Delivery Fee
                      </button>

                      {environment === 'test' && (
                        <div className="rounded-xl border border-amber-300 bg-amber-50 p-2.5 space-y-2">
                          <p className="font-bold text-amber-900">Test Environment Delivery Simulator</p>
                          <div className="flex gap-2">
                            <input
                              type="number"
                              step="0.1"
                              value={simDistanceKm}
                              onChange={(e) => setSimDistanceKm(e.target.value)}
                              className="w-24 rounded border border-amber-300 bg-white px-2 py-1 font-mono"
                              placeholder="km"
                            />
                            <button
                              type="button"
                              onClick={() => checkDeliveryQuote(true)}
                              className="flex-1 rounded bg-amber-900 py-1.5 font-bold text-white"
                            >
                              Simulate {simDistanceKm} km Quote
                            </button>
                          </div>
                        </div>
                      )}

                      {deliveryQuote?.eligible && (
                        <p className="text-emerald-700 font-semibold">
                          Delivery Fee: {formatAUD(deliveryQuote.fee)} · {deliveryQuote.breakdown}
                        </p>
                      )}
                      {deliveryQuote && !deliveryQuote.eligible && (
                        <p className="text-[#B91C1C] font-medium">{deliveryQuote.error}</p>
                      )}
                    </div>
                  )}

                  {/* Bag Items */}
                  <div className="divide-y divide-slate-100">
                    {cart.map((item) => {
                      const matchedProd = products.find((p) => p.id === item.productId);
                      return (
                        <div key={item.lineId} className="py-3 flex items-center justify-between gap-2.5">
                          <div className="flex items-center gap-2.5 min-w-0">
                            <img
                              src={matchedProd?.imageUrl || `/images/menu/${item.productId}.webp`}
                              alt={item.productName}
                              className="h-11 w-14 rounded-lg object-cover shrink-0 border border-slate-200"
                            />
                            <div className="min-w-0">
                              <p className="font-bold text-[#0D1729] truncate">{item.productName}</p>
                              <p className="text-xs text-slate-500">
                                {formatAUD(item.unitPrice)}
                                {item.spiceLevel && item.spiceLevel !== 'none' ? ` · ${item.spiceLevel}` : ''}
                                {item.addons.length > 0 ? ` · +${item.addons.map((a) => a.name).join(', ')}` : ''}
                              </p>
                              {item.instructions && (
                                <p className="text-[11px] italic text-amber-700 truncate">
                                  Note: {item.instructions}
                                </p>
                              )}
                            </div>
                          </div>
                          <div className="flex items-center gap-1.5 shrink-0">
                            <button
                              type="button"
                              onClick={() =>
                                setCart((p) =>
                                  p
                                    .map((x) =>
                                      x.lineId === item.lineId
                                        ? x.quantity > 1
                                          ? {
                                              ...x,
                                              quantity: x.quantity - 1,
                                              lineTotal: roundMoney((x.quantity - 1) * x.unitPrice),
                                            }
                                          : null
                                        : x
                                    )
                                    .filter((x): x is OrderItem => Boolean(x))
                                )
                              }
                              className="h-7 w-7 rounded-lg border border-slate-200 flex items-center justify-center hover:bg-slate-100"
                            >
                              <Minus className="h-3 w-3" />
                            </button>
                            <span className="w-5 text-center font-mono text-xs font-bold tabular-nums">
                              {item.quantity}
                            </span>
                            <button
                              type="button"
                              onClick={() =>
                                setCart((p) =>
                                  p.map((x) =>
                                    x.lineId === item.lineId
                                      ? {
                                          ...x,
                                          quantity: x.quantity + 1,
                                          lineTotal: roundMoney((x.quantity + 1) * x.unitPrice),
                                        }
                                      : x
                                  )
                                )
                              }
                              className="h-7 w-7 rounded-lg border border-slate-200 flex items-center justify-center hover:bg-slate-100"
                            >
                              <Plus className="h-3 w-3" />
                            </button>
                            <span className="w-16 text-right font-mono font-bold tabular-nums text-[#0D1729]">
                              {formatAUD(item.lineTotal)}
                            </span>
                            <button
                              type="button"
                              onClick={() => setCart((p) => p.filter((x) => x.lineId !== item.lineId))}
                              className="text-slate-400 hover:text-[#B91C1C] p-1"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                      );
                    })}
                  </div>

                  {/* Auto-Applied Best Offer & Optional Promo Code + Loyalty */}
                  <div className="space-y-2.5 text-xs">
                    {activeOffer ? (
                      <div className="rounded-xl border border-emerald-200 bg-emerald-50 px-3.5 py-2.5 flex items-center justify-between gap-2">
                        <div className="min-w-0">
                          <p className="font-bold text-emerald-900 flex items-center gap-1.5">
                            <Sparkles className="h-3.5 w-3.5 text-emerald-700 shrink-0" />
                            <span>
                              {activeOffer.source === 'auto'
                                ? 'Best Offer Auto-Applied'
                                : 'Offer Applied'}
                              : <span className="font-mono">{activeOffer.coupon.code}</span>
                            </span>
                          </p>
                          <p className="text-[11px] text-emerald-800 mt-0.5">
                            Saving {formatAUD(activeOffer.benefit)}
                            {activeOffer.freeDelivery ? ' (Free Delivery included)' : ''}
                          </p>
                        </div>
                        {activeOffer.source === 'manual' &&
                          bestAutoOffer &&
                          bestAutoOffer.coupon.id !== activeOffer.coupon.id &&
                          bestAutoOffer.benefit > activeOffer.benefit && (
                            <button
                              type="button"
                              onClick={() => {
                                setManualCouponCode(null);
                                setCouponCode('');
                                addToast(
                                  'success',
                                  `Switched to best auto-offer ${bestAutoOffer.coupon.code} (-${formatAUD(bestAutoOffer.benefit)}).`
                                );
                              }}
                              className="shrink-0 rounded-lg bg-emerald-700 px-2.5 py-1 text-[11px] font-bold text-white hover:bg-emerald-800"
                            >
                              Save {formatAUD(bestAutoOffer.benefit)}
                            </button>
                          )}
                      </div>
                    ) : activeWebsiteCoupons.length > 0 ? (
                      <div className="rounded-xl border border-slate-200 bg-slate-50 px-3.5 py-2 text-[11px] text-slate-600 flex items-center gap-2">
                        <Tag className="h-3.5 w-3.5 text-slate-400 shrink-0" />
                        <span>
                          No active offer applies to this bag yet — continuing smoothly with no extra steps.
                        </span>
                      </div>
                    ) : null}

                    <div className="flex gap-2">
                      <input
                        type="text"
                        value={couponCode}
                        onChange={(e) => setCouponCode(e.target.value)}
                        placeholder="Have another promo code? (optional)"
                        className="flex-1 rounded-xl border border-slate-300 px-3 py-2 uppercase"
                      />
                      <button
                        type="button"
                        onClick={() => handleApplyCoupon()}
                        className="rounded-xl border border-[#0D1729] px-4 py-2 font-bold text-[#0D1729] hover:bg-[#0D1729] hover:text-[#FFC107] transition"
                      >
                        Apply
                      </button>
                    </div>
                    {myCustomerProfile && myCustomerProfile.loyaltyPoints >= 100 && (
                      <label className="flex items-center gap-2 text-emerald-800 font-medium">
                        <input
                          type="checkbox"
                          checked={redeemPoints}
                          onChange={(e) => setRedeemPoints(e.target.checked)}
                        />
                        Redeem {myCustomerProfile.loyaltyPoints} loyalty points (-
                        {formatAUD(
                          Math.floor(myCustomerProfile.loyaltyPoints / 100) *
                            (publicSettings.loyaltyConfig?.dollarsPer100Points ?? 5)
                        )}
                        )
                      </label>
                    )}
                  </div>

                  {/* Contact Details */}
                  <div className="space-y-2 text-xs">
                    <p className="font-bold text-[#0D1729]">Your Contact Details</p>
                    <input
                      type="text"
                      value={custName}
                      onChange={(e) => setCustName(e.target.value)}
                      placeholder="Full name *"
                      className="w-full rounded-xl border border-slate-300 px-3 py-2"
                    />
                    <div className="grid grid-cols-2 gap-2">
                      <input
                        type="tel"
                        value={custPhone}
                        onChange={(e) => setCustPhone(e.target.value)}
                        placeholder="Mobile phone *"
                        className="rounded-xl border border-slate-300 px-3 py-2"
                      />
                      <input
                        type="email"
                        value={custEmail}
                        onChange={(e) => setCustEmail(e.target.value)}
                        placeholder="Email for receipt"
                        className="rounded-xl border border-slate-300 px-3 py-2"
                      />
                    </div>
                    <label className="flex items-start gap-2 text-[11px] text-slate-600 pt-1">
                      <input
                        type="checkbox"
                        checked={marketingConsent}
                        onChange={(e) => setMarketingConsent(e.target.checked)}
                        className="mt-0.5"
                      />
                      I consent to receive occasional offers &amp; loyalty promotions from The Egg Town Brisbane.
                    </label>
                  </div>
                </>
              )}
            </div>

            {cart.length > 0 && (
              <div className="border-t border-slate-200 bg-[#FFF8ED] p-5 space-y-3">
                <div className="space-y-1 text-xs">
                  <div className="flex justify-between">
                    <span>Subtotal</span>
                    <span className="font-mono tabular-nums">{formatAUD(totals.subtotal)}</span>
                  </div>
                  {totals.discountAmount > 0 && (
                    <div className="flex justify-between text-emerald-700 font-semibold">
                      <span>
                        Discount{appliedCoupon ? ` (${appliedCoupon})` : ''}
                        {redeemPoints && loyaltyDiscount > 0 ? ' + Loyalty' : ''}
                      </span>
                      <span className="font-mono tabular-nums">-{formatAUD(totals.discountAmount)}</span>
                    </div>
                  )}
                  {fulfillment === 'delivery' && (
                    <div className="flex justify-between">
                      <span>
                        Delivery Fee
                        {freeDeliveryCoupon && appliedCoupon ? ` (Free · ${appliedCoupon})` : ''}
                      </span>
                      <span className="font-mono tabular-nums">
                        {freeDeliveryCoupon ? 'FREE' : formatAUD(effectiveDeliveryFee)}
                      </span>
                    </div>
                  )}
                  {publicSettings.gstRegistered && (
                    <div className="flex justify-between text-slate-500">
                      <span>Includes GST (10%)</span>
                      <span className="font-mono tabular-nums">{formatAUD(totals.gstAmount)}</span>
                    </div>
                  )}
                  <div className="flex justify-between text-base font-extrabold text-[#0D1729] pt-1.5 border-t border-[#0D1729]/15">
                    <span>Total</span>
                    <span className="font-mono tabular-nums">{formatAUD(totals.total)}</span>
                  </div>
                </div>

                {!firebaseUser ? (
                  <button
                    type="button"
                    onClick={signInWithGoogle}
                    className="w-full flex items-center justify-center gap-2 rounded-xl bg-[#0D1729] py-3.5 text-sm font-bold text-[#FFC107]"
                  >
                    <ShieldCheck className="h-4 w-4" />
                    Sign In with Google to Place Order
                  </button>
                ) : (
                  <div className="space-y-2">
                    <button
                      type="button"
                      disabled={placingOrder}
                      onClick={() => handlePlaceOrder(false)}
                      className="w-full rounded-xl bg-[#FFC107] py-3.5 text-sm font-extrabold text-[#0D1729] hover:bg-[#F59E0B] disabled:opacity-50 transition"
                    >
                      {placingOrder ? 'Placing Order...' : `Place Order · ${formatAUD(totals.total)}`}
                    </button>
                    {environment === 'test' && (
                      <button
                        type="button"
                        disabled={placingOrder}
                        onClick={() => handlePlaceOrder(true)}
                        className="w-full rounded-xl bg-amber-900 py-2.5 text-xs font-bold text-white"
                      >
                        Test Environment: Place + Simulate Paid Online Checkout
                      </button>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>
        </div>
      )}

      {/* My Profile, Order Tracking & Smart Past-Order Reorder Modal */}
      {showOrderHistory && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/65 p-4 overflow-y-auto">
          <div className="w-full max-w-2xl rounded-2xl bg-white shadow-2xl overflow-hidden my-auto">
            <div className="flex items-center justify-between bg-[#0D1729] px-5 py-4 text-white">
              <div>
                <h3 className="font-display text-lg font-bold">My Profile &amp; Past Orders</h3>
                <p className="text-[11px] text-slate-300">
                  Track orders or reorder available items with updated live prices &amp; best eligible offers
                </p>
              </div>
              <button
                type="button"
                onClick={() => setShowOrderHistory(false)}
                className="rounded-lg p-1 hover:bg-white/10"
              >
                <X className="h-5 w-5" />
              </button>
            </div>
            <div className="p-5 space-y-5 max-h-[78vh] overflow-y-auto">
              {!firebaseUser ? (
                <div className="py-8 text-center space-y-3">
                  <p className="text-sm text-slate-600">
                    Sign in to view your profile, loyalty points, and past orders for 1-tap reordering.
                  </p>
                  <button
                    type="button"
                    onClick={signInWithGoogle}
                    className="rounded-xl bg-[#0D1729] px-5 py-2.5 text-xs font-bold text-[#FFC107]"
                  >
                    Sign In with Google
                  </button>
                </div>
              ) : (
                <>
                  {/* Customer Profile Card */}
                  <div className="rounded-xl border border-[#0D1729]/12 bg-[#FFF8ED] p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <div className="h-11 w-11 rounded-full bg-[#0D1729] text-[#FFC107] flex items-center justify-center font-display text-base font-extrabold shrink-0">
                        {(myCustomerProfile?.name || firebaseUser.displayName || firebaseUser.email || 'G')
                          .charAt(0)
                          .toUpperCase()}
                      </div>
                      <div className="min-w-0">
                        <p className="font-bold text-sm text-[#0D1729] truncate">
                          {myCustomerProfile?.name || firebaseUser.displayName || 'Egg Town Customer'}
                        </p>
                        <p className="text-xs text-slate-600 truncate">
                          {myCustomerProfile?.email || firebaseUser.email}
                          {myCustomerProfile?.phone ? ` · ${myCustomerProfile.phone}` : ''}
                        </p>
                        {myCustomerProfile?.defaultAddress && (
                          <p className="text-[11px] text-slate-500 truncate mt-0.5">
                            {myCustomerProfile.defaultAddress}
                          </p>
                        )}
                      </div>
                    </div>
                    <div className="flex items-center gap-3 shrink-0">
                      <div className="rounded-lg bg-white border border-[#0D1729]/10 px-3 py-1.5 text-center">
                        <p className="text-[10px] uppercase font-bold text-slate-500">Loyalty</p>
                        <p className="font-mono text-sm font-extrabold text-[#B91C1C] tabular-nums">
                          {myCustomerProfile?.loyaltyPoints ?? 0} pts
                        </p>
                      </div>
                      <div className="rounded-lg bg-white border border-[#0D1729]/10 px-3 py-1.5 text-center">
                        <p className="text-[10px] uppercase font-bold text-slate-500">Orders</p>
                        <p className="font-mono text-sm font-extrabold text-[#0D1729] tabular-nums">
                          {myOrders.length}
                        </p>
                      </div>
                    </div>
                  </div>

                  {myOrders.length === 0 ? (
                    <div className="py-8 text-center space-y-3">
                      <p className="text-sm text-slate-500">You have not placed any orders yet.</p>
                      <button
                        type="button"
                        onClick={() => {
                          setShowOrderHistory(false);
                          scrollToMenu();
                        }}
                        className="rounded-xl bg-[#FFC107] px-5 py-2 text-xs font-extrabold text-[#0D1729] hover:bg-[#F59E0B]"
                      >
                        Browse Menu
                      </button>
                    </div>
                  ) : (
                    <>
                      {trackedOrder && (() => {
                        const trackedPreview = getReorderPreview(trackedOrder);
                        return (
                          <div className="rounded-xl border border-slate-200 bg-white p-4 space-y-3 shadow-xs">
                            <div className="flex items-start justify-between gap-3">
                              <div>
                                <p className="text-[10px] font-bold uppercase tracking-wider text-emerald-700">
                                  Selected Order Status
                                </p>
                                <p className="font-mono text-base font-bold text-[#0D1729]">
                                  Order #{trackedOrder.orderNumber}
                                </p>
                                <p className="text-xs text-slate-500">
                                  {formatBrisbaneDateTime(trackedOrder.createdAt)} ·{' '}
                                  {trackedOrder.orderType === 'pickup'
                                    ? 'Takeaway'
                                    : trackedOrder.orderType === 'dine_in'
                                    ? `Dine-In${trackedOrder.tableNumber ? ` (Table ${trackedOrder.tableNumber})` : ''}`
                                    : 'Delivery'}
                                </p>
                              </div>
                              <div className="text-right">
                                <span className="font-mono text-base font-extrabold text-[#0D1729] tabular-nums block">
                                  {formatAUD(trackedOrder.total)}
                                </span>
                                <button
                                  type="button"
                                  disabled={trackedPreview.availableCount === 0}
                                  onClick={() => handleReorder(trackedOrder)}
                                  className="mt-1.5 inline-flex items-center gap-1 rounded-lg bg-[#FFC107] px-3 py-1.5 text-[11px] font-extrabold text-[#0D1729] hover:bg-[#F59E0B] disabled:opacity-40 transition"
                                >
                                  <RotateCcw className="h-3 w-3" />
                                  Reorder
                                </button>
                              </div>
                            </div>

                            {/* Itemized dishes in tracked order */}
                            <div className="rounded-lg bg-[#FFF8ED] px-3 py-2 text-xs text-slate-700 space-y-1">
                              {(trackedOrder.items || []).map((item, idx) => (
                                <div key={`${item.lineId || idx}`} className="flex items-center justify-between gap-2">
                                  <span className="truncate">
                                    <strong className="text-[#0D1729]">{item.quantity}×</strong> {item.productName}
                                    {item.addons?.length ? ` (+${item.addons.map((a) => a.name).join(', ')})` : ''}
                                  </span>
                                  <span className="font-mono text-[11px] font-semibold tabular-nums shrink-0">
                                    {formatAUD(item.lineTotal)}
                                  </span>
                                </div>
                              ))}
                            </div>

                            <div className="grid grid-cols-5 gap-1 pt-1">
                              {(['new', 'accepted', 'preparing', 'ready', 'completed'] as const).map((step, idx) => {
                                const orderIdx = [
                                  'new',
                                  'accepted',
                                  'preparing',
                                  'ready',
                                  'collected',
                                  'served',
                                  'out_for_delivery',
                                  'completed',
                                ].indexOf(trackedOrder.status);
                                const reached =
                                  orderIdx >= idx ||
                                  (idx === 4 && ['completed', 'collected', 'served'].includes(trackedOrder.status));
                                return (
                                  <div key={step} className="text-center">
                                    <div className={`h-2 rounded-full ${reached ? 'bg-emerald-600' : 'bg-slate-200'}`} />
                                    <span
                                      className={`mt-1 block text-[10px] capitalize font-semibold ${
                                        reached ? 'text-emerald-700' : 'text-slate-400'
                                      }`}
                                    >
                                      {step}
                                    </span>
                                  </div>
                                );
                              })}
                            </div>

                            <div className="flex items-center gap-2 text-xs text-emerald-800 font-semibold pt-1">
                              {trackedOrder.status === 'completed' ? (
                                <CheckCircle2 className="h-4 w-4" />
                              ) : (
                                <Clock className="h-4 w-4" />
                              )}
                              Status: <span className="uppercase">{trackedOrder.status.replace('_', ' ')}</span> ·
                              Payment: <span className="uppercase">{trackedOrder.paymentStatus.replace('_', ' ')}</span>
                            </div>
                          </div>
                        );
                      })()}

                      {/* Past Orders List with Live Price & Availability + 1-Click Reorder */}
                      <div className="space-y-2.5">
                        <div className="flex items-center justify-between">
                          <p className="text-xs font-bold uppercase tracking-wider text-slate-500">
                            Past Orders ({myOrders.length})
                          </p>
                          <p className="text-[11px] text-emerald-700 font-medium">
                            Reorder updates prices &amp; auto-applies best offer
                          </p>
                        </div>

                        <div className="space-y-2.5">
                          {myOrders.map((o) => {
                            const preview = getReorderPreview(o);
                            const isSelected = trackedOrder?.id === o.id;
                            const orderModeLabel =
                              o.orderType === 'pickup'
                                ? 'Takeaway'
                                : o.orderType === 'dine_in'
                                ? 'Dine-In'
                                : 'Delivery';
                            return (
                              <div
                                key={o.id}
                                className={`rounded-xl border p-3.5 transition ${
                                  isSelected
                                    ? 'border-[#0D1729] bg-[#FFF8ED]/70'
                                    : 'border-slate-200 bg-white hover:border-slate-300'
                                }`}
                              >
                                <div className="flex items-start justify-between gap-3">
                                  <div className="min-w-0">
                                    <div className="flex items-center gap-2 flex-wrap">
                                      <span className="font-mono text-xs font-extrabold text-[#0D1729]">
                                        #{o.orderNumber}
                                      </span>
                                      <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-bold text-slate-700">
                                        {orderModeLabel}
                                      </span>
                                      <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-bold uppercase text-emerald-800">
                                        {o.status.replace('_', ' ')}
                                      </span>
                                    </div>
                                    <p className="text-[11px] text-slate-500 mt-0.5">
                                      {formatBrisbaneDateTime(o.createdAt)}
                                    </p>
                                  </div>
                                  <div className="text-right shrink-0">
                                    <p className="text-[10px] text-slate-500">Paid</p>
                                    <p className="font-mono text-xs font-extrabold text-[#0D1729] tabular-nums">
                                      {formatAUD(o.total)}
                                    </p>
                                  </div>
                                </div>

                                <p className="text-xs text-slate-700 mt-2 line-clamp-2">
                                  {(o.items || [])
                                    .map((it) => `${it.quantity}× ${it.productName}`)
                                    .join(', ')}
                                </p>

                                {/* Live Availability & Updated Pricing Summary */}
                                <div className="mt-2.5 pt-2.5 border-t border-slate-100 flex flex-wrap items-center justify-between gap-2">
                                  <div className="text-[11px] space-y-0.5">
                                    {preview.availableCount === 0 ? (
                                      <p className="font-semibold text-[#B91C1C]">
                                        Items currently sold out / unavailable
                                      </p>
                                    ) : (
                                      <>
                                        <p className="text-slate-600">
                                          Current menu price:{' '}
                                          <span className="font-mono font-bold text-[#0D1729] tabular-nums">
                                            {formatAUD(preview.updatedSubtotal)}
                                          </span>
                                          {preview.priceChanged && (
                                            <span className="ml-1 text-amber-700 font-semibold">(updated)</span>
                                          )}
                                        </p>
                                        {preview.unavailableCount > 0 && (
                                          <p className="text-amber-700 font-medium">
                                            Unavailable skipped: {preview.unavailableNames.join(', ')}
                                          </p>
                                        )}
                                      </>
                                    )}
                                  </div>

                                  <div className="flex items-center gap-2 shrink-0">
                                    <button
                                      type="button"
                                      onClick={() => setConfirmedOrderId(o.id)}
                                      className="rounded-lg border border-slate-300 px-3 py-1.5 text-[11px] font-bold text-slate-700 hover:bg-slate-50"
                                    >
                                      Track
                                    </button>
                                    <button
                                      type="button"
                                      disabled={preview.availableCount === 0}
                                      onClick={() => handleReorder(o)}
                                      className="inline-flex items-center gap-1 rounded-lg bg-[#FFC107] px-3 py-1.5 text-[11px] font-extrabold text-[#0D1729] hover:bg-[#F59E0B] disabled:opacity-40 transition"
                                    >
                                      <RotateCcw className="h-3 w-3" />
                                      Reorder
                                    </button>
                                  </div>
                                </div>
                              </div>
                            );
                          })}
                        </div>
                      </div>
                    </>
                  )}
                </>
              )}
            </div>
          </div>
        </div>
      )}

      {/* Native Offers & Loyalty Sheet */}
      {showOffersModal && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 sm:p-4"
          onClick={() => setShowOffersModal(false)}
        >
          <div
            className="w-full max-w-lg rounded-t-3xl sm:rounded-2xl bg-[#FFF8ED] shadow-2xl overflow-hidden max-h-[88dvh] flex flex-col pb-safe"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="px-5 py-4 bg-[#0D1729] text-white flex items-center justify-between shrink-0">
              <div className="flex items-center gap-2.5">
                <Sparkles className="h-5 w-5 text-[#FFC107]" />
                <div>
                  <h3 className="font-display text-base sm:text-lg font-extrabold">
                    Offers &amp; Loyalty Rewards
                  </h3>
                  <p className="text-[11px] text-slate-300">
                    Best eligible deal is applied automatically at checkout
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowOffersModal(false)}
                aria-label="Close offers"
                className="rounded-xl p-1.5 text-slate-300 hover:bg-white/10 hover:text-white"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto ios-scroll p-4 sm:p-5 space-y-4">
              {/* Auto-Applied Website Offers */}
              <div className="rounded-2xl bg-white border border-[#0D1729]/10 p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-extrabold uppercase tracking-wider text-[#B91C1C] inline-flex items-center gap-1.5">
                    <Tag className="h-3.5 w-3.5" /> Website Offers
                  </p>
                  <span className="text-[11px] font-semibold text-emerald-700">Auto-applied</span>
                </div>

                {offerEvaluations.length > 0 ? (
                  <div className="space-y-2">
                    {[...offerEvaluations]
                      .sort((a, b) => Number(b.valid) - Number(a.valid) || b.benefit - a.benefit)
                      .map((ev) => {
                        const c = ev.coupon;
                        const isApplied = activeOffer?.coupon.id === c.id;
                        const offerSummary =
                          c.type === 'percentage'
                            ? `${c.value}% off`
                            : c.type === 'free_delivery'
                            ? 'Free delivery'
                            : c.type === 'first_order'
                            ? `${formatAUD(c.value)} off 1st order`
                            : `${formatAUD(c.value)} off`;
                        return (
                          <div
                            key={c.id}
                            className={`flex items-center justify-between gap-2 rounded-xl border px-3 py-2.5 transition ${
                              isApplied
                                ? 'bg-emerald-50 border-emerald-300'
                                : 'bg-[#FFF8ED] border-[#0D1729]/10'
                            }`}
                          >
                            <div className="min-w-0">
                              <div className="flex items-center gap-1.5 flex-wrap">
                                <p className="font-mono text-xs font-extrabold text-[#0D1729]">{c.code}</p>
                                {isApplied && (
                                  <span className="rounded bg-emerald-600 px-1.5 py-0.5 text-[10px] font-bold text-white">
                                    Applied · -{formatAUD(ev.benefit)}
                                  </span>
                                )}
                              </div>
                              <p className="text-[11px] text-slate-600">
                                {offerSummary}
                                {c.minOrderAmount ? ` · Min ${formatAUD(c.minOrderAmount)}` : ''}
                              </p>
                              {!isApplied && cart.length > 0 && !ev.valid && ev.reason && (
                                <p className="text-[10px] text-slate-500 mt-0.5">
                                  {ev.reason} (skipped automatically)
                                </p>
                              )}
                            </div>
                            {isApplied ? (
                              <button
                                type="button"
                                onClick={() => {
                                  setShowOffersModal(false);
                                  setCartOpen(true);
                                }}
                                className="shrink-0 rounded-lg bg-emerald-700 px-2.5 py-1.5 text-[11px] font-extrabold text-white hover:bg-emerald-800"
                              >
                                View Bag
                              </button>
                            ) : (
                              <button
                                type="button"
                                onClick={() => {
                                  if (cart.length === 0) {
                                    setShowOffersModal(false);
                                    addToast(
                                      'info',
                                      `${c.code} will auto-apply once your bag qualifies.`
                                    );
                                  } else if (ev.valid) {
                                    handleApplyCoupon(c.code);
                                    setShowOffersModal(false);
                                    setCartOpen(true);
                                  } else {
                                    addToast(
                                      'info',
                                      `${c.code} isn't eligible yet (${ev.reason || 'criteria not met'}) — skipped smoothly.`
                                    );
                                  }
                                }}
                                className={`shrink-0 rounded-lg px-2.5 py-1.5 text-[11px] font-extrabold transition ${
                                  cart.length > 0 && !ev.valid
                                    ? 'bg-slate-200 text-slate-600'
                                    : 'bg-[#FFC107] text-[#0D1729] hover:bg-[#F59E0B]'
                                }`}
                              >
                                {cart.length === 0 ? 'Add Items' : ev.valid ? 'Apply' : 'Not Eligible'}
                              </button>
                            )}
                          </div>
                        );
                      })}
                  </div>
                ) : (
                  <p className="text-xs text-slate-500">
                    No active coupon codes right now — enjoy $0 Takeaway fees and Loyalty Points on every order!
                  </p>
                )}
              </div>

              {/* Loyalty Rewards Card */}
              <div className="rounded-2xl bg-[#0D1729] text-white p-4 space-y-3">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-bold uppercase tracking-wider text-[#FFC107] inline-flex items-center gap-1.5">
                    <Award className="h-4 w-4" /> Egg Town Loyalty
                  </p>
                  {firebaseUser && (
                    <span className="rounded-lg bg-[#FFC107] px-2.5 py-0.5 text-xs font-extrabold text-[#0D1729] tabular-nums">
                      {myCustomerProfile?.loyaltyPoints ?? 0} pts
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-300 leading-relaxed">
                  Earn {publicSettings.loyaltyConfig?.pointsPerDollar ?? 1} point per $1 spent online.
                  Redeem 100 points for {formatAUD(publicSettings.loyaltyConfig?.dollarsPer100Points ?? 5)} off at checkout.
                </p>
                {!firebaseUser && (
                  <button
                    type="button"
                    onClick={signInWithGoogle}
                    className="inline-flex items-center gap-1.5 rounded-xl bg-[#FFC107] px-4 py-2 text-xs font-extrabold text-[#0D1729] hover:bg-[#F59E0B]"
                  >
                    <Gift className="h-3.5 w-3.5" /> Sign In to Earn Points
                  </button>
                )}
              </div>

              {/* Order Direct Savings */}
              <div className="grid grid-cols-2 gap-3">
                <button
                  type="button"
                  onClick={() => {
                    startOrderMode('pickup', false);
                    setShowOffersModal(false);
                  }}
                  className="rounded-2xl bg-white border border-[#0D1729]/10 p-3.5 text-left hover:border-[#0D1729]/30 transition space-y-1"
                >
                  <Store className="h-4 w-4 text-[#F59E0B]" />
                  <p className="text-xs font-extrabold text-[#0D1729]">$0 Takeaway Fee</p>
                  <p className="text-[11px] text-slate-500">Order direct, zero markups</p>
                </button>
                <button
                  type="button"
                  onClick={() => {
                    startOrderMode('delivery', false);
                    setShowOffersModal(false);
                  }}
                  className="rounded-2xl bg-white border border-[#0D1729]/10 p-3.5 text-left hover:border-[#0D1729]/30 transition space-y-1"
                >
                  <Truck className="h-4 w-4 text-[#B91C1C]" />
                  <p className="text-xs font-extrabold text-[#0D1729]">
                    Delivery from {formatAUD(publicSettings.deliveryConfig?.baseFee ?? 4.99)}
                  </p>
                  <p className="text-[11px] text-slate-500">
                    Up to {publicSettings.deliveryConfig?.maxRadiusKm ?? 10} km around Coopers Plains
                  </p>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Native Store Info, Hours, Location & Contact Sheet */}
      {showStoreInfo && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/60 sm:p-4"
          onClick={() => setShowStoreInfo(false)}
        >
          <div
            className="w-full max-w-lg rounded-t-3xl sm:rounded-2xl bg-[#FFF8ED] shadow-2xl overflow-hidden max-h-[90dvh] flex flex-col pb-safe"
            onClick={(e) => e.stopPropagation()}
          >
            {/* Brand Header */}
            <div className="px-5 py-4 bg-[#0D1729] text-white flex items-center justify-between gap-3 shrink-0">
              <div className="flex items-center gap-3 min-w-0">
                <img
                  src={EGG_TOWN_LOGO}
                  alt="The Egg Town Brisbane logo"
                  className="h-11 w-auto object-contain shrink-0"
                />
                <div className="min-w-0">
                  <h3 className="font-display text-base sm:text-lg font-extrabold truncate">
                    The Egg Town Brisbane
                  </h3>
                  <p className="text-[11px] font-bold text-[#FFC107]">
                    Har Anda, Ek Naya Swad! · {openStatus.label}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setShowStoreInfo(false)}
                aria-label="Close store info"
                className="rounded-xl p-1.5 text-slate-300 hover:bg-white/10 hover:text-white shrink-0"
              >
                <X className="h-5 w-5" />
              </button>
            </div>

            <div className="flex-1 overflow-y-auto ios-scroll p-4 sm:p-5 space-y-4">
              {/* Quick 1-Tap Contact & Directions */}
              <div className="grid grid-cols-3 gap-2">
                <a
                  href={`tel:${(publicSettings.phone || '0478635605').replace(/\s+/g, '')}`}
                  className="flex flex-col items-center justify-center gap-1 rounded-2xl bg-[#FFC107] py-3 px-2 text-[#0D1729] font-extrabold text-xs hover:bg-[#F59E0B] transition"
                >
                  <Phone className="h-4 w-4" />
                  <span>Call Store</span>
                </a>
                <a
                  href={appleMapsUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex flex-col items-center justify-center gap-1 rounded-2xl bg-[#0D1729] py-3 px-2 text-white font-bold text-xs hover:bg-[#17284a] transition"
                >
                  <Navigation className="h-4 w-4 text-[#FFC107]" />
                  <span>Apple Maps</span>
                </a>
                <a
                  href={mapsDirectionUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="flex flex-col items-center justify-center gap-1 rounded-2xl bg-white border border-[#0D1729]/15 py-3 px-2 text-[#0D1729] font-bold text-xs hover:bg-slate-50 transition"
                >
                  <ExternalLink className="h-4 w-4 text-[#B91C1C]" />
                  <span>Google Maps</span>
                </a>
              </div>

              {/* Location & Phone Card */}
              <div className="rounded-2xl bg-white border border-[#0D1729]/10 p-4 space-y-2.5 text-xs">
                <div className="flex items-start gap-2.5">
                  <MapPin className="h-4 w-4 text-[#B91C1C] shrink-0 mt-0.5" />
                  <div>
                    <p className="font-bold text-[#0D1729]">
                      {publicSettings.address || '288 Musgrave Road, Coopers Plains, QLD 4108, Australia'}
                    </p>
                    <p className="text-slate-500 mt-0.5">
                      Dine-In seating · Free Takeaway pickup · Direct Brisbane delivery
                    </p>
                  </div>
                </div>
                <div className="flex items-center justify-between pt-2 border-t border-slate-100">
                  <span className="text-slate-500">Phone</span>
                  <a
                    href={`tel:${(publicSettings.phone || '0478635605').replace(/\s+/g, '')}`}
                    className="font-mono text-sm font-extrabold text-[#0D1729] hover:text-[#B91C1C]"
                  >
                    {publicSettings.phone || '0478 635 605'}
                  </a>
                </div>
                <div className="flex items-center justify-between">
                  <span className="text-slate-500">Avg. Preparation</span>
                  <span className="font-bold text-[#0D1729]">~{publicSettings.defaultPrepTimeMins || 18} mins</span>
                </div>
                {publicSettings.abn && (
                  <div className="flex items-center justify-between">
                    <span className="text-slate-500">ABN</span>
                    <span className="font-mono text-slate-700">{publicSettings.abn}</span>
                  </div>
                )}
              </div>

              {/* Opening Hours */}
              <div className="rounded-2xl bg-white border border-[#0D1729]/10 p-4 space-y-2.5">
                <div className="flex items-center justify-between">
                  <h4 className="font-display text-sm font-extrabold text-[#0D1729] inline-flex items-center gap-1.5">
                    <Clock className="h-4 w-4 text-[#F59E0B]" />
                    Opening Hours (Brisbane)
                  </h4>
                  <span
                    className={`text-xs font-bold ${
                      openStatus.isOpen ? 'text-emerald-700' : 'text-[#B91C1C]'
                    }`}
                  >
                    {openStatus.label}
                  </span>
                </div>
                <div className="space-y-1.5 text-xs">
                  {Object.entries(publicSettings.openingHours || {}).map(([day, h]) => {
                    const isToday = day.toLowerCase() === openStatus.todayName.toLowerCase();
                    return (
                      <div
                        key={day}
                        className={`flex justify-between py-0.5 rounded-md px-1.5 ${
                          isToday ? 'bg-[#FFF8ED] font-bold text-[#0D1729]' : 'text-slate-600'
                        }`}
                      >
                        <span>
                          {day}
                          {isToday ? ' (Today)' : ''}
                        </span>
                        <span className="font-mono tabular-nums">
                          {h.closed ? 'Closed' : `${h.open} – ${h.close}`}
                        </span>
                      </div>
                    );
                  })}
                </div>
                {publicSettings.publicHolidayHours && (
                  <p className="text-[11px] text-slate-500 pt-1">{publicSettings.publicHolidayHours}</p>
                )}
              </div>

              {/* Quick Actions & Policies */}
              <div className="rounded-2xl bg-white border border-[#0D1729]/10 p-4 space-y-3">
                <div className="flex items-center justify-between flex-wrap gap-2">
                  <div className="flex items-center gap-3 text-xs font-bold text-[#0D1729]">
                    <a
                      href="https://www.instagram.com/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="hover:text-[#B91C1C]"
                    >
                      Instagram
                    </a>
                    <span className="text-slate-300">·</span>
                    <a
                      href="https://www.facebook.com/"
                      target="_blank"
                      rel="noopener noreferrer"
                      className="hover:text-[#B91C1C]"
                    >
                      Facebook
                    </a>
                  </div>
                  <PWAInstallButton variant="header" />
                </div>

                <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-slate-100 text-xs">
                  <button
                    type="button"
                    onClick={() => {
                      setShowStoreInfo(false);
                      setShowPoliciesModal(true);
                    }}
                    className="font-semibold text-slate-600 hover:text-[#0D1729] inline-flex items-center gap-1"
                  >
                    Privacy Policy &amp; Terms <ArrowRight className="h-3 w-3" />
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setShowStoreInfo(false);
                      openStaffPortal();
                    }}
                    className="font-bold text-[#0D1729] hover:text-[#B91C1C]"
                  >
                    {isAnyStaff ? 'Return to Owner Portal' : 'Staff Login'}
                  </button>
                </div>

                <p className="text-[10px] text-slate-400 leading-relaxed">
                  © {new Date().getFullYear()} The Egg Town Brisbane. Serving images may include representative dish photography until updated by the restaurant.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Privacy Policy & Ordering Terms Modal */}
      {showPoliciesModal && (
        <div
          className="fixed inset-0 z-50 flex items-end sm:items-center justify-center bg-black/65 sm:p-4"
          onClick={() => setShowPoliciesModal(false)}
        >
          <div
            className="w-full max-w-lg rounded-t-3xl sm:rounded-2xl bg-white p-6 pb-safe space-y-4 shadow-2xl text-xs text-slate-600 leading-relaxed"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between">
              <h3 className="font-display text-lg font-bold text-[#0D1729]">Privacy Policy &amp; Ordering Terms</h3>
              <button type="button" onClick={() => setShowPoliciesModal(false)}>
                <X className="h-5 w-5" />
              </button>
            </div>
            <p>
              <strong>The Egg Town Brisbane</strong> (288 Musgrave Road, Coopers Plains, QLD 4108, Australia · 0478 635
              605) collects your name, phone number, email, and delivery address solely to prepare, deliver, and provide
              receipts for your orders in accordance with Australian Privacy Principles.
            </p>
            <p>
              <strong>Payments:</strong> Raw credit card numbers and CVV codes are never stored. Online card
              transactions are processed exclusively via tokenised hosted payment sessions when Stripe is configured.
            </p>
            <p>
              <strong>Pricing &amp; GST:</strong> All menu prices are in Australian Dollars (AUD) and are GST-inclusive
              where GST registration is active. Allergen disclosures are displayed only after verification by kitchen
              management; please call 0478 635 605 for severe allergy enquiries before ordering.
            </p>
          </div>
        </div>
      )}
    </div>
  );
};
