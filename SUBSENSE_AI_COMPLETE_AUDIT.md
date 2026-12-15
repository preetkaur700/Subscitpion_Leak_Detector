# SubSense AI — Complete Project Audit

**Audit date:** 14 December 2026  
**Scope:** Read-only code review; only frontend lint/build commands were executed.  
**Data handling:** No secrets or user financial records are reproduced.

## Executive summary

SubSense AI is a substantial Node.js/Express + React/Vite application backed by MySQL. Code paths exist for Gmail OAuth and receipt scanning, Gmail history synchronization, Pub/Sub, periodic synchronization, bank statement import, SMS ingestion, cross-source matching, and a centralized subscription lifecycle engine. Their presence is not proof of production credentials, partner approval, operational reliability, or end-to-end correctness.

The strongest part is the central subscription pipeline: it separates evidence from subscription status, supports multiple billing cycles, and distinguishes confirmed from estimated renewal dates. Key limitations are weakly evidenced matches, genuinely irregular cadence, lack of calibrated confidence, worker state held in-process, and incomplete tests. Account Aggregator (AA) live access is intentionally disabled pending a regulated partner; current provider behavior is sandbox simulation.

Frontend build passed. Frontend lint failed with **83 errors and 13 warnings**. Backend tests were not run: startup invokes MySQL schema initialization/migrations, including data backfills and `DROP TABLE IF EXISTS`; multiple ad-hoc scripts delete database rows or need external Gmail/database credentials. Running them would be unsafe under the read-only audit constraint. Their passing status is unknown.

## A. Existing project architecture

### Actual folder structure

```text
backend/
  database/schema.sql
  src/{app.js,server.js}
  src/config/                 MySQL and Google OAuth
  src/middleware/             JWT/session authorization
  src/routes/                 auth, Gmail, payments, subscriptions, SMS, etc.
  src/modules/bankIntegration/ statement import, sandbox/provider, consent, normalization
  src/services/               Gmail, detection, pipeline, history, AI, SMS, dashboard
  src/services/sourceAdapters/ Gmail, bank, SMS, receipt, manual, store-source adapters
  src/utils/                   auth, encryption, dedupe, matching, merchant/date utilities
  test_*.js, verify_*.js       ad-hoc test and verification scripts
frontend/
  src/{App.jsx,main.jsx,routes,pages,components,services,context,utils,styles}
  vite.config.js, package.json, public/
docs/                          integration and architecture plans
documentation/                 generated documentation and diagrams
scripts/                       documentation/PDF generators
```

### Data flow

1. React pages call `frontend/src/services/*Api.js`, usually through `apiClient.js`.
2. Express mounts routers in `backend/src/app.js`; protected routes use `backend/src/middleware/middleware.js`, which verifies JWT/session and populates the user identity.
3. Gmail, SMS, receipts and statement imports normalize inputs and persist payment events. Statement imports first save a bounded preview for user review.
4. Source adapters and `subscriptionPipelineService.js` group events, check matches/duplicates, infer cycle/status/renewal, and write `payments` and `subscriptions`.
5. Dashboard endpoints and React pages render summaries, history, renewals, lifecycle controls and insights.

`backend/database/schema.sql` and `backend/src/config/db.js` cover users, payments, subscriptions, Gmail connections, bank connections/accounts/consents/transactions/import previews, SMS device/import records, auth challenges/sessions and audit records. Many relationships are user-scoped and use foreign keys. `(user_id,email_id)` uniqueness helps Gmail idempotency but is not a universal cross-source event identity. Startup also runs schema upgrades and backfills; see section F.

## B. Fully implemented (code-level)

| Capability | Evidence | Assessment |
|---|---|---|
| Express API and React/Vite client | `backend/src/app.js`, `frontend/src/main.jsx`, `frontend/src/routes/AppRoutes.jsx` | Implemented; frontend build passed. |
| Password/Google auth, JWT middleware, optional session revocation and password-change invalidation | `backend/src/routes/authRoutes.js`, `googleAuthRoutes.js`, `middleware/middleware.js` | Code implemented; deployment configuration not verified. |
| Gmail OAuth, email fetch and encrypted refresh token persistence | `backend/src/routes/googleAuthRoutes.js`, `services/gmailServices.js`, `utils/encryption.js` | Implemented; production scope/key operations need review. |
| Historical scan and incremental Gmail history | `services/gmailServices.js`, `gmailSyncService.js`, `historicalRecoveryService.js` | Implemented with pagination and stored sync state. |
| Gmail push and scheduled polling/watch renewal | `routes/gmailRoutes.js`, `services/gmailBackgroundSync.js` | In-process worker implementation. |
| Receipt/payment extraction | `services/subscriptionDetector.js`, `receiptExtractionService.js` | Heuristic/AI-assisted; accuracy not measured. |
| PDF/CSV/XLS/XLSX statement preview/confirmation | `modules/bankIntegration/bankStatementParser.js`, `bankStatementService.js`, `bankStatementRoutes.js` | Implemented with size/type checks and review stage. |
| UPI rail/reference/VPA parsing, debit/credit and status normalization | `modules/bankIntegration/bank.normalizer.js` | Implemented heuristically; diverse bank formats need validation. |
| SMS import and Android device ingestion endpoints | `routes/smsRoutes.js`, `services/smsAutoIngestService.js`, `smsExtractionService.js` | Backend implemented; Android client source is absent. |
| Central lifecycle, cadence, renewal and cross-source matching | `services/subscriptionPipelineService.js`, `utils/paymentDeduplication.js`, `utils/crossSourceMatcher.js` | Implemented with limitations in G. |
| Manual edit and recurring candidate confirmation | `routes/subscriptionRoutes.js`, `paymentRoutes.js`, `frontend/src/components/dashboard/PaymentTable.jsx` | Implemented; several paths preserve user corrections. |
| Bank consent records, revoke/expiry, synthetic sandbox provider | `modules/bankIntegration/bank.consent.service.js`, `bank.provider.js` | Sandbox lifecycle exists; live connector does not. |

## C. Partially implemented

1. **Gmail synchronization reliability — Medium/High.** `gmailSyncService.js` scopes accounts, tracks history IDs, detects duplicates and handles quota/network errors. `gmailBackgroundSync.js` uses in-memory timers and locks. Restarts/multiple replicas can duplicate work or lose scheduling unless all jobs are idempotent and coordinated in the database; there is no durable queue.
2. **Pub/Sub delivery — High.** `routes/gmailRoutes.js` provides `/push` and `/webhook` and retries transient failures. Verify production push OIDC/audience validation, HTTPS, watch renewal, topic setup and alerting. A query verification token alone is not equivalent to authenticated Pub/Sub identity.
3. **Historical recovery — Medium.** Gmail recovery and scan state exist, as do SMS historical batches. Provider limits and in-process job state bound completeness; there is no universal, durable history job across all sources.
4. **Bank/ReBIT support — Medium.** Parser maps ReBIT Deposit-shaped transactions; this is not proof of complete/certified ReBIT Deposit v2.0.0 conformance. PDF extraction depends on text/layout and needs review.
5. **UPI classification — Medium.** Rail/reference/VPA are extracted from common narration patterns. Narrations vary by bank; a recurring merchant debit is not proof of an active AutoPay mandate or subscription.
6. **Cross-source dedupe — Medium/High.** `subscriptionPipelineService.js` uses external references, fingerprints and merchant/amount/currency/date windows, with Gmail scopes and safeguards. Identifiers differ among bank/SMS/manual inputs; same merchant/amount near the same date can false-merge, while missing IDs can duplicate.
7. **Lifecycle state — Medium.** Central classifier models trial, failure evidence, cancellation, expiry, pause and verification. Failed transactions are events, not always subscription states; absence of later charges must not alone mean cancelled/expired.
8. **AI insights — Low/Medium.** `aiService.js`, `aiRoutes.js` and UI components exist. Model output quality, deterministic fallback and provenance need tests; AI should remain advisory.
9. **AA readiness — Medium.** Adapter seams and normalized models, consent storage and sandbox flows exist. Live partner authentication, payloads, consent exchange, webhooks and production transaction ingestion do not.

## D. Missing or not demonstrated

- Durable background queue, distributed sync lease and multi-instance worker coordination.
- Automated isolated CI tests for live/historical Gmail, UPI, global dedupe, lifecycle and renewal predictions.
- Calibrated precision/recall on labeled Indian bank, SMS and email data.
- Reliable genuinely irregular cadence discovery: a consistent custom interval can be stored, but inconsistent events resolve to `unknown`.
- Full live AA/FIU adapter, partner authorization, signed consent exchange, revocation propagation and full ReBIT v2 conformance suite.
- UPI AutoPay/mandate integration. Bank debits do not expose complete mandate state or guaranteed next debit.
- Native Android app, Play distribution/permission flow and proof of SMS delivery; no Android client source is present.
- Migration rollback/restore drills, retention/deletion proof, worker alerts and deployment-level secret rotation evidence.
- Direct private transaction APIs for Google Pay, PhonePe, Paytm, Google Play or Apple. Adapter names do not imply access.

## E. Bugs and reliability issues

| Risk | File/function | Current behavior / issue | Improvement |
|---|---|---|---|
| **High** | `backend/src/config/db.js` — `initializeDatabase()` | Server boot runs DDL and backfills. First-run migration blocks drop named backup tables with `DROP TABLE IF EXISTS`, then create backup copies and update tables. A colliding backup name can be deleted; migrations can block startup. | Use a separate reviewed migration runner, immutable unique backups, preflight and restore plan; never drop backups automatically. |
| **High** | `backend/src/services/gmailBackgroundSync.js` — `startBackgroundSync()` | Timers/locks are process-local; replicas can run duplicate syncs and restarts lose timer state. | Durable queue, DB lease, idempotency and metrics. |
| **Medium** | `subscriptionPipelineService.js` — `resolveBillingCycle()` | Cadence is inferred from average gaps with 25% tolerance; two dates provide only one interval. Coincidental payments may look recurring. | Require stronger evidence for confirmed status, retain review candidates and test seasonal/boundary cases. |
| **Medium** | `subscriptionPipelineService.js` — `calculateRenewalDate()` | Adds one cycle to last payment and marks it estimated. Billing anchors, retries, pauses, weekends and provider rules can shift dates. | Show estimated vs confirmed clearly; update estimates from subsequent evidence. |
| **Medium** | `bankStatementParser.js` — validation/parsing | In-process parsing of untrusted PDF/spreadsheet; MIME is client supplied and XLSX structural check is lightweight. | Keep dependencies patched, enforce archive expansion limits, isolate parser and fuzz. |
| **Medium** | `bank.normalizer.js` — UPI/reference parsing | Heuristics may misread reference, merchant or rail and cannot prove mandate enrollment. | Bank-specific fixtures, confidence and manual review for uncertain results. |
| **Medium** | `gmailRoutes.js` — Pub/Sub handler | Permanent auth failures are acknowledged to stop retries; without stale-connection alerts, missed updates may be unnoticed. | Persist errors, prompt reconnect and alert on repeated failures/watch expiry. |
| **Low/Medium** | `frontend/src/components/dashboard/UpcomingRenewals.jsx` | Filters only for presence of `next_billing_date`, so stale/past/status-ineligible rows can display. Subscription list has stricter logic. | Share selector requiring future date, eligible status and renewal type. |
| **Low/Medium** | `backend/src/app.js` — `/health` | Returns raw database error text to caller. Driver errors may reveal internal details. | Return generic degraded status; retain detail in restricted logs. |

## F. Security and database audit

| Risk | File/function | Finding and recommendation |
|---|---|---|
| **High** | `backend/src/config/db.js` — startup migration | Destructive-capable backup DDL/backfill at boot (section E). Separate migrations and test recovery. |
| **High** | `backend/src/utils/encryption.js` — `encrypt/decrypt` | AES-CBC uses a random IV but no authentication tag. Ciphertext integrity is not guaranteed. Move to AES-256-GCM or envelope encryption with key versioning/rotation. |
| **High** | `backend/src/routes/webhookRoutes.js` — SendGrid | Signature validation is conditional. Missing key in production only warns and continues. Fail closed and enforce timestamp/replay window. |
| **High** | `backend/src/modules/bankIntegration/bank.routes.js` — `/webhook` | No user auth (expected for provider callback); verify `bank.controller.handleWebhook` performs provider cryptographic signature, timestamp/replay and event idempotency checks before mutation. |
| **Medium** | `bank.consent.service.js` — `consumedBankNonces` | Replay prevention uses in-memory `Map`; replicas/restarts can accept a callback state again until expiry. Persist nonce consumption with uniqueness/idempotency. |
| **Medium** | `backend/src/app.js` | `trust proxy` is fixed at 1; validate deployment proxy topology. Health response leaks raw diagnostics. |
| **Medium** | `utils/encryption.js`, `bank.consent.service.js` | `safeEncryptReference()` returns null when no key exists outside production. Confirm sensitive values never persist plaintext in production and rotation is supported. |
| **Medium** | `bankStatementRoutes.js`, `bankStatementParser.js` | Memory uploads limited to 5 MB; add parser isolation, archive expansion limits and verify preview retention cleanup. |
| **Medium** | `middleware/middleware.js` | JWT plus DB user/session checks and password-change invalidation are good controls. Confirm production secret strength/mandatory checks, pinned algorithm, token expiry and refresh rotation. |
| **Medium** | `backend/src/routes/*`, SQL services | Parameterized SQL and user-scoped queries are common and mitigate injection/isolation risks. Audit callbacks, webhooks, exports and historical routes query-by-query. |
| **Low/Medium** | `backend/src/app.js` | Security headers, CORS allowlist, body limit and fingerprint removal are present. Verify edge CSP, request correlation and error redaction. |
| **Medium** | schema and services | Application matching provides cross-source dedupe, but no universal immutable source event key. Add source-specific idempotency and explicit retention/erasure policy. |

No secrets or transaction rows were included in this report. Example env files were treated as templates, not proof of live secret safety.

## G. Subscription detection accuracy and limitations

### Current implementation

`backend/src/services/subscriptionDetector.js` extracts payment/lifecycle evidence from email. `subscriptionPipelineService.js` centralizes cycle inference, renewal estimation and lifecycle classification. Gmail sync persists per-email events and invokes the pipeline. SMS and bank normalize transaction events and use matching/promotion logic.

`detectRecurringSmsCadence()` requires completed positive debits, groups by merchant/currency and a ±15% amount tier, and generally requires at least two distinct payment days unless explicit mandate/cycle evidence exists. The cycle engine supports daily, weekly, monthly, quarterly, half-yearly, yearly and custom intervals when evidence suffices. Historical windows use broad fixed ranges and average-gap consistency. Renewal can be confirmed from explicit source/user dates or estimated from last payment + known cycle for active/trial subscriptions. Status includes active, trial, paused, cancelled, expired and needs-verification; a failed payment is evidence, not universally a subscription status. `subscriptionIntelligence.js` scores possible unused subscriptions from tenure, amount, price changes and status; it has no app-usage telemetry.

### Requested capability matrix

| Capability | Result | Code-level reason |
|---|---|---|
| Historical discovery | **Partial** | Gmail recovery and SMS historical scans exist; statement uploads are user initiated and sandbox bank history is synthetic. |
| New detection | **Partial** | Email/SMS/transaction candidates are processed; weak signals may stay review candidates or be promoted with explicit evidence. |
| Monthly | **Supported with evidence** | Text/provider cycle or repeated cadence; 26–34 day window. |
| Quarterly | **Supported with evidence** | Explicit hint or 84–97 day window. |
| Yearly | **Supported with evidence** | Explicit hint or 355–375 day window; sparse annual evidence slows discovery. |
| Irregular | **Partial/weak** | Consistent custom intervals may be inferred; inconsistent intervals return unknown. |
| Cross-source merchant matching | **Partial** | Normalization, scopes and scoring exist; there is no universal transaction identity. |
| Next renewal | **Partial** | Confirmed vs estimated is modeled; estimates may drift and UI labels must persist. |
| Amount change | **Partial** | Amount/conflict metadata and price-change scoring exist; no robust plan/tax/FX-aware detector is demonstrated across all sources. |
| Active/cancelled/expired | **Partial** | Central states and manual verification exist; source evidence quality varies. |
| Failed payment | **Partial** | Failed events are stored; retry/recovery state is not universally modeled. |
| Trial tracking | **Partial** | Trial events and recent-trial rules exist; end date/conversion rely on evidence. |
| Potentially inactive | **Partial** | Heuristic review label only; no actual app usage data. |
| Confidence | **Partial** | Rule/source-derived confidence exists, but is not calibrated probability. |
| False-positive prevention | **Partial** | Single SMS debit is generally insufficient and safeguards exist; coincidental repeats, aliases and sparse annual history remain hard. |

**Conclusion:** The system does not blindly mark every repeated transaction as a subscription; evidence gates and review states exist. False positives can still arise from coincidental charges or strong text hints, while variable amounts, merchant aliases and sparse annual data can cause misses. Preserve candidate/confirmed distinction and confidence provenance.

## H. Subscription dashboard audit

- `frontend/src/pages/SubscriptionsList.jsx` supports status/source filters, summary metrics, views, upcoming renewals and lifecycle controls.
- The subscription page calculates a future renewal window for active entries. `components/dashboard/UpcomingRenewals.jsx` only checks date presence and may show stale/past/status-ineligible entries.
- Dashboard/API metrics and currency conversion exist. Verify annual/quarterly normalization and never mix converted and original amounts.
- `PaymentsHistory.jsx` and `PaymentTable.jsx` show status/source/category; payment edit and potential-recurring confirmation are present.
- `Insights.jsx`, `AIInsights.jsx` and recommendations exist but depend on model/API availability; communicate that they are advisory.
- Backend matching plus `CrossSourceMatchBanner`/`MatchReviewModal` support duplicate review; confidence remains important to avoid false merges.
- `AddSubscriptionModal.jsx`, subscription routes and payment edit UI support manual create/edit/status. `user_corrected_fields` is preserved on several paths; verify every sync path honors it.
- Improve UI consistency for candidate vs confirmed, estimated vs confirmed renewal, last sync/error, unknown cadence, conflicts and evidence behind “potentially unused.”

## I. Multi-source integration and AA/FIU readiness

| Integration | Readiness |
|---|---|
| Gmail | OAuth, historical scan, incremental history, watch/Pub/Sub and periodic polling exist. Durable workers, reconnect/expiry operations and alerts remain. |
| Bank statements | PDF/CSV/XLS/XLSX preview/confirm and ReBIT-shaped mapping exist; this is not direct bank access. |
| Android SMS | Backend device registration/live ingest/historical batches exist. No Android client is included, so OS permission and background delivery are unverified. |
| AA/FIU | `bank.provider.js` has sandbox and credential-gated live catalog entry, but live methods explicitly throw until partner onboarding/approval. No live adapter. |
| Consent/revocation | Consent disclosure, records, expiry/revoke exist. Replay state is in-memory and partner-grade evidence/signature semantics are absent. |
| Normalization | ReBIT Deposit mapping, UPI rail/direction/reference/status normalization exist; validate against versioned fixtures and partner payloads. |
| UPI mandate | No AutoPay/e-mandate integration. Recurring debit is not proof of mandate state or next scheduled debit. |
| Google Pay/PhonePe/Paytm/Google Play/Apple | No direct private transaction API access is established; adapter classes are not proof of API availability. |

Before partner approval, safely prepare versioned source contracts, canonical synthetic fixtures, webhook signature/replay interfaces, consent lifecycle/revocation modeling, and contract tests. Keep production provider disabled until authorized.

## J. Testing and reliability

### Commands executed

- `frontend: npm run build` — **passed**, Vite transformed 904 modules. Warning: main minified JS is about 1.54 MB, above the 500 kB chunk warning threshold.
- `frontend: npm run lint` — **failed**, 83 errors and 13 warnings, including unused variables, empty blocks, React set-state-in-effect violations and render-time impure `Date.now()`.
- Backend tests — **not run**. `backend/package.json` has targeted scripts but no general `test` script. Startup calls MySQL initialization/migration and scripts include destructive DB cleanup. No isolated disposable DB harness was confirmed. Status is unknown, not passing.

Repository has ad-hoc scripts including `test_bank_statement_import.js`, `test_rebit_upi_history.js`, `test_phase1_upi_detection.js`, `test_global_payment_engine_suite.js`, `test_classification_unit.js`, `test_historical_recovery.js`, `test_live_gmail_verification.js`, `test_pubsub_webhook_verification.js` and `test_sms_detection_suite.js`. Their existence is not evidence they pass or run in CI.

| Area | Static test coverage observed | Result |
|---|---|---|
| Duplicate detection | Global payment engine/integration scripts | Not run safely |
| Historical/live Gmail | Historical recovery and live verification scripts | Not run safely |
| UPI classification | Bank/UPI scripts | Not run safely |
| Lifecycle | Classification and pipeline scripts | Not run safely |
| Frontend | Build/lint scripts only; no browser/component test script | Build passed; lint failed |

Create pure tests for normalizers/classifiers and integration tests against an ephemeral MySQL instance. External-service tests must be opt-in and unable to reach production.

## K. Next three development tasks and roadmap

### Next three tasks

1. **Improve historical and live subscription detection.** Add a source-neutral event/evidence contract, durable idempotent jobs and per-source completeness/error state. Measure false positives and recall on labeled synthetic/corpus data before tuning.
2. **Improve lifecycle and renewal prediction.** Formalize transitions for trial, failed, active, paused, cancelled and expired; track amount changes and confirmed/estimated provenance; cover monthly, quarterly, annual, month-end, retry and custom cycles in pure tests.
3. **Prepare authorized integrations.** Keep live AA disabled; add versioned adapter contracts, synthetic ReBIT v2/consent/webhook fixtures and durable replay/idempotency design. Implement transport only after eligible FIU/AA partner authorization.

### Prioritized roadmap

1. **P0 — Data/deployment safety:** move DB mutations out of server boot, remove automatic backup drops, rehearse restore, upgrade to authenticated encryption and fail closed for production webhooks.
2. **P1 — Detection correctness:** deterministic tests for dedupe, Gmail history reset/retry, UPI normalization, lifecycle and renewal boundaries; expose confidence provenance and candidate review.
3. **P1 — Worker reliability:** durable queue/leases, idempotency, multi-instance coordination, watch-expiry/reconnect UI and alerting.
4. **P2 — Dashboard clarity:** unify renewal filtering; show candidate/confirmed and estimated/confirmed labels, evidence and source health.
5. **P2 — Integration foundation:** versioned normalized schema and synthetic AA/FIU/mandate adapter contracts; keep production disabled pending authorization.
6. **P3 — Frontend quality:** resolve lint, split the oversized bundle and add component/e2e tests.

### Risk summary

- **High:** boot-time migration/backup safety; verify cryptographic auth for bank webhook; conditional SendGrid verification; unauthenticated token encryption; in-process worker coordination.
- **Medium:** cadence false positives/misses; UPI narration parsing; cross-source duplicates; stale renewal display; callback replay map; parser isolation; lifecycle evidence quality.
- **Low:** oversized frontend chunk and raw health diagnostics (higher importance in production).

## Principal files examined

`backend/src/app.js`; `backend/src/config/db.js`; `backend/database/schema.sql`; `backend/src/middleware/middleware.js`; `backend/src/routes/{authRoutes,googleAuthRoutes,gmailRoutes,subscriptionRoutes,webhookRoutes}.js`; `backend/src/services/{gmailServices,gmailSyncService,gmailBackgroundSync,historicalRecoveryService,subscriptionDetector,subscriptionPipelineService,subscriptionIntelligence}.js`; `backend/src/utils/{encryption,paymentDeduplication,crossSourceMatcher,merchantNormalizer}.js`; `backend/src/modules/bankIntegration/{bank.provider,bank.consent.service,bank.normalizer,bankStatementParser,bankStatementService,bankStatementRoutes,bank.routes}.js`; `backend/src/routes/smsRoutes.js`; `backend/src/services/sourceAdapters/`; `frontend/src/pages/SubscriptionsList.jsx`; `frontend/src/components/dashboard/PaymentTable.jsx`; package scripts and test inventory.
