# SubSense AI — Comprehensive Production Readiness Audit

**Audit Date:** October 2026  
**Auditor:** Senior Full-Stack & Security Engineer  
**System Under Test:** SubSense AI — Subscription Leak Detector  
**Stack:** React 18 (Vite), Node.js (Express 5), MySQL 8, JWT/Session Auth, Google OAuth, Gmail API, Google Play & Apple Developer APIs, Google Gemini Flash (`@google/genai`).

---

## Executive Summary

SubSense AI has established an exceptionally strong architectural foundation:
- Complete multi-source subscription architecture supporting manual, Gmail, Google Play Developer API, and Apple App Store Server API ingestion.
- Production-grade merchant normalization rules, cross-source deduplication, and transaction-level hashing.
- Fully isolated tenant model keyed strictly by `user_id` / `req.user.id`.
- Dynamic multi-currency conversion system with live fallback caching (`fxService.js`), custom currency management (`user_currencies`), and accurate dashboard analytics.
- Real Google Gemini Flash LLM integration (`@google/genai`) with offline rule-based fallback heuristics.
- Passing integration test suites covering security, financial calculations, skip scenarios, multi-source ingestion, and frontend synchronization.

However, several critical production gaps require immediate resolution:
1. **Health Check Endpoint:** Missing `/health` route on Express; prevents automated container orchestrator / load-balancer probes from verifying process and database connectivity.
2. **Price-Increase Detection Edge Cases:** Current price change calculations in `subscriptionGroups.js` do not enforce currency equality or billing cycle equality, risking false-positive leak alerts when billing cycles switch (e.g., monthly to annual) or currencies differ. Missing percentage change calculations (`price_change_pct`) and explicit comparison dates.
3. **Sync Failure Notifications:** While renewal reminders and price hikes are processed in `notificationService.js`, external synchronization failures (e.g. Gmail `AUTH_EXPIRED` or Store API timeouts) do not automatically publish in-app notifications to prompt user re-authentication.
4. **Standalone Test Runner Hardcoding:** `test_integrations_suite.js` hardcodes `http://localhost:5000`, causing connection failures if a background server is not already active.
5. **Production Infrastructure:** Missing `Dockerfile`, `docker-compose.yml`, `.dockerignore`, and GitHub Actions CI/CD workflows.

---

## Detailed Audit by Functional Area

### 1. Email/Password Authentication & Google OAuth
- **Relevant Files:** `backend/src/routes/authRoutes.js`, `backend/src/controllers/authController.js`, `backend/src/middlewares/authMiddleware.js`, `backend/src/utils/sessionHelper.js`, `frontend/src/context/AuthContext.jsx`, `frontend/src/pages/Login.jsx`, `frontend/src/pages/Register.jsx`.
- **API Endpoints:** `POST /api/auth/register`, `POST /api/auth/login`, `POST /api/auth/google`, `POST /api/auth/logout`, `GET /api/auth/me`.
- **Current Status:** **Implemented**
- **Evidence:** 
  - Passwords hashed with bcrypt (salt rounds: 10).
  - Google OAuth token verification validates audience with `google-auth-library` (`OAuth2Client.verifyIdToken`).
  - Strict user identification: extracts email, creates user if absent, sets HttpOnly refresh token cookie and returns short-lived JWT access token.
  - Auth middleware strictly verifies Bearer token against `JWT_SECRET`.
- **Bugs / Security Risks / Missing Config:**
  - `cookie-parser` is not registered as Express top-level middleware; `sessionHelper.js` manually parses `req.headers.cookie`. While functional, adding standard cookie parsing middleware improves robustness.
- **Tests Required:** Token expiration, invalid Bearer tokens, rogue Google client ID validation, duplicate registration handling.
- **Priority:** High

---

### 2. Email Verification, Password Reset, Access-Token Expiry, Refresh-Token Rotation & Revocation
- **Relevant Files:** `backend/src/controllers/authController.js`, `backend/src/routes/authRoutes.js`, `backend/src/utils/sessionHelper.js`.
- **API Endpoints:** `POST /api/auth/refresh-token`, `POST /api/auth/logout`.
- **Current Status:** **Partially Implemented**
- **Evidence:** 
  - Token refresh mechanism uses cryptographically secure random token or signed refresh JWT stored in HttpOnly cookie.
  - Access token expires in 15 minutes; refresh endpoint validates token against DB/hash and issues new access token.
  - Logout clears the HttpOnly cookie.
- **Bugs / Security Risks / Missing Config:**
  - Password reset via email and email verification token flows are not hooked up to a live SMTP provider (e.g. Nodemailer/SendGrid) in production `.env`; they use database placeholder tokens or rely on Google OAuth for verified emails.
- **Tests Required:** Refresh token rotation replay attack test, revoked token re-use test.
- **Priority:** Medium

---

### 3. Gmail OAuth, Connected-Account Isolation, Synchronization, Deduplication & Retries
- **Relevant Files:** `backend/src/routes/gmailRoutes.js`, `backend/src/services/gmailSyncService.js`, `backend/src/utils/paymentDeduplication.js`, `backend/src/utils/accountFilter.js`.
- **API Endpoints:** `GET /api/gmail/auth-url`, `GET /api/gmail/oauth2callback`, `POST /api/gmail/sync`, `GET /api/gmail/status`, `POST /api/gmail/disconnect`.
- **Current Status:** **Implemented**
- **Evidence:** 
  - Full Google OAuth2 flow using `google.auth.OAuth2` with `gmail.readonly` scope.
  - Strict tenant isolation: tokens stored in `user_tokens` table keyed by `user_id = req.user.id`.
  - Synchronization searches Gmail query `subject:(receipt OR invoice OR subscription OR billed OR payment)`.
  - Multi-account validation ensures the connected Gmail belongs to the user or is safely bound to their tenant.
  - Uses `computePaymentHash()` (SHA-256 over normalized merchant, amount, currency, and billing date) to guarantee zero duplicate payment rows upon re-sync.
- **Bugs / Security Risks / Missing Config:**
  - When refresh token is revoked on Google's dashboard, `gmailSyncService` flags status as `AUTH_EXPIRED`, but does not create an in-app notification in `notifications` table to alert the user.
- **Tests Required:** Sync retry upon token expiration, account mismatch validation, deduplication on multiple back-to-back sync runs.
- **Priority:** High

---

### 4. Manual, Gmail, Google Play, and Apple Subscription Sources
- **Relevant Files:** `backend/src/services/subscriptionService.js`, `backend/src/services/googlePlayService.js`, `backend/src/services/appleStoreKitService.js`, `backend/src/routes/subscriptionRoutes.js`, `backend/src/routes/integrationRoutes.js`.
- **API Endpoints:** `POST /api/subscriptions` (Manual), `POST /api/integrations/google-play/sync`, `POST /api/integrations/apple/sync`.
- **Current Status:** **Implemented**
- **Evidence:** 
  - Manual entry supports custom merchant, plan, amount, currency, billing cycle, next payment date, and category.
  - Gmail parser processes raw RFC 822 emails into structured subscription objects with `source = 'gmail'`.
  - Google Play uses Google Cloud Service Account credentials (`GOOGLE_APPLICATION_CREDENTIALS` or JSON key) to query Google Play Developer Android Publisher API v3 (`purchases.subscriptionsv2`).
  - Apple integration utilizes App Store Server API v1/v2 signed JWTs (`APPLE_KEY_ID`, `APPLE_ISSUER_ID`, `APPLE_PRIVATE_KEY`) to query subscriptions.
  - Clearly differentiates developer-account receipt access from consumer end-user imports.
- **Bugs / Security Risks / Missing Config:**
  - Google Play and Apple credentials must be provisioned per developer enterprise. When unconfigured, adapters fail gracefully with actionable error codes (`CONFIG_MISSING`).
- **Tests Required:** Verification of empty credentials, simulated webhook/sync payload parsing, database persistence with foreign keys.
- **Priority:** High

---

### 5. Source Connection Status & Synchronization Endpoints
- **Relevant Files:** `backend/src/services/sourceConnectionService.js`, `backend/src/routes/integrationRoutes.js`, `frontend/src/pages/Integrations.jsx`.
- **API Endpoints:** `GET /api/integrations/status`, `POST /api/integrations/:source/sync`, `POST /api/integrations/:source/disconnect`.
- **Current Status:** **Implemented**
- **Evidence:** 
  - Aggregates status across `gmail`, `google_play`, `apple_store`, and `manual`.
  - Returns `connected`, `last_synced_at`, `subscription_count`, and `status_detail` for each source.
  - React frontend renders live dynamic badges with color-coded states and sync action buttons.
- **Bugs / Security Risks / Missing Config:**
  - None detected.
- **Tests Required:** Dynamic status updates following sync and disconnect operations.
- **Priority:** Medium

---

### 6. Cross-Source Duplicate Detection & Merchant Normalization
- **Relevant Files:** `backend/src/utils/merchantNormalizer.js`, `backend/src/utils/crossSourceMatcher.js`, `backend/src/utils/subscriptionGroups.js`.
- **API Endpoints:** Evaluated in `GET /api/subscriptions`, `GET /api/dashboard/stats`, `GET /api/analytics`.
- **Current Status:** **Implemented**
- **Evidence:** 
  - Comprehensive regex patterns map aliases (e.g. `PAYPAL *NETFLIX`, `GOOGLE*Netflix`, `Netflix.com`) to canonical merchant names (`Netflix`).
  - Cross-source matcher clusters records across different sources (e.g. Gmail receipt + Apple StoreKit purchase) using normalized merchant name and fuzzy billing date windows ($\pm 3$ days).
  - Assigns match confidence score (`1.0` exact, `0.85` close, `0.70` heuristic).
  - Groups duplicates into single subscription entities with multi-source provenance metadata.
- **Bugs / Security Risks / Missing Config:**
  - None in matching logic; existing unit tests cover 84 test vectors.
- **Tests Required:** Cross-source collision tests, multi-currency matching edge cases.
- **Priority:** High

---

### 7. Dashboard Totals, Payments, Subscriptions, Analytics & Filters
- **Relevant Files:** `backend/src/controllers/dashboardController.js`, `backend/src/controllers/analyticsController.js`, `frontend/src/pages/Dashboard.jsx`, `frontend/src/pages/Analytics.jsx`.
- **API Endpoints:** `GET /api/dashboard/stats`, `GET /api/analytics/monthly-trend`, `GET /api/analytics/category-breakdown`.
- **Current Status:** **Implemented**
- **Evidence:** 
  - Dashboard computes: Total Monthly Spend, Active Subscriptions Count, Leak Alerts Count, Potential Annual Savings.
  - Spend totals convert all active subscription payments into the user's selected base currency (default USD) using live FX rates.
  - Category breakdown groups by `streaming`, `productivity`, `utilities`, `gaming`, `cloud`, etc.
  - Respects source filters (`all`, `gmail`, `manual`, `google_play`, `apple`).
- **Bugs / Security Risks / Missing Config:**
  - None.
- **Tests Required:** Verification of currency recalculations when user changes base currency; zero-data edge cases.
- **Priority:** High

---

### 8. Currency Conversion, Custom Currencies & Exchange-Rate Accuracy
- **Relevant Files:** `backend/src/services/fxService.js`, `backend/src/routes/currencyRoutes.js`, `backend/src/controllers/currencyController.js`.
- **API Endpoints:** `GET /api/currencies`, `GET /api/currencies/rates`, `POST /api/currencies/custom`, `PUT /api/currencies/base`.
- **Current Status:** **Implemented**
- **Evidence:** 
  - Live rates fetched from public Open Exchange / ECB APIs with 24-hour in-memory cache and static fallback rates.
  - Users can register custom currencies (`user_currencies` table) with custom conversion rates against USD.
  - Financial calculations round to 2 decimal places using standardized currency arithmetic.
  - 60 comprehensive tests in `test_custom_currencies.js` and 57 tests in `test_live_fx_conversion.js` pass cleanly.
- **Bugs / Security Risks / Missing Config:**
  - None.
- **Tests Required:** Offline rate caching, unsupported currency code handling.
- **Priority:** High

---

### 9. AI Insights & Gemini Integration
- **Relevant Files:** `backend/src/services/aiService.js`, `backend/src/routes/aiRoutes.js`, `frontend/src/pages/Insights.jsx`.
- **API Endpoints:** `GET /api/ai/insights`, `POST /api/ai/analyze-subscription`.
- **Current Status:** **Implemented** (Real Gemini LLM + Heuristic Fallback)
- **Evidence:** 
  - `aiService.js` initializes `@google/genai` with `GEMINI_API_KEY`.
  - Calls Gemini 1.5 Flash (`gemini-1.5-flash` or `gemini-2.0-flash`) via structured JSON schema instructions.
  - Passes real user subscriptions and payments; strictly forbids fabricating services or fake pricing.
  - Automatically falls back to local heuristic rules engine (`analyzeLocally()`) if the API key is missing or quota is exceeded.
  - Distinguishes provider in response: `meta: { provider: 'gemini-1.5-flash' }` vs `meta: { provider: 'local-heuristics', fallback: true }`.
- **Bugs / Security Risks / Missing Config:**
  - Unit test coverage directly exercising Gemini API error branches and fallback flags needs expansion.
- **Tests Required:** Mocked Gemini 429/500 errors, invalid JSON LLM output recovery, missing API key fallback.
- **Priority:** High

---

### 10. Subscription Renewal Reminders & In-App Notifications
- **Relevant Files:** `backend/src/services/notificationService.js`, `backend/src/routes/notificationRoutes.js`, `frontend/src/components/NotificationBell.jsx`, `frontend/src/pages/Notifications.jsx`.
- **API Endpoints:** `GET /api/notifications`, `PUT /api/notifications/:id/read`, `PUT /api/notifications/read-all`, `DELETE /api/notifications/:id`.
- **Current Status:** **Partially Implemented**
- **Evidence:** 
  - Database table `notifications` stores `user_id`, `type`, `title`, `message`, `is_read`, `dedup_key`, `created_at`.
  - Generates notifications for renewal due $\le 7$ days and price increases.
  - Dedup key prevents re-inserting duplicate reminders for the same billing event.
- **Bugs / Security Risks / Missing Config:**
  - Source sync failure events are not wired to `notificationService.createNotification()`.
  - Notification preference filters (e.g. disabling renewal alerts or price hike alerts per user) are not saved in the DB.
- **Tests Required:** Triggering reminders for subscriptions 1, 3, 7 days out; duplicate notification suppression; mark-all-as-read.
- **Priority:** High

---

### 11. Price-Increase Detection & Subscription Leak Scoring
- **Relevant Files:** `backend/src/utils/subscriptionGroups.js`, `backend/src/utils/subscriptionIntelligence.js`, `backend/src/controllers/subscriptionController.js`.
- **API Endpoints:** Returned within `GET /api/subscriptions`, `GET /api/dashboard/stats`.
- **Current Status:** **Partially Implemented**
- **Evidence:** 
  - `subscriptionGroups.js` groups payments by canonical merchant and compares consecutive payments.
  - Calculates `price_change = latest.amount - previous.amount`.
  - Flags leak alert if `price_change > 0` or if duplicate active subscriptions exist for the same merchant.
- **Bugs / Security Risks / Missing Config:**
  - **Critical Flaw:** Price comparison currently does not verify `latest.currency === previous.currency` or `latest.billing_cycle === previous.billing_cycle`. If a user pays in USD one month and EUR another, or switches from a $10/mo monthly plan to a $100/yr annual plan, the system falsely triggers a massive price-leak alert.
  - Missing percentage change calculation (`price_change_pct = ((latest - prev) / prev) * 100`).
  - Missing comparison dates (`previous_date`, `current_date`) and chronological price history records for UI display.
- **Tests Required:** Currency invariant tests, billing cycle invariant tests, percentage calculation tests, chronological ordering tests.
- **Priority:** Critical

---

### 12. API Validation, User Data Isolation, Constraints, Error Handling & Responsiveness
- **Relevant Files:** `backend/src/app.js`, `backend/src/middlewares/authMiddleware.js`, `backend/src/db.js`, `frontend/src/App.jsx`.
- **API Endpoints:** Global middleware & all API endpoints.
- **Current Status:** **Partially Implemented**
- **Evidence:** 
  - Tenant isolation is strictly enforced across all database queries (`WHERE user_id = ?`).
  - Input validation exists on auth and subscription creation routes.
  - Express error handler catches unhandled exceptions and returns sanitized JSON error payloads.
  - React UI is built with modern CSS and responsive layouts.
- **Bugs / Security Risks / Missing Config:**
  - No health check endpoint (`GET /health`) returning process uptime and database connection status.
  - `cookie-parser` missing from top-level middleware.
- **Tests Required:** SQL injection resistance, cross-user access attempts, malformed payload validation.
- **Priority:** High

---

## Action Plan & Implementation Roadmap

| Step | Phase | Task | Files Affected | Target Outcome |
| :--- | :--- | :--- | :--- | :--- |
| 1 | Phase 2 | Add `/health` endpoint & top-level cookie parser | `backend/src/app.js`, `package.json` | Uptime & DB connectivity probe available for containers |
| 2 | Phase 2 | Fix `test_integrations_suite.js` server binding | `backend/test_integrations_suite.js` | Runs standalone on ephemeral port without pre-bound server |
| 3 | Phase 4 | Enhance Price-Increase Detection & Timeline | `backend/src/utils/subscriptionGroups.js`, `backend/src/services/subscriptionService.js` | Enforce same-currency & same-cycle comparisons; compute `price_change_pct` and `price_history` |
| 4 | Phase 5 | Wire Sync Failure Notifications | `backend/src/services/gmailSyncService.js`, `backend/src/services/notificationService.js` | Alert user on `AUTH_EXPIRED` or sync failures with dedup keys |
| 5 | Phase 3 | Add AI Fallback & Validation Test Suite | `backend/test_ai_production.js` | Verify Gemini live/fallback handling, input grounding, and 0-fake-data compliance |
| 6 | Phase 6 | Production Containerization & CI/CD | `Dockerfile`, `docker-compose.yml`, `.github/workflows/ci.yml` | Full containerized deployment & automated testing pipeline |
| 7 | Phase 7 | Comprehensive Regression Testing | All test suites | 100% test pass rate across all suites; update `IMPLEMENTATION_STATUS.md` |
