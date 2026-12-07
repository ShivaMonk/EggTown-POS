# EggTown POS — Deployment, Verification & Rollback Guide

## Target Firebase Environment
- **Project ID**: `cellular-mantra-s1w5c`
- **Firestore Database ID**: `ai-studio-726d53d5-dcbe-432b-95b1-bc0f936dbc9e`
- **Firestore Edition**: Enterprise
- **Bootstrapped Owner**: `patelbiren131095@gmail.com`

---

## Pre-Deployment Verification Checklist

Run the following checks before every release:

1. **Lint Firestore Security Rules**:
   ```bash
   npm run lint:rules
   ```
2. **Run Security & Workflow Test Suite**:
   ```bash
   npm test
   ```
   *(If running with Java 11+ & Firebase CLI installed locally, you can also start the emulator suite defined in `firebase.json`: `npx firebase emulators:start --only auth,firestore`.)*
3. **TypeScript Typecheck**:
   ```bash
   npm run lint
   ```
4. **Production Vite Bundle Build**:
   ```bash
   npm run build
   ```

---

## Deployment Steps

1. **Back up active rules & production snapshot** before deploying rules or code changes:
   - Export or commit the current `firestore.rules` and `firebase-blueprint.json` in Git.
   - Verify no destructive migration scripts target `production` collections (`orders`, `payments`, `tables`, `table_sessions`, `kitchen_tickets`).
2. **Deploy Firestore Security Rules**:
   - In AI Studio Build: deployed automatically via Firebase `DeployRules` RPC against `cellular-mantra-s1w5c`.
   - Outside AI Studio (Firebase CLI):
     ```bash
     npx firebase deploy --only firestore:rules --project cellular-mantra-s1w5c
     ```
3. **Deploy Application Server & Frontend**:
   - Build & start Node/Express server (`port 3000`):
     ```bash
     npm run build && npm start
     ```
4. **Post-Deploy Smoke Checks**:
   - `GET /api/health` returns `{"ok": true, "service": "EggTown POS API"}`
   - `POST /api/pricing/verify` returns authoritative `subtotal`, `gstAmount`, `total`, and `catalogVerified`
   - `POST /api/tables/validate-qr` validates active QR tokens via Firestore `runQuery`
   - Sign in as Owner in Production:
     - Verify unassigned dine-in order `#ET-34570` allocates cleanly to an available table
     - Verify KDS `Recall to Preparing` resets item `completed` flags cleanly while retaining payment/table info
     - Verify held drafts support Resume, Cancel Draft, and Remove from Hold (delete draft) without affecting financial reports
     - Switch to `Test` mode and confirm Test orders/allocations/refunds never mutate Production tables, cash shifts, or ingredient stock.

---

## Rollback Procedure

1. **Rollback Firestore Security Rules**:
   - Restore the previous known-good `firestore.rules` commit:
     ```bash
     git checkout <previous-good-commit> -- firestore.rules
     npx firebase deploy --only firestore:rules --project cellular-mantra-s1w5c
     ```
   - Or select the previous rules release in **Firebase Console → Firestore Database → Rules → Version History → Restore**.
2. **Rollback Application Code**:
   - Revert to the previous release commit/tag, run `npm run build`, and restart the Node server (`npm start`).
3. **Data Integrity Guarantee**:
   - Application updates never delete or wipe Production records (`orders`, `payments`, `refunds`, `tables`, `audit_logs`). Test records remain isolated with `environment: "test"`.
