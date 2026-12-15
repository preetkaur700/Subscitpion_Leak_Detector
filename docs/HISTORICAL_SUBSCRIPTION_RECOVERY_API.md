# Historical Subscription Recovery – API & Architecture Documentation

## 1. Overview
The **Historical Subscription Recovery** module enables SubSense AI users to scan 12–24+ months of Gmail history, group multi-year subscription lifecycle emails under a single service timeline, track historical spending separately from active recurring commitments, and classify subscription status strictly from verifiable evidence.

**Key Design Principles:**
1. **Verified Payment Eligibility Only:** Historical Recovery strictly requires **at least one successfully completed payment** (`payment_status = 'completed'`). Unpaid billing/renewal reminders (`payment_status = 'unpaid'`, `category = 'UNPAID'`, `classification_reason = 'unconfirmed_reminder'`), failed-only, pending-only, refund-only, and zero-payment trial records are excluded.
2. **Past-Only Scope:** Currently `active` recurring subscriptions remain in Subscriptions Overview and are excluded from Historical Recovery. Allowed historical statuses are `cancelled`, `expired`, `previously_active` (formerly `paused`), and `needs_verification`.
3. **Evidence-Based Classification & Net Spend:** SubSense AI never assumes a subscription is `cancelled` solely because payments stopped. Without explicit cancellation/expiry evidence or manual user confirmation, stale paid subscriptions are marked `needs_verification` with transparent status evidence. Standalone refunds linked after completed charges are preserved in the timeline and deducted from net completed spending.

---

## 2. Database Schema & Migrations

Applied idempotently on startup in `backend/src/config/db.js`:

### `subscriptions` (Extended Columns)
| Column | Type | Purpose |
| :--- | :--- | :--- |
| `status` | `VARCHAR(30)` | Expanded to hold `active`, `cancelled`, `expired`, `paused`, `trial`, `needs_verification`, `upcoming`, `needs_review` |
| `historical_source` | `VARCHAR(64)` | Origin trace (e.g., `gmail_historical_scan`, `gmail_sync`, `manual`) |
| `first_detected_at` | `DATETIME` | Earliest lifecycle event timestamp observed for the subscription |
| `last_detected_at` | `DATETIME` | Latest lifecycle event timestamp observed for the subscription |
| `cancellation_date` | `DATETIME` | Explicit cancellation timestamp when cancellation evidence exists |
| `cancellation_evidence` | `TEXT` | Human-readable cancellation reason/confirmation note |
| `status_confidence` | `DECIMAL(5,2)` | Confidence score (`0.00` – `1.00`) supporting current status |
| `status_verified_at` | `DATETIME` | Timestamp of last user-confirmed status verification |
| `status_evidence` | `JSON` | Array of structured evidence notes explaining the assigned status |
| `historical_email_ids` | `JSON` | Deduplicated array of Gmail message IDs linked to this timeline |

### `historical_scan_jobs` (New Table)
Tracks asynchronous Gmail history scan jobs per authenticated user and prevents duplicate concurrent scans:
- `id` (PK), `user_id` (FK -> `users.id` `ON DELETE CASCADE`), `gmail_connection_id`, `account_email`
- `lookback_months` (default `24`), `scan_start_date`, `scan_end_date`
- `status` (`queued` | `running` | `completed` | `failed`)
- `scanned_emails`, `total_candidates`, `matched_subscriptions`, `new_payments_found`
- `retry_count`, `error_code` (`AUTH_EXPIRED` | `QUOTA_EXCEEDED` | `SCAN_FAILED`), `error_message`
- `started_at`, `completed_at`, `created_at`

---

## 3. REST API Endpoints

All endpoints require a valid JWT Bearer token (`Authorization: Bearer <token>`) and enforce strict `req.user.id` + Gmail account scoping (`accountFilter`).

### 3.1 `GET /api/subscriptions/historical`
Returns verified past historical subscription timelines (`>= 1` completed payment, excluding unpaid reminders and currently `active` subscriptions), evidence-based status classification, net historical spend metrics, and the latest background scan status.

**Query Parameters:**
- `account` (optional): Specific Gmail email address (`pardeep@gmail.com`) or `'all'`
- `status` (optional): Filter after classification (`all`, `cancelled`, `expired`, `previously_active`, `needs_verification`)
- `base_currency` / `currency` (optional): Target display currency (`INR`, `USD`, etc.)

**Response (`200 OK`):**
```json
{
  "summary": {
    "total_discovered": 5,
    "cancelled": 2,
    "expired": 1,
    "previously_active": 0,
    "needs_verification": 2,
    "potentially_forgotten": 2,
    "base_currency": "INR",
    "total_historical_spend": 14890.00,
    "yearly_historical_spend": 6400.00,
    "monthly_historical_spend": 799.00
  },
  "subscriptions": [
    {
      "id": 42,
      "service_name": "Netflix",
      "normalized_merchant": "netflix",
      "amount": 649,
      "currency": "INR",
      "converted_amount": 649,
      "base_currency": "INR",
      "billing_cycle": "monthly",
      "next_billing_date": null,
      "status": "needs_verification",
      "status_confidence": 0.45,
      "status_evidence": [
        "No payment or cancellation confirmation found since 2025-11-12.",
        "4 recurring payment(s) recorded without cancellation confirmation."
      ],
      "status_verified_at": null,
      "first_detected_at": "2025-07-12T10:00:00.000Z",
      "last_detected_at": "2025-11-12T10:00:00.000Z",
      "first_successful_payment_date": "2025-07-12T10:00:00.000Z",
      "last_successful_payment_date": "2025-11-12T10:00:00.000Z",
      "last_payment_date": "2025-11-12T10:00:00.000Z",
      "cancellation_date": null,
      "cancellation_evidence": null,
      "potentially_forgotten": true,
      "completed_payments_count": 4,
      "total_events_count": 4,
      "historical_spend_original": 2596,
      "historical_spend_base": 2596,
      "net_completed_amount": 2596,
      "refunded_amount_base": 0,
      "source": "gmail",
      "gmail_account_email": "user@gmail.com",
      "historical_source": "gmail_historical_scan",
      "last_email_id": "19abc123def",
      "timeline": [
        {
          "id": 101,
          "event_type": "payment_completed",
          "payment_status": "completed",
          "amount": 649,
          "currency": "INR",
          "date": "2025-11-12T10:00:00.000Z",
          "email_id": "19abc123def",
          "source": "gmail_historical_recovery",
          "summary": "Monthly auto-renewal payment"
        }
      ]
    }
  ],
  "latest_scan": {
    "id": 9,
    "status": "completed",
    "lookback_months": 24,
    "scanned_emails": 84,
    "total_candidates": 84,
    "matched_subscriptions": 6,
    "new_payments_found": 11
  }
}
```

> **Security Note:** Raw email bodies and OAuth tokens are never stored or returned in API responses; only Gmail message IDs (`email_id`) and normalized event summaries are exposed.

---

### 3.2 `POST /api/subscriptions/historical/scan`
Starts a non-blocking asynchronous Gmail history scan job. Prevents duplicate concurrent scans for the same user (returns `200 OK` with `already_running: true` if an active scan exists) and is rate-limited (`12` requests per `15` minutes).

**Request Body:**
```json
{
  "lookbackMonths": 24,
  "account": "user@gmail.com",
  "afterDate": null,
  "beforeDate": null,
  "retryJobId": null
}
```

**Responses:**
- `202 Accepted` (new background scan queued) or `200 OK` (already running):
  ```json
  {
    "success": true,
    "already_running": false,
    "job": {
      "id": 10,
      "status": "queued",
      "lookback_months": 24,
      "scanned_emails": 0,
      "total_candidates": 0
    }
  }
  ```
- `401 Unauthorized` (`code: "AUTH_EXPIRED"`): Connected Gmail refresh token expired/revoked.
- `409 Conflict` (`code: "NOT_CONNECTED"`): No active Gmail connection found for the user/account.

---

### 3.3 `GET /api/subscriptions/historical/scan/status`
Polls background scan progress.

**Query Parameters:**
- `jobId` (optional): Specific scan job ID; defaults to the user's latest job.

**Response (`200 OK`):**
```json
{
  "job": {
    "id": 10,
    "status": "running",
    "lookback_months": 24,
    "scanned_emails": 40,
    "total_candidates": 120,
    "matched_subscriptions": 0,
    "new_payments_found": 0,
    "error_code": null,
    "error_message": null
  }
}
```

---

### 3.4 `POST /api/subscriptions/historical/:id/verify`
Allows an authenticated user to verify or correct a recovered subscription's current status (`active`, `cancelled`, `expired`, or `paused`). Sets `user_corrected_fields` so future automated scans respect user verification.

**Request Body:**
```json
{
  "status": "cancelled",
  "note": "Cancelled directly in vendor billing portal."
}
```

**Responses:**
- `200 OK`: Updated subscription status, `status_verified_at`, and `status_evidence`.
- `400 Bad Request`: Invalid status value.
- `404 Not Found`: Subscription does not exist or belongs to another user.

---

### 3.5 `PUT /api/subscriptions/:id`
Existing subscription edit endpoint updated to also accept `needs_verification` and `trial` statuses alongside `active`, `upcoming`, `cancelled`, `expired`, `paused`, `needs_review`.

---

## 4. Evidence-Based Classification Rules

1. **User-Confirmed Override:** If `user_corrected_fields` includes `status` and `status_verified_at` exists, preserve user confirmation (`active`, `cancelled`, `expired`, or `paused`) unless a newer post-verification renewal occurs.
2. **Explicit Cancellation / Expiry:** If a `cancelled` event is the latest lifecycle event after the last completed payment (or explicitly confirms termination), classify as `cancelled` with `cancellation_date`. If a `trial`/`subscription` explicit expiry occurs after last payment, classify as `expired`.
3. **Explicit Pause:** Explicit pause confirmation newer than last renewal yields `paused`.
4. **Failed Payment After History:** Failed billing notice after prior completed payments marks status `needs_verification` (`confidence: 0.50`) rather than assuming cancellation.
5. **Active Window Check:** Completed payments whose most recent billing timestamp falls within the expected billing window (`<= 45d` monthly, `<= 16d` weekly, `<= 110d` quarterly, `<= 205d` half-yearly, `<= 395d` annual) classify as `active`.
6. **Gap Without Cancellation:** Prior completed payments older than the billing window with **no cancellation or expiry confirmation** always classify as `needs_verification` (and flag `potentially_forgotten: true`), prompting the user to inspect or confirm status.
