# SubSense AI — Phase 3 Production Source Integrations Guide

This document provides complete technical documentation for **Phase 3: Production Source Integrations** in SubSense AI.

It covers:
1. **Google Play In-App Billing & Subscriptions** (Android Publisher API v3)
2. **Apple App Store Subscriptions** (StoreKit Server API v1/v2)
3. **Multi-Source Status Architecture & State Machine**
4. **Architectural Realities & Honest Production Limitations**
5. **Security, Key Management & Tenant Isolation**

---

## 1. Architectural Overview & Industry Reality

### The Fundamental Distinction: Consumer OAuth vs. Developer/Server-to-Server APIs

When integrating subscription sources into financial applications, software engineers must distinguish between two completely different API paradigms:

| Category | Example: Gmail | Example: Google Play & Apple App Store |
| :--- | :--- | :--- |
| **Authentication Flow** | **Consumer 3-Legged OAuth 2.0**: The end-user logs into their Google Account in a browser popup and consents to grant `gmail.readonly` permission to read receipts in their personal inbox. | **Developer / Server-to-Server API**: The application server authenticates using publisher credentials (Service Account JSON or ECDSA ES256 Private Key) to verify in-app purchases and subscriptions within designated application package IDs or bundle IDs. |
| **Data Scope** | Broad: Can scan receipts from any merchant/vendor received in that user's inbox. | Specific: Verifies purchases tied to registered product IDs, package names, or bundle IDs configured in the publisher console. |
| **Consumer Crawling** | Supported by Google Gmail API. | **NOT SUPPORTED by Google or Apple**: Neither Google nor Apple provides a public consumer OAuth scope allowing a third-party website to log into an arbitrary user's Google or Apple ID to crawl their full Play Store or App Store purchase history across all third-party developers. |

### SubSense AI's Honest Engineering Design
Rather than creating fake OAuth buttons or synthesizing imaginary subscription responses, SubSense AI implements the **maximum legitimate production-supported flow**:
1. Server validates publisher configuration (Service Account or App Store Connect keys).
2. Users link authentic Google Play purchase tokens or Apple Original Transaction IDs (obtained from client apps, receipts, or StoreKit notifications).
3. The server authenticates against official Google (`androidpublisher.v3`) and Apple (`StoreKit Server API`) endpoints, verifies current billing and renewal status, dynamically normalizes the response, enforces idempotency and deduplication on `(user_id, source, source_id)`, and executes cross-source duplicate detection against existing Gmail and manual subscriptions.
4. If credentials or tokens are unconfigured, the system explicitly reports `not_configured` or `not_connected`. **Zero fake data is ever generated.**

---

## 2. Google Play Production Integration

### Official API & SDK
- **API**: Google Play Developer API (Android Publisher API v3)
- **Official Endpoint**: `purchases.subscriptionsv2.get` (and legacy `purchases.subscriptions.get`)
- **SDK**: `googleapis` (`google.androidpublisher({ version: 'v3', auth })`)

### Prerequisites & Google Cloud Console Setup
1. **Google Play Console**:
   - Go to Google Play Console -> API Access.
   - Link your Google Cloud project to the Play Console.
2. **Google Cloud Console**:
   - Enable the **Google Play Android Developer API**.
   - Navigate to **IAM & Admin -> Service Accounts**.
   - Create a Service Account (e.g., `subsense-play-verifier@your-project.iam.gserviceaccount.com`).
   - Create and download a **JSON Key** for this Service Account.
3. **Grant Permissions in Play Console**:
   - In Google Play Console -> Users & Permissions, invite the newly created service account email.
   - Grant permission: **View financial data, orders, and cancellation survey responses**.
4. **Environment Variables**:
   In `backend/.env`:
   ```env
   # Option A: Full JSON string
   GOOGLE_PLAY_SERVICE_ACCOUNT_KEY='{"type":"service_account","project_id":"...","private_key":"-----BEGIN PRIVATE KEY-----\\n...\\n-----END PRIVATE KEY-----\\n","client_email":"...","client_id":"..."}'
   GOOGLE_PLAY_PACKAGE_NAME=com.subsense.app

   # Option B: Path to downloaded JSON key file
   # GOOGLE_PLAY_SERVICE_ACCOUNT_KEY=/path/to/service-account.json
   # GOOGLE_PLAY_PACKAGE_NAME=com.subsense.app

   # Option C: Split credentials
   # GOOGLE_PLAY_CLIENT_EMAIL=subsense-play-verifier@your-project.iam.gserviceaccount.com
   # GOOGLE_PLAY_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\n...\n-----END PRIVATE KEY-----"
   # GOOGLE_PLAY_PACKAGE_NAME=com.subsense.app
   ```

### Data Normalization Schema
When a Google Play SubscriptionsV2 purchase is verified:
- **`service_name`**: Brand token derived from `lineItems[0].productId` (e.g. `netflix_monthly` -> `Netflix`)
- **`normalized_merchant`**: Processed via algorithmic normalizer (`netflix`)
- **`amount`**: `priceMicros / 1,000,000` (e.g. `649000000` -> `649.00`)
- **`currency`**: `currencyCode` (e.g. `INR`)
- **`billing_cycle`**: Derived from `pricingPhases[0].billingPeriod` (`P1M` -> `monthly`, `P1Y` -> `yearly`)
- **`next_billing_date`**: ISO date from `lineItems[0].expiryTime`
- **`subscription_status`**: `active` if `SUBSCRIPTION_STATE_ACTIVE`, else `cancelled`
- **`source`**: `google_play`
- **`source_id`**: Purchase token (immutable, stable token)

---

## 3. Apple App Store Production Integration

### Official API & SDK
- **API**: Apple App Store Server API (v1 / v2) & StoreKit 2
- **Official Endpoint**: `GET https://api.storekit.itunes.apple.com/inApps/v1/subscriptions/{originalTransactionId}`
  (Sandbox: `https://api.storekit-sandbox.itunes.apple.com/inApps/v1/subscriptions/{originalTransactionId}`)
- **Auth Algorithm**: ECDSA with SHA-256 (ES256) JSON Web Token (JWT)

### App Store Connect Setup
1. Log in to [App Store Connect](https://appstoreconnect.apple.com).
2. Go to **Users and Access -> Integrations -> In-App Purchase**.
3. Generate an API Key (Note the **Key ID**, e.g., `ABC1234XYZ`).
4. Note your **Issuer ID** (UUID found at top of the page).
5. Download the `.p8` private key file (`SubscriptionKey_ABC1234XYZ.p8`).
6. Identify your App's **Bundle Identifier** (e.g. `com.subsense.app`).

### Environment Variables
In `backend/.env`:
```env
APPLE_KEY_ID=ABC1234XYZ
APPLE_ISSUER_ID=00000000-0000-0000-0000-000000000000
APPLE_BUNDLE_ID=com.subsense.app
# Path to .p8 file or inline PEM string including BEGIN/END headers:
APPLE_PRIVATE_KEY="-----BEGIN PRIVATE KEY-----\nMIGTAgEAMBMGByqGSM49AgEGCCqGSM49AwEHBHkwdwIBAQQg...\n-----END PRIVATE KEY-----"
APPLE_ENVIRONMENT=Production  # or Sandbox
```

### JWT ES256 Authorization Header
The adapter signs a short-lived JWT valid for 60 minutes:
- **Header**: `{"alg": "ES256", "kid": "ABC1234XYZ", "typ": "JWT"}`
- **Payload**:
  ```json
  {
    "iss": "00000000-0000-0000-0000-000000000000",
    "iat": 1728374400,
    "exp": 1728378000,
    "aud": "appstoreconnect-v1",
    "bid": "com.subsense.app"
  }
  ```

### Data Normalization Schema
StoreKit Server API returns a signed JWS token containing:
- **`service_name`**: Brand token extracted from `productId`
- **`amount`**: Scaled from milliunits (`price / 1000` or raw decimal)
- **`currency`**: ISO-4217 currency code
- **`next_billing_date`**: Timestamp from `expiresDate`
- **`subscription_status`**: Apple status code mapping:
  - `1`: Active
  - `2`: Expired (mapped to `cancelled`)
  - `3`: In billing retry (mapped to `active`)
  - `4`: Grace period (mapped to `active`)
  - `5`: Revoked (mapped to `cancelled`)
- **`source`**: `apple_app_store`
- **`source_id`**: `originalTransactionId` (stable identifier)

---

## 4. Multi-Source Connection State Machine

The backend exposes a 4-state connection model for all sources (`/api/subscriptions/sources/status`):

```
       [No Credentials in .env]
                 │
                 ▼
         ┌────────────────┐
         │ not_configured │
         └────────────────┘

       [Credentials Present in .env]
                 │
                 ▼
         ┌────────────────┐
         │ not_connected  │ ◄─────── User Disconnects
         └────────────────┘
                 │
       User links token/ID
                 │
                 ▼
       API Verification Call
        ┌────────┴────────┐
        ▼                 ▼
   [Success]          [Failure]
        │                 │
        ▼                 ▼
  ┌───────────┐      ┌─────────┐
  │ connected │      │  error  │
  └───────────┘      └─────────┘
```

1. **`not_configured`**: Server credentials missing from `.env`. UI shows configuration notice; no fake connection buttons are rendered.
2. **`not_connected`**: Publisher credentials are configured and valid on the server, but the authenticated user has not linked any purchases yet. UI displays a clean `[Connect]` button.
3. **`connected`**: Valid integration and active verified subscriptions exist for this user. UI displays `✓ Connected`, account/package identifier, active subscription count, and `[Sync Now]` / `[Disconnect]` actions.
4. **`error`**: External API returned an authentication failure (e.g., revoked keys, invalid token, network timeout). UI displays `⚠ Connection Error`, safe error details, and `[Retry]` actions.

---

## 5. Security & Tenant Segregation

1. **Zero Secret Exposure**:
   - `GOOGLE_PLAY_SERVICE_ACCOUNT_KEY` and `APPLE_PRIVATE_KEY` remain strictly server-side.
   - The React frontend receives only masked identifiers, statuses, and counts.
2. **Strict User Isolation**:
   - All connection statuses, sync endpoints, and data records are partitioned by `req.user.id` from verified HttpOnly JWT authentication tokens.
   - User A cannot view, sync, modify, or disconnect User B's sources or subscriptions.
3. **Audit Logging Without Secret Leakage**:
   - Operational logs record high-level events: `[source] google_play [user] 42 [action] subscription detected`.
   - Never log private keys, purchase tokens, or raw JWT signatures.
