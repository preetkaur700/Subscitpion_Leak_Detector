# SubSense AI — Automatic Android SMS Transaction Detection Audit Report

**Status:** Pre-Implementation Audit (No application code modified)  
**Target Architecture:** Existing Node.js/Express + MySQL + React (`Subscription-Leak-Detector`) + New Native Android Client / Module

---

## 1. What Already Exists in the Project

After inspecting the complete workspace (`backend/`, `frontend/`, `docs/`, and root configuration), the following components already exist and are production-tested:

### 1.1 Backend SMS & Payment Detection Pipeline
- **SMS API Routes ([smsRoutes.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/routes/smsRoutes.js)):**
  - `POST /api/sms/parse`: Accepts `{ text, sender }`, runs deterministic extraction, checks Gmail/Receipt matches, stages into `sms_imports` (`awaiting_review` or `needs_review`), rejects OTP/promo/malformed messages with `422`.
  - `POST /api/sms/parse-image`: Accepts PNG/JPG/JPEG screenshots via `multer` + Gemini Vision OCR.
  - `POST /api/sms/parse-file`: Accepts `.txt`/`.csv` batch exports (up to 50 SMS/file).
  - `POST /api/sms/confirm`: Transactional confirmation (`SELECT ... FOR UPDATE` on `users` & `sms_imports`), cross-source deduplication, reversal/refund linkage (`related_payment_id`), `payments` persistence, and optional `subscriptions` creation.
  - `POST /api/sms/imports/:id/reject` & `PUT /api/sms/imports/:id` & `GET /api/sms/imports`.
- **Deterministic Indian Bank & UPI SMS Parser ([smsExtractionService.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/services/smsExtractionService.js)):**
  - `detectNonTransactionSms()`: Rejects OTPs, verification codes, loan/cashback promos, and malformed texts before parsing.
  - `parseSmsDeterministically()`: Supports HDFC Bank, SBI, ICICI Bank, Axis Bank, Kotak Mahindra Bank, PNB, Bank of Baroda, Yes Bank, IndusInd, IDFC First, Canara, Union, Federal, and Paytm Payments Bank; UPI/AutoPay/e-Mandate/IMPS/NEFT/Card formats; strips `Avl Bal`/`Clear Bal` suffixes; parses INR/Rs/₹/USD/EUR/GBP + Indian commas (`1,00,000.00`); resolves `transaction_direction` (`DEBIT`, `CREDIT`, `REFUND`, `FAILED`, `PENDING`, `REVERSAL`) separately from `payment_status`; unwraps `RAZORPAY*...` / `PAYPAL *...`; masks long card numbers (`redactSensitiveSmsText`).
- **Source Adapter, Merchant Catalog & Pipeline:**
  - [SmsSourceAdapter.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/services/sourceAdapters/SmsSourceAdapter.js) & [merchantCatalog.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/config/merchantCatalog.js) & [merchantNormalizer.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/utils/merchantNormalizer.js).
  - [subscriptionPipelineService.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/services/subscriptionPipelineService.js): `buildTransactionFingerprint`, `findCrossSourceDuplicatePayment` (strong-only auto-merge), `findOriginalDebitForReversalOrRefund`, `findMatchingGmailPayments`, `syncSubscriptionFromCandidate`, `evaluateSubscriptionStatus`.
  - [crossSourceMatcher.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/utils/crossSourceMatcher.js): Bidirectional `evaluateTransactionMatch` & `extractExternalRef`.
  - [gmailSyncService.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/services/gmailSyncService.js): Matches incoming Gmail receipts against existing SMS payments (`Case 4`) cleanly without double-counting.
- **Database & Auth:**
  - [db.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/config/db.js): `users`, `sessions`, `payments` (with `transaction_direction`, `bank_name`, `account_last4`, `transaction_fingerprint`, `related_payment_id`, `(user_id, account_scope_key, source_id)`), `subscriptions`, `sms_imports` (with `content_hash`, `fingerprint`, `raw_text`, `parsing_method`, `possible_matches_json`), `source_connections`.
  - [middleware.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/middleware/middleware.js) & [authRoutes.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/routes/authRoutes.js): Stateless 7-day JWT Bearer auth (`Authorization: Bearer <token>`) with optional `sessions` revocation check and `password_changed_at` invalidation.
  - [app.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/app.js): CORS callback already allows requests with **no `Origin` header** (`if (!origin) return callback(null, true);`), which permits native Android HTTP clients (`OkHttp` / `Retrofit`).

### 1.2 Frontend Web UI
- [SmsImport.jsx](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/frontend/src/pages/SmsImport.jsx), [smsApi.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/frontend/src/services/smsApi.js), [PaymentsHistory.jsx](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/frontend/src/pages/PaymentsHistory.jsx), [SubscriptionsList.jsx](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/frontend/src/pages/SubscriptionsList.jsx), [DashboardMain.jsx](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/frontend/src/pages/DashboardMain.jsx), [Settings.jsx](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/frontend/src/pages/Settings.jsx).

---

## 2. What Is Missing

1. **No Android App or Native Mobile Project:**
   - There is currently **no** `android/`, Capacitor, React Native, or Kotlin codebase anywhere in the repository. Only the Vite React web app (`frontend/`) and Node.js backend (`backend/`) exist.
2. **No Single-Step Automatic SMS Ingestion Endpoint:**
   - Existing `POST /api/sms/parse` + `POST /api/sms/confirm` is a **two-step human-in-the-loop workflow** that always parks parsed records in `sms_imports` as `awaiting_review` / `needs_review` and waits for a user button click to call `/confirm`.
   - There is no background auto-ingestion endpoint that atomically parses + deduplicates + auto-saves high-confidence normalized transactions while routing uncertain records (`needs_review`) to the review queue.
3. **No Android Device Pairing / Revocable Mobile Auth Flow:**
   - Web login issues a 7-day JWT (`authRoutes.js`), and `POST /api/sms/parse` currently applies a single rate limit (`aiLimit`: 30 requests / 15 min) intended for interactive paste/AI calls. Background Android sync needs dedicated Android device registration/revocation (`device_tokens` / `sessions`) or dedicated sync credentials + dedicated rate-limiting for deterministic ingestion.
4. **No Automatic Recurring Pattern Inference from Multi-Month SMS History:**
   - A single SMS debit safely saves as `one_time_payment`. When a **2nd or 3rd** SMS debit arrives for the same merchant (`normalized_merchant`) at a regular cadence (e.g., 28–31 days apart for ₹499) **even without** an AutoPay keyword in the SMS, automatic subscription promotion (`possible recurring` / `syncSubscriptionFromCandidate`) is not yet triggered automatically during background SMS ingestion.
5. **No Web Dashboard Review Banner / Auto-Synced Android Indicator:**
   - `SmsImport.jsx` & `SourceSetup.jsx` currently treat SMS solely as manual paste/upload (`SmsSourceAdapter` doesn't show "Android Auto-Sync Connected / Last Synced" or surface auto-detected `needs_review` SMS items from the mobile device inside the web dashboard).

---

## 3. Does the Existing Backend Support Automatic SMS Ingestion?

**Partially — the parsing, deduplication, and storage core is ready, but a thin orchestration endpoint is missing:**

| Capability | Existing Status | Details |
| :--- | :--- | :--- |
| Deterministic Indian SMS parsing | **Ready** | `parseSmsDeterministically()` in `smsExtractionService.js` parses bank/UPI alerts deterministically without needing `GEMINI_API_KEY`. |
| OTP / Promo / Malformed rejection | **Ready** | `detectNonTransactionSms()` + `422` handling prevents OTP/promo ingestion. |
| Cross-source Gmail ↔ SMS matching | **Ready** | `findCrossSourceDuplicatePayment(..., { autoMergeOnly: true })` prevents double-counting and merges only strong (`>= 80%`) matches. |
| Ref ID & Fingerprint idempotency | **Ready** | `buildTransactionFingerprint()` + `payments.transaction_fingerprint` + `sms_imports.content_hash` + `FOR UPDATE` DB transactions. |
| Native mobile CORS & Auth | **Ready** | `app.js` permits requests without browser `Origin`; `middleware.js` validates Bearer JWT + `sessions` revocation. |
| **Single-call auto-ingest API** | **Missing** | Need `POST /api/sms/auto-ingest` accepting Android-pre-filtered & normalized transaction payloads (preserving manual `/parse` + `/confirm` unchanged). |
| **Recurring SMS cadence promotion** | **Missing** | Need background check across prior completed debits (`>= 2` same-merchant/amount charges ~7/30/90/365d apart) so recurring charges without "AutoPay" text can promote to Subscriptions or `NEEDS_VERIFICATION`. |
| **Mobile Device Status / Revocation** | **Missing** | Need device registration / revocation endpoints tied to `source_connections` (`source = 'android_sms'` or `'sms'`) and `sessions`. |

> **Critical Design Note:** The Android app should send **only pre-filtered financial transaction SMS payloads** (or already-normalized fields + redacted message snippet) — **never** raw OTPs, full 16-digit PANs, UPI PINs, or personal SMS threads.

---

## 4. Required Android Native Files & Permissions

To implement automatic SMS detection in a native Android app (Kotlin + Android SDK 34/35, minSdk 26), the following Android components and permissions are required:

### 4.1 Manifest Permissions (`app/src/main/AndroidManifest.xml`)
- **Required Network & Background Execution:**
  - `android.permission.INTERNET`
  - `android.permission.ACCESS_NETWORK_STATE`
  - `android.permission.RECEIVE_BOOT_COMPLETED` (used internally by AndroidX `WorkManager` for surviving device reboots)
- **SMS Detection Path (Subject to Google Play Policy Approval — see Section 5):**
  - `android.permission.RECEIVE_SMS` (real-time broadcast trigger when an incoming SMS arrives)
  - `android.permission.READ_SMS` *(optional — only if initial historical scan of bank SMS is enabled AND approved under Play declaration; omitted if strictly real-time `RECEIVE_SMS` is preferred for easier Play review)*
- **Never Declare:**
  - Do **not** declare `SEND_SMS`, `WRITE_SMS`, `READ_CALL_LOG`, `READ_CONTACTS`, or `ACCESS_FINE_LOCATION`. If a third-party dependency merges `READ_SMS` unnecessarily, explicitly remove or isolate it with `<uses-permission ... tools:node="remove"/>` unless formally declared.

### 4.2 Required Native Kotlin Modules (`android/app/src/main/java/com/subsenseai/...`)
1. `AndroidManifest.xml`: Registers `SmsTransactionReceiver` (action `android.provider.Telephony.SMS_RECEIVED`, exported conditional/system broadcast permission `android.permission.BROADCAST_SMS`), `WorkManager`, and Launcher/Settings UI activities.
2. `consent/SmsDisclosureActivity.kt` (or Composable): Google Play–mandated **Prominent Disclosure & Opt-In Consent Screen** shown **before** launching Android's runtime SMS permission dialog. Explains exactly which bank alerts are processed, that OTPs/personal chats are ignored locally, and allows user opt-out / revoke at any time.
3. `filter/SmsFinancialFilter.kt`: **On-device zero-network pre-filter** running immediately inside the receiver/worker:
   - Rejects personal 10-digit mobile numbers (`+91...`) unless explicit bank signature exists.
   - Immediately discards **OTPs**, verification codes, MPIN/UPI PIN notices, and promotional offers locally in RAM (**never** persisted to disk or sent to backend!).
   - Checks financial keywords (`debited`, `credited`, `spent`, `refunded`, `reversed`, `UPI`, `AutoPay`, `mandate`, `INR`, `Rs.`, `₹`, bank sender header format `[A-Z]{2}-[A-Z0-9]{4,9}`).
4. `parser/OnDeviceTransactionNormalizer.kt`: Extracts normalized candidate fields on-device (`merchant_name`, `amount`, `currency`, `transaction_date`, `transaction_time`, `transaction_direction`, `bank_name`, `account_last4`, `upi_id`, `transaction_id`, `sender_id`) AND creates `redacted_sms` (masking any 10–19 digit account/card numbers) + `content_hash` (`SHA-256`), avoiding sending unnecessary personal text when structured fields suffice.
5. `receiver/SmsTransactionReceiver.kt` (`BroadcastReceiver`):
   - Triggered on `Telephony.Sms.Intents.SMS_RECEIVED_ACTION`.
   - Calls `Telephony.Sms.Intents.getMessagesFromIntent(intent)`, concatenates multipart SMS PDUs safely, runs `SmsFinancialFilter.isEligibleFinancialSms()` synchronously in `< 5 ms`.
   - If non-financial / OTP -> drops immediately and exits without scheduling work.
   - If financial -> enqueues an AndroidX `OneTimeWorkRequest` (`SmsUploadWorker`) with `NetworkType.CONNECTED` constraint and exponential backoff (respecting Android 12+ background execution limits — **never** performs raw network calls directly inside `BroadcastReceiver`).
6. `worker/SmsUploadWorker.kt` (`CoroutineWorker`) + `storage/PendingSmsDao.kt` (`Room` SQLite):
   - Persists encrypted/redacted normalized payload locally in Room queue when offline; retries cleanly with idempotent `content_hash` + `transaction_fingerprint` when network returns; deletes raw/staged text immediately upon backend `200 OK` acknowledgement.
7. `auth/SecureTokenStore.kt`: Stores JWT / device session token using **Android Keystore + EncryptedSharedPreferences** (`androidx.security:security-crypto`).
8. `network/SubSenseApiClient.kt` (`Retrofit` + `OkHttp` + TLS/HTTPS): Sends `POST /api/sms/auto-ingest` with `Authorization: Bearer <jwt>` over HTTPS.
9. `fallback/PlaySafeNotificationParser.kt` & `SmsConsentBridge.kt` *(Policy Fallback)*: Documented alternative path if Google Play denies `RECEIVE_SMS` approval (see Section 5).

---

## 5. Google Play Policy & Approval Dependencies

**This is the highest-risk compliance gate of the project.** Under Google Play's **Permissions and APIs that Access Sensitive Information** policy:

1. **Default Rule:** `READ_SMS` and `RECEIVE_SMS` are restricted permissions. By default, only an app set as the **Default SMS Handler** can use them.
2. **Permitted Financial Exception Categories:**
   - Google Play provides narrow exceptions including **"SMS-based financial transactions"** and **"SMS-based money management"** (apps whose core, advertised functionality tracks expenses, budgets, and recurring subscriptions by parsing bank/financial SMS alerts locally).
3. **Mandatory Approval Steps (Approval is NOT Guaranteed):**
   - **Core Purpose Alignment:** Automated financial/subscription SMS tracking must be a primary, prominent feature of the Android app, not an optional side utility.
   - **Prominent In-App Disclosure:** You must present a clear, non-dismissible disclosure explaining what SMS data is read, why it is collected, and where it is sent **before** calling `requestPermissions(RECEIVE_SMS)`.
   - **Play Console Permissions Declaration Form:** Upon uploading the `.aab` in Google Play Console (**Policy → App content → SMS and call log permissions**), you must select *"SMS-based money management"*, provide written justification, link your Privacy Policy, and upload an **unlisted YouTube screen-recording video** demonstrating the in-app disclosure, permission grant, real incoming bank SMS detection, and dashboard update.
   - **Strict Data Minimization:** Never collect OTPs, UPI PINs, contacts, or personal SMS. On-device filtering must discard non-financial/OTP messages before network transmission.
   - **OTP Rule:** You may **never** use `READ_SMS`/`RECEIVE_SMS` for OTP verification (Google Play mandates the **SMS Retriever API** or **SMS User Consent API** for OTPs).
4. **Contingency / Fallback Architecture (If Play Rejects `RECEIVE_SMS`):**
   - **Fallback A (SMS User Consent API / Share Sheet / Forward):** Zero restricted SMS permissions (`RECEIVE_SMS` omitted). User taps once on an OS system prompt or shares an SMS screenshot/text to SubSense AI. 100% Play-approved.
   - **Fallback B (`NotificationListenerService` — Handle with Caution):** `BIND_NOTIFICATION_LISTENER_SERVICE` requires users to manually enable *Notification Access* (blocked by **Android 13+ "Restricted Settings"** on sideloaded APKs, though allowed for Play Store installs). **Crucial Google Play rule:** Play Console policy **prohibits** declaring/abusing `NotificationListenerService` solely as a covert workaround to scrape SMS messages if your app's core purpose doesn't qualify as notification management. Therefore, **Target Plan A (`RECEIVE_SMS` under "SMS-based money management" declaration + strict on-device filtering)** and keep **Manual/Share/File import** always functional as Fallback A.

---

## 6. Exact Implementation Steps (If Approved)

### Phase 1: Backend Auto-Ingestion & Device Support (Non-Breaking Extensions)
1. **Database Migration ([db.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/config/db.js)):**
   - Add idempotent table `mobile_devices` (`id`, `user_id`, `device_id`, `device_name`, `platform`, `app_version`, `session_id`, `auto_sms_enabled`, `last_sync_at`, `revoked_at`, `created_at`) to let users inspect & revoke linked Android phones from web **Settings**.
   - Upsert `source_connections` (`source = 'sms'`) when a device connects or syncs (`status = 'connected'`, `last_synced_at = NOW()`).
2. **Auto-Ingest Endpoint (`POST /api/sms/auto-ingest` in [smsRoutes.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/routes/smsRoutes.js)):**
   - Dedicated rate limiter (`autoSmsLimit`: e.g., `120 requests / 15 min` per user, distinct from `aiLimit`).
   - Authenticates via `auth` middleware (`req.user.id`). Rejects if the mobile device is revoked.
   - Accepts normalized Android payload (`sender_id`, `merchant_name`, `amount`, `currency`, `transaction_date`, `transaction_time`, `transaction_direction`, `transaction_id`, `bank_name`, `account_last4`, `upi_id`, `redacted_sms`, `content_hash`, `device_id`).
   - Re-validates server-side via `detectNonTransactionSms(redacted_sms)` + `parseSmsDeterministically(redacted_sms, { sender_info: sender_id })` and merges deterministic parser output with normalized Android fields (never trusting unvalidated client flags).
   - **Idempotency & Cross-Source Check:** Checks `sms_imports(user_id, content_hash)` AND `findCrossSourceDuplicatePayment(connection, userId, candidate, { autoMergeOnly: true })`:
     - Strong Gmail/Receipt/SMS duplicate match → merges metadata/refs onto the single existing payment, records `sms_imports.status = 'duplicate'`, returns `{ success: true, duplicate: true, payment_id }`.
     - Uncertain parsed record (`needs_review` / missing merchant, amount, date, or direction) → inserts ONLY into `sms_imports` with `status = 'needs_review'` (no fake confirmed financial record!) so the user sees it in the web Review queue.
     - High-confidence new transaction → saves transaction inside MySQL transaction (`payments`), links reversals/refunds (`related_payment_id`), checks recurring SMS cadence (step 3 below), updates `sms_imports.status = 'confirmed'`, and returns `{ success: true, payment_id, subscription_id }`.
3. **Recurring Cadence Promotion ([subscriptionPipelineService.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/services/subscriptionPipelineService.js)):**
   - When an incoming SMS `DEBIT` completes, query prior completed `DEBIT` payments for `(user_id, normalized_merchant, currency)` with matching amount (`<= 5%` variance) across SMS/Gmail:
     - If `>= 2` prior charges exist at a consistent `weekly` (`6–8d`), `monthly` (`26–34d`), `quarterly` (`85–95d`), or `yearly` (`355–375d`) cadence (even without explicit `"AutoPay"` text), run `syncSubscriptionFromCandidate` so SubSense AI detects recurring leaks automatically without false-positiving on 1-time debits.
4. **Device Management Endpoints (`smsRoutes.js`):**
   - `POST /api/sms/devices/register`, `GET /api/sms/devices`, `POST /api/sms/devices/:id/revoke` (so web Settings can disconnect a phone cleanly).

### Phase 2: Android Native Application (`android/` Workspace)
1. Scaffold Kotlin + Jetpack Compose Android project (`android/`) targeting SDK 35 (`minSdk 26`).
2. Implement Auth / Login screen (calling existing `POST /api/auth/login` + `POST /api/two-factor/...` + `POST /api/sms/devices/register`) storing JWT securely in `EncryptedSharedPreferences`.
3. Implement Play-compliant **Prominent Disclosure** + opt-in toggle + `RECEIVE_SMS` permission request flow (`SmsDisclosureActivity.kt`).
4. Implement on-device `SmsFinancialFilter.kt`, `OnDeviceTransactionNormalizer.kt`, `SmsTransactionReceiver.kt`, Room offline queue, and `SmsUploadWorker.kt` sending `POST /api/sms/auto-ingest`.
5. Add Android Settings screen (pause/resume auto-detection, view local queue / synced count, disconnect device).

### Phase 3: Web Frontend Review & Sync Visibility (`frontend/`)
1. Update [SmsImport.jsx](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/frontend/src/pages/SmsImport.jsx) & [smsApi.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/frontend/src/services/smsApi.js) with an **"Android Auto-Sync Status"** card showing connected mobile device(s), auto-imported count, and quick-review buttons for `needs_review` items pushed from Android (while keeping manual Paste SMS, `.txt`/`.csv`, and Screenshot tabs 100% intact).
2. Surface connected Android device revocation in [Settings.jsx](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/frontend/src/pages/Settings.jsx).

---

## 7. Security & Testing Requirements

### 7.1 Security & Privacy Guardrails
- **Zero OTP / PIN Collection:** On-device filter must reject any message containing OTP, CVV, MPIN, UPI PIN, or verification codes **before** disk persistence or network calls; backend `detectNonTransactionSms` enforces a second rejection wall.
- **No Unrelated Personal Messages:** Sender/content heuristic drops peer-to-peer chat SMS before leaving the `BroadcastReceiver`.
- **PII / Card Masking:** Full card/account numbers (`>= 10` digits) are masked on-device to `XXXX1234` before leaving the phone (`redactSensitiveSmsText` double-masks on server).
- **Transport & Token Security:** HTTPS enforced in production (`HSTS` already active in `app.js`), Bearer JWT stored via Android Keystore / `EncryptedSharedPreferences`, device-level revocation checked on every `/auto-ingest` request.
- **Strict User Isolation:** All DB queries scope strictly by `req.user.id`; Android app never triggers cross-user queries or reads Gmail tokens.
- **Existing Features Protected:** Manual `/parse`, `/parse-image`, `/parse-file`, `/confirm`, `/imports/:id/reject`, Gmail sync, receipts, and historical recovery remain completely untouched.

### 7.2 Automated & Device Testing Plan
1. **Backend Integration Tests (`test_android_auto_sms.js`):**
   - Authenticated `POST /api/sms/auto-ingest` for Indian bank debits, UPI AutoPay, credits, refunds, failed, pending, reversals.
   - Strict `422` rejection when an OTP or promo SMS is sent directly to `/auto-ingest`.
   - Duplicate prevention: concurrent `/auto-ingest` calls, Gmail-then-Android-SMS, Android-SMS-then-Gmail, replayed `content_hash`, distinct ref IDs with same amount kept separate.
   - Uncertain transaction routed to `sms_imports(status='needs_review')` without inflating `payments` spending.
   - Recurring cadence promotion on 2nd monthly SMS debit (`28–31d` interval).
   - Revoked device token returning `401`/`403` and cross-user isolation check.
2. **Android Unit & Instrumentation Tests:**
   - JUnit tests for `SmsFinancialFilter` and `OnDeviceTransactionNormalizer` across 30+ real/synthetic bank SMS, OTPs, and spam messages.
   - `adb emu sms send` emulator instrumentation tests verifying `SmsTransactionReceiver` triggers `SmsUploadWorker` when online and queues in Room when airplane mode is enabled.
   - APK/AAB manifest audit confirming zero unintended sensitive permissions (`SEND_SMS`, `READ_CONTACTS`, `READ_CALL_LOG` absent).
3. **Manual & Regression Verification:**
   - Confirm manual Paste SMS, `.txt`/`.csv` upload, Screenshot OCR, Payments, Subscriptions, and Frontend ESLint/Vite build continue passing.

---

## 8. Updated Combined Historical (`READ_SMS`) + Live (`RECEIVE_SMS`) Scope & Policy Rules

- **Dual Permission Declaration & Strict Gating:**
  - **Historical SMS Detection (`READ_SMS`):** Used **only** if `READ_SMS` is approved under Google Play's *"SMS-based money management"* / *"SMS-based financial transactions"* declaration **and** the user explicitly grants runtime consent after reading the in-app Prominent Disclosure. If `READ_SMS` is not approved or denied, the historical inbox scanner remains strictly disabled (no unauthorized `ContentResolver` inbox queries; manual `.txt`/`.csv`/paste/screenshot import remains the fallback).
  - **Live SMS Detection (`RECEIVE_SMS`):** Subject to Google Play approval + explicit runtime user consent. Filters incoming messages in RAM on-device, discards OTP/promotional/personal texts immediately, masks sensitive digits, and sends normalized financial payloads asynchronously via `WorkManager`.
- **Phase 1 Backend Contracts Implemented (`backend/src/routes/smsRoutes.js`):**
  - `POST /api/sms/devices/register`, `GET /api/sms/devices`, `POST /api/sms/devices/:id/revoke`
  - `POST /api/sms/auto-ingest` (live incoming transaction ingestion)
  - `POST /api/sms/historical-scan/start`, `POST /api/sms/historical-scan/batch`, `GET /api/sms/historical-scan/status`
  - Recurring cadence engine (`detectRecurringSmsCadence`) across combined historical + live SMS + Gmail `completed` `DEBIT` payments (`weekly`, `monthly`, `quarterly`, `half-yearly`, `yearly`), never promoting single isolated debits without evidence.
