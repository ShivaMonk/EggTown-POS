# EggTown POS Security Specification (Phase 0 TDD)

## 1. Core Data Invariants
1. **Zero-Trust RBAC**: New Google sign-ins default exclusively to `customer`. Staff/Manager/Owner privileges require an existing admin-approved document in `/users/{uid}` or `/admins/{uid}` (or verified bootstrapped owner email `patelbiren131095@gmail.com`).
2. **PII Isolation**: `/users/{uid}` and `/customers/{uid}` are readable only by the owning user or authorized restaurant staff. Public catalog collections (`/menu_categories`, `/menu_products`, `/product_modifiers`, `/restaurant_settings/public`, `/coupons`) contain zero PII and zero confidential ingredient costs.
3. **Payment Integrity**: Customers may only create orders with `status == 'new'` and `paymentStatus in ['unpaid', 'pending']`. Only authorized staff (`cashier`, `manager`, `owner`) or verified server payment callbacks may mark an order `paid`.
4. **Terminal State Locking**: Once an order reaches `completed`, `cancelled`, `refunded`, or `rejected`, non-manager/non-owner roles cannot mutate it.
5. **Financial Access Isolation**: `/recipes`, `/expenses`, `/settlements`, `/refunds`, `/audit_logs`, and `/restaurant_settings/private` are restricted to authorized administrative/accounts roles.
6. **Temporal & Structural Integrity**: `createdAt == request.time` on creation, `updatedAt == request.time` on updates, strict `keys().hasOnly(...)` / `affectedKeys().hasOnly(...)`, regex-validated document IDs, and bounded string/list lengths.

## 2. The "Dirty Dozen" Adversarial Payloads
1. **Self-Admin Escalation**: New user attempts `POST /users/{uid}` with `{ role: "owner", status: "active" }` -> `PERMISSION_DENIED`.
2. **Role Shadow Update**: Authenticated cashier updates `/users/{uid}` adding `{ role: "owner" }` -> `PERMISSION_DENIED`.
3. **Unverified Email Spoof**: Unverified token (`email_verified: false`) matching owner email attempts admin write -> `PERMISSION_DENIED`.
4. **Customer Marks Own Order Paid**: Customer creates `/orders/{id}` with `{ paymentStatus: "paid", source: "website" }` -> `PERMISSION_DENIED`.
5. **Cross-Customer PII Read**: Customer A requests `GET /customers/{customerB}` -> `PERMISSION_DENIED`.
6. **Cross-Customer Order Scrape**: Customer A queries `LIST /orders` without `customerUid == auth.uid` -> `PERMISSION_DENIED`.
7. **Shadow Ghost Field Injection**: Staff updates `/menu_products/{id}` with extra field `{ ghostAdminFlag: true }` -> `PERMISSION_DENIED`.
8. **ID Poisoning**: Write to `/orders/../../evil_1500_char_id` -> `PERMISSION_DENIED`.
9. **Terminal Order Tampering**: Kitchen user attempts to change a `completed` order back to `preparing` -> `PERMISSION_DENIED`.
10. **Cashier Reads Confidential Recipes/Expenses**: Cashier requests `GET /recipes/{id}` or `GET /expenses/{id}` -> `PERMISSION_DENIED`.
11. **Backdated Timestamp Spoof**: Staff creates `/payments/{id}` with client-forged `createdAt` != `request.time` -> `PERMISSION_DENIED`.
12. **Audit Log Deletion/Tampering**: Any user (even manager) attempts `DELETE /audit_logs/{id}` -> `PERMISSION_DENIED`.
