# SubSense AI — Phase 2 Account Aggregator (AA/FIU) Integration Research & Architecture Plan

**Document Status:** Phase 2 Planning & Architecture Specification (No live integration implemented)  
**Date:** 2026-12-14  
**Prerequisites Completed:**
- Phase 1 Bank Sandbox Foundation & Eligibility Assessment ([bank_integration_eligibility_and_foundation.md](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/docs/bank_integration_eligibility_and_foundation.md))
- Phase 1 UPI Detection & Security Hardening (verified across 24 backend test suites, `24/24` passing)

> [!IMPORTANT]
> **Strict Boundary Constraints**
> - Zero existing production code modified; zero fake partner credentials introduced; production AA/FIU remains **disabled** (`sahamati_fiu_partner` -> `available: false`).
> - Ordinary ReBIT `DEPOSIT` bank statement feeds do **not** expose NPCI **UPI AutoPay mandate** lifecycle objects (`UMRN`, mandate status, mandate pause/revoke). UPI AutoPay mandate integration is **out of scope** for this Phase 2 planning phase and must be evaluated separately through an eligible UPI/NPCI partner if pursued later.

---

## 1. Executive Summary & Regulatory Baseline

Under India's **Reserve Bank of India (RBI) Master Direction on NBFC–Account Aggregator**, technical specifications published by **ReBIT (v2.0.0)**, and ecosystem governance overseen by **Sahamati (SRO)**:

- **Verified Regulatory Rule:** Only an entity holding a valid Certificate of Registration (**COR**) from **RBI, SEBI, IRDAI, or PFRDA** can register directly as a **Financial Information User (FIU)**.
- **Verified Implication for SubSense AI:** As an unregulated consumer Personal Financial Management (PFM) SaaS application, SubSense AI **cannot** obtain standalone FIU production access merely by generating API keys. Production bank connectivity requires either:
  1. **Regulated FIU Partner Sponsorship / Co-product Arrangement** with an RBI/SEBI/IRDAI/PFRDA-regulated entity that acts as the licensed FIU of record (using a **TSP** for ReBIT API orchestration), **OR**
  2. **Obtaining a Qualifying Primary Regulatory License** (e.g., SEBI Investment Adviser / NBFC-AA ecosystem-eligible entity) before submitting a Sahamati onboarding dossier.
- **Technical Convergence:** Because all RBI-licensed AAs conform to **ReBIT AA API v2.0.0** and **AA Interoperability** (enabling an end-user to approve consent via any active AA handle regardless of which AA/TSP the FIU integrates with), SubSense AI should keep its adapter boundary aligned strictly with ReBIT v2.0.0 semantics while delegating JWS signing, AA discovery/health routing, and multi-AA fan-out behind a single provider-independent TSP/FIU adapter interface.

---

## 2. Task 1 — Partner Research & Comparison Report

### 2.1 Candidate AA / TSP Partners Evaluated

| Partner | Primary Ecosystem Role(s) | Regulatory / FIU Onboarding Path | Sandbox Availability | Public API & Spec Support | Indicative Commercials / Pricing |
| --- | --- | --- | --- | --- | --- |
| **Setu (Agya Technologies)** | Licensed **NBFC-AA** + **TSP / FIU Multi-AA Gateway** (`bridge.setu.co`) | **Verified:** Direct FIU access still requires RBI/SEBI/IRDAI/PFRDA regulation (or an authorized FIU sponsor). TSP handles multi-AA gateway & live FIP health routing. | **Verified:** Free developer sandbox & Postman collections via Setu Bridge (`bridge.setu.co`). | **Verified:** ReBIT-compliant REST APIs (Consent flow, Data fetch, Notification webhooks) + FIP health routing. | **Verified range (indicative):** Public disclosures cite ~₹0.01 to ₹25 per successful data fetch by use case (plus Sahamati/FIP pass-through fees). **Exact PFM commercial tier requires partner confirmation.** |
| **OneMoney / MoneyOne (FinSec AA / Cigniti)** | Licensed **NBFC-AA** (OneMoney) + **TSP FIU/FIP Suite** (`FinPro` / `FinShare`) | **Verified:** FinPro serves regulated FIUs; regulated sponsor or qualifying license still mandatory for live FIU traffic. | **Verified:** Sandbox API keys, testing suites, and Postman collections documented via MoneyOne/OneMoney portals. | **Verified:** ReBIT AA v2.0 multi-AA orchestration (`FinPro`), web/mobile consent journeys, webhook callbacks. | **Requires Partner Confirmation** (custom enterprise / transaction-tiered commercial agreement). |
| **Finvu (Cookiejar Technologies)** | Licensed **NBFC-AA** + Analytics / Integration SDKs (`Lens` / `Fastrack`) | **Verified:** Registered AA; FIU onboarding still requires regulated FIU status + Sahamati onboarding. | **Verified:** Sandbox / AA test portal documented at `finvu.in`. | **Verified:** Standard ReBIT consent & FI fetch APIs, Web/Mobile SDKs, webhook notifications. | **Requires Partner Confirmation** (enterprise / volume-based schedule). |
| **Anumati (Perfios)** | Licensed **NBFC-AA** + Bank Statement Analytics | **Verified:** High bank-coverage AA; consumer PFM/FIU onboarding requires regulated entity & compliance review. | **Verified:** AA integration sandbox available through Perfios/Anumati onboarding. | **Verified:** ReBIT-compliant consent & structured deposit/investment FI flows. | **Requires Partner Confirmation** (Perfios commercial contract). |
| **Finarkein Analytics** | Certified **TSP** & Open-Finance Workflow Orchestrator | **Verified:** Acts strictly as TSP (does not hold NBFC-AA license); pairs with a licensed AA + regulated FIU. | **Verified:** Workflow/sandbox integration environment for ReBIT payloads (access provisioned via TSP engagement). | **Verified:** ReBIT-standardized API orchestration, multi-AA routing, webhook & decrypt pipelines. | **Requires Partner Confirmation** (SaaS platform + per-fetch/workflow fees). |
| **CAMSfinserv (CAMS)** | Licensed **NBFC-AA** | **Verified:** RBI-licensed AA strong in mutual funds, insurance, pensions, and banking FI types; FIU must still be regulated. | **Assumed / Standard AA Practice — Requires Partner Confirmation:** Sandbox onboarding provided during FIU integration testing. | **Verified:** ReBIT AA specification support across `DEPOSIT`, Mutual Funds, Insurance, and Pensions. | **Requires Partner Confirmation**. |

### 2.2 Detailed Verification Matrix (Verified vs. Assumed vs. Requires Confirmation)

- **Verified Across Ecosystem:**
  1. **FIU Eligibility & Sahamati Filing Requirements:** A valid **COR** from RBI/SEBI/IRDAI/PFRDA, corporate email application to Sahamati, structured FIU metadata JSON, Customer Journey UX video/screenshots matching **Sahamati CX Guidelines**, **Legal Adherence Checklist** (purpose limitation & non-retention), **Certificate of Testing** from sandbox tests, and independent IS conformity audit (Cert-In/Sahamati-empanelled auditor).
  2. **Supported Financial Information Types for SubSense AI:** ReBIT `DEPOSIT` schema v2.0.0 covers **Savings Accounts, Current Accounts, Term Deposits, and Recurring Deposits** (account profile, masked account identifier, summary, and transaction ledger with narration, amount, value/transaction timestamps, mode/type, and txn reference).
  3. **Consent Governance:** ReBIT Consent Artifact specifies `consentStart`, `consentExpiry`, `fetchType` (`ONETIME` vs `PERIODIC`), `Frequency`, `DataFilter`, `FIDataRange`, `fiTypes: ["DEPOSIT"]`, and Purpose Code (e.g., `101` Wealth management/PFM, `102` Customer spending patterns/budget reporting, `104`/`105` Account monitoring).
  4. **Cryptographic Standards:** Detached JWS (`x-jws-signature`) using FIU RSA/ECDSA private keys for all ReBIT payloads; End-to-End FI encryption via **Rahasya** (`X25519` ECDH key exchange + `HKDF-SHA256` + `AES-256-GCM`).
- **Assumed (Architectural Planning Hypotheses):**
  1. That SubSense AI's PFM/subscription-detection use case will map cleanly under ReBIT Purpose Code `102` (*Customer spending patterns, budget, or other reporting*) with `PERIODIC` consent (`DAILY` fetch frequency, 90–180 day rolling validity) subject to legal/Sahamati review.
  2. That a **TSP + Multi-AA Gateway** (e.g., Setu AA TSP, MoneyOne FinPro, or Finarkein) will reduce initial multi-AA integration time compared to maintaining bilateral integrations with every NBFC-AA individually.
- **Requires Partner & Legal Confirmation Before Coding Live Calls:**
  1. Which licensed FIU entity (if partnering) will sign the Sahamati Legal Adherence & Master Services Agreement on behalf of the product, and exact regulatory approval scope for recurring-spend tracking.
  2. Exact commercial per-fetch / per-consent / minimum monthly commitment fees and Sahamati utility charge pass-through terms.
  3. Exact sandbox-to-production JWS certificate provisioning, IP allowlisting, mTLS vs API-key headers, and webhook retry/SLA contracts of the selected partner.
  4. Confirmation from banks/FIPs on maximum historical lookback allowed on `FIDataRange` (commonly 6–12 months vs 24 months depending on FIP).

---

## 3. Task 2 — Provider-Independent Architecture Design

### 3.1 Proposed Architecture Diagram

```mermaid
flowchart LR
    U["User Browser / Mobile"] -->|"JWT Auth"| API["Express Router (/api/bank/*)"]
    API --> CTRL["bank.controller.js + bank.validation.js"]
    CTRL --> CONS["bank.consent.service.js<br/>(Consent Terms, Anti-CSRF State, Revocation)"]
    CTRL --> SYNC["bank.sync.service.js<br/>(Locks, Dedup & Persistence)"]

    subgraph P2["Phase 2 Provider-Independent AA Abstraction Layer"]
        REG["bank.provider.js<br/>(Adapter Registry: Sandbox vs Live)"]
        SBX["aa_sandbox Adapter<br/>(Dev/Test Only — Blocked in Prod)"]
        LIVE["LiveAaProviderAdapter<br/>(Setu / OneMoney / Finvu / Finarkein)"]
        JWS["aa.jws.signer.js<br/>(Detached x-jws-signature + Verify)"]
        CRYPTO["aa.crypto.rahasya.js<br/>(Ephemeral X25519 ECDH + HKDF + AES-GCM)"]
        MAP["aa.rebit.mapper.js<br/>(ReBIT DEPOSIT v2.0 -> Canonical BankTx)"]
        WH["bank.webhook.js<br/>(HMAC + JWS + Replay Guard)"]
    end

    REG --> SBX
    REG --> LIVE
    CONS --> REG
    SYNC --> REG
    LIVE <-->|"Signed HTTPS / mTLS"| AA["Selected TSP / AA Gateway<br/>(Multi-AA Routing to FIPs)"]
    AA -->|"Signed Consent/FI Webhooks"| WH
    WH -->|"CONSENT_ACTIVE / REVOKED / FI_DATA_READY"| SYNC
    WH -->|"Revoke / Expire Sync"| CONS

    LIVE --> JWS
    LIVE --> CRYPTO
    CRYPTO --> MAP
    MAP -->|"Reuses existing normalizer"| NORM["bank.normalizer.js<br/>(Rail Parse, Status, Mask, Hash, AES-256)"]
    NORM --> SYNC
    SYNC --> DB[("MySQL:<br/>bank_connections, bank_accounts,<br/>bank_consents, bank_fi_sessions,<br/>bank_transactions")]

    SYNC -->|"Reuses cross-source & dedup"| CSM["crossSourceMatcher.js +<br/>paymentDeduplication.js"]
    DB --> PAY["/api/payments & /api/subscriptions<br/>(User Explicitly Confirms Recurring)"]
```

### 3.2 Component Responsibilities

1. **AA/FIU Provider Adapter (`LiveAaProviderAdapter` behind `bank.provider.js`)**:
   - Exposes a fixed contract implemented by both `aa_sandbox` and partner-specific adapters (`setu`, `onemoney`, `finvu`, `finarkein`):
     - `createConsent({ userId, consentRef, purposeCode, dataFrom, dataTo, fetchFrequency, expiresAt, redirectUrl, aaHandle }) -> { consentHandle, redirectUrl, partnerMetadata }`
     - `getConsentStatus({ consentHandle }) -> { status, consentArtifactId, signedConsentMetadata }`
     - `revokeConsent({ consentHandle, consentArtifactId }) -> { revoked: true }`
     - `requestFiData({ consentArtifactId, dataFrom, dataTo, ephemeralKeyMaterial }) -> { sessionId, status }`
     - `fetchFiData({ sessionId }) -> { status, encryptedBundles[] }`
     - `verifyWebhook({ headers, rawBody }) -> { verified, eventType, partnerEventId, data }`
2. **Consent Management Service (`bank.consent.service.js` extension)**:
   - Persists explicit `Pending` consent rows before external redirect.
   - Issues single-use anti-CSRF signed state JWTs (already implemented) and maps partner `consentHandle` -> `consentId` -> `Pending | Active | Rejected | Expired | Revoked`.
   - Enforces consent window boundaries (`data_from`, `data_to`, `expires_at`) on every FI request so no data outside active consent can ever be requested.
3. **Consent Callback & Webhook Handling (`bank.webhook.js` extension)**:
   - Supports **both** synchronous browser redirect callback (`GET /api/bank/callback`) and asynchronous AA server callbacks (`POST /api/bank/webhook`).
   - Validates partner JWS/HMAC signature over `rawBody`, checks webhook replay table (`bank_webhook_events`) for idempotency, and updates `bank_consents` / `bank_connections` / `bank_fi_sessions` atomically.
   - `CONSENT_REVOKED` or `CONSENT_EXPIRED` immediately marks linked `bank_accounts` inactive and stops all future fetches.
4. **Secure FI Data Retrieval (`bank.fiSession.service.js` new sub-service)**:
   - Calls `requestFiData` with fresh ephemeral `X25519` public `KeyMaterial`, recording a `bank_fi_sessions` row (`Initiated`).
   - Does **not** block HTTP requests in long polling loops: awaits `FI_DATA_READY` webhook OR uses bounded async exponential backoff polling (`5s -> 15s -> 45s`, capped retries) for sandbox/delayed FIPs.
5. **FI Data Decryption & Validation (`aa.crypto.rahasya.js` & `aa.rebit.mapper.js`)**:
   - Decrypts `encryptedBundles` **strictly in memory** using the persisted ephemeral private key (wrapped with `ENCRYPTION_KEY`) + remote FIP `KeyMaterial`: `X25519 ECDH -> HKDF-SHA256 -> AES-256-GCM`.
   - Immediately purges `ephemeral_private_key_encrypted` once session decryption succeeds or fails permanently.
   - Validates decrypted JSON against ReBIT `DEPOSIT` v2.0.0 schema (verifying FI summary currency, transaction `txnId`, `valueDate`/`transactionTimestamp`, `amount`, `type` `DEBIT|CREDIT`, `mode`, `narration`) before handing normalized records to `bank.normalizer.js`.
6. **Bank Transaction Normalization, UPI Detection & Cross-Source Deduplication**:
   - Feeds mapped transactions through existing `normalizeBankTransaction()` (rail classification, UPI VPA/ref extraction, status normalization, PII masking, SHA-256 reference hashing, AES-256 encryption) and existing `syncBankConnection()` concurrency-locked pipeline.
   - Retains `crossSourceMatcher.js` + `paymentDeduplication.js` for 1-day non-recurring / 2-day recurring / SHA-256 hash cross-source matching with Gmail, Manual, and SMS.
   - Keeps recurring detections as `POTENTIAL_RECURRING` until explicitly confirmed via `POST /api/subscriptions/confirm-potential-recurring`.
7. **Error Recovery & Resilience**:
   - Distinguishes transient FIP timeouts (`FI_PENDING`, `FIP_UNAVAILABLE` -> scheduled retry with jitter) from terminal failures (`CONSENT_EXPIRED`, `CONSENT_REVOKED`, `DECRYPTION_FAILED` -> surfaced clearly on connection status without corrupting prior synced ledger rows).
   - Tracks `last_synced_at` watermark per connection so incremental syncs only request `[MAX(data_from, last_synced_at - 3 days overlap), MIN(NOW, data_to)]` to catch delayed settlements cleanly via `transaction_hash` idempotency.

---

## 4. API Integration Flow (End-to-End)

### 4.1 Step-by-Step Sequence (Consent -> Fetch -> Decrypt -> Sync)

1. **Connect Initiation (`POST /api/bank/connect`, JWT Auth)**:
   - Validates `provider`, `dataFrom`, `dataTo`, `fetchFrequency`, `purpose`, `consentValidityDays`.
   - Backend calls `adapter.createConsent(...)` to obtain `consentHandle` and AA WebView/Redirect URL.
   - Inserts `bank_connections (status='Pending')` and `bank_consents (status='Pending', consent_reference=consentHandle)`.
   - Returns signed redirect URL to React frontend; **no credentials/OTP/PIN ever touched by SubSense AI**.
2. **User Approval at Licensed AA App / Web Journey**:
   - User authenticates with AA PIN/OTP on the AA's interface, selects bank accounts at FIPs, reviews Purpose Code & date range, and approves or rejects consent.
3. **Callback + Webhook (`GET /api/bank/callback` & `POST /api/bank/webhook`)**:
   - Browser returns to callback URL with signed `state`; AA/TSP delivers `CONSENT_ACTIVE` (or `CONSENT_REJECTED`) webhook with `consentArtifactId`.
   - Backend verifies signatures, checks nonce/replay protection, transitions `bank_consents` & `bank_connections` to `Active`, fetches masked account metadata (`masked_account_number`, `account_type`, `bank_name`) into `bank_accounts`.
4. **Data Sync Trigger (`POST /api/bank/sync` or Scheduled Periodic Sync)**:
   - Verifies active non-expired consent & user account selection (`is_selected = 1`), acquires per-user sync lock.
   - Generates ephemeral `X25519` keypair via `aa.crypto.rahasya.js`, calls `POST /FI/request` with `consentArtifactId` + public `KeyMaterial`, records `bank_fi_sessions (status='Initiated')`.
5. **FI Data Ready -> Pull -> Decrypt -> Ingest**:
   - AA notifies FIPs; once FIP delivers encrypted bundles to AA, TSP sends `FI_DATA_READY` webhook (`sessionId`).
   - Sync worker calls `GET /FI/fetch/:sessionId`, validates payload signature, decrypts in memory via X25519+AES-GCM, validates ReBIT schema, maps accounts/txns through `aa.rebit.mapper.js` -> `normalizeBankTransaction()`, inserts idempotently into `bank_transactions`, deletes ephemeral session key material, updates `last_synced_at`, and recomputes `detectBankRecurringSummary()`.
6. **Consent Revocation (`DELETE /api/bank/connections/:id` or AA-App Revocation Webhook)**:
   - If initiated in SubSense AI, backend calls `adapter.revokeConsent(...)`, marks local `bank_consents` & `bank_connections` as `Revoked`, deactivates `bank_accounts`, purges pending FI session keys, while preserving user's historical ledger audit or offering explicit delete-data option.

---

## 5. Task 3 & Deliverable 5 — Security & Compliance Checklist

| Control Area | Mandatory Phase 2 Requirement | Existing Foundation / Phase 2 Addition |
| --- | --- | --- |
| **Zero Credential Policy** | Never collect, proxy, or log banking passwords, netbanking PINs, UPI PINs, or FIP OTPs. | Enforced by redirect-only AA journey (`bank.consent.service.js`). |
| **User Consent & Revocation** | Explicit purpose/date/frequency disclosure prior to redirect; bidirectional revocation (app -> AA API & AA webhook -> app). | `bank_consents` + HMAC webhook propagation already live; add `adapter.revokeConsent()` call. |
| **Data Minimization** | Request `fiTypes: ["DEPOSIT"]` only with approved PFM purpose code; strip PII (`upi_vpa`, `upi_reference`, phone/account IDs in narration) via masking + hashing; do not store raw ReBIT ciphertext/JSON responses long-term. | [bank.normalizer.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/modules/bankIntegration/bank.normalizer.js) masks/redacts/hashes on ingress; transient FI bundles decrypted & discarded in memory. |
| **Encryption Key Management** | Separate cryptographic roles: (1) DB AES-256 `ENCRYPTION_KEY` (already mandatory in `production`), (2) Partner JWS RSA/ECDSA signing keypair stored in KMS/Secrets Manager, (3) Single-use ephemeral X25519 session keys wiped post-fetch. Enforce key rotation schedule (every 90–180 days). | `validateEncryptionKey({ required: true })` already enforced in `db.js`, `server.js`, and `bank.sync.service.js`. |
| **Retention & Deletion Policy** | Automatically stop fetches on consent expiry; enforce configurable retention/purge workflow upon user disconnect or account deletion (aligned with DPDP Act & Sahamati Legal Adherence Checklist). | Cascading foreign keys on `user_id`; add scheduled retention cleanup job for expired raw/encrypted fields when no longer under active consent. |
| **Access Control & Audit Logs** | Strict `user_id` ownership scoping on every `/api/bank/*` endpoint, `bank_accounts`, `bank_consents`, `bank_transactions`; immutable `bank_audit_logs` & `bank_webhook_events` recording actors, outcomes, and masked identifiers without logging PII or secrets. | JWT `authMiddleware`, `bankSyncLimiter`, strict SQL `WHERE user_id = ?`; add `bank_webhook_events` & audit trail table. |
| **Credential & Environment Isolation** | `AA_PARTNER_CLIENT_ID`, `AA_PARTNER_CLIENT_SECRET`, `AA_PARTNER_BASE_URL`, `AA_JWS_PRIVATE_KEY`, and `BANK_WEBHOOK_SECRET` stored strictly server-side; `aa_sandbox` hard-blocked in `NODE_ENV=production` unless explicit test flag is disabled. | Existing `hasLivePartnerCredentials("AA_PARTNER")` & `isSandboxEnabled()` guards in [bank.provider.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/modules/bankIntegration/bank.provider.js). |

---

## 6. Task 4 — Integration Compatibility (Reused vs. New Components)

Inspecting [backend/src/modules/bankIntegration/](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/modules/bankIntegration) confirms clean separation with zero need to duplicate core engines:

### Reused Directly (Do Not Duplicate)
- [bank.normalizer.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/modules/bankIntegration/bank.normalizer.js): `detectPaymentRail`, `parseUpiNarration`, `normalizeBankPaymentStatus`, `extractBankReference`, `hashReference`, `maskUpiVpa`, `maskUpiReference`, `redactBankNarration`, `classifyBankCategory`, `buildTransactionHash`, `normalizeBankTransaction`.
- [bank.sync.service.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/modules/bankIntegration/bank.sync.service.js): `acquireSyncLock`, `releaseSyncLock`, `detectBankRecurringSummary`, transactional insertion, and consent/expiry verification inside `syncBankConnection`.
- [crossSourceMatcher.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/utils/crossSourceMatcher.js) & [paymentDeduplication.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/utils/paymentDeduplication.js): SHA-256 `upi_reference_hash` matching, 1-day non-recurring / 2-day recurring windows, 1-to-1 matching, conflicting-reference guards, and Gmail+Bank+Manual+SMS deduplication.
- [bank.consent.service.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/modules/bankIntegration/bank.consent.service.js), [bank.validation.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/modules/bankIntegration/bank.validation.js), [bank.webhook.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/modules/bankIntegration/bank.webhook.js), and [BankSourceAdapter.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/services/sourceAdapters/BankSourceAdapter.js).
- Existing confirmation API & UI: `POST /api/subscriptions/confirm-potential-recurring` ([subscriptionRoutes.js](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/backend/src/routes/subscriptionRoutes.js)) and `Confirm & Track Subscription` in [PaymentTable.jsx](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/frontend/src/components/dashboard/PaymentTable.jsx).

### Net-New Phase 2 Additions Needed Inside Existing Module
- `aa.jws.signer.js` (detached JWS signing/verification for ReBIT v2.0 headers)
- `aa.crypto.rahasya.js` (X25519 ECDH + HKDF-SHA256 + AES-256-GCM decryption + key zeroization)
- `aa.rebit.mapper.js` (pure mapper converting ReBIT `DEPOSIT` v2.0.0 JSON statements to canonical records expected by `normalizeBankTransaction`)
- Partner adapter module (`adapters/<chosenPartner>.adapter.js`) wired cleanly behind `bank.provider.js`
- Async `FI_DATA_READY` handler & `bank_fi_sessions` orchestrator hook inside `bank.webhook.js` & `bank.sync.service.js`

---

## 7. Required Additive Database Schema Changes (Migration Only)

Existing tables (`bank_connections`, `bank_accounts`, `bank_consents`, `bank_transactions`) already satisfy most requirements cleanly. Only targeted additive upgrades are needed in `db.js` when Phase 2 implementation starts:

1. **Extend `bank_consents` (additive columns):**
   - `consent_handle VARCHAR(191) NULL` + index `(user_id, consent_handle)`
   - `consent_artifact_id VARCHAR(191) NULL` (issued post-approval by AA)
   - `aa_handle VARCHAR(120) NULL` (user's AA handle e.g. `@finvu` / `@onemoney`, masked or scoped cleanly)
   - `purpose_code VARCHAR(16) NULL DEFAULT '102'`
   - `fi_types_json JSON NULL`
2. **Add `bank_fi_sessions` (new table for asynchronous FI pulls & ephemeral key custody):**
   - `id`, `user_id`, `connection_id`, `consent_id`
   - `partner_session_id VARCHAR(191) UNIQUE`
   - `status VARCHAR(24)` (`Initiated` | `Ready` | `Fetched` | `Failed` | `Expired`)
   - `data_from DATE`, `data_to DATE`
   - `ephemeral_private_key_encrypted TEXT NULL` (nullified immediately once session finishes/expires)
   - `key_nonce VARCHAR(128) NULL`
   - `attempt_count INT UNSIGNED NOT NULL DEFAULT 0`, `next_retry_at DATETIME NULL`, `last_error VARCHAR(255) NULL`, `expires_at DATETIME NOT NULL`, `created_at`, `updated_at`
3. **Add `bank_webhook_events` (new table for replay protection & compliance audit):**
   - `id`, `provider VARCHAR(64)`, `partner_event_id VARCHAR(191)` (`UNIQUE (provider, partner_event_id)`)
   - `event_type VARCHAR(64)`, `signature_valid TINYINT(1)`, `user_id NULL`, `connection_id NULL`, `processed_status VARCHAR(32)`, `received_at TIMESTAMP`
4. *(Optional governance enhancement)* **`bank_audit_logs`** (`id`, `user_id`, `action` e.g. `CONSENT_REQUESTED`, `CONSENT_REVOKED`, `FI_DECRYPTED`, `DATA_PURGED`, `actor_type`, `metadata_json` redacted of PII/VPAs, `created_at`).

---

## 8. Implementation Milestones & Estimated Development Effort

*Assumptions: 1–2 full-stack engineers experienced with Node.js/MySQL/cryptography; partner sandbox credentials are available at Milestone 2B start; legal/Sahamati review runs in parallel.*

| Milestone | Scope | Estimated Effort | Dependencies & Exit Gate |
| --- | --- | --- | --- |
| **2A: Partner Selection, Legal & Compliance Gate** | Finalize FIU sponsor / TSP partner (recommended shortlist: **Setu AA TSP** or **OneMoney FinPro**), confirm commercial tier, map Purpose Code (`102`/`101`), complete Legal/CX checklists. | **2–4 weeks** (external/legal timeline) | Signed partner MSA, clarity on regulated FIU-of-record structure, sandbox keys provisioned. |
| **2B: ReBIT Core Crypto, JWS & Adapter Contracts** | Implement `aa.jws.signer.js`, `aa.crypto.rahasya.js` (`X25519`+`AES-GCM`), `aa.rebit.mapper.js`, additive DB tables (`bank_fi_sessions`, `bank_webhook_events`, `bank_consents` columns), and unit test suite with ReBIT test vectors. | **4–5 engineering days** | Official ReBIT v2.0.0 schema test fixtures + partner JWS key specs. |
| **2C: Partner Sandbox Integration & Async FI Pipeline** | Implement `LiveAaProviderAdapter`, async `FI_DATA_READY` webhook handling + bounded retry recovery, bidirectional consent revocation (`revokeConsent`), and end-to-end sandbox flow feeding existing `bank.normalizer.js` -> `bank.sync.service.js`. | **5–7 engineering days** | Partner sandbox credentials (`AA_PARTNER_*`) and test AA handles. |
| **2D: Security Hardening, Audit & Sahamati Certification** | Penetration/security testing, retention & deletion automation, audit logging verification, Cert-In/Sahamati empanelled auditor review, customer journey video/UI sign-off. | **2–3 weeks** (includes external audit turnaround) | Passing Sahamati Certificate of Testing + zero critical/high audit findings. |

**Total Pure Engineering Effort (2B + 2C + internal hardening):** ~**2 to 3 engineering weeks**, plus **4–7 weeks** of partner onboarding, legal agreement, and independent Sahamati audit lead time.

---

## 9. Risks & Dependencies

1. **Regulatory FIU Eligibility Bottleneck (High):** SubSense AI cannot obtain live FIU traffic without an RBI/SEBI/IRDAI/PFRDA-regulated entity backing or licensing. Mitigate early in Milestone 2A before writing partner-specific production glue.
2. **Inconsistent FIP Lookback & Narration Formats (Medium):** Participating banks vary on maximum historical date ranges (e.g., 6 vs 12 vs 24 months) and UPI/bill-pay narration formatting. Reusing `bank.normalizer.js` fallback patterns + exposing transparent sync coverage notices mitigates silent gaps.
3. **Async FI Fetch Latency & Webhook Drops (Medium):** FIPs frequently deliver FI bundles asynchronously seconds/minutes after `FI/request`. Mitigate with `bank_fi_sessions` state machine, webhook idempotency (`bank_webhook_events`), and bounded background polling fallback.
4. **UPI AutoPay Mandate Visibility Gap (Medium–High Product Expectational Risk):** Ordinary AA `DEPOSIT` statements show completed debits and debit narratives, **not** upcoming/paused UPI AutoPay mandates or future scheduled execution flags. SubSense AI must keep recurring bank items clearly labeled as `POTENTIAL_RECURRING` until explicitly confirmed by the user or supplemented later by an authorized UPI AutoPay partner.
5. **Cryptographic & Secret Hygiene (High):** Ephemeral `X25519` private keys must never remain persisted after FI session completion, and production `AA_JWS_PRIVATE_KEY` + `ENCRYPTION_KEY` require managed KMS/secrets storage with zero fallback secrets.
