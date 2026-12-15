# SubSense AI — Deployment and External Integrations Guide

This comprehensive guide covers the architecture, setup, and deployment of SubSense AI's external integrations:
1. **Production Google OAuth & CASA Verification**
2. **Webhook-Based Gmail Push Notifications (Google Cloud Pub/Sub)**
3. **Browser Web Push Notifications (Web-Push & Service Worker)**
4. **Multi-Inbox Concurrent Sync Worker**

---

## 1. Production Google OAuth & CASA Verification

### A. Scopes Overview
SubSense AI requests:
- `openid`, `profile`, `email`: Non-sensitive basic user identification.
- `https://www.googleapis.com/auth/gmail.readonly`: **Restricted Scope**.

### B. Minimal Scope Justification
`gmail.readonly` is strictly necessary because:
- Most Indian and global SaaS invoices, UPI debits, and credit card notification receipts (e.g. Jio, Airtel, Netflix, AWS, Spotify, Razorpay) include transaction totals, billing cycles, currency symbols, and invoice breakdowns **inside the HTML/text email body**.
- `gmail.metadata` provides only email headers (`Subject`, `From`, `Date`), which lack total amounts, tax breakdowns, and cycle dates in >75% of subscription receipts.
- SubSense AI does **not** request write access, send permissions, or delete access (`gmail.modify` or `mail.google.com`). All queries are read-only and filtered by strict financial query parameters (`subject:(invoice OR receipt OR subscription OR "payment successful")`).

### C. Cloud Console Configuration
1. **OAuth Consent Screen**:
   - User Type: **External**
   - App Name: `SubSense AI`
   - User Support Email & Developer Contact Email: `support@subsense.ai`
   - Authorized Domains: Add your verified production domain (e.g., `subsense.ai`).
   - App Privacy Policy: `https://subsense.ai/privacy`
   - App Terms of Service: `https://subsense.ai/terms`
2. **Credentials (Web Client)**:
   - Authorized JavaScript Origins:
     - Development: `http://localhost:5173`
     - Production: `https://subsense.ai`
   - Authorized Redirect URIs:
     - Development:
       - `http://localhost:5000/api/auth/google/callback`
       - `http://localhost:5000/api/gmail/connect/callback`
     - Production:
       - `https://api.subsense.ai/api/auth/google/callback`
       - `https://api.subsense.ai/api/gmail/connect/callback`
3. **CASA Tier 2 Assessment**:
   - Because `gmail.readonly` is a restricted scope, Google requires a Cloud Application Security Assessment (CASA) Tier 2 or Tier 3 audit.
   - Step 1: Submit YouTube demo video displaying the client ID in the URL bar, user granting consent, and the application showing subscription detection.
   - Step 2: Undergo the automated OWASP ASVS-based CASA scan via an authorized assessor (e.g., Bishop Fox, Leviathan, or automated CASA scanner).
   - See [GOOGLE_OAUTH_CASA_VERIFICATION.md](file:///c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/GOOGLE_OAUTH_CASA_VERIFICATION.md) for full audit templates.

---

## 2. Google Cloud Pub/Sub Push Webhooks for Gmail

### Architecture
```
[New Email] ──► [Gmail Mailbox]
                      │
                      ▼ (Triggers via watch())
           [Google Cloud Pub/Sub Topic]
                      │
                      ▼ (HTTPS Push Delivery)
       [SubSense Backend: POST /api/gmail/push]
                      │ (Validates Bearer token & envelope)
                      ▼
         [history.list Incremental Sync]
                      │
                      ▼
        [Payments & Notifications Tables]
```

### Setup Steps in Google Cloud Console & Local ngrok Tunnel

#### A. Local Development Workflow (ngrok Tunnel)
Google Cloud Pub/Sub cannot deliver notifications directly to `localhost:5000` because localhost is not reachable over the public internet. Use an HTTPS reverse tunnel (e.g. ngrok):

1. **Start the backend server**:
   ```bash
   cd backend
   npm run dev
   # Runs on http://localhost:5000
   ```
2. **Start ngrok in a separate terminal**:
   ```bash
   ngrok http 5000
   ```
3. **Copy the forwarding HTTPS URL**:
   Example: `https://abcd-1234.ngrok-free.app`
4. **Configure `PUBLIC_BACKEND_URL` in `backend/.env`**:
   ```env
   PUBLIC_BACKEND_URL=https://abcd-1234.ngrok-free.app
   ```
5. **Run the SubSense Pub/Sub setup assistant**:
   ```bash
   node scripts/setup_pubsub_tunnel.js
   ```
   This script verifies your configuration and outputs exact, copy-pasteable `gcloud` commands and test payloads.
6. **Create or update your Pub/Sub Push Subscription**:
   - If creating for the first time:
     ```bash
     gcloud pubsub subscriptions create subsense-gmail-push-sub \
       --topic=projects/dotted-tube-503513-q6/topics/gmail-notifications \
       --push-endpoint="https://abcd-1234.ngrok-free.app/api/gmail/push?token=YOUR_PUBSUB_VERIFICATION_TOKEN" \
       --ack-deadline=30
     ```
   - If ngrok restarted and gave you a new URL:
     ```bash
     gcloud pubsub subscriptions update subsense-gmail-push-sub \
       --push-endpoint="https://NEW-URL.ngrok-free.app/api/gmail/push?token=YOUR_PUBSUB_VERIFICATION_TOKEN"
     ```
7. **Simulate / Test Webhook Delivery**:
   ```bash
   curl -X POST "https://abcd-1234.ngrok-free.app/api/gmail/push?token=YOUR_PUBSUB_VERIFICATION_TOKEN" \
     -H "Content-Type: application/json" \
     -d '{"message":{"data":"eyJlbWFpbEFkZHJlc3MiOiJ0ZXN0QGV4YW1wbGUuY29tIiwiaGlzdG9yeUlkIjoiMTIzNDUifQ==","messageId":"test_msg_1"}}'
   ```
   Check backend terminal logs for acknowledgment.

#### B. Google Cloud Console Configuration
1. **Topic Configuration**:
   - Topic: `projects/dotted-tube-503513-q6/topics/gmail-notifications` (or your project topic)
   - Ensure `gmail-api-push@system.gserviceaccount.com` has the **Pub/Sub Publisher** role (`roles/pubsub.publisher`).
2. **Push Subscription Configuration**:
   - Delivery Type: **Push**
   - Push Endpoint: `${PUBLIC_BACKEND_URL}/api/gmail/push?token=${PUBSUB_VERIFICATION_TOKEN}`
   - Acknowledgment Deadline: **30 seconds**
3. **Webhook Endpoints Supported**:
   - Primary: `POST /api/gmail/push`
   - Secondary / Alias: `POST /api/gmail/webhook`
   - Diagnostic: `GET /api/gmail/pubsub-config`

#### C. Webhook Security Architecture
1. **Timing-Safe Token Verification**:
   - The webhook accepts the secret token via:
     - `Authorization: Bearer <PUBSUB_VERIFICATION_TOKEN>`
     - Header `x-pubsub-token: <PUBSUB_VERIFICATION_TOKEN>`
     - Header `x-goog-channel-token: <PUBSUB_VERIFICATION_TOKEN>`
     - Query parameter `?token=<PUBSUB_VERIFICATION_TOKEN>`
   - Compared using `crypto.timingSafeEqual` to eliminate timing side-channel attacks.
2. **Strict Public Enforcement**:
   - If `PUBLIC_BACKEND_URL` is set or `NODE_ENV === "production"`, unauthenticated requests are **strictly rejected with HTTP 401**.
3. **Google OIDC ID Token Verification**:
   - For authenticated push subscriptions using Google Cloud Service Accounts, the backend validates Google-signed OIDC ID tokens against `accounts.google.com` and the configured `PUBSUB_AUDIENCE`.
4. **Idempotency & Deduplication**:
   - **Pub/Sub Message Deduplication**: In-memory cache (`recentPubSubMessageIds`) tracks `message.messageId` for 10 minutes to safely acknowledge duplicate deliveries without re-processing.
   - **History ID Idempotency**: `syncGmailHistory()` checks whether `historyId <= connection.history_id`. If already processed, it acknowledges with `acknowledged_skipped` to prevent duplicate transaction recording.
5. **Watch Management & Renewal**:
   - Gmail `users.watch()` registrations expire after at most 7 days.
   - The multi-inbox background worker automatically renews expiring watches every 12 hours via `renewExpiringWatches()`.
   - Polling fallback runs automatically every `GMAIL_SYNC_INTERVAL_MINUTES` to catch any missed push events.

#### D. Production Readiness (Cloud Run / VPS)
- For production, set:
  ```env
  PUBLIC_BACKEND_URL=https://api.subsense.ai
  NODE_ENV=production
  ```
- Because production domains are static, the Pub/Sub subscription endpoint is configured once and remains permanent.
- If using ngrok during local development, remember that restarting ngrok changes the URL, requiring an update to the push subscription endpoint via `gcloud pubsub subscriptions update` or the Google Cloud Console.

---

## 3. Browser Web Push Notifications

### Architecture
- **Protocol**: Voluntary Application Server Identification (VAPID) / Web Push RFC 8292.
- **Service Worker**: `frontend/public/sw.js` registered on client boot with `{ scope: "/" }`.
- **User Experience Rule**: Zero intrusive permission prompts on page load. Users explicitly opt-in from **Settings** or the **Notification Center**.

### Key Generation
Generate VAPID keys using `web-push`:
```bash
npx web-push generate-vapid-keys
```
Add to `backend/.env`:
```env
VAPID_PUBLIC_KEY=BH...
VAPID_PRIVATE_KEY=v1...
VAPID_SUBJECT=mailto:support@subsense.ai
```

### Storage and Delivery Lifecycle
1. User clicks **Enable Browser Alerts** in Settings or Notifications page.
2. Browser displays native prompt: `Notification.requestPermission()`.
3. If granted, the service worker calls `pushManager.subscribe()`.
4. Subscription endpoint, `p256dh`, and `auth` are stored in `push_subscriptions`.
5. Whenever a high-priority event occurs (renewal in ≤3 days, price increase, leak detected), `notificationService.createNotification()` dispatches web push to all active user devices.
6. If the push service returns `410 Gone` or `404 Not Found`, SubSense automatically prunes the inactive subscription record from MySQL.

---

## 4. Multi-Inbox Concurrent Sync Worker

### Features
- **Concurrency Pool**: Controlled via `GMAIL_SYNC_CONCURRENCY` (default: 3). Prevents unbounded simultaneous requests to Google's rate-limited API.
- **Mutex Locks**: In-memory `activeConnectionSyncs` set ensures no single connection is synchronized by multiple concurrent operations (e.g. scheduled sync vs. webhook).
- **Exponential Backoff**: If Google returns 429 (rate limit) or 503 (transient error), the worker sets `retry_after = NOW() + delay` with exponential backoff (5m, 10m, 20m, 40m, 60m).
- **Restart Recovery**: Automatically resets interrupted `syncing` statuses to `active` upon server restart.
- **Failure Isolation**: A failure or revoked token in one inbox never stops synchronization for remaining inboxes or users.
- **Manual Subscriptions Preserved**: Subscriptions added manually (`is_manual = 1` or `source = 'manual'`) are isolated from email sync processes and never deleted or modified during synchronization.

### Worker Health Endpoint
Authenticated users/monitors can check worker health:
```http
GET /api/gmail/worker-status
Authorization: Bearer <jwt_token>
```
Response:
```json
{
  "status": "online",
  "telemetry": {
    "intervalMinutes": 60,
    "concurrencyLimit": 3,
    "activeSyncCount": 0,
    "isSyncing": false,
    "lastCycleStats": {
      "processed": 5,
      "successes": 5,
      "failures": 0,
      "skipped": 0
    },
    "lastSyncTimestamp": "2026-10-01T12:00:00.000Z",
    "nextSyncTimestamp": "2026-10-01T13:00:00.000Z"
  }
}
```

---

## 5. Rollback and Troubleshooting

### A. Gmail Push Webhook Issues
- **Symptom**: Pub/Sub messages failing or retrying infinitely.
- **Fix**: Check `PUBSUB_VERIFICATION_TOKEN`. Ensure `POST /api/gmail/push` returns `200 OK` within 10 seconds. Verify `gmail-api-push@system.gserviceaccount.com` has publisher permissions.
- **Fallback**: Polling continues to run every 60 minutes even if webhooks fail.

### B. Push Notification Delivery Failures
- **Symptom**: Notifications not arriving on desktop.
- **Fix**:
  1. Confirm your domain is served over **HTTPS** (Service Workers and Web Push are disabled on unsecure HTTP, except `localhost`).
  2. Verify VAPID keys in `backend/.env`.
  3. Check browser permissions: click the lock icon in the browser URL bar and ensure Notifications are set to **Allow**.

### C. Concurrency or Rate Limiting Spike
- **Symptom**: Google returns `429 Too Many Requests`.
- **Fix**:
  1. Reduce `GMAIL_SYNC_CONCURRENCY` to `1` or `2`.
  2. Increase `GMAIL_SYNC_INTERVAL_MINUTES` to `90` or `120`.
  3. The worker's exponential backoff will automatically throttle the affected connection.
