import { Timestamp } from 'firebase/firestore';

export type AppEnvironment = 'production' | 'test';

export type UserRole =
  | 'owner'
  | 'manager'
  | 'cashier'
  | 'kitchen'
  | 'driver'
  | 'accounts'
  | 'customer';

export type OrderSource =
  | 'pos'
  | 'website'
  | 'ubereats'
  | 'doordash'
  | 'phone'
  | 'table_qr';

export type OrderType = 'dine_in' | 'pickup' | 'delivery';

export type TableStatus =
  | 'available'
  | 'occupied'
  | 'reserved'
  | 'awaiting_payment'
  | 'requires_cleaning'
  | 'disabled';

export type TableAllocationStatus =
  | 'unassigned'
  | 'assigned'
  | 'qr_assigned'
  | 'not_applicable';

export interface TableTransferEntry {
  fromTableId?: string;
  fromTableNumber?: string;
  toTableId: string;
  toTableNumber: string;
  transferredByUid: string;
  transferredByName: string;
  transferredAt: string;
  reason?: string;
}

export type OrderStatus =
  | 'new'
  | 'accepted'
  | 'preparing'
  | 'ready'
  | 'collected'
  | 'served'
  | 'out_for_delivery'
  | 'completed'
  | 'rejected'
  | 'cancelled'
  | 'refunded';

export type PaymentStatus =
  | 'unpaid'
  | 'pending'
  | 'partially_paid'
  | 'paid'
  | 'partially_refunded'
  | 'refunded';

export type PaymentMethod =
  | 'cash'
  | 'eftpos'
  | 'card'
  | 'online_stripe'
  | 'voucher'
  | 'marketplace_prepaid';

export type SpiceLevel = 'none' | 'mild' | 'medium' | 'hot';

export type GstClassification = 'gst_inclusive' | 'gst_free' | 'input_taxed';

export interface UserAccount {
  id: string;
  uid: string;
  email: string;
  displayName: string;
  phone?: string;
  role: UserRole;
  status: 'active' | 'inactive' | 'invited';
  permissions?: string[];
  driverAvailable?: boolean;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface RoleConfig {
  id: UserRole;
  name: string;
  description?: string;
  permissions: string[];
  updatedAt?: Timestamp;
}

export interface DeliveryConfig {
  pickupFee: number;
  baseFee: number;
  includedDistanceKm: number;
  additionalRatePerKm: number;
  maxRadiusKm: number;
  minDeliveryOrder: number;
  freeDeliveryAbove: number | null;
  allowedPostcodes: string[];
  peakHourEnabled: boolean;
  peakHourSurcharge: number;
}

export interface OpeningHourDay {
  open: string;
  close: string;
  closed: boolean;
}

export interface RestaurantSettings {
  id: 'public' | 'private';
  scope: 'public' | 'private';
  restaurantName: string;
  tagline: string;
  address: string;
  phone: string;
  currency: string;
  timezone: string;
  abn: string;
  gstRegistered: boolean;
  gstRate: number;
  gstInclusivePricing: boolean;
  onlineOrderingPaused: boolean;
  deliveryPaused: boolean;
  temporaryClosureMessage: string;
  defaultPrepTimeMins: number;
  deliveryConfig: DeliveryConfig;
  openingHours: Record<string, OpeningHourDay>;
  publicHolidayHours: string;
  receiptConfig: {
    headerText: string;
    footerText: string;
    paperWidth: '58mm' | '80mm';
    showGstBreakdown: boolean;
  };
  printerConfig?: {
    defaultPaperSize?: '80mm' | '58mm' | 'a4';
    receiptPrinterName: string;
    kitchenPrinterName: string;
    a4PrinterName?: string;
    printableMarginMm?: number;
    receiptCopies?: number;
    kitchenTicketCopies?: number;
    autoPrintCustomerReceipt?: boolean;
    autoPrintKitchenTicket: boolean;
    manualPrintMode?: boolean;
    localBridgeUrl?: string;
  };
  paymentMethods: {
    cash: boolean;
    eftpos: boolean;
    card: boolean;
    onlineStripe: boolean;
    voucher: boolean;
  };
  loyaltyConfig?: {
    enabled: boolean;
    pointsPerDollar: number;
    dollarsPer100Points: number;
  };
  integrations?: Record<
    string,
    {
      enabled: boolean;
      lastSyncAt?: string;
      mode?: 'sandbox' | 'live';
      storeId?: string;
      notes?: string;
    }
  >;
  notificationsConfig?: {
    soundAlerts: boolean;
    lowStockThresholdAlerts: boolean;
  };
  updatedAt?: Timestamp;
}

export interface MenuCategory {
  id: string;
  name: string;
  description?: string;
  sortOrder: number;
  active: boolean;
  updatedAt?: Timestamp;
}

export interface ProductModifier {
  id: string;
  name: string;
  price: number;
  available: boolean;
  categoryScope?: string;
  updatedAt?: Timestamp;
}

export interface MenuProduct {
  id: string;
  sku?: string;
  name: string;
  categoryId: string;
  categoryName: string;
  description?: string;
  imageUrl?: string;
  imageAlt?: string;
  imageIllustrative?: boolean;
  imageApproved?: boolean;
  price: number;
  prepTimeMins?: number;
  spiceLevel?: SpiceLevel;
  supportsSpiceSelection?: boolean;
  addons?: string[];
  allergens?: string;
  allergensVerified?: boolean;
  gstClassification: GstClassification;
  available: boolean;
  channelPrices?: {
    pos?: number;
    website?: number;
    ubereats?: number;
    doordash?: number;
  };
  isNew?: boolean;
  isHot?: boolean;
  isBestseller?: boolean;
  sortOrder: number;
  updatedAt?: Timestamp;
}

export interface SelectedAddon {
  id: string;
  name: string;
  price: number;
}

export interface OrderItem {
  lineId: string;
  productId: string;
  productName: string;
  categoryName: string;
  quantity: number;
  unitPrice: number;
  addons: SelectedAddon[];
  spiceLevel?: SpiceLevel;
  instructions?: string;
  allergens?: string;
  allergensVerified?: boolean;
  gstClassification: GstClassification;
  lineTotal: number;
  completed?: boolean;
}

export interface OrderStatusHistoryEntry {
  status: string;
  at: string;
  by: string;
  note?: string;
}

export interface Order {
  id: string;
  orderNumber: string;
  externalOrderId?: string;
  environment: AppEnvironment;
  source: OrderSource;
  orderType: OrderType;
  status: OrderStatus;
  paymentStatus: PaymentStatus;
  tableId?: string;
  tableNumber?: string;
  tableSessionId?: string;
  allocationStatus?: TableAllocationStatus;
  allocatedByUid?: string;
  allocatedByName?: string;
  allocatedAt?: Timestamp | string;
  previousTableId?: string;
  previousTableNumber?: string;
  tableTransferHistory?: TableTransferEntry[];
  customerId?: string;
  customerUid?: string;
  customerName?: string;
  customerPhone?: string;
  customerEmail?: string;
  deliveryAddress?: string;
  deliveryDistanceKm?: number;
  deliveryFee: number;
  deliveryStatus?: string;
  driverId?: string;
  driverName?: string;
  items: OrderItem[];
  subtotal: number;
  discountAmount: number;
  couponCode?: string;
  gstAmount: number;
  marketplaceCommission?: number;
  total: number;
  paidAmount: number;
  refundedAmount: number;
  notes?: string;
  prepTimeMins?: number;
  scheduledFor?: string;
  idempotencyKey: string;
  inventoryDeducted?: boolean;
  assignedStaffId?: string;
  assignedStaffName?: string;
  statusHistory?: OrderStatusHistoryEntry[];
  held?: boolean;
  heldStatus?: 'held' | 'resumed';
  heldAt?: string;
  resumedAt?: string;
  resumedByUid?: string;
  resumedByName?: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface PaymentRecord {
  id: string;
  orderId: string;
  orderNumber?: string;
  environment: AppEnvironment;
  method: PaymentMethod;
  amount: number;
  cashReceived?: number;
  changeGiven?: number;
  reference?: string;
  status: 'confirmed' | 'pending' | 'failed' | 'refunded';
  idempotencyKey: string;
  recordedByUid: string;
  recordedByName?: string;
  createdAt?: Timestamp;
}

export interface RefundRecord {
  id: string;
  orderId: string;
  orderNumber?: string;
  environment: AppEnvironment;
  amount: number;
  method?: string;
  reason: string;
  approvedByUid: string;
  approvedByName?: string;
  createdAt?: Timestamp;
}

export interface CustomerProfile {
  id: string;
  uid: string;
  name: string;
  phone?: string;
  email?: string;
  defaultAddress?: string;
  loyaltyPoints: number;
  totalOrders?: number;
  totalSpent?: number;
  marketingConsent: boolean;
  marketingConsentAt?: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface DiningTable {
  id: string;
  tableNumber: string;
  label?: string;
  capacity: number;
  status: TableStatus;
  zone?: string;
  x: number;
  y: number;
  currentOrderId?: string;
  activeSessionId?: string;
  mergedWith?: string;
  mergedTableIds?: string[];
  reservationName?: string;
  reservationTime?: string;
  qrToken?: string;
  qrVersion?: number;
  qrEnabled?: boolean;
  occupiedAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface TableSession {
  id: string;
  environment: AppEnvironment;
  tableId: string;
  tableNumber: string;
  mergedTableIds?: string[];
  mergedTableNumbers?: string[];
  status: 'open' | 'awaiting_payment' | 'closed';
  orderIds: string[];
  customerName?: string;
  customerPhone?: string;
  openedAt: string;
  openedByUid?: string;
  openedByName?: string;
  closedAt?: string;
  closedByUid?: string;
  closedByName?: string;
  closureExceptionReason?: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface KitchenTicket {
  id: string;
  orderId: string;
  orderNumber: string;
  environment: AppEnvironment;
  source?: OrderSource;
  orderType?: OrderType;
  tableId?: string;
  tableNumber?: string;
  tableSessionId?: string;
  allocationStatus?: TableAllocationStatus;
  status: 'new' | 'accepted' | 'preparing' | 'ready' | 'served' | 'completed' | 'cancelled';
  items: OrderItem[];
  allergyAlerts?: string;
  estimatedMins?: number;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface DeliveryAssignment {
  id: string;
  orderId: string;
  orderNumber: string;
  environment: AppEnvironment;
  driverId?: string;
  driverName?: string;
  customerName?: string;
  customerPhone?: string;
  deliveryAddress: string;
  distanceKm?: number;
  deliveryFee?: number;
  status: 'unassigned' | 'assigned' | 'picked_up' | 'out_for_delivery' | 'delivered' | 'failed';
  deliveryNotes?: string;
  proofOfDeliveryNote?: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface DriverProfile {
  id: string;
  uid: string;
  name: string;
  phone?: string;
  vehicleInfo?: string;
  available: boolean;
  activeDeliveryId?: string;
  updatedAt?: Timestamp;
}

export interface Ingredient {
  id: string;
  name: string;
  category?: string;
  supplierId?: string;
  supplierName?: string;
  unit: string;
  unitCost: number;
  currentStock: number;
  minStockLevel: number;
  expiryDate?: string;
  batchNumber?: string;
  updatedAt?: Timestamp;
}

export interface RecipeIngredientLine {
  ingredientId: string;
  ingredientName: string;
  quantity: number;
  unit: string;
}

export interface RecipeBOM {
  id: string;
  productId: string;
  productName: string;
  ingredients: RecipeIngredientLine[];
  manualUnitCost?: number;
  deductionStage: 'accepted' | 'preparing' | 'ready';
  verifiedByAdmin?: boolean;
  updatedAt?: Timestamp;
}

export interface InventoryTransaction {
  id: string;
  ingredientId: string;
  ingredientName: string;
  type:
    | 'receive'
    | 'order_deduction'
    | 'wastage'
    | 'damaged'
    | 'expired'
    | 'stocktake'
    | 'adjustment'
    | 'refund_restore';
  quantityDelta: number;
  unitCost: number;
  totalCost: number;
  orderId?: string;
  idempotencyKey?: string;
  reason?: string;
  performedByUid: string;
  performedByName?: string;
  environment: AppEnvironment;
  createdAt?: Timestamp;
}

export interface Supplier {
  id: string;
  name: string;
  contactName?: string;
  phone?: string;
  email?: string;
  notes?: string;
  updatedAt?: Timestamp;
}

export interface Expense {
  id: string;
  environment: AppEnvironment;
  category:
    | 'rent'
    | 'wages'
    | 'electricity'
    | 'ingredients'
    | 'packaging'
    | 'advertising'
    | 'delivery'
    | 'other';
  description: string;
  amount: number;
  gstIncluded?: boolean;
  gstAmount?: number;
  paymentMethod?: string;
  paidFromCashRegister?: boolean;
  vendor?: string;
  date: string;
  recordedByUid: string;
  recordedByName?: string;
  createdAt?: Timestamp;
}

export interface CashRegisterShift {
  id: string;
  environment: AppEnvironment;
  status: 'open' | 'closed' | 'approved';
  staffUid: string;
  staffName: string;
  openingBalance: number;
  cashSales?: number;
  cashRefunds?: number;
  cashExpenses?: number;
  cashDeposits?: number;
  expectedClosing?: number;
  actualCounted?: number;
  variance?: number;
  notes?: string;
  approvedByUid?: string;
  approvedByName?: string;
  closedAt?: string;
  createdAt?: Timestamp;
  updatedAt?: Timestamp;
}

export interface Coupon {
  id: string;
  code: string;
  title: string;
  type: 'percentage' | 'fixed' | 'free_delivery' | 'first_order' | 'meal_deal';
  value: number;
  minOrderAmount: number;
  channels?: OrderSource[];
  categoryIds?: string[];
  active: boolean;
  startsAt?: string;
  endsAt?: string;
  usageCount?: number;
  maxUses?: number;
  updatedAt?: Timestamp;
}

export interface LoyaltyTransaction {
  id: string;
  customerUid: string;
  orderId?: string;
  environment: AppEnvironment;
  type: 'earn' | 'redeem' | 'adjust';
  points: number;
  description?: string;
  createdAt?: Timestamp;
}

export interface IntegrationEvent {
  id: string;
  provider: 'ubereats' | 'doordash' | 'google_maps' | 'stripe' | 'accounting' | 'notifications';
  eventType: string;
  externalEventId?: string;
  status: 'received' | 'processed' | 'failed' | 'duplicate';
  environment: AppEnvironment;
  summary: string;
  errorMessage?: string;
  retryCount?: number;
  createdAt?: Timestamp;
}

export interface MarketplaceSettlement {
  id: string;
  provider: 'ubereats' | 'doordash';
  environment: AppEnvironment;
  periodStart: string;
  periodEnd: string;
  grossSales: number;
  commissions: number;
  fees?: number;
  adjustments?: number;
  netSettlement: number;
  orderCount?: number;
  reference?: string;
  importedByUid: string;
  createdAt?: Timestamp;
}

export interface NotificationItem {
  id: string;
  targetRole: string;
  targetUid?: string;
  orderId?: string;
  environment?: AppEnvironment;
  title: string;
  message: string;
  type: 'order' | 'inventory' | 'shift' | 'integration' | 'task';
  read: boolean;
  linkTab?: string;
  createdAt?: Timestamp;
}

export interface AuditLog {
  id: string;
  actorUid: string;
  actorEmail?: string;
  actorRole: string;
  action: string;
  resourceType: string;
  resourceId?: string;
  details?: string;
  environment: AppEnvironment;
  createdAt?: Timestamp;
}

export type AppSection =
  | 'dashboard'
  | 'pos'
  | 'orders'
  | 'kds'
  | 'tables'
  | 'menu'
  | 'deliveries'
  | 'driver_portal'
  | 'inventory'
  | 'customers'
  | 'reports'
  | 'cash_register'
  | 'users'
  | 'integrations'
  | 'settings'
  | 'storefront';
