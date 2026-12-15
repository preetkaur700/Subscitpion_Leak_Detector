# SubSense AI — Project Audit & Technical Report

**Inspection date:** 15 December 2026  
**Scope:** Repository implementation, schema/bootstrap code, tests and build. No `.env` files, credential values, production database, or real user records were inspected.  
**Assessment:** Feature-rich application in active development. Core ingestion and detection features are implemented; production readiness and Phase 2 MySQL persistence verification are not established by this inspection.

## Executive summary

SubSense AI is a consumer subscription and recurring-payment tracker. It collects payment evidence from Gmail, user-entered records, SMS submissions, uploaded receipts and bank statements; normalizes merchants; attempts duplicate reconciliation; and presents payment history, subscription status, renewals and spending insights.

The strongest verified implementation areas are the multi-source architecture, a recurring-payment classifier that separates candidates from confirmed subscriptions, bank statement review/import, account-scoped Gmail synchronization, and synthetic detection tests. The product has useful lifecycle and renewal logic and retains source provenance.

Important status distinctions:

- The checked-in Phase 1 detection suite passes **16/16** in this inspection.
- The current Phase 2 test command combines **six safety tests and four MySQL persistence tests**. The database variables were unavailable in this execution environment. The safety tests passed, but the four database tests were not run; therefore the claimed recent Phase 2 **10/10** result is not verified here.
- Bank statement rows remain in `bank_transactions`; they are not copied to `payments` and do not currently form persisted subscription timeline events.
- Email/password registration ordinarily sends the user to email verification. The frontend navigates directly to `/dashboard` only when the registration response contains a token. This does not match an unconditional “successful registration → Dashboard” behavior.
- The schema initializer performs many `ALTER`, backfill, audit-correction and conditional backup operations. It is an application bootstrap/migration path, not a read-only schema check.
- Account Aggregator live retrieval is disabled in the provider adapter. Sandbox data is synthetic.

## 1. Product overview

### Purpose and users

The implementation targets individuals who want a consolidated view of recurring digital service charges and other recurring expenses. The primary use case is to discover, review and track charges that appear across payment emails, statements, receipts, SMS evidence and manual entries. The exact “individual college project” framing is supplied in the project brief; it cannot be inferred from source code.

### Objectives and distinguishing behavior

The application aims to:

- collect user-authorized payment evidence across multiple source types;
- normalize merchant names and identify transaction type/status;
- keep a payment separate from a subscription entity;
- identify recurring candidates without treating every recurring-looking debit as a confirmed subscription;
- estimate billing cycles and renewal dates with evidence labels;
- preserve user corrections and source provenance; and
- expose payment, subscription, analytics, usage and review interfaces.

Unlike a plain transaction ledger, the service maintains subscription records and recurring evidence. This is implemented as a set of heuristics and source adapters, not a complete bank- or provider-authoritative subscription registry.

### Technology observed

| Area | Implementation |
|---|---|
| Frontend | React 18, Vite, React Router, JavaScript, Recharts, Framer Motion |
| Backend | Node.js, Express 5, CommonJS |
| Database | MySQL via `mysql2/promise` |
| Authentication | bcrypt/bcryptjs, JWT, HTTP-only cookies for session/OAuth flows, DB-backed sessions and OTP workflows |
| Gmail | `googleapis`, Google OAuth, Gmail API |
| AI | Google GenAI SDK; receipt extraction and AI advisor have local/fallback behavior |
| File parsing | `pdf-parse`, `xlsx`, Multer |
| Notifications | `web-push` |
| Tests/build | Node test runner and custom scripts; Vite production build |

## 2. System architecture

```mermaid
flowchart LR
  U[User] --> FE[React/Vite application]
  FE -->|authFetch / JSON / multipart| API[Express API]
  API --> AUTH[Auth and session middleware]
  API --> G[Gmail OAuth and sync]
  API --> ST[Statement parser and review]
  
  
  API --> SMS[SMS parse and ingestion]
  
  API --> R[Receipt extraction]
  API --> MAN[Manual entry]

  G --> DET[Normalization, matching and subscription pipeline]
  SMS --> DET
  R --> DET
  MAN --> DET
  ST --> BT[(bank_transactions)]
  DET --> PAY[(payments)]
  DET --> SUB[(subscriptions)]
  API --> DB[(MySQL)]
  PAY --> DB
  SUB --> DB
  BT --> DB

  API --> AI[AI/local insight service]  
  
  API --> NOTIF[Notifications and Web Push]
  
  API -. optional OAuth/provider APIs .-> EXT[Google / email / configured external services]
```

### Repository layout

- `frontend/src/pages`: route-level screens including landing, auth, dashboard, payments, subscriptions, analytics, insights, settings, SMS, bank callbacks and legal/security pages.

- `frontend/src/components`: shared navigation, dashboard cards, tables, modals and upload flows.

- `frontend/src/services`: browser API clients for auth, payments, subscriptions, Gmail, SMS, receipts, banks/statements, notifications, usage, FX and AI.

- `backend/src/routes`: Express route modules for auth, Gmail, payments, subscriptions, AI, notifications, FX, receipts, SMS, webhooks and usage.

- `backend/src/modules/bankIntegration`: bank provider, consent, statement import/parser, normalizer, routes and sync logic.
- `backend/src/services`: source ingestion, detection, history/recovery, analytics, notifications, email, AI and synchronization.
- `backend/src/utils`: matching, normalization, dates, account filtering, auth/security, encryption, audit correction and session helpers.
- `backend/src/config/db.js`: schema creation/upgrades and DB pool configuration.

Deployment/build artifacts include root `docker-compose.yml`, `.dockerignore`, a GitHub workflow, and `frontend/vite.config.js` (React and Tailwind Vite plugins). The frontend build was run; container/deployment workflows were not. Render/Netlify usage is described in the supplied status report but was not independently validated as an active deployment. No deployment secret values were inspected.

### Request and background flows

Browser calls use the shared `authFetch` path for most authenticated endpoints. It attaches the access token, attempts refresh after a 401 and dispatches session events to the auth context. Multipart uploads use the same authenticated fetch layer.

`server.js` loads dotenv for application startup, validates environment security, initializes the database, starts Express, then starts background Gmail synchronization. In test mode, the current DB layer selects the dedicated test variables and does not fall back to `DB_*`; this inspection did not run the server or initializer.

Gmail synchronization supports explicit sync, connection-level sync, historical recovery and push/history-triggered updates. A background worker schedules account sync, handles orphaned work and renews Gmail watches. No external Gmail calls were made for this audit.

## 3. Frontend audit

| Feature/page | Observed behavior and APIs | Status/limits |
|---|---|---|
| Landing (`HomeLanding`, `Home`) | Marketing content and links into registration/login; shared header/features/footer components | Implemented. No browser-level UX test run in this audit. |
| Login (`Login`) | Email/password and Google sign-in, 2FA challenge/resend, existing-session and switch-account handling. Calls `/api/auth/login`, Google OAuth, and 2FA APIs. Successful password/Google auth handlers navigate to `/dashboard`. | Implemented in source. Authentication integration was not exercised. |
| Registration (`Register`) | Password rules, confirmation, Terms acceptance and Google sign-up. Calls `/api/auth/register`. | Normal email/password backend returns a registration reference and no JWT while verification is pending; frontend then routes to `/verify-email`. Dashboard navigation is conditional on a token in the response. Therefore direct dashboard after every successful registration is not established. |
| Protected app/dashboard | `/dashboard`, `/payments`, `/subscriptions`, `/analytics`, `/insights`, `/settings`, `/notifications`, SMS import and source management are nested under `Dashboard`. Auth context restores sessions; `ProtectedRoute` blocks unauthenticated access. | Implemented. Dashboard includes Gmail/bank status, imports, currency and spend/subscription widgets. |
| Payments | Search, date/status/type/rail filters, sorting/pagination, export and manual add/edit/ignore behavior. Uses dashboard data and `/api/payments` helpers. | Implemented; bank statement transactions are exposed through separate bank APIs and may appear in rail/dashboard aggregates, not as rows copied into `payments`. |
| Subscriptions | Overview/history views, manual add/edit, details, lifecycle/review actions, potential-match review and historical recovery. Uses `/api/subscriptions`. | Implemented; quality depends on source evidence and backend state. |
| Analytics | Spend and subscription charts, usage tracking/logging and filters. Uses `/api/usage` and dashboard/subscription services. | Implemented. The API includes tenant-scoped unit tests. |
| AI Insights | Ask/insights panels backed by `/api/ai/ask`. | Implemented with rule-based local fallback and optional Gemini. Recommendations are heuristic, not personalized regulated financial advice. |
| Settings | Account, Integrations and Preferences; theme, notification, regional currency, data export/deletion, account security, sessions, 2FA and source management. Uses auth, Gmail, bank, notifications, FX and subscription APIs. | Implemented. Account deletion and scanned-data deletion are destructive but UI flows require user action. |
| Integrations/source selection | Source management route and Settings integration options expose Gmail, SMS, manual, bank statement, receipts and store adapters. | Source selection is not automatically forced on login in current route tree. Actual availability varies by backend adapter. |
| Bank statement upload | `BankStatementImportModal` → upload/preview/review/confirm/cancel APIs. | CSV/XLS/XLSX/PDF supported in parser; 5 MB limit and user review before import. |
| Receipt upload | `ReceiptUploadModal` → receipt upload/save/list/file APIs. | PDF and image support, 5 MB limit; Gemini extraction can be unavailable and parser fallback is used. |
| Manual entry | `AddSubscriptionModal` and page actions create/update subscriptions or payments. | Implemented as a first-party source; some manual subscriptions are treated as user-confirmed. |

The prior report states login and registration redirect to dashboard. Source inspection confirms login does. Registration only does when a token is returned; the ordinary backend email/password path returns `regRef` and requires email verification first. This is a concrete behavior discrepancy.

## 4. Backend audit and API inventory

All mounted API groups are in `backend/src/app.js`: `/api/auth`, `/api/gmail`, `/api/payments`, `/api/subscriptions`, `/api/ai`, `/api/notifications`, `/api/fx`, `/api/receipts`, `/api/sms`, `/api/webhooks`, `/api/bank`, and `/api/usage`. The following list is representative of important implemented routes; route handlers and middleware are authoritative.

| API family | Important methods/paths | Auth/implementation notes |
|---|---|---|
| Auth | `POST /auth/register`, `POST /auth/login`, `POST /auth/refresh`, `POST /auth/logout`, `POST /auth/logout-all`, verification/reset/change password/email/profile, sessions, source preferences, account and scanned-data deletion | Public auth endpoints are rate-limited; user operations use JWT middleware. Registration generally sends email verification before sign-in. |
| Google sign-in | `GET /auth/google`, `GET /auth/google/callback` | OAuth `state` validation, Google identity/profile scopes. This is sign-in, separate from Gmail read access. |
| 2FA | `/auth/2fa/status`, setup/verify/disable/resend/login verification | Authenticated setup/disable plus OTP challenge handling and rate limits. |
| Gmail | `GET /gmail/status`, `/accounts`; `POST /gmail/connect`, `/select-account`, `/disconnect`, `/sync`; push/webhook and worker telemetry routes | Gmail connect/sync routes authenticate; `gmail.readonly` scope. Webhook endpoints have separate event validation. |
| Payments | `GET /payments`, `/dashboard`, `/rail-breakdown`, `/summary`, `/subscriptions`, original-email; `POST /payments`; `PUT/DELETE /payments/:id`; ignore/status updates | Protected routes. Payment and bank-ledger data are combined selectively in reporting endpoints, not by copying bank records to payments. |
| Subscriptions | list/create/update/delete, matches, sources/status, source sync/disconnect, historical report/scan/status/verify, confirm recurring candidate | Protected. Historical scan has a limiter; manual confirmation and lifecycle correction are supported. |
| Bank | provider/connect/callback, accounts selection, consents, transactions, sync, disconnect; statement list/upload/preview/confirm/cancel | Most are authenticated; callbacks/webhooks rely on their flow-specific state/signature checks. Sync/upload rate limits exist. Live FIU adapter remains disabled. |
| SMS | parse text/image/file, confirm/reject/edit imports, list imports, device register/list/revoke, auto-ingest and historical scan jobs | Protected; parsing and ingest endpoints have rate limits. No phone/SMS provider API is called by ordinary import code. |
| Receipts | upload, save, list/detail/file | Protected; memory upload, file validation, hash and extraction. |
| AI | `POST /ai/ask` | Authenticated and rate-limited; external GenAI is optional with local fallback. |
| Notifications | list/read/delete, push preferences/subscription, VAPID public key and test push | Protected. Push delivery depends on browser support and configured VAPID values. |
| FX | currency/preferences CRUD, support check, rates and conversion | User-specific writes protected; public support/rates/convert routes may be optional-auth. External FX endpoint behavior was not tested. |
| Usage | analytics and subscription tracking/event writes | Protected; write limiter and user-scoped lookups. |
| Webhooks/health | health endpoints, Gmail push, SendGrid webhook | Health is unauthenticated and queries DB when called; not called in this audit. Webhooks require provider-specific verification. |

### Authentication and account management

- Passwords are validated and hashed with bcrypt (cost 12 in registration route).
- JWT is signed with `JWT_SECRET`, frontend stores an access token in `localStorage`, and the API client supports refresh/session restoration via cookies.
- Auth middleware validates JWT, confirms the user still exists, checks password-change time and, when present, verifies the session ID has not been revoked/expired.
- Google OAuth login scopes are identity/profile only. Gmail connection separately requests `https://www.googleapis.com/auth/gmail.readonly`.
- Email verification and password reset use hashed random tokens or server-side references, with expiry and status tables.
- OTP/2FA code workflows have attempt/rate limits and hashed challenge data.
- Logout and session revocation are implemented.

### Source ingestion

**Gmail:** Gmail messages are queried and parsed into payment evidence. Message IDs, email/account connection scope and source IDs support idempotency. Historical scan and incremental History API paths are both present. Sync persists payment events and reconciles eligible subscription candidates. OAuth access/refresh tokens are encrypted before storage through the encryption utility.

**Bank statements and bank adapter:** Statement parser validates extension/MIME/signatures and 5 MB / row / PDF-page limits; preview rows are user-reviewable. Confirmation writes only to `bank_transactions` and updates import records. Deduplication uses account/external transaction IDs and a transaction hash. Recurring groups remain `POTENTIAL_RECURRING`; `autoCreatedSubscriptions` is returned as zero. Sandbox provider data is synthetic. Live AA account/transaction calls explicitly return `PROVIDER_NOT_CONFIGURED` until partner integration approval.

**UPI:** Bank normalizer classifies UPI and other rails from structured fields and narration; extracts/masks/hash-encrypts references; maps debit/credit/reversal states. The transaction source does not guarantee originating consumer-app identity or full UPI history.

**SMS:** Text/image/file extraction is followed by review/confirmation; a separate Android auto-ingestion path supports live/historical batches and device identity. Completed debits are checked across source payment history for cadence; exact content hashes, fingerprints, references and source IDs support deduplication. A single bare debit is not sufficient to create a confirmed subscription.

**Receipt:** PDF and image uploads use memory validation, SHA-256 hash and private file storage. Gemini multimodal extraction is optional; PDF text heuristics are available as fallback. User explicitly saves extracted data as payment/subscription/both. Receipt routes use cross-source payment matching.

**Manual/store adapters:** Manual entries use a source adapter and may create a subscription because the user explicitly enters one. Google Play/Apple adapters exist in the source registry and Settings has verify/link flows, but external store credentials/API behavior was not tested in this audit.

### AI and analytics

The AI advisor constructs a structured, limited context from user financial records and has a local rule-based answer path when Gemini is unavailable or fails. Receipt extraction is a distinct Gemini use case. Analytics computes monthlyized costs, activity/use classifications, spend changes and “potentially unused” evidence. These outputs are summaries/heuristics and should be labeled as estimates rather than authoritative financial facts.

## 5. Database audit

### Schema source and migration behavior

`backend/database/schema.sql` is an older bootstrap snapshot: it creates the database and a small set of user/security tables, and explicitly says the complete application schema is created additively by `backend/src/config/db.js`. The latter declares **34 unique `CREATE TABLE IF NOT EXISTS` names** (with `payments` bootstrapped twice) and performs many `ALTER TABLE`s, backfills, indexes, audit corrections and one-time data migrations during `initializeDatabase()`.

The initializer also conditionally creates timestamped backup tables and updates audit/migration records. Do not treat it as a harmless read-only check or run it against production merely to inspect schema. No database connection, schema initialization or migration was run for this audit.

### Tables and responsibilities

| Table(s) | Purpose and important structure |
|---|---|
| `users` | Account identity, password hash, Google ID, verification/security flags, encrypted refresh token and profile/sync metadata. Unique email and Google ID. |
| `payments` | Transaction/payment evidence with source, source ID, merchant, amount/currency, date, status/direction, Gmail scope, references/fingerprint, category, metadata and optional billing details. User FK cascade; email and account-scope/source identifiers have uniqueness constraints; source/type/category indexes. |
| `subscriptions` | Subscription entity, merchant, amount/currency, plan/provider ID, cycle, next billing date and `renewal_type`, lifecycle/evidence, last payment fields, source metadata and generated account scope. User FK cascade; lookup/status indexes are non-unique. **No direct payment FK**; relationships are represented by last-payment identifiers and matching metadata. |
| `subscription_usage_tracking`, `subscription_usage_events` | User- and subscription-scoped tracking setup plus individual activity entries. Composite uniqueness prevents duplicate source tracker rows; composite FK scopes event to tracker/user. |
| `gmail_connections` | Per-user Gmail account, connection status, OAuth/history/watch/sync metadata. Unique `(user_id,email)`; user FK cascade. |
| `bank_connections`, `bank_accounts`, `bank_consents` | Provider/statement connection, selected account and consent lifecycle. User/account/connection FKs cascade; external references are unique per user. |
| `bank_transactions` | Bank statement/sandbox ledger with account, external transaction ID, hash, amount/currency/date, direction/category/rail/status, masked/hashed/encrypted references and source/environment. Unique `(user,account,external_transaction_id)` and `(user,transaction_hash)`; user/account FKs cascade. |
| `bank_statement_imports` | User-owned file/import status, hash, counts, preview payload and expiry. User FK and user/status/hash indexes. |
| `sms_imports`, `sms_scan_jobs`, `mobile_devices` | SMS review/ingestion records, historical batches and registered devices. Content hash/device uniqueness and user FKs. |
| `receipts` | User-owned receipt metadata, file hash/path, extracted values and save state. User FK; user/hash/reference indexes. |
| `historical_scan_jobs` | User- and Gmail-connection-scoped historical recovery progress. User FK and status/connection indexes. |
| `source_connections`, `user_source_preferences` | Source status and user-selected sources/onboarding metadata. Unique user/source; preferences keyed by user. |
| `notifications`, `push_subscriptions` | User notification queue/dedup keys and Web Push endpoints/preferences. User FK; notification dedup uniqueness. |
| `exchange_rates`, `user_currencies` | Shared exchange rates and user-specific currency choices. Unique currency pairs and unique user/currency. |
| `email_verification_tokens`, `registration_sessions`, `email_suppressions`, `email_delivery_events` | Verification challenges, registration references, bounce/suppression and outbound-email audit. Token/event/email uniqueness and indexes; user FK where applicable. |
| `password_reset_tokens`, `password_reset_sessions`, `sessions` | Password recovery and revocable login-session records. Hashed token/reference fields, expiration/status and user FKs. |
| `two_factor_backup_codes`, `two_factor_login_challenges`, `email_otp_challenges`, `two_factor_security_events` | 2FA recovery, login challenges, email OTP and security audit records. Unique challenge/code hashes and user FKs. |
| `schema_migrations`, `audit_migrations` | Bootstrap/migration bookkeeping. `audit_migrations` is created/used in initialization and records data correction/backfill summaries. |
| Conditional backup tables | One-time migration snapshots for payments, bank transactions and subscriptions. Exact names are in `db.js`; creation is conditional on migration marker state. |

### ER diagram (logical relationships)

```mermaid
erDiagram
  users ||--o{ payments : owns
  users ||--o{ subscriptions : owns
  users ||--o{ gmail_connections : connects
  users ||--o{ bank_connections : connects
  bank_connections ||--o{ bank_accounts : contains
  bank_accounts ||--o{ bank_transactions : records
  bank_connections ||--o{ bank_consents : authorizes
  users ||--o{ bank_statement_imports : imports
  users ||--o{ sms_imports : reviews
  users ||--o{ mobile_devices : registers
  users ||--o{ sms_scan_jobs : scans
  users ||--o{ receipts : uploads
  users ||--o{ historical_scan_jobs : recovers
  users ||--o{ sessions : authenticates
  users ||--o{ notifications : receives
  users ||--o{ user_currencies : selects
  subscriptions ||--o{ subscription_usage_tracking : tracks
  subscription_usage_tracking ||--o{ subscription_usage_events : records
```

The ER diagram represents declared ownership relationships. Payments are **not** directly foreign-keyed to subscriptions. `bank_transactions` are not copied into `payments`; cross-source linkage is computed or carried as metadata/hints.

### Tenant isolation and constraints

Most user-owned tables use `user_id` and foreign keys to `users` with `ON DELETE CASCADE`; route/service queries generally apply authenticated `req.user.id`. Cross-source payment matching checks user identity. Some global lookup/config tables, e.g. exchange rates and email suppressions, are intentionally not tenant-owned.

The payment table has idempotency keys, but subscription rows deliberately do not have a unique merchant constraint because multiple plans from one merchant are allowed. This makes service-layer match correctness important. The bank transaction uniqueness keys protect repeated imports within an account/user scope.

## 6. Payment and subscription detection

### Gmail detection

- Sign-in OAuth requests identity/profile scopes. Gmail connection separately requests `gmail.readonly`.
- Message body parts are decoded and payment fields are extracted from message content and headers.
- Detection includes merchant, amount/currency, payment status/category, payment reference, cycle and explicit renewal evidence when present.
- Full/historical scans and incremental History API sync exist; watch renewal and Pub/Sub notification handling are implemented.
- Account scope and Gmail message IDs support isolation/idempotency. Quota/auth errors are recognized and sync state is recorded.

### Cycle and renewal logic

`resolveBillingCycle` priority is provider schedule, explicit cycle/text, then completed-payment history. It supports daily, weekly, monthly, quarterly, half-yearly, yearly and custom cadence. Historical interval inference uses median gaps and tolerances for calendar drift; custom intervals require repeated consistent gaps. One event without explicit cycle evidence remains unknown.

`calculateRenewalDate` distinguishes explicit/provider/user dates (`confirmed`) from calculated cycle dates (`estimated`). Calendar math clamps month-end days and leap dates. Estimated renewal requires a known cycle plus recurring evidence, sufficient completed payments or a manual source. New payment evidence can recalculate estimated dates; explicitly confirmed/user-corrected dates are preserved by the reconciliation path.

### Matching and duplicate control

Transaction matching evaluates user, normalized merchant, direction, external reference/hash, amount/currency, date proximity and account hints. Conflicting references, directions, merchant/currency/amount or same-source dates can reject auto-merge. Gmail/SMS/receipt/manual paths use shared match routines in places; bank statement import uses matching to report a cross-source hit without removing the bank ledger row. Subscription matching considers account scope, normalized merchant, plan/provider identity, currency, amount and cycle. Same-merchant tiers are intentionally allowed to remain separate.

### Promotion and lifecycle

- Bank recurring grouping writes `POTENTIAL_RECURRING`; it reports zero auto-created subscriptions.
- SMS cadence uses completed debits and price tiers, with repeated dates/cadence or strong mandate/cycle evidence before promotion; it does not promote a lone ordinary debit.
- Gmail/provider/manual explicit subscription data can create subscriptions based on their source evidence. Manual creation is user intent. Not every payment enters the subscription entity path.
- Missing recent payments transition to `needs_verification`/potentially forgotten, not confirmed cancellation.
- Explicit cancel, expire, pause, trial and failure signals are evaluated separately. Failure after a successful payment generally requires verification.
- User-corrected fields are tracked in metadata and live/historical paths preserve corrected status, cycle and next billing date.

### Known evidence boundaries

- Cross-source links can be ambiguous when no stable external reference exists; heuristic merchant/date/amount matches are not proof of a provider account identity.
- Bank statement recurrence is a potential classification and a match hint; bank entries do not contribute to the stored subscription payment timeline at present.
- Bank recurring amount variation and merchant narration quality can generate false candidates; user review remains important.
- Plan discriminator fallback can be amount-bucket based when plan/provider IDs are absent.
- Subscription persistence uniqueness is enforced in application logic, not by a unique subscription key.

## 7. Security and privacy review

| Control | Classification | Evidence/remaining concern |
|---|---|---|
| Password hashing and rules | **Verified control** | bcrypt hash at registration; length/complexity validation. |
| JWT/session validation | **Partially verified** | JWT signature, user existence, password-change timestamp and optional revocable DB session checked. Frontend keeps access token in `localStorage`; this raises exposure risk if an XSS bug exists. |
| Refresh/OAuth cookies | **Verified in code** | HTTP-only, SameSite Lax and production Secure flag; OAuth state is short-lived, signed, nonce-checked and cookie-bound. Runtime/browser behavior not tested. |
| Gmail least privilege | **Verified in code** | Read-only Gmail scope separated from identity sign-in scopes. No live OAuth was used. |
| User authorization | **Partially verified** | Most data routes use auth middleware and user-scoped predicates; full route-by-route penetration testing not performed. |
| Rate limiting | **Verified in code** | Login/email/OTP, Gmail sync, bank sync/upload, historical scan, AI and usage write limits. Test mode deliberately skips some auth rate limits. |
| SQL injection | **Partially verified** | Most queries are parameterized; some dynamic SQL assembles columns/filters from code allowlists. Static review only. |
| Upload validation | **Verified in code** | Multer memory limits, MIME/extension/magic validation, row/page/size bounds, hash and private receipt storage. Parser fuzzing not run. |
| CORS/security headers | **Partially implemented** | Origin allowlist, credentials, custom X-Content-Type-Options, X-Frame-Options, referrer/permissions policy and production HSTS. No CSP/Helmet setup was found. |
| XSS/CSRF | **Requires manual verification** | React generally escapes rendered strings; no `dangerouslySetInnerHTML` hit was found. No global CSRF token middleware was found; cookie SameSite and bearer-token patterns reduce some risk but require route/browser verification. |
| Sensitive storage encryption | **Partially implemented** | Gmail refresh tokens and selected bank fields use encryption helpers. Helper uses AES-256-CBC without an authentication tag, so integrity protection is absent. In non-production, `safeEncrypt` can return null and statement preview serialization falls back to plaintext JSON. Production key enforcement exists in selected flows. |
| Error/log handling | **Partially verified** | Some AI/receipt errors redact key-like values; route/log paths still need a full redaction review. No secrets were read or printed. |
| DB access restrictions | **Partially implemented** | Test-only DB guard validates local host, test DB prefix and confirmation, and gates pool queries on `SELECT DATABASE()`. The current process lacked the test variables, so actual test DB identity was not verified during this audit. Other legacy scripts directly load `.env`/create connections and must not be run casually. |
| Production credential management | **Requires manual verification** | No `.env` or secret values were opened. Deployment secret configuration was not inspected. |

## 8. Testing and verification

### Commands executed safely

All tests below were offline/synthetic and did not connect to MySQL or call live providers.

| Command | Result |
|---|---|
| `node --test test_subscription_detection_accuracy.js` | **16 passed, 0 failed** |
| `node --test test/test_database_safety.js` | **6 passed, 0 failed** |
| `node test_classification_unit.js` | **7 passed** |
| `node test_gmail_url_helper.js` | **17 passed, 0 failed** |
| `node --test test_usage_analytics.js` | **5 passed, 0 failed** |
| Node `--check` over `backend/src/**/*.js` | **79 source files syntax-checked successfully** |
| `npm run build` in `frontend` | **Succeeded**; Vite reports a minified JS chunk over 500 kB (largest ~1.51 MB before gzip). |

### Phase 2 MySQL status

The checked-in test command is `npm run test:phase2:mysql`, which runs six database-safety tests and four synthetic MySQL persistence tests. The four persistence cases cover payment status reload, cross-source matching/tier mismatch, historical corrected-field persistence, and bank statement import/replay without copying into `payments`.

This audit did **not** run that command: all `SUBSENSE_TEST_DB_*` values were unset in the execution process. No connection or schema initialization was attempted. Thus the current audit verifies the guard tests, not the claimed **10/10 combined MySQL command**. The prior pasted report’s statement is not independently confirmed here.

### Not run

- Any MySQL persistence or migration/schema initializer.
- Existing scripts that load `.env`, reset/delete data, run database integration flows, or may call live providers.
- Real Gmail OAuth, Gmail API, SMTP, AA/FIU, store APIs, or live FX calls.
- Browser end-to-end tests or responsive visual inspection.
- Full lint, dependency audit, deployment/production verification or restore-from-backup test.

## 9. Limitations and priority recommendations

1. **Complete isolated MySQL verification:** expose the dedicated disposable variables to the test process, verify database identity, then run the four persistence tests. Expand coverage for multiple subscription plan persistence, live/historical user corrections, renewal-estimate updates, payment lifecycle storage, and multi-user isolation.
2. **Registration navigation:** decide whether email/password registration should continue requiring email verification (current behavior) or establish a dashboard session immediately. Current implementation does not satisfy unconditional dashboard redirect after registration.
3. **Bank timeline design:** if bank rows need to appear in subscription timelines, implement a read-only timeline union/projection with stable reconciliation links and conflict handling. Do not duplicate bank rows into `payments` without explicit approval.
4. **Security hardening:** consider authenticated encryption (AEAD or encrypt-then-MAC) for sensitive fields; avoid plaintext preview fallback for financial data; assess localStorage access-token exposure and CSP/CSRF controls.
5. **Migration/bootstrap separation:** split schema migration/one-time data correction from ordinary application startup, or make deployment procedures explicitly verify target identity and backup status before applying it.
6. **External adapters:** live AA/FIU, Apple/Google store verification and push delivery require partner credentials and integration tests; no live behavior is established by this audit.
7. **Bundle size:** Vite build succeeds but the largest JS bundle is about 1.51 MB minified; route/component code splitting could improve initial load.
8. **Operational verification:** test failure recovery, Gmail revocation/quota handling, webhook authentication and database backup restoration in isolated staging.

## 10. Overall assessment

SubSense AI has substantial implemented functionality beyond a simple subscription list: source adapters, historical recovery, statement review, SMS/receipt flows, lifecycle evidence, estimated versus confirmed renewals and tenant-scoped analytics. The codebase’s central product boundary—payment evidence is not automatically the same thing as a confirmed subscription—is visible in multiple flows.

The implementation is **not production-certified** by the checks performed here. Most importantly, Phase 2 MySQL persistence results remain unverified in this tool environment. The application schema is initialized through a migration-heavy bootstrap function, bank transactions remain a distinct ledger, and several security properties require runtime/manual verification.
