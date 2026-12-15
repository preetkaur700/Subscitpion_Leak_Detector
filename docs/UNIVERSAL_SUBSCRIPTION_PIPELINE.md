# Universal Subscription Detection & Status Classification Pipeline – SubSense AI

## 1. Centralized Pipeline Flow

Every subscription/payment candidate from **Gmail**, **SMS**, **Uploaded Receipts (PDF/Image)**, **Manual Entries**, and **Provider Integrations** executes one common pipeline:

```text
Incoming Source Event (Gmail / SMS / Receipt / Manual / App Store)
  → Source Adapter Normalization (BaseSourceAdapter subclasses)
  → Transaction Extraction & Non-Subscription Noise Filtering
  → Merchant & Plan Identification (normalized_merchant, plan_name, provider_subscription_id)
  → Cross-Source Transaction Deduplication (findCrossSourceDuplicatePayment)
  → Subscription Matching vs. Multi-Plan Disambiguation (findMatchingSubscriptionRow)
  → Billing Cycle Resolution (resolveBillingCycle)
  → Universal Status Classification (evaluateSubscriptionStatus)
  → Priority-Ordered Renewal Calculation (calculateRenewalDate)
  → Evidence-Strength Reconciliation & MySQL Persistence (syncSubscriptionFromCandidate)
  → Authoritative Retrieval across Dashboard, Subscriptions, Analytics, Insights
```

## 2. Database Schema Extensions (Idempotent Migrations)

Added safely in `backend/src/config/db.js`:
- `subscriptions`: `provider_subscription_id`, `plan_name`, `renewal_type` (`confirmed` | `estimated` | `not_detected`), `sources_json`, `evidence_summary` (alongside `status_confidence`, `status_verified_at`, `status_evidence`, `cancellation_date`, `cancellation_evidence`, `first_detected_at`, `last_detected_at`, `historical_email_ids`).
- `payments`: `provider_subscription_id`, `renewal_type`.

## 3. Universal Status Classification Rules (`evaluateSubscriptionStatus`)

Authoritative statuses: **`ACTIVE` (`active`)**, **`TRIAL` (`trial`)**, **`PAUSED` (`paused`)**, **`CANCELLED` (`cancelled`)**, **`EXPIRED` (`expired`)**, **`NEEDS_VERIFICATION` (`needs_verification`)**.
- **`upcoming` is never used as a subscription status.** Renewal proximity (`Renews in X days` / `Renewal date not detected`) is tracked separately.
- **No false Active assumptions:** Bare single payments with `unknown` cycle and no explicit recurring/activation signal, or unpaid renewal reminders with a future date but no charge/activation, stay `needs_verification`.
- **No false Cancelled assumptions:** Missing recent payments or failed follow-up charges never auto-cancel a subscription (`needs_verification`); cancellation requires explicit cancellation evidence or user confirmation.

## 4. Billing Cycle & Renewal Date Rules

- **Billing Cycle (`resolveBillingCycle`):** Supports `weekly`, `monthly`, `quarterly`, `half-yearly`, `yearly`, `custom`, `unknown`. Single charges with unspecified frequency stay **`unknown`** until recurring cadence (`>= 2` interval-consistent payments) or explicit evidence confirms a cycle.
- **Renewal Calculation (`calculateRenewalDate`):**
  1. Integrated provider schedule -> `confirmed`
  2. Explicit date parsed from email/SMS/receipt/manual entry -> `confirmed`
  3. Verified recurring cadence on an `active`/`trial` record computed in pure UTC (`addBillingCycleUtc`, clamping month-end days such as `Jan 31 -> Feb 28/29` and leap years `2024-02-29 -> 2025-02-28`) -> `estimated`
  4. Insufficient evidence (`unknown` cycle, cancelled, paused, expired, needs verification) -> `next_billing_date = null`, `renewal_type = "not_detected"`.

## 5. Cross-Source Deduplication & Multi-Plan Disambiguation

- Matching Gmail + SMS + Receipt transactions within `±2` days with identical `(user_id, normalized_merchant, amount, currency)` or matching `payment_id` link into `metadata.linked_sources` & `sources_json` without double-counting payments.
- Strength precedence (`manual (100)` > `app stores (95)` > `gmail (85)` > `receipt (78)` > `sms (68)`) prevents weaker conflicting values from overwriting stronger existing evidence while logging `metadata.source_conflicts`.
- Separate subscriptions from the same merchant are preserved whenever `provider_subscription_id`, explicit `plan_name`, or price tier differs significantly.
