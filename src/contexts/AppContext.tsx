import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import { onAuthStateChanged, signInWithPopup, signOut, User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  limit,
  onSnapshot,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import {
  BOOTSTRAPPED_OWNER_EMAIL,
  DEFAULT_MODIFIERS_SEED,
  DEFAULT_PRIVATE_SETTINGS,
  DEFAULT_PRODUCT_IMAGE_MAP,
  DEFAULT_PUBLIC_SETTINGS,
  MENU_CATEGORIES_SEED,
  MENU_PRODUCTS_SEED,
} from '../data/menuSeed';
import { playOrderAlertChime } from '../lib/calculations';
import { auth, db, googleProvider, handleFirestoreError, OperationType } from '../lib/firebase';
import { seedInitialCatalogIfNeeded } from '../lib/firestoreOps';
import {
  AppEnvironment,
  AppSection,
  AuditLog,
  CashRegisterShift,
  Coupon,
  CustomerProfile,
  DeliveryAssignment,
  DiningTable,
  DriverProfile,
  Expense,
  Ingredient,
  IntegrationEvent,
  InventoryTransaction,
  KitchenTicket,
  MarketplaceSettlement,
  MenuCategory,
  MenuProduct,
  NotificationItem,
  Order,
  PaymentRecord,
  ProductModifier,
  RecipeBOM,
  RefundRecord,
  RestaurantSettings,
  Supplier,
  TableSession,
  UserAccount,
  UserRole,
} from '../types';
import {
  getUnassignedDineInOrders,
  isOrderActiveInKitchen,
  isOrderUnassignedDineIn,
} from '../lib/tableSessionHelpers';

export interface ToastMessage {
  id: string;
  type: 'success' | 'error' | 'info' | 'warning';
  message: string;
}

interface AppContextValue {
  // Auth & User
  firebaseUser: User | null;
  userAccount: UserAccount | null;
  authReady: boolean;
  signInWithGoogle: () => Promise<void>;
  logout: () => Promise<void>;
  role: UserRole;
  isOwner: boolean;
  isManagerOrOwner: boolean;
  isPosStaff: boolean;
  isKitchenStaff: boolean;
  isDriverStaff: boolean;
  isAccountsStaff: boolean;
  isAnyStaff: boolean;

  // Navigation & Environment
  activeSection: AppSection;
  setActiveSection: (section: AppSection) => void;
  environment: AppEnvironment;
  setEnvironment: (env: AppEnvironment) => void;
  orderFilterPreset: { status?: string; source?: string; orderType?: string; dateRange?: string } | null;
  setOrderFilterPreset: (preset: { status?: string; source?: string; orderType?: string; dateRange?: string } | null) => void;
  navigateToFilteredOrders: (preset: { status?: string; source?: string; orderType?: string; dateRange?: string }) => void;
  activeTableForPos: DiningTable | null;
  setActiveTableForPos: (table: DiningTable | null) => void;
  posInitialTab: 'new_order' | 'live_orders' | 'unassigned_dine_in' | 'active_tables' | 'held_orders' | null;
  setPosInitialTab: (tab: 'new_order' | 'live_orders' | 'unassigned_dine_in' | 'active_tables' | 'held_orders' | null) => void;
  unassignedDineInCount: number;

  // Live Firestore Data
  publicSettings: RestaurantSettings;
  privateSettings: RestaurantSettings;
  categories: MenuCategory[];
  products: MenuProduct[];
  modifiers: ProductModifier[];
  orders: Order[];
  payments: PaymentRecord[];
  refunds: RefundRecord[];
  customers: CustomerProfile[];
  tables: DiningTable[];
  tableSessions: TableSession[];
  kitchenTickets: KitchenTicket[];
  deliveries: DeliveryAssignment[];
  drivers: DriverProfile[];
  ingredients: Ingredient[];
  recipes: RecipeBOM[];
  inventoryTransactions: InventoryTransaction[];
  suppliers: Supplier[];
  expenses: Expense[];
  cashShifts: CashRegisterShift[];
  coupons: Coupon[];
  integrationEvents: IntegrationEvent[];
  settlements: MarketplaceSettlement[];
  notifications: NotificationItem[];
  auditLogs: AuditLog[];
  users: UserAccount[];

  // Toast & Catalog Seeding
  toasts: ToastMessage[];
  addToast: (type: ToastMessage['type'], message: string) => void;
  dismissToast: (id: string) => void;
  catalogSynced: boolean;
  triggerCatalogSeed: () => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [userAccount, setUserAccount] = useState<UserAccount | null>(null);
  const [authReady, setAuthReady] = useState(false);

  // Detect URL query params (?view=storefront, ?table=T1, or ?view=dp / ?dp=1)
  const initialSection = useMemo<AppSection>(() => {
    if (typeof window === 'undefined') return 'storefront';
    const params = new URLSearchParams(window.location.search);
    const view = params.get('view');
    if (params.get('dp') || view === 'dp' || view === 'driver') {
      return 'driver_portal';
    }
    if (params.get('table') || view === 'storefront' || view === 'menu' || view === 'order') {
      return 'storefront';
    }
    return 'dashboard';
  }, []);

  const [activeSection, setActiveSection] = useState<AppSection>(initialSection);
  const [environment, setEnvironment] = useState<AppEnvironment>('production');
  const [orderFilterPreset, setOrderFilterPreset] = useState<{
    status?: string;
    source?: string;
    orderType?: string;
    dateRange?: string;
  } | null>(null);
  const [activeTableForPos, setActiveTableForPos] = useState<DiningTable | null>(null);
  const [posInitialTab, setPosInitialTab] = useState<
    'new_order' | 'live_orders' | 'unassigned_dine_in' | 'active_tables' | 'held_orders' | null
  >(null);

  // Catalog & settings state (initialised from clean real menu defaults while Firestore syncs)
  const [publicSettings, setPublicSettings] = useState<RestaurantSettings>(
    DEFAULT_PUBLIC_SETTINGS as RestaurantSettings
  );
  const [privateSettings, setPrivateSettings] = useState<RestaurantSettings>(
    DEFAULT_PRIVATE_SETTINGS as RestaurantSettings
  );
  const [categories, setCategories] = useState<MenuCategory[]>(
    MENU_CATEGORIES_SEED as MenuCategory[]
  );
  const [products, setProducts] = useState<MenuProduct[]>(
    MENU_PRODUCTS_SEED as MenuProduct[]
  );
  const [modifiers, setModifiers] = useState<ProductModifier[]>(
    DEFAULT_MODIFIERS_SEED as ProductModifier[]
  );
  const [catalogSynced, setCatalogSynced] = useState(false);

  // Operational state (strictly empty initially — ZERO fake operational records!)
  const [orders, setOrders] = useState<Order[]>([]);
  const [payments, setPayments] = useState<PaymentRecord[]>([]);
  const [refunds, setRefunds] = useState<RefundRecord[]>([]);
  const [customers, setCustomers] = useState<CustomerProfile[]>([]);
  const [tables, setTables] = useState<DiningTable[]>([]);
  const [tableSessions, setTableSessions] = useState<TableSession[]>([]);
  const [kitchenTickets, setKitchenTickets] = useState<KitchenTicket[]>([]);
  const [deliveries, setDeliveries] = useState<DeliveryAssignment[]>([]);
  const [drivers, setDrivers] = useState<DriverProfile[]>([]);
  const [ingredients, setIngredients] = useState<Ingredient[]>([]);
  const [recipes, setRecipes] = useState<RecipeBOM[]>([]);
  const [inventoryTransactions, setInventoryTransactions] = useState<InventoryTransaction[]>([]);
  const [suppliers, setSuppliers] = useState<Supplier[]>([]);
  const [expenses, setExpenses] = useState<Expense[]>([]);
  const [cashShifts, setCashShifts] = useState<CashRegisterShift[]>([]);
  const [coupons, setCoupons] = useState<Coupon[]>([]);
  const [integrationEvents, setIntegrationEvents] = useState<IntegrationEvent[]>([]);
  const [settlements, setSettlements] = useState<MarketplaceSettlement[]>([]);
  const [notifications, setNotifications] = useState<NotificationItem[]>([]);
  const [auditLogs, setAuditLogs] = useState<AuditLog[]>([]);
  const [users, setUsers] = useState<UserAccount[]>([]);

  const [toasts, setToasts] = useState<ToastMessage[]>([]);
  const prevOrderCountRef = useRef<number>(-1);
  const catalogSeedAttemptedRef = useRef(false);

  const addToast = useCallback((type: ToastMessage['type'], message: string) => {
    const id = `${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    setToasts((prev) => [...prev.slice(-4), { id, type, message }]);
    setTimeout(() => {
      setToasts((prev) => prev.filter((t) => t.id !== id));
    }, 4500);
  }, []);

  const dismissToast = useCallback((id: string) => {
    setToasts((prev) => prev.filter((t) => t.id !== id));
  }, []);

  // Derived RBAC flags (case-insensitive & admin/administrator-normalized)
  const rawRoleNormalized = String(userAccount?.role ?? 'customer').trim().toLowerCase();
  const normalizedStatus = String(userAccount?.status ?? '').trim().toLowerCase();
  const isOwnerLevel =
    rawRoleNormalized === 'owner' ||
    rawRoleNormalized === 'admin' ||
    rawRoleNormalized === 'administrator';
  const role: UserRole = isOwnerLevel
    ? 'owner'
    : ((['manager', 'cashier', 'kitchen', 'driver', 'accounts', 'customer'].includes(rawRoleNormalized)
        ? rawRoleNormalized
        : 'customer') as UserRole);
  const isOwner = isOwnerLevel;
  const isManagerOrOwner = isOwnerLevel || role === 'manager';
  const isPosStaff = isOwnerLevel || role === 'manager' || role === 'cashier';
  const isKitchenStaff = isOwnerLevel || role === 'manager' || role === 'kitchen';
  const isDriverStaff = isOwnerLevel || role === 'manager' || role === 'driver';
  const isAccountsStaff = isOwnerLevel || role === 'manager' || role === 'accounts';
  const isAnyStaff = role !== 'customer' && Boolean(userAccount && normalizedStatus === 'active');

  // Firebase Auth listener + zero-trust profile provisioning
  useEffect(() => {
    const unsub = onAuthStateChanged(auth, async (fbUser) => {
      setFirebaseUser(fbUser);
      if (!fbUser) {
        setUserAccount(null);
        setAuthReady(true);
        return;
      }

      try {
        const userRef = doc(db, 'users', fbUser.uid);
        const snap = await getDoc(userRef);
        const isBootstrappedOwner =
          fbUser.emailVerified && fbUser.email?.toLowerCase() === BOOTSTRAPPED_OWNER_EMAIL.toLowerCase();

        if (!snap.exists()) {
          // Strict zero-trust: ONLY bootstrapped owner gets 'owner'; all other new users default to 'customer'
          const assignedRole: UserRole = isBootstrappedOwner ? 'owner' : 'customer';
          const newUserData = {
            uid: fbUser.uid,
            email: fbUser.email || '',
            displayName: fbUser.displayName || fbUser.email?.split('@')[0] || 'User',
            role: assignedRole,
            status: 'active' as const,
            createdAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          };
          await setDoc(userRef, newUserData);

          if (isBootstrappedOwner) {
            const adminRef = doc(db, 'admins', fbUser.uid);
            const adminSnap = await getDoc(adminRef);
            if (!adminSnap.exists()) {
              await setDoc(adminRef, {
                uid: fbUser.uid,
                email: fbUser.email || '',
                role: 'owner',
                grantedBy: 'bootstrap',
                createdAt: serverTimestamp(),
              });
            }
          }

          setUserAccount({
            id: fbUser.uid,
            uid: fbUser.uid,
            email: newUserData.email,
            displayName: newUserData.displayName,
            role: assignedRole,
            status: 'active',
          });
          if (assignedRole === 'customer') {
            setActiveSection('storefront');
          }
        } else {
          const data = snap.data() as Omit<UserAccount, 'id'>;
          let account: UserAccount = { id: snap.id, ...data };

          // Self-heal bootstrapped owner account if an earlier profile existed with non-owner role/status
          const existingRoleLower = String(account.role || '').trim().toLowerCase();
          const existingStatusLower = String(account.status || '').trim().toLowerCase();
          if (isBootstrappedOwner && (existingRoleLower !== 'owner' || existingStatusLower !== 'active')) {
            await setDoc(
              userRef,
              {
                role: 'owner',
                status: 'active',
                updatedAt: serverTimestamp(),
              },
              { merge: true }
            );
            const adminRef = doc(db, 'admins', fbUser.uid);
            const adminSnap = await getDoc(adminRef);
            if (!adminSnap.exists()) {
              await setDoc(adminRef, {
                uid: fbUser.uid,
                email: fbUser.email || '',
                role: 'owner',
                grantedBy: 'bootstrap',
                createdAt: serverTimestamp(),
              });
            }
            account = { ...account, role: 'owner', status: 'active' };
          }

          setUserAccount(account);

          // Route non-staff users to their dedicated portal automatically
          const resolvedRoleLower = String(account.role || 'customer').trim().toLowerCase();
          if (resolvedRoleLower === 'customer') {
            setActiveSection('storefront');
          } else if (resolvedRoleLower === 'kitchen') {
            setActiveSection((prev) => (prev === 'dashboard' ? 'kds' : prev));
          } else if (resolvedRoleLower === 'driver') {
            setActiveSection((prev) => (prev === 'dashboard' ? 'driver_portal' : prev));
          } else if (resolvedRoleLower === 'cashier') {
            setActiveSection((prev) => (prev === 'dashboard' ? 'pos' : prev));
          }
        }
      } catch (error) {
        console.error('Auth profile sync error:', error);
        addToast('error', 'Could not sync user permissions. Please sign in again.');
      } finally {
        setAuthReady(true);
      }
    });
    return unsub;
  }, [addToast]);

  // Seed ONLY the 38 real menu items & settings once when Owner/Manager first logs in
  const triggerCatalogSeed = useCallback(async () => {
    if (!userAccount || !isManagerOrOwner) return;
    try {
      const res = await seedInitialCatalogIfNeeded(userAccount);
      setCatalogSynced(true);
      if (res.seeded) {
        addToast('success', `Imported ${res.count || 38} real Egg Town Brisbane menu items to Firestore.`);
      }
    } catch (err) {
      addToast('error', err instanceof Error ? err.message : 'Menu import failed.');
    }
  }, [userAccount, isManagerOrOwner, addToast]);

  useEffect(() => {
    if (authReady && userAccount && isManagerOrOwner && !catalogSeedAttemptedRef.current) {
      catalogSeedAttemptedRef.current = true;
      seedInitialCatalogIfNeeded(userAccount)
        .then((res) => {
          setCatalogSynced(true);
          if (res.seeded) {
            addToast('success', 'Imported 38 real Egg Town Brisbane menu items to Firestore.');
          }
        })
        .catch(() => {
          // Allow manual retry from Menu Management
        });
    }
  }, [authReady, userAccount, isManagerOrOwner, addToast]);

  // Public Catalog & Public Settings subscriptions (works for customers even before sign-in)
  useEffect(() => {
    const unsubs: Array<() => void> = [];

    unsubs.push(
      onSnapshot(
        doc(db, 'restaurant_settings', 'public'),
        (snap) => {
          if (snap.exists()) {
            setPublicSettings({
              ...DEFAULT_PUBLIC_SETTINGS,
              ...(snap.data() as RestaurantSettings),
              id: 'public',
            });
          }
        },
        (err) => console.warn('Public settings listener:', err.message)
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'menu_categories'), orderBy('sortOrder', 'asc'), limit(30)),
        (snap) => {
          if (!snap.empty) {
            setCategories(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<MenuCategory, 'id'>) })));
          }
        },
        (err) => console.warn('Categories listener:', err.message)
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'menu_products'), orderBy('sortOrder', 'asc'), limit(100)),
        (snap) => {
          if (!snap.empty) {
            setProducts(
              snap.docs.map((d) => {
                const raw = d.data() as Omit<MenuProduct, 'id'>;
                const fallbackImg = DEFAULT_PRODUCT_IMAGE_MAP[d.id];
                const needsFallback = raw.imageUrl === undefined && Boolean(fallbackImg);
                return {
                  id: d.id,
                  ...raw,
                  ...(needsFallback
                    ? {
                        imageUrl: fallbackImg.imageUrl,
                        imageAlt: raw.imageAlt || fallbackImg.imageAlt,
                        imageIllustrative: raw.imageIllustrative ?? true,
                        imageApproved: raw.imageApproved ?? false,
                      }
                    : {}),
                };
              })
            );
            setCatalogSynced(true);
          }
        },
        (err) => console.warn('Products listener:', err.message)
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'product_modifiers'), limit(50)),
        (snap) => {
          if (!snap.empty) {
            setModifiers(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ProductModifier, 'id'>) })));
          }
        },
        (err) => console.warn('Modifiers listener:', err.message)
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'coupons'), limit(50)),
        (snap) => {
          setCoupons(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Coupon, 'id'>) })));
        },
        (err) => console.warn('Coupons listener:', err.message)
      )
    );

    unsubs.push(
      onSnapshot(
        query(collection(db, 'tables'), limit(60)),
        (snap) => {
          setTables(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<DiningTable, 'id'>) })));
        },
        (err) => console.warn('Tables listener:', err.message)
      )
    );

    return () => unsubs.forEach((u) => u());
  }, []);

  // Authenticated & Role-Scoped Operational Subscriptions (Strict RBAC + Environment Isolation)
  const uid = firebaseUser?.uid;
  const emailVerified = Boolean(firebaseUser?.emailVerified);
  const userRole = userAccount?.role ? String(userAccount.role).trim().toLowerCase() : undefined;
  const userStatus = userAccount?.status ? String(userAccount.status).trim().toLowerCase() : undefined;

  useEffect(() => {
    if (!authReady || !uid || !emailVerified || !userRole || userStatus !== 'active') {
      setOrders([]);
      setPayments([]);
      setRefunds([]);
      setKitchenTickets([]);
      setDeliveries([]);
      return;
    }

    const unsubs: Array<() => void> = [];
    const staffRole = userRole !== 'customer';
    const ownerRoles = ['owner', 'admin', 'administrator'];
    const posOrAccounts = [...ownerRoles, 'manager', 'cashier', 'accounts'].includes(userRole);
    const managerOrOwner = [...ownerRoles, 'manager'].includes(userRole);
    const accountsOrMgr = [...ownerRoles, 'manager', 'accounts'].includes(userRole);
    const kitchenOrPos = [...ownerRoles, 'manager', 'cashier', 'kitchen'].includes(userRole);

    // 1. Orders subscription (strictly scoped by role and environment)
    const ordersQ = kitchenOrPos || accountsOrMgr
      ? query(
          collection(db, 'orders'),
          where('environment', '==', environment),
          limit(200)
        )
      : userRole === 'driver'
      ? query(
          collection(db, 'orders'),
          where('environment', '==', environment),
          where('driverId', '==', uid),
          limit(50)
        )
      : query(
          collection(db, 'orders'),
          where('environment', '==', environment),
          where('customerUid', '==', uid),
          limit(50)
        );

    prevOrderCountRef.current = -1;
    unsubs.push(
      onSnapshot(
        ordersQ,
        (snap) => {
          const list = snap.docs
            .map((d) => ({ id: d.id, ...(d.data() as Omit<Order, 'id'>) }))
            .sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
          if (
            staffRole &&
            prevOrderCountRef.current >= 0 &&
            list.length > prevOrderCountRef.current &&
            privateSettings.notificationsConfig?.soundAlerts !== false
          ) {
            playOrderAlertChime();
          }
          prevOrderCountRef.current = list.length;
          setOrders(list);
        },
        (err) => handleFirestoreError(err, OperationType.LIST, 'orders')
      )
    );

    // 2. Kitchen tickets (POS & Kitchen)
    if (kitchenOrPos) {
      unsubs.push(
        onSnapshot(
          query(
            collection(db, 'kitchen_tickets'),
            where('environment', '==', environment),
            limit(120)
          ),
          (snap) => {
            const list = snap.docs
              .map((d) => ({ id: d.id, ...(d.data() as Omit<KitchenTicket, 'id'>) }))
              .sort((a, b) => (a.createdAt?.toMillis?.() ?? 0) - (b.createdAt?.toMillis?.() ?? 0));
            setKitchenTickets(list);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'kitchen_tickets')
        )
      );

      // 2b. Live Table Sessions (POS, Kitchen & Accounts — environment-isolated)
      unsubs.push(
        onSnapshot(
          query(collection(db, 'table_sessions'), where('environment', '==', environment), limit(200)),
          (snap) => {
            const list = snap.docs
              .map((d) => ({ id: d.id, ...(d.data() as Omit<TableSession, 'id'>) }))
              .sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
            setTableSessions(list);
          },
          (err) => {
            console.warn('table_sessions listener warning:', err);
          }
        )
      );
    }

    // 3. Payments (POS & Accounts)
    if (posOrAccounts) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'payments'), where('environment', '==', environment), limit(250)),
          (snap) => {
            setPayments(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<PaymentRecord, 'id'>) })));
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'payments')
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'cash_register_shifts'), where('environment', '==', environment), limit(80)),
          (snap) => {
            const list = snap.docs
              .map((d) => ({ id: d.id, ...(d.data() as Omit<CashRegisterShift, 'id'>) }))
              .sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
            setCashShifts(list);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'cash_register_shifts')
        )
      );

      unsubs.push(
        onSnapshot(
          query(collection(db, 'customers'), limit(200)),
          (snap) => {
            setCustomers(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<CustomerProfile, 'id'>) })));
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'customers')
        )
      );
    } else if (userRole === 'customer') {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'customers'), where('uid', '==', uid), limit(1)),
          (snap) => {
            setCustomers(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<CustomerProfile, 'id'>) })));
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'customers')
        )
      );
    }

    // 4. Deliveries & Drivers
    if ([...ownerRoles, 'manager', 'cashier'].includes(userRole)) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'deliveries'), where('environment', '==', environment), limit(150)),
          (snap) => {
            const list = snap.docs
              .map((d) => ({ id: d.id, ...(d.data() as Omit<DeliveryAssignment, 'id'>) }))
              .sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
            setDeliveries(list);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'deliveries')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'drivers'), limit(50)),
          (snap) => {
            setDrivers(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<DriverProfile, 'id'>) })));
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'drivers')
        )
      );
    } else if (userRole === 'driver') {
      unsubs.push(
        onSnapshot(
          query(
            collection(db, 'deliveries'),
            where('environment', '==', environment),
            where('driverId', '==', uid),
            limit(60)
          ),
          (snap) => {
            setDeliveries(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<DeliveryAssignment, 'id'>) })));
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'deliveries')
        )
      );
    }

    // 5. Ingredients & Inventory Transactions
    if ([...ownerRoles, 'manager', 'kitchen', 'accounts'].includes(userRole)) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'ingredients'), limit(200)),
          (snap) => {
            setIngredients(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Ingredient, 'id'>) })));
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'ingredients')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'inventory_transactions'), where('environment', '==', environment), limit(200)),
          (snap) => {
            const list = snap.docs
              .map((d) => ({ id: d.id, ...(d.data() as Omit<InventoryTransaction, 'id'>) }))
              .sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
            setInventoryTransactions(list);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'inventory_transactions')
        )
      );
    }

    // 6. Confidential Financial Collections (Accounts / Manager / Owner ONLY)
    if (accountsOrMgr) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'recipes'), limit(100)),
          (snap) => setRecipes(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<RecipeBOM, 'id'>) }))),
          (err) => handleFirestoreError(err, OperationType.LIST, 'recipes')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'suppliers'), limit(100)),
          (snap) => setSuppliers(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Supplier, 'id'>) }))),
          (err) => handleFirestoreError(err, OperationType.LIST, 'suppliers')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'refunds'), where('environment', '==', environment), limit(150)),
          (snap) => setRefunds(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<RefundRecord, 'id'>) }))),
          (err) => handleFirestoreError(err, OperationType.LIST, 'refunds')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'expenses'), where('environment', '==', environment), limit(200)),
          (snap) => setExpenses(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Expense, 'id'>) }))),
          (err) => handleFirestoreError(err, OperationType.LIST, 'expenses')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'settlements'), where('environment', '==', environment), limit(100)),
          (snap) => setSettlements(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<MarketplaceSettlement, 'id'>) }))),
          (err) => handleFirestoreError(err, OperationType.LIST, 'settlements')
        )
      );
    }

    // 7. Admin / Manager ONLY collections
    if (managerOrOwner) {
      unsubs.push(
        onSnapshot(
          doc(db, 'restaurant_settings', 'private'),
          (snap) => {
            if (snap.exists()) {
              setPrivateSettings({
                ...DEFAULT_PRIVATE_SETTINGS,
                ...(snap.data() as RestaurantSettings),
                id: 'private',
              });
            }
          },
          (err) => handleFirestoreError(err, OperationType.GET, 'restaurant_settings/private')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'users'), limit(100)),
          (snap) => setUsers(snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<UserAccount, 'id'>) }))),
          (err) => handleFirestoreError(err, OperationType.LIST, 'users')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'integration_events'), where('environment', '==', environment), limit(100)),
          (snap) => {
            const list = snap.docs
              .map((d) => ({ id: d.id, ...(d.data() as Omit<IntegrationEvent, 'id'>) }))
              .sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
            setIntegrationEvents(list);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'integration_events')
        )
      );
      unsubs.push(
        onSnapshot(
          query(collection(db, 'audit_logs'), where('environment', '==', environment), limit(150)),
          (snap) => {
            const list = snap.docs
              .map((d) => ({ id: d.id, ...(d.data() as Omit<AuditLog, 'id'>) }))
              .sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));
            setAuditLogs(list);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'audit_logs')
        )
      );
    }

    // 8. Notifications for any staff (strictly scoped by environment and deduplicated per order)
    if (staffRole) {
      unsubs.push(
        onSnapshot(
          query(collection(db, 'notifications'), limit(100)),
          (snap) => {
            const rawList = snap.docs
              .map((d) => ({ id: d.id, ...(d.data() as Omit<NotificationItem, 'id'>) }))
              .filter((n) => (n.environment || 'production') === environment)
              .sort((a, b) => (b.createdAt?.toMillis?.() ?? 0) - (a.createdAt?.toMillis?.() ?? 0));

            const seenOrderKeys = new Set<string>();
            const dedupedList: NotificationItem[] = [];
            for (const notif of rawList) {
              if (notif.orderId) {
                const dedupKey = `${notif.orderId}::${notif.targetRole || ''}::${notif.type || ''}`;
                if (seenOrderKeys.has(dedupKey)) {
                  continue;
                }
                seenOrderKeys.add(dedupKey);
              }
              dedupedList.push(notif);
            }
            setNotifications(dedupedList);
          },
          (err) => handleFirestoreError(err, OperationType.LIST, 'notifications')
        )
      );
    }

    return () => unsubs.forEach((u) => u());
  }, [authReady, uid, emailVerified, userRole, userStatus, environment]);

  // Real-time reconciliation of stale kitchen_tickets and stale unread notifications
  // (e.g. Order #ET-34570 or legacy served/completed/cancelled orders whose kitchen_tickets or notifications remained active)
  // Updates status / read state in place without ever deleting historical orders.
  const reconciledRecordIdsRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!authReady || !uid || !isAnyStaff) return;
    if (orders.length === 0) return;

    const orderById = new Map<string, Order>();
    const orderByNumber = new Map<string, Order>();
    for (const order of orders) {
      if ((order.environment || 'production') !== environment) continue;
      orderById.set(order.id, order);
      if (order.orderNumber) {
        orderByNumber.set(String(order.orderNumber).trim().toUpperCase(), order);
      }
    }

    // 1. Reconcile any kitchen_tickets document that is still active in Firestore while its parent order is served, collected, completed, cancelled, rejected, refunded, or held
    if (isPosStaff || isKitchenStaff) {
      for (const ticket of kitchenTickets) {
        if ((ticket.environment || 'production') !== environment) continue;
        if (!['new', 'accepted', 'preparing', 'ready'].includes(ticket.status)) continue;

        const targetOrderId = ticket.orderId || ticket.id.replace(/^kds_/, '');
        const parentOrder =
          orderById.get(targetOrderId) ||
          (ticket.orderNumber ? orderByNumber.get(String(ticket.orderNumber).trim().toUpperCase()) : undefined);

        if (!parentOrder) continue;
        if (isOrderActiveInKitchen(parentOrder, kitchenTickets)) continue;

        const targetKdsStatus: KitchenTicket['status'] = ['cancelled', 'rejected', 'refunded'].includes(
          parentOrder.status
        )
          ? 'cancelled'
          : ['served', 'collected'].includes(parentOrder.status)
          ? 'served'
          : 'completed';

        const reconcileKey = `kds_reconcile:${ticket.id}:${targetKdsStatus}`;
        if (reconciledRecordIdsRef.current.has(reconcileKey)) continue;
        reconciledRecordIdsRef.current.add(reconcileKey);

        updateDoc(doc(db, 'kitchen_tickets', ticket.id), {
          status: targetKdsStatus,
          completedAt: new Date().toISOString(),
          updatedAt: serverTimestamp(),
        }).catch(() => {
          reconciledRecordIdsRef.current.delete(reconcileKey);
        });
      }
    }

    // 2. Reconcile any unread notifications for orders that are already served, completed, cancelled, or assigned to a table
    for (const notif of notifications) {
      if (notif.read) continue;
      if ((notif.environment || 'production') !== environment) continue;

      let linkedOrder: Order | undefined = notif.orderId ? orderById.get(notif.orderId) : undefined;
      if (!linkedOrder) {
        const match = `${notif.title || ''} ${notif.message || ''}`.match(/#(ET-[A-Z0-9-]+|[A-Z0-9-]{4,})/i);
        if (match && match[1]) {
          linkedOrder = orderByNumber.get(match[1].toUpperCase());
        }
      }
      if (!linkedOrder) continue;

      const isKitchenNotif =
        notif.targetRole === 'kitchen' ||
        notif.linkTab === 'kds' ||
        (notif.type === 'order' && notif.targetRole === 'kitchen');
      const isAllocationNotif =
        notif.type === 'task' ||
        /table allocation required|unassigned table/i.test(`${notif.title || ''} ${notif.message || ''}`);

      const shouldClearKitchenNotif =
        isKitchenNotif && !isOrderActiveInKitchen(linkedOrder, kitchenTickets);
      const shouldClearAllocationNotif =
        isAllocationNotif && !isOrderUnassignedDineIn(linkedOrder);
      const shouldClearTerminalOrderNotif = ['completed', 'cancelled', 'rejected', 'refunded'].includes(
        linkedOrder.status
      );

      if (shouldClearKitchenNotif || shouldClearAllocationNotif || shouldClearTerminalOrderNotif) {
        const notifKey = `notif_reconcile:${notif.id}`;
        if (reconciledRecordIdsRef.current.has(notifKey)) continue;
        reconciledRecordIdsRef.current.add(notifKey);

        updateDoc(doc(db, 'notifications', notif.id), {
          read: true,
        }).catch(() => {
          reconciledRecordIdsRef.current.delete(notifKey);
        });
      }
    }
  }, [
    authReady,
    uid,
    isAnyStaff,
    isPosStaff,
    isKitchenStaff,
    orders,
    kitchenTickets,
    notifications,
    environment,
  ]);

  const signInWithGoogle = useCallback(async () => {
    try {
      await signInWithPopup(auth, googleProvider);
      addToast('success', 'Signed in with Google.');
    } catch (error) {
      const msg = error instanceof Error ? error.message : 'Sign-in cancelled.';
      addToast('error', msg);
    }
  }, [addToast]);

  const logout = useCallback(async () => {
    await signOut(auth);
    addToast('info', 'Signed out cleanly.');
  }, [addToast]);

  const navigateToFilteredOrders = useCallback(
    (preset: { status?: string; source?: string; orderType?: string; dateRange?: string }) => {
      setOrderFilterPreset(preset);
      setActiveSection('orders');
    },
    []
  );

  const unassignedDineInCount = useMemo(
    () => getUnassignedDineInOrders(orders, environment).length,
    [orders, environment]
  );

  const value: AppContextValue = {
    firebaseUser,
    userAccount,
    authReady,
    signInWithGoogle,
    logout,
    role,
    isOwner,
    isManagerOrOwner,
    isPosStaff,
    isKitchenStaff,
    isDriverStaff,
    isAccountsStaff,
    isAnyStaff,
    activeSection,
    setActiveSection,
    environment,
    setEnvironment,
    orderFilterPreset,
    setOrderFilterPreset,
    navigateToFilteredOrders,
    activeTableForPos,
    setActiveTableForPos,
    posInitialTab,
    setPosInitialTab,
    unassignedDineInCount,
    publicSettings,
    privateSettings,
    categories,
    products,
    modifiers,
    orders,
    payments,
    refunds,
    customers,
    tables,
    tableSessions,
    kitchenTickets,
    deliveries,
    drivers,
    ingredients,
    recipes,
    inventoryTransactions,
    suppliers,
    expenses,
    cashShifts,
    coupons,
    integrationEvents,
    settlements,
    notifications,
    auditLogs,
    users,
    toasts,
    addToast,
    dismissToast,
    catalogSynced,
    triggerCatalogSeed,
  };

  return <AppContext.Provider value={value}>{children}</AppContext.Provider>;
}

export function useApp() {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useApp must be used inside AppProvider');
  return ctx;
}
