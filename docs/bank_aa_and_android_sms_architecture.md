# SubSense AI — Dual Automatic Financial Detection Architecture

This document defines the clear architectural boundary between SubSense AI's **two automatic financial detection systems** so that existing Phase 1/Phase 2 SMS automation, existing Gmail/Manual/Receipt ingestion, and future cross-platform Account Aggregator (AA) / Bank / UPI integrations share one intelligence pipeline without coupling or mixing platform-restricted capabilities.

---

## System Overview & Strict Platform Separation

| Capability | System 1: Authorized Bank / UPI / AA Feed | System 2: Native Automatic SMS Detection |
| --- | --- | --- |
| **Supported Mobile Platforms** | **Android AND iOS (iPhone)** | **Android ONLY** |
| **iOS Restriction** | Authorized financial-data partner (AA/FIU) + existing Gmail OAuth | **Never attempt general SMS inbox reading on iOS** |
| **Data Access Mechanism** | Consent-driven OAuth / Account Aggregator (AA) / FIU financial feeds (when a partner is selected and credentials exist) | Policy-gated Android `RECEIVE_SMS` (live) and `READ_SMS` (historical inbox scan) |
| **UPI / Payment Apps Covered** | Google Pay, PhonePe, Paytm, BHIM, and other UPI apps via linked bank account transactions | SMS bank/UPI debit/credit/mandate alerts delivered to Android SMS inbox |
| **UPI AutoPay Mandates** | Separate investigation through an authorized PSP / TSP / NPCI UPI AutoPay partner API | Mandate execution/reminder SMS alerts filtered locally on Android |
| **Provider Independence** | Abstracted behind `BaseSourceAdapter`; zero hardcoded vendor URLs or live calls without credentials | Independent of AA/Bank partner selection; works standalone alongside Gmail |
| **Shared Backend Pipeline** | Normalizes into `BaseSourceAdapter` → `subscriptionService` / `subscriptionPipelineService` / `crossSourceMatcher` | Uses `smsAutoIngestService` → `smsExtractionService` → `SmsSourceAdapter` → `subscriptionPipelineService` / `crossSourceMatcher` |

---

## 1. System 1 — Automatic UPI & Bank Transaction Detection (Android AND iOS)

### 1.1 Architectural Approach (Provider-Independent)
All external financial sources in SubSense AI implement `backend/src/services/sourceAdapters/BaseSourceAdapter.js`:
- `getSourceName()`
- `isAvailable()` — must return `false` (`not_configured`) until real partner credentials/configuration exist
- `normalize(rawData, context)` — outputs the canonical normalized structure consumed by the shared subscription intelligence pipeline:
  `{ service_name, normalized_merchant, amount, currency, billing_cycle, next_billing_date, payment_date, payment_type, status, source, source_id, confidence, category, metadata }`

Existing adapters registered in `backend/src/services/sourceAdapters/index.js`:
- `gmail` (`GmailSourceAdapter.js`)
- `manual` (`ManualSourceAdapter.js`)
- `sms` (`SmsSourceAdapter.js`)
- `receipt` (`ReceiptSourceAdapter.js`)
- `google_play` (`GooglePlaySourceAdapter.js`)
- `apple_app_store` (`AppleSourceAdapter.js`)

Future **Bank / Account Aggregator (AA)** and **UPI AutoPay Mandate** adapters will plug into this exact registry (e.g., future `bank_aa` / `upi_mandate` adapters implementing `BaseSourceAdapter`) without modifying the Android SMS codebase (`android/`) or inventing partner-specific endpoints before a licensed FIU/TSP partner is selected.

### 1.2 How UPI App Transactions Are Captured Across Android & iOS
- Individual consumer UPI apps (Google Pay, PhonePe, Paytm, BHIM) do not provide an open third-party API for reading all personal transactions across apps.
- Instead, when a user links their **underlying bank account(s)** through an authorized Account Aggregator (AA) / Financial Information User (FIU) partner, bank statement/transaction feeds report debits executed via UPI rails (Google Pay, PhonePe, Paytm, BHIM, etc.) uniformly across **both Android and iOS**.
- Each normalized bank transaction will extract and pass into the shared backend engine:
  - Merchant / narration (`service_name`, `normalized_merchant`)
  - Amount and currency (`amount`, `currency`)
  - Value/transaction date (`payment_date`)
  - Transaction direction (`DEBIT`, `CREDIT`, `REFUND`, `FAILED`, `PENDING`, `REVERSAL`)
  - Bank/UPI UTR / reference ID (`transaction_reference` in metadata)
- Recurring payments across consecutive bank cycles are evaluated by `subscriptionPipelineService.js` (`resolveBillingCycle`, recurring cadence analysis, and status rules) so single UPI transfers or one-time retail purchases are not blindly turned into confirmed subscriptions.

### 1.3 Separate Investigation Track: UPI AutoPay Mandates
- Bank transaction feeds capture completed debits *after* money moves, whereas **UPI AutoPay mandates** represent active recurring authorizations (status, cadence, max cap, upcoming execution/revocation).
- Access to UPI AutoPay mandate state requires separate onboarding/investigation with an **authorized NPCI UPI TSP / PSP or AA partner** supporting mandate/recurring telemetry.
- Mandate metadata and active/paused/cancelled mandate events should feed into a separate provider-independent mandate normalizer mapped to the shared `subscriptionPipelineService` status rules, without fabricating live endpoints prior to partner selection.

### 1.4 iPhone (iOS) Limitation & Design Guarantee
- iOS does not expose programmatic general SMS inbox reading (`READ_SMS` / background SMS broadcast listening) to third-party apps.
- Therefore, **no SMS inbox scraping or workaround is attempted for iOS**.
- iOS clients rely strictly on:
  1. **System 1**: Authorized Account Aggregator (AA) / FIU bank & UPI transaction detection (when configured with partner credentials), and
  2. **Existing Gmail Integration**: Read-only Gmail OAuth synchronization (`gmailSyncService.js`, `gmailBackgroundSync.js`, `historicalRecoveryService.js`) + manual entry & receipt uploads.

---

## 2. System 2 — Automatic SMS Detection (Android Only)

Implemented across Phase 1 (Backend) and Phase 2 (`android/` Kotlin project), strictly separated from future Bank/AA code:

### 2.1 Play Policy & Permission Gating (`android/`)
- **Live SMS (`RECEIVE_SMS`)** and **Historical SMS (`READ_SMS`)** are both gated in `PlayPolicyGate.kt` (`checkReceiveSmsEligibility`, `checkReadSmsEligibility`):
  - Controlled by `BuildConfig.PLAY_POLICY_RECEIVE_SMS_APPROVED` and `BuildConfig.PLAY_POLICY_READ_SMS_APPROVED` (both `false` in `defaultConfig` in `android/app/build.gradle.kts`, with `debug` enabling `PLAY_POLICY_RECEIVE_SMS_APPROVED = true` for local emulator testing while keeping `PLAY_POLICY_READ_SMS_APPROVED = false` until Google Play Permissions Declaration approval is granted).
  - Never bypasses Play policy checks or runtime Android permissions (`AndroidManifest.xml` + prominent disclosure + consent flow in `MainActivity.kt` / `MainViewModel.kt`).
  - When `READ_SMS` is not approved/granted, historical inbox scanning stays disabled with an explicit explanation; manual SMS import remains available.

### 2.2 Local On-Device Filtering & Parsing
- `SmsTransactionFilter.kt` (`SmsTransactionFilter.evaluate`) runs **strictly on-device in memory before persistence or network calls**:
  - Rejects OTPs, CVVs, verification codes, and UPI PIN notices (`otp_or_pin_rejected`)
  - Rejects promotional/loan spam (`promotional_rejected`)
  - Ignores unrelated personal 10–14 digit phone messages (`personal_message_ignored`)
  - Discards non-financial/malformed texts (`non_financial_message`, `too_short_or_malformed`)
  - Requires financial/currency/bank cues (`financial_candidate`) before passing to `OnDeviceSmsParser.kt` or queuing in encrypted/Room storage (`PendingSmsEntity.kt`, `SubSenseDatabase.kt`, `SmsUploadWorker.kt`, `HistoricalSmsScanner.kt`).

### 2.3 Existing Phase 1 Backend Auto-Ingest Integration (`backend/src/routes/smsRoutes.js`)
Connected via existing JWT-authenticated APIs:
- `POST /api/sms/devices/register` — Register Android device
- `GET /api/sms/devices` — List user's registered devices
- `POST /api/sms/devices/:id/revoke` — Revoke device token access
- `POST /api/sms/auto-ingest` — Single live SMS ingestion (`ingestSingleAutoSms`)
- `POST /api/sms/historical-scan/start` — Initialize historical scan batch job (`startHistoricalScanJob`)
- `POST /api/sms/historical-scan/batch` — Upload sanitized batch (`processHistoricalScanBatch`)
- `GET /api/sms/historical-scan/status` — Track historical scan job progress (`getHistoricalScanStatus`)

---

## 3. Unified Cross-Source Deduplication (Historical SMS, Live SMS, Gmail & Future Bank/AA)

All sources converge on the same deduplication and intelligence stack:
1. **Intra-source idempotency**:
   - External bank/UPI reference (`extractExternalRef` in `crossSourceMatcher.js` / source message hash) and `sms_imports` / payment uniqueness prevent duplicates when historical scans and live SMS overlap on the same message.
2. **Cross-source duplicate matching**:
   - `subscriptionPipelineService.findCrossSourceDuplicatePayment` and `crossSourceMatcher.js` compare external transaction references, normalized merchant (`normalizeMerchantName`), amount tolerance, currency, payment direction/status, and calendar date window.
   - Strong reference or high-confidence matches retain **all source provenance references** (e.g., Gmail + Live SMS + Historical SMS + future Bank AA) while keeping **one financial payment record** and one unified subscription entry.
   - Uncertain candidates remain separated instead of being auto-merged across distinct charges of identical amount.
3. **Status & Renewal Intelligence**:
   - Unified classification rules in `subscriptionPipelineService.js` (`detectRecurringSmsCadence`, `resolveBillingCycle`, `addBillingCycleUtc`) prevent a single one-time debit from automatically becoming an active subscription across any source.
