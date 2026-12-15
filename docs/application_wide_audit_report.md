# SubSense AI — Application-Wide Data Audit, Root Cause Analysis & Correction Plan

**Date:** 2026-12-13  
**Scope:** End-to-end audit across all ingestion sources (`gmail`, `BANK_SANDBOX` / `Bank`, `sms`, `manual`, `receipt`), MySQL tables (`users`, `gmail_connections`, `payments`, `subscriptions`, `bank_transactions`, `bank_connections`, `bank_accounts`, `sms_imports`, `receipts`), backend services/routes, and frontend pages (`Dashboard`, `Payments`, `Subscriptions`, `Analytics`, `AI Insights`, `Settings`).

---

## 1. Executive Summary & Discovered Root Causes

Our inspection of the running MySQL database and backend/frontend codebase uncovered **six systemic bugs** causing data loss on Gmail disconnect, severe row duplication, phantom active subscriptions from non-completed payments, inconsistent cross-page numbers, and stale `'upcoming'` status values.

### Root Cause 1: Disconnecting Gmail Hides All Historical Gmail Payments & Subscriptions
- **Where:** `backend/src/routes/gmailRoutes.js` (`POST /api/gmail/disconnect`), `backend/src/utils/accountFilter.js` (`resolveAccountScope`, `accountScope`), `frontend/src/pages/Settings.jsx` (account filter dropdown).
- **What happens:**
  - When a user disconnects Gmail, `gmail_connections.sync_status` is set to `'disconnected'` and `is_active = 0`.
  - In `backend/src/utils/accountFilter.js` line 50:
    `const availableConnections = connections.filter((connection) => connection.sync_status !== "disconnected");`
  - When no active connection remains (for example on live `user_id = 3`, where both `p02119520@gmail.com` and `pardeepkaur5948@gmail.com` are `'disconnected'`), `availableConnections` becomes empty, `selectedConn` is `null`, and `accountScope(null)` returns `COALESCE(LOWER(source), '') <> 'gmail'`.
  - **Impact:** Disconnecting Gmail wipes every historical Gmail payment, subscription, analytical chart, and upcoming renewal from the UI and AI Insights, even though those records still exist in MySQL.

### Root Cause 2: Massive Duplication & Phantom Active Subscriptions in `subscriptions`
- **Where:** `backend/src/config/db.js` (lines 596–609 dropped `subscriptions_user_account_scope_merchant_unique`), repeated backfill / migration runs, and `subscriptionPipelineService.js` status classification.
- **Observed MySQL State:**
  - `user_id = 3`: **`395` rows** in `subscriptions` for only ~15 distinct logical services/scopes (~35–37x identical duplicates per merchant, plus `BANK_SANDBOX` rows).
  - `user_id = 18`: **`185` rows** (`46x` duplicates each of 4 test records).
  - Phantom / invalid status records in `user_id = 3`:
    - `Microsoft 365` (`active`) backed only by a `FAILED` payment (`payments.id = 76`).
    - `Canva` (`active`) backed only by a `REFUNDED` payment (`payments.id = 78`).
    - `Adobe` `999.00` (`upcoming`) backed only by `UNPAID` reminder payments (`payments.id = 166, 168..174`).
    - `Netflix` (`upcoming`) backed only by a `PENDING` payment (`payments.id = 77`).
    - `43` rows with legacy status `'upcoming'` instead of normalized `ACTIVE` / `NEEDS_VERIFICATION`.
    - Active rows with valid future dates (`ChatGPT Go` `2027-01-05`, `Spotify` `2026-12-30`) stamped `renewal_type = 'not_detected'`.

### Root Cause 3: `AI Insights` (`POST /api/ai/ask`) Ignores `BANK_SANDBOX` / `Bank` & Authoritative `subscriptions`
- **Where:** `backend/src/routes/aiRoutes.js` (lines 55–180).
- **What happens:**
  - `aiRoutes.js` queries only the `payments` table and omits `fetchBankTransactionPayments(...)` and `getUserSubscriptions(...)`.
  - **Impact:** `AI Insights` underreports total spending, active subscriptions, and recurring commitments whenever users have Bank Sandbox, AA Bank, or confirmed non-Gmail subscriptions.

### Root Cause 4: Refunds & Credits Excluded From Payments Table Instead of Separated From Spending
- **Where:** `backend/src/routes/paymentRoutes.js` (`GET /api/payments`, `GET /api/payments/dashboard`), `frontend/src/pages/PaymentsHistory.jsx`, `frontend/src/components/PaymentTable.jsx`.
- **What happens:**
  - `GET /api/payments` filters out refunded payments (`category IN ('SUBSCRIPTION', 'ONE_TIME')`) and all `Credit` / `Refund/Reversal` bank transactions (`bt.direction = 'Debit' AND bt.category <> 'Refund/Reversal'`).
  - Users cannot inspect Refunds & Credits on the Payments page, while Refunds/Credits must never inflate `Total Spending`.

### Root Cause 5: Single Unconfirmed Signals & Legacy `'upcoming'` Statuses Leak Into Active UI Lists
- **Where:** `frontend/src/pages/SubscriptionsList.jsx` (treats `'upcoming'` as `'active'`, displays `needs_verification` candidates inside the main Confirmed Subscriptions table), `frontend/src/pages/Insights.jsx` (`ACTIVE = new Set(["active", "upcoming"])`), `frontend/src/pages/DashboardMain.jsx` (`upcomingPayments` does not exclude `needs_verification`).
- **What happens:**
  - Uncertain recurring candidates (`needs_verification`, e.g., variable utilities or single unconfirmed payments) appear mixed alongside confirmed subscriptions rather than in a dedicated review queue.

### Root Cause 6: Missing Safe One-Time Historical Audit Cleanup Migration
- No idempotent migration exists to back up `subscriptions` before cleanup, merge exact duplicate `(user_id, account_scope_key, normalized_merchant)` rows while preserving manual user corrections, normalize `'upcoming'` statuses, repair `renewal_type`, and downgrade failed/refunded/unpaid-only records to `'needs_verification'` without deleting source evidence.

---

## 2. Files Requiring Modification

### Backend
1. `backend/src/utils/accountFilter.js` — Retain historical Gmail account access when disconnected; never fall back to hiding Gmail records unless explicitly scoped to another account.
2. `backend/src/routes/gmailRoutes.js` — On `/disconnect`, revoke the active token (`refresh_token_encrypted = NULL`, `is_active = 0`, `sync_status = 'disconnected'`) while preserving the `(user_id, email)` connection row for historical attribution and duplicate-free reconnection; surface historical accounts cleanly in `/status` and `/accounts`.
3. `backend/src/routes/paymentRoutes.js` — Include Refunds & Credits as viewable transaction entries in `/api/payments` (with direction/status metadata) while strictly excluding refunds, credits, pending, failed, and unpaid notices from spending totals, `SUBSCRIPTION` / `ONE_TIME` debit counts, and `/dashboard` spending sums; keep `recurring_candidates` cleanly separated from confirmed `active` subscriptions in `subscription_groups`.
4. `backend/src/routes/aiRoutes.js` — Align `POST /api/ai/ask` with `fetchBankTransactionPayments` and `getUserSubscriptions` so `BANK_SANDBOX` / `Bank` + all confirmed subscriptions are included consistently.
5. `backend/src/services/subscriptionPipelineService.js` & `backend/src/services/subscriptionService.js` — Enforce non-promotion of single failed/refunded/unpaid transactions, normalize `'upcoming'` status values, repair `renewal_type` when `next_billing_date` is set, and prevent duplicate `subscriptions` rows during `syncSubscriptionFromCandidate` / `getUserSubscriptions`.
6. `backend/src/services/dataAuditCorrectionService.js` + `backend/src/config/db.js` — Create additive backup table `subscriptions_audit_backup_20261213`, run idempotent duplicate merge & anomaly correction once via `schema_migrations` (`audit_correction_v1_20261213`).

### Frontend
7. `frontend/src/pages/Settings.jsx` — Include disconnected Gmail accounts in the account filter dropdown labeled `(Disconnected — historical)` and keep Reconnect / Disconnect controls clear.
8. `frontend/src/pages/PaymentsHistory.jsx` & `frontend/src/components/PaymentTable.jsx` — Support `Refunds & Credits` filter option and clean badges, excluding Credits/Refunds from `Total Spending`.
9. `frontend/src/pages/SubscriptionsList.jsx` — Show confirmed subscriptions separately from **Recurring Candidates Requiring Review** (`needs_verification`), remove `'upcoming'` -> `'active'` aliasing.
10. `frontend/src/pages/Analytics.jsx`, `frontend/src/pages/Insights.jsx`, `frontend/src/pages/DashboardMain.jsx` — Exclude refunds/credits from positive spending, remove `'upcoming'` active alias, and exclude `needs_verification` from `Upcoming Payments` on Dashboard.

---

## 3. Verification & Safety Plan
- **Backup before cleanup:** Snapshot entire `subscriptions` table into `subscriptions_audit_backup_20261213` prior to modifying any existing row.
- **No destructive deletion of financial transactions:** Keep `payments` and `bank_transactions` immutable as audit evidence; only merge duplicate rows in `subscriptions` referencing identical logical subscriptions and fix misclassified `subscriptions.status` / `renewal_type`.
- **Automated Regression Testing:** Run new `backend/test_global_audit_suite.js`, plus existing `backend/test_bank_integration_sandbox.js` and `backend/test_phase1_auto_sms_backend.js`, `npm run build` in `frontend`, and live MySQL integrity verification.
