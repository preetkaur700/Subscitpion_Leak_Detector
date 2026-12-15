# SubSense AI — Phase 1: RBI Account Aggregator (AA) Eligibility & Sandbox Foundation

**Status:** Milestone 1 (Eligibility Validation & Sandbox Bank Connection Foundation)  
**Scope Constraint:** No live customer bank data is connected or fetched without an approved regulated FIU/TSP partner agreement, server-side partner credentials, and compliance sign-off.

---

## 1. RBI Account Aggregator Ecosystem & Eligibility Assessment

Under the **Reserve Bank of India (RBI) Master Direction on Account Aggregator (NBFC-AA)**, technical specifications maintained by **ReBIT**, and ecosystem governance by **Sahamati**, four roles operate inside India's consent-driven AA network:

| Role | Full Name | Responsibility |
| --- | --- | --- |
| **FIP** | Financial Information Provider | Banks, NBFCs, depositories, and insurance repositories holding customer financial accounts and releasing encrypted statements against valid digital consent. |
| **AA** | Account Aggregator | RBI-licensed NBFC-AA entity managing consent artifacts, consent revocation/expiry, and end-to-end encrypted data transport without reading financial payloads. |
| **FIU** | Financial Information User | Entity registered with and regulated by an Indian Financial Sector Regulator (**RBI, SEBI, IRDAI, or PFRDA**) authorized to request consented financial data. |
| **TSP** | Technology Service Provider | Technical infrastructure provider supplying ReBIT-compliant FIU API gateways, key management, consent orchestration, and decryptors on behalf of an eligible participant. |

### Eligibility Validation for SubSense AI
1. **Direct FIU Registration (Not Eligible Without Financial Sector Licensing):**
   - SubSense AI cannot become an FIU merely by registering for an API key.
   - Direct FIU participation requires a valid entity registration/license under **RBI** (Bank/NBFC), **SEBI** (Investment Advisor / Portfolio Manager / Broker), **IRDAI**, or **PFRDA**.
   - Additionally, under **RBI circular RBI/2023-24/77**, any regulated entity that qualifies as an FIP and joins AA as an FIU must simultaneously participate as an FIP.
   - Technical onboarding further requires **ReBIT OpenAPI compliance** and certification by a **Sahamati-empanelled independent auditor**.
2. **Approved Production Partner Path (Regulated FIU Partner / AA TSP Arrangement):**
   - Because SubSense AI is a consumer subscription and financial intelligence software platform rather than an RBI/SEBI/IRDAI/PFRDA-licensed entity, live customer bank connectivity requires operating through an **eligible regulated FIU partner and/or RBI-ecosystem AA TSP**, subject to:
     - Partner commercial & regulatory agreement explicitly covering personal finance / recurring obligation use cases
     - Approved ReBIT purpose code mapping (`101` / PFM / spend monitoring as sanctioned by partner compliance)
     - Sahamati-certified technical flow, audit logging, retention limits, and consent-revocation propagation
     - **Zero credential handling:** SubSense AI must never collect or store bank passwords, PINs, OTPs, or internet banking credentials.

### Milestone 1 Sandbox Mode Policy
- To validate SubSense AI's end-to-end consent journey, callback verification, account selection, encrypted reference storage, webhook handling, and transaction normalization **without** claiming unverified live bank connectivity:
  - **`aa_sandbox` (Sandbox Simulator):** Enabled strictly in non-production / sandbox mode (`NODE_ENV !== 'production'` and `BANK_SANDBOX_ENABLED !== 'false'`). Uses an explicit **Sandbox Mode** consent flow where the user can review data scope, authorize OR cancel consent, view masked accounts, trigger sandbox synchronization, inspect normalized transactions, and disconnect/revoke consent.
  - **`regulated_aa_partner` (Production Regulated Partner Slot):** Present in the provider catalog with `configured: false` / `status: 'not_configured'` until valid server-side partner credentials and compliance sign-off exist. Fails closed with an explicit regulatory disclosure error if selected without partner configuration.

---

## 2. Isolated Module Architecture (`backend/src/modules/bankIntegration/`)

The Bank Integration module is completely isolated from existing Gmail (`gmailRoutes.js`, `gmailSyncService.js`) and SMS (`smsRoutes.js`, `smsAutoIngestService.js`) pipelines:

- `bank.routes.js` — Express router mounted at `/api/bank` (JWT `authMiddleware` on all user endpoints, dedicated rate limiting on sync, raw-body HMAC verification on webhook).
- `bank.controller.js` — Request handling and HTTP status mapping.
- `bank.validation.js` — Strict input validation for provider selection, consent duration/frequency, signed callback parameters, account selection, and sync payloads.
- `bank.provider.js` — Provider registry separating `aa_sandbox` (Milestone 1 sandbox) from regulated live partner adapters (fail-closed `not_configured` without server secrets).
- `bank.consent.service.js` — Builds explicit consent disclosure terms, signs & verifies single-use anti-CSRF state JWTs (with nonces), manages `Pending -> Active -> Expired / Revoked` lifecycle, and enforces explicit confirmation before marking a connection `Active`.
- `bank.normalizer.js` — Reuses `backend/src/utils/merchantNormalizer.js` (`normalizeMerchantName`) and computes deterministic `sha256` `transaction_hash` deduplication keys without persisting raw sensitive payloads.
- `bank.sync.service.js` — Enforces consent active/expiry checks, concurrency lock (duplicate sync prevention), idempotent `bank_transactions` insertion, `last_synced_at` updates, and read-only overlap correlation hints against existing Gmail records.
- `bank.webhook.js` — Constant-time HMAC-SHA256 signature verification over `req.rawBody` (`x-bank-webhook-signature`) and consent/data lifecycle event updates (`CONSENT_ACTIVE`, `CONSENT_REVOKED`, `CONSENT_EXPIRED`, `FI_DATA_READY`).
- `bank.service.js` — Orchestrates providers, connections, accounts, consents, and transactions.
- `backend/src/services/sourceAdapters/BankSourceAdapter.js` — Implements `BaseSourceAdapter` (`source: 'bank'`), registered in `backend/src/services/sourceAdapters/index.js`.

---

## 3. Database Schema (Isolated Additive Tables)

Added idempotently via `backend/src/config/db.js` without modifying existing tables (`users`, `payments`, `subscriptions`, `gmail_connections`, `sms_imports`):

1. **`bank_connections`** — Connection lifecycle (`Pending`, `Active`, `Expired`, `Revoked`), provider ID, mode (`sandbox` | `live`), opaque `external_reference`, AES-256-CBC `provider_reference_encrypted` when present, and `last_synced_at`.
2. **`bank_accounts`** — Linked masked accounts (`masked_account_number` e.g. `XXXX4821`), `account_type` (`Savings`, `Current`, `Other`), `bank_name`, `is_selected` toggle, `status` (`Active`, `Inactive`).
3. **`bank_consents`** — Explicit consent records (`consent_reference`, `purpose`, `data_from`, `data_to`, `fetch_frequency`, `status`, `expires_at`, `revoked_at`).
4. **`bank_transactions`** — Normalized bank transactions (`external_transaction_id`, normalized `merchant`, `amount`, `currency`, `transaction_date`, `direction` `Debit` | `Credit`, `category`, `transaction_hash`, `source` `'Bank'`, `environment` `'sandbox'` | `'live'`), enforcing `UNIQUE KEY (user_id, account_id, external_transaction_id)` and `UNIQUE KEY (user_id, transaction_hash)`.

---

## 4. API Endpoints Summary (`/api/bank`)

| Method | Endpoint | Auth | Purpose |
| --- | --- | --- | --- |
| `GET` | `/api/bank/providers` | JWT | List available providers with eligibility/configuration state |
| `POST` | `/api/bank/connect` | JWT | Persist `Pending` connection/consent + return signed consent redirect URL |
| `GET` | `/api/bank/callback` | Signed state / Optional JWT | Verify provider authorization outcome & update consent (`Active` or cancelled) |
| `GET` | `/api/bank/accounts` | JWT | Retrieve authorized masked accounts & active connections |
| `PATCH` | `/api/bank/accounts/:id/selection` | JWT | Toggle which authorized account(s) participate in sync |
| `GET` | `/api/bank/consents` | JWT | View consent status, purpose, lookback dates, and expiry |
| `POST` | `/api/bank/sync` | JWT + Rate Limit | Sync transactions for active/non-expired consent (with concurrency guard) |
| `GET` | `/api/bank/transactions` | JWT | List normalized bank transactions + Gmail match overlap indicator |
| `POST` | `/api/bank/webhook` | HMAC Signature | Receive provider consent/data status webhook events |
| `DELETE` | `/api/bank/connections/:id` | JWT | Revoke consent & disconnect bank connection (`Revoked` / `Inactive`) |

---

## 5. Next Phases (Gated After Milestone 1 & Partner Onboarding)
- **Partner Adapter Plug-in:** Configure server-side TSP/FIU credentials and implement live signed AA fetch/decrypt calls inside `bank.provider.js`.
- **Phase 4 Automatic Recurrence Promotion:** Group confirmed `bank_transactions` across 2+ intervals, score confidence, merge evidence with Gmail/SMS via `crossSourceMatcher.js`, and surface user-confirmed candidates on Subscriptions/Dashboard without counting expected future renewals as completed payments.
- **Compliance Sign-off:** Independent Sahamati audit, legal data retention/deletion policy enforcement, and production webhook key rotation.
