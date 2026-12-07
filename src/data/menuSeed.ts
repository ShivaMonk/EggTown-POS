import { MenuCategory, MenuProduct, ProductModifier, RestaurantSettings, RoleConfig } from '../types';

export const BOOTSTRAPPED_OWNER_EMAIL = 'patelbiren131095@gmail.com';
export const MENU_HERO_IMAGE = '/assets/aistudio/image_dbd2e9df.png';
export const EGG_TOWN_LOGO = '/images/egg-town-logo.webp';
export const HERO_BANNER_IMAGE = '/images/hero-surti-banquet.webp';
export const KITCHEN_STORY_IMAGE = '/images/surti-tawa-kitchen.webp';

export const DEFAULT_PUBLIC_SETTINGS: Omit<RestaurantSettings, 'updatedAt'> = {
  id: 'public',
  scope: 'public',
  restaurantName: 'The Egg Town Brisbane',
  tagline: 'Har Anda, Ek Naya Swad!',
  address: '288 Musgrave Road, Coopers Plains, QLD 4108, Brisbane, Australia',
  phone: '0478 635 605',
  currency: 'AUD',
  timezone: 'Australia/Brisbane',
  abn: '',
  gstRegistered: false,
  gstRate: 10,
  gstInclusivePricing: true,
  onlineOrderingPaused: false,
  deliveryPaused: false,
  temporaryClosureMessage: '',
  defaultPrepTimeMins: 18,
  deliveryConfig: {
    pickupFee: 0,
    baseFee: 4.99,
    includedDistanceKm: 3,
    additionalRatePerKm: 1.5,
    maxRadiusKm: 10,
    minDeliveryOrder: 20,
    freeDeliveryAbove: null,
    allowedPostcodes: [],
    peakHourEnabled: false,
    peakHourSurcharge: 0,
  },
  openingHours: {
    Monday: { open: '11:30', close: '22:00', closed: false },
    Tuesday: { open: '11:30', close: '22:00', closed: false },
    Wednesday: { open: '11:30', close: '22:00', closed: false },
    Thursday: { open: '11:30', close: '22:00', closed: false },
    Friday: { open: '11:30', close: '23:00', closed: false },
    Saturday: { open: '11:30', close: '23:00', closed: false },
    Sunday: { open: '11:30', close: '22:00', closed: false },
  },
  publicHolidayHours: 'Public holiday trading hours are confirmed on Instagram and by phone on 0478 635 605.',
  receiptConfig: {
    headerText: 'The Egg Town Brisbane\nHar Anda, Ek Naya Swad!',
    footerText: 'Thank you for dining with The Egg Town Brisbane! Call 0478 635 605.',
    paperWidth: '80mm',
    showGstBreakdown: true,
  },
  paymentMethods: {
    cash: true,
    eftpos: true,
    card: true,
    onlineStripe: true,
    voucher: true,
  },
  loyaltyConfig: {
    enabled: true,
    pointsPerDollar: 1,
    dollarsPer100Points: 5,
  },
};

export const DEFAULT_PRIVATE_SETTINGS: Omit<RestaurantSettings, 'updatedAt'> = {
  ...DEFAULT_PUBLIC_SETTINGS,
  id: 'private',
  scope: 'private',
  printerConfig: {
    defaultPaperSize: '80mm',
    receiptPrinterName: 'Thermal Counter 80mm',
    kitchenPrinterName: 'Kitchen Pass Printer 80mm',
    a4PrinterName: 'Office A4 Laser Printer',
    printableMarginMm: 3,
    receiptCopies: 1,
    kitchenTicketCopies: 1,
    autoPrintCustomerReceipt: false,
    autoPrintKitchenTicket: false,
    manualPrintMode: true,
    localBridgeUrl: '',
  },
  integrations: {
    ubereats: { enabled: false, mode: 'sandbox', storeId: '', notes: 'Disabled by default until approved Merchant API credentials are added.' },
    doordash: { enabled: false, mode: 'sandbox', storeId: '', notes: 'Disabled by default until approved Marketplace/Drive credentials are added.' },
    google_maps: { enabled: false, mode: 'live', notes: 'Configure GOOGLE_MAPS_SERVER_API_KEY in server secrets for live driving distance.' },
    stripe: { enabled: false, mode: 'sandbox', notes: 'Configure STRIPE_SECRET_KEY in server secrets for live hosted card checkout.' },
    accounting: { enabled: false, mode: 'sandbox', notes: 'Optional accounting sync; CSV/Excel/PDF exports available immediately.' },
    notifications: { enabled: false, mode: 'sandbox', notes: 'Optional Twilio SMS / Resend email credentials.' },
  },
  notificationsConfig: {
    soundAlerts: true,
    lowStockThresholdAlerts: true,
  },
};

export const DEFAULT_ROLES: Omit<RoleConfig, 'updatedAt'>[] = [
  {
    id: 'owner',
    name: 'Owner / Administrator',
    description: 'Full control over all operations, financials, users, security, and integrations.',
    permissions: ['all'],
  },
  {
    id: 'manager',
    name: 'Restaurant Manager',
    description: 'Manages POS, menu, orders, refunds, tables, inventory, staff shifts, and reports.',
    permissions: ['dashboard', 'pos', 'orders', 'kds', 'tables', 'menu', 'deliveries', 'inventory', 'customers', 'reports', 'cash_register', 'users', 'settings'],
  },
  {
    id: 'cashier',
    name: 'Cashier',
    description: 'Operates POS terminal, counter orders, tables, cash register shift, and payments.',
    permissions: ['pos', 'orders', 'tables', 'cash_register', 'customers'],
  },
  {
    id: 'kitchen',
    name: 'Kitchen Staff',
    description: 'Operates full-screen Kitchen Display System and updates preparation status.',
    permissions: ['kds', 'orders', 'inventory_view'],
  },
  {
    id: 'driver',
    name: 'Delivery Driver',
    description: 'Accesses Delivery Driver Portal for assigned internal deliveries and proof of delivery.',
    permissions: ['driver_portal'],
  },
  {
    id: 'accounts',
    name: 'Accounts',
    description: 'Accesses financial reports, GST, expenses, settlements, and cash reconciliations.',
    permissions: ['dashboard', 'reports', 'expenses', 'cash_register', 'inventory_cost'],
  },
  {
    id: 'customer',
    name: 'Customer',
    description: 'Orders online, tracks own orders, and manages own loyalty profile.',
    permissions: ['storefront'],
  },
];

export const MENU_CATEGORIES_SEED: Omit<MenuCategory, 'updatedAt'>[] = [
  { id: 'cat_starter', name: 'STARTER', description: 'Crisp and spiced egg starters from the tawa', sortOrder: 1, active: true },
  { id: 'cat_street_style', name: 'STREET STYLE', description: 'Classic Indian street-style egg dishes', sortOrder: 2, active: true },
  { id: 'cat_surti_special', name: 'SURTI SPECIAL', description: 'Signature Surat-style rich egg curries and tadkas', sortOrder: 3, active: true },
  { id: 'cat_chef_special', name: 'CHEF SPECIAL', description: 'House signature creations by The Egg Town chefs', sortOrder: 4, active: true },
  { id: 'cat_sides', name: 'SIDES', description: 'Fresh breads, rice, salad, and cooling chhass', sortOrder: 5, active: true },
];

export const DEFAULT_MODIFIERS_SEED: Omit<ProductModifier, 'updatedAt'>[] = [
  { id: 'mod_extra_cheese', name: 'Extra Cheese', price: 2.5, available: true, categoryScope: 'all' },
  { id: 'mod_extra_bun', name: 'Extra Bun', price: 1.99, available: true, categoryScope: 'all' },
  { id: 'mod_extra_roti', name: 'Extra Roti', price: 1.99, available: true, categoryScope: 'all' },
  { id: 'mod_extra_butter', name: 'Extra Butter', price: 1.5, available: true, categoryScope: 'all' },
  { id: 'mod_extra_boil_egg', name: 'Extra Boiled Egg', price: 2.0, available: true, categoryScope: 'all' },
];

/**
 * Exact 38 real menu items imported from the uploaded The Egg Town Brisbane menu.
 * No invented verified allergen claims, recipes, portion sizes, or ingredient costs.
 * Each item includes an individual illustrative 4:3 1200x900 WebP photograph until
 * approved or replaced by the restaurant owner in Menu Management.
 */
const RAW_MENU_PRODUCTS_SEED: Omit<MenuProduct, 'updatedAt'>[] = [
  // STARTER (8 items)
  { id: 'prod_01', sku: 'ET-ST-01', name: 'Masala boil egg', categoryId: 'cat_starter', categoryName: 'STARTER', price: 9.99, prepTimeMins: 10, spiceLevel: 'medium', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_butter'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 1 },
  { id: 'prod_02', sku: 'ET-ST-02', name: 'Butter masala pav', categoryId: 'cat_starter', categoryName: 'STARTER', price: 9.99, prepTimeMins: 10, spiceLevel: 'medium', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_butter'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, isNew: true, sortOrder: 2 },
  { id: 'prod_03', sku: 'ET-ST-03', name: 'Green boil fry', categoryId: 'cat_starter', categoryName: 'STARTER', price: 12.99, prepTimeMins: 12, spiceLevel: 'medium', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_roti'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 3 },
  { id: 'prod_04', sku: 'ET-ST-04', name: 'Omelette', categoryId: 'cat_starter', categoryName: 'STARTER', price: 12.99, prepTimeMins: 10, spiceLevel: 'mild', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_butter'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 4 },
  { id: 'prod_05', sku: 'ET-ST-05', name: 'Egg cutlets', categoryId: 'cat_starter', categoryName: 'STARTER', price: 13.99, prepTimeMins: 14, spiceLevel: 'medium', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 5 },
  { id: 'prod_06', sku: 'ET-ST-06', name: 'Egg locho', categoryId: 'cat_starter', categoryName: 'STARTER', price: 13.99, prepTimeMins: 14, spiceLevel: 'medium', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_butter', 'mod_extra_bun'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 6 },
  { id: 'prod_07', sku: 'ET-ST-07', name: 'Cheese Tadka omelette', categoryId: 'cat_starter', categoryName: 'STARTER', price: 15.99, prepTimeMins: 12, spiceLevel: 'medium', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_butter'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 7 },
  { id: 'prod_08', sku: 'ET-ST-08', name: 'Lasan fry (hot)', categoryId: 'cat_starter', categoryName: 'STARTER', price: 16.99, prepTimeMins: 14, spiceLevel: 'hot', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_roti'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, isHot: true, sortOrder: 8 },

  // STREET STYLE (6 items)
  { id: 'prod_09', sku: 'ET-SS-01', name: 'Masala half fry', categoryId: 'cat_street_style', categoryName: 'STREET STYLE', price: 14.99, prepTimeMins: 12, spiceLevel: 'medium', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_roti'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 9 },
  { id: 'prod_10', sku: 'ET-SS-02', name: 'Masala egg rice', categoryId: 'cat_street_style', categoryName: 'STREET STYLE', price: 14.99, prepTimeMins: 15, spiceLevel: 'medium', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_boil_egg'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 10 },
  { id: 'prod_11', sku: 'ET-SS-03', name: 'Egg bhurji', categoryId: 'cat_street_style', categoryName: 'STREET STYLE', price: 16.99, prepTimeMins: 14, spiceLevel: 'medium', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_roti', 'mod_extra_butter'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 11 },
  { id: 'prod_12', sku: 'ET-SS-04', name: 'Green khima', categoryId: 'cat_street_style', categoryName: 'STREET STYLE', price: 16.99, prepTimeMins: 15, spiceLevel: 'medium', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_roti'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 12 },
  { id: 'prod_13', sku: 'ET-SS-05', name: 'Boil khima', categoryId: 'cat_street_style', categoryName: 'STREET STYLE', price: 17.99, prepTimeMins: 15, spiceLevel: 'medium', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_roti'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 13 },
  { id: 'prod_14', sku: 'ET-SS-06', name: 'Kholapuri (hot)', categoryId: 'cat_street_style', categoryName: 'STREET STYLE', price: 18.99, prepTimeMins: 16, spiceLevel: 'hot', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_roti'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, isHot: true, sortOrder: 14 },

  // SURTI SPECIAL (11 items)
  { id: 'prod_15', sku: 'ET-SU-01', name: 'Gotaro', categoryId: 'cat_surti_special', categoryName: 'SURTI SPECIAL', price: 19.99, prepTimeMins: 18, spiceLevel: 'medium', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_roti', 'mod_extra_butter'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 15 },
  { id: 'prod_16', sku: 'ET-SU-02', name: 'Egg tadka', categoryId: 'cat_surti_special', categoryName: 'SURTI SPECIAL', price: 20.99, prepTimeMins: 18, spiceLevel: 'medium', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_roti'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 16 },
  { id: 'prod_17', sku: 'ET-SU-03', name: 'Rajwadi', categoryId: 'cat_surti_special', categoryName: 'SURTI SPECIAL', price: 21.99, prepTimeMins: 20, spiceLevel: 'medium', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_roti', 'mod_extra_butter'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 17 },
  { id: 'prod_18', sku: 'ET-SU-04', name: 'Aflatun', categoryId: 'cat_surti_special', categoryName: 'SURTI SPECIAL', price: 22.99, prepTimeMins: 20, spiceLevel: 'medium', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_roti'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 18 },
  { id: 'prod_19', sku: 'ET-SU-05', name: 'Jannat', categoryId: 'cat_surti_special', categoryName: 'SURTI SPECIAL', price: 21.99, prepTimeMins: 20, spiceLevel: 'medium', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_roti'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 19 },
  { id: 'prod_20', sku: 'ET-SU-06', name: 'Australian fry', categoryId: 'cat_surti_special', categoryName: 'SURTI SPECIAL', price: 21.99, prepTimeMins: 18, spiceLevel: 'medium', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_roti'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 20 },
  { id: 'prod_21', sku: 'ET-SU-07', name: 'Bahubali tadka', categoryId: 'cat_surti_special', categoryName: 'SURTI SPECIAL', price: 21.99, prepTimeMins: 20, spiceLevel: 'medium', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_roti'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 21 },
  { id: 'prod_22', sku: 'ET-SU-08', name: 'Golmal', categoryId: 'cat_surti_special', categoryName: 'SURTI SPECIAL', price: 22.99, prepTimeMins: 20, spiceLevel: 'medium', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_roti'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 22 },
  { id: 'prod_23', sku: 'ET-SU-09', name: 'American lachko', categoryId: 'cat_surti_special', categoryName: 'SURTI SPECIAL', price: 22.99, prepTimeMins: 20, spiceLevel: 'mild', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_roti'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 23 },
  { id: 'prod_24', sku: 'ET-SU-10', name: 'Egg patra', categoryId: 'cat_surti_special', categoryName: 'SURTI SPECIAL', price: 22.99, prepTimeMins: 20, spiceLevel: 'medium', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_roti'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 24 },
  { id: 'prod_25', sku: 'ET-SU-11', name: 'Tikhari (hot)', categoryId: 'cat_surti_special', categoryName: 'SURTI SPECIAL', price: 23.99, prepTimeMins: 20, spiceLevel: 'hot', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_roti'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, isHot: true, sortOrder: 25 },

  // CHEF SPECIAL (6 items)
  { id: 'prod_26', sku: 'ET-CS-01', name: 'Egg paplet', categoryId: 'cat_chef_special', categoryName: 'CHEF SPECIAL', price: 23.99, prepTimeMins: 22, spiceLevel: 'medium', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_roti'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 26 },
  { id: 'prod_27', sku: 'ET-CS-02', name: 'Mexican fry', categoryId: 'cat_chef_special', categoryName: 'CHEF SPECIAL', price: 23.99, prepTimeMins: 20, spiceLevel: 'medium', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_roti'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 27 },
  { id: 'prod_28', sku: 'ET-CS-03', name: 'Kashmiri (hot)', categoryId: 'cat_chef_special', categoryName: 'CHEF SPECIAL', price: 24.99, prepTimeMins: 22, spiceLevel: 'hot', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_roti'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, isHot: true, sortOrder: 28 },
  { id: 'prod_29', sku: 'ET-CS-04', name: 'Tiranga', categoryId: 'cat_chef_special', categoryName: 'CHEF SPECIAL', price: 24.99, prepTimeMins: 24, spiceLevel: 'medium', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_roti'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 29 },
  { id: 'prod_30', sku: 'ET-CS-05', name: 'Egg Ghari', categoryId: 'cat_chef_special', categoryName: 'CHEF SPECIAL', price: 24.99, prepTimeMins: 22, spiceLevel: 'medium', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_bun', 'mod_extra_roti'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 30 },
  { id: 'prod_31', sku: 'ET-CS-06', name: 'Egg Dal fry with egg rice', categoryId: 'cat_chef_special', categoryName: 'CHEF SPECIAL', price: 26.99, prepTimeMins: 22, spiceLevel: 'medium', supportsSpiceSelection: true, addons: ['mod_extra_cheese', 'mod_extra_butter'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 31 },

  // SIDES (7 items)
  { id: 'prod_32', sku: 'ET-SD-01', name: 'Bun', categoryId: 'cat_sides', categoryName: 'SIDES', price: 1.99, prepTimeMins: 3, spiceLevel: 'none', supportsSpiceSelection: false, addons: ['mod_extra_butter'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 32 },
  { id: 'prod_33', sku: 'ET-SD-02', name: 'Roti', categoryId: 'cat_sides', categoryName: 'SIDES', price: 1.99, prepTimeMins: 4, spiceLevel: 'none', supportsSpiceSelection: false, addons: ['mod_extra_butter'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 33 },
  { id: 'prod_34', sku: 'ET-SD-03', name: 'Chhass', categoryId: 'cat_sides', categoryName: 'SIDES', price: 2.99, prepTimeMins: 2, spiceLevel: 'none', supportsSpiceSelection: false, addons: [], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 34 },
  { id: 'prod_35', sku: 'ET-SD-04', name: 'Bhakhri', categoryId: 'cat_sides', categoryName: 'SIDES', price: 2.99, prepTimeMins: 5, spiceLevel: 'none', supportsSpiceSelection: false, addons: ['mod_extra_butter'], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 35 },
  { id: 'prod_36', sku: 'ET-SD-05', name: 'Fry bhakhri', categoryId: 'cat_sides', categoryName: 'SIDES', price: 3.99, prepTimeMins: 6, spiceLevel: 'none', supportsSpiceSelection: false, addons: [], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 36 },
  { id: 'prod_37', sku: 'ET-SD-06', name: 'Salad', categoryId: 'cat_sides', categoryName: 'SIDES', price: 3.99, prepTimeMins: 4, spiceLevel: 'none', supportsSpiceSelection: false, addons: [], allergens: '', allergensVerified: false, gstClassification: 'gst_free', available: true, sortOrder: 37 },
  { id: 'prod_38', sku: 'ET-SD-07', name: 'Plain rice', categoryId: 'cat_sides', categoryName: 'SIDES', price: 3.99, prepTimeMins: 5, spiceLevel: 'none', supportsSpiceSelection: false, addons: [], allergens: '', allergensVerified: false, gstClassification: 'gst_inclusive', available: true, sortOrder: 38 },
];

export const DEFAULT_PRODUCT_IMAGE_MAP: Record<string, { imageUrl: string; imageAlt: string }> =
  Object.fromEntries(
    RAW_MENU_PRODUCTS_SEED.map((p) => [
      p.id,
      {
        imageUrl: `/images/menu/${p.id}.webp`,
        imageAlt: `${p.name} — ${p.categoryName} at The Egg Town Brisbane (illustrative photograph)`,
      },
    ])
  );

export const MENU_PRODUCTS_SEED: Omit<MenuProduct, 'updatedAt'>[] = RAW_MENU_PRODUCTS_SEED.map((p) => ({
  ...p,
  imageUrl: `/images/menu/${p.id}.webp`,
  imageAlt: `${p.name} — ${p.categoryName} at The Egg Town Brisbane (illustrative photograph)`,
  imageIllustrative: true,
  imageApproved: false,
}));
