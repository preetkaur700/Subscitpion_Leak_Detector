const { pool: db } = require("../config/db");
const { decrypt } = require("../utils/encryption");
const { fetchHistoricalSubscriptionEmails } = require("./gmailServices");
const { detectPayment } = require("./subscriptionDetector");
const { persistDetectedEmailPayment } = require("./gmailSyncService");
const { normalizeMerchantName } = require("../utils/merchantNormalizer");
const { getAccountPaymentFilter } = require("../utils/accountFilter");
const { getExchangeRates, convertAmount, normalizeCurrencyCode } = require("./fxService");
const { isQuotaError, isAuthRevokedError } = require("../utils/gmailErrors");
const { parseObject, withUserCorrections } = require("../utils/editAudit");
const { resolveBillingCycle, calculateRenewalDate, findMatchingSubscriptionRow } = require("./subscriptionPipelineService");

const ALLOWED_VERIFIED_STATUSES = new Set([
  "active",
  "cancelled",
  "expired",
  "paused",
  "previously_active",
]);
const activeHistoricalJobs = new Set();

function isExcludedUnpaidReminder(row = {}) {
  const payStatus = String(row.payment_status || "").toLowerCase().trim();
  const cat = String(row.category || "").toUpperCase().trim();
  const meta = parseJsonSafe(row.metadata, {}) || {};
  const reason = String(meta.classification_reason || "").toLowerCase().trim();
  return (
    payStatus === "unpaid" ||
    cat === "UNPAID" ||
    reason === "unconfirmed_reminder" ||
    reason === "invoice_unpaid"
  );
}

function getPlanDiscriminator(row = {}) {
  if (row.provider_subscription_id) {
    return `prov:${String(row.provider_subscription_id).trim().toLowerCase()}`;
  }
  const meta = parseJsonSafe(row.metadata, {}) || {};
  const plan = row.plan_name || meta.plan_name;
  if (plan && String(plan).trim()) {
    return `plan:${String(plan).trim().toLowerCase()}`;
  }
  const amt = Number(row.amount) || 0;
  const curr = String(row.currency || "INR").toUpperCase();
  if (amt > 0) {
    // Round slightly into price bucket so +/-5% tax variance matches same plan,
    // while distinct tiers (e.g. ₹119 vs ₹179 or $20 vs $200) remain separate!
    return `amt:${curr}:${Math.round(amt / 10) * 10}`;
  }
  return null;
}

function splitAndMatchEventsForSub(sub, candidateEvents = []) {
  const subDisc = getPlanDiscriminator(sub);
  const subProv = sub.provider_subscription_id ? String(sub.provider_subscription_id).trim() : null;
  const subMeta = parseJsonSafe(sub.metadata, {}) || {};
  const subPlan = (sub.plan_name || subMeta.plan_name)
    ? String(sub.plan_name || subMeta.plan_name).toLowerCase().trim()
    : null;
  const subAmount = Number(sub.amount) || 0;
  const subCurr = String(sub.currency || "INR").toUpperCase();

  return candidateEvents.filter((ev) => {
    if (isExcludedUnpaidReminder(ev)) return false;

    const evProv = ev.provider_subscription_id ? String(ev.provider_subscription_id).trim() : null;
    if (subProv && evProv) return subProv === evProv;

    const evMeta = parseJsonSafe(ev.metadata, {}) || {};
    const evPlan = (ev.plan_name || evMeta.plan_name)
      ? String(ev.plan_name || evMeta.plan_name).toLowerCase().trim()
      : null;
    if (subPlan && evPlan && subPlan !== evPlan) return false;

    const evAmt = Number(ev.amount) || 0;
    const evCurr = String(ev.currency || "INR").toUpperCase();
    // Lifecycle notices without positive amount (0-amount cancellation/expiry/pause notices) match if plan didn't conflict
    if (evAmt <= 0 || subAmount <= 0 || !subDisc) return true;
    if (evCurr !== subCurr) return false;

    const maxAmt = Math.max(evAmt, subAmount);
    return Math.abs(evAmt - subAmount) / maxAmt <= 0.2;
  });
}

function expectedBillingWindowDays(cycle) {
  const c = String(cycle || "monthly").toLowerCase();
  if (c.includes("week")) return 16;
  if (c.includes("quarter")) return 110;
  if (c.includes("half") || c.includes("semi") || c.includes("biannual")) return 205;
  if (c.includes("year") || c.includes("annual")) return 395;
  return 45;
}

function daysBetween(olderDate, newerDate = new Date()) {
  if (!olderDate) return null;
  const d1 = new Date(olderDate);
  const d2 = new Date(newerDate);
  if (Number.isNaN(d1.getTime()) || Number.isNaN(d2.getTime())) return null;
  return Math.max(0, Math.floor((d2.getTime() - d1.getTime()) / (1000 * 60 * 60 * 24)));
}

function formatIsoDateLabel(value) {
  if (!value) return null;
  const d = new Date(value);
  if (Number.isNaN(d.getTime())) return null;
  return d.toISOString().slice(0, 10);
}

function parseJsonSafe(raw, fallback = null) {
  if (raw === null || raw === undefined) return fallback;
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}

function describeEventSummary(event) {
  const meta = parseJsonSafe(event.metadata, {}) || {};
  if (meta.lifecycle_evidence) return String(meta.lifecycle_evidence);
  const ps = String(event.payment_status || "completed").toLowerCase();
  if (ps === "cancelled") return "Subscription cancellation confirmation";
  if (ps === "expired") return "Subscription or trial expired";
  if (ps === "paused") return "Subscription paused";
  if (ps === "trial") return "Free trial started";
  if (ps === "failed") return "Payment failed or declined";
  if (ps === "refunded") return "Payment refunded or reversed";
  if (ps === "unpaid") return "Renewal or payment reminder";
  return "Recurring subscription payment completed";
}

function describeEventType(event) {
  const ps = String(event.payment_status || "completed").toLowerCase();
  if (ps === "cancelled") return "cancellation_confirmation";
  if (ps === "expired") return "subscription_expired";
  if (ps === "paused") return "subscription_paused";
  if (ps === "trial") return "trial_started";
  if (ps === "failed") return "payment_failed";
  if (ps === "refunded") return "refunded";
  if (ps === "unpaid") return "renewal_notice";
  return "payment_completed";
}

/**
 * Pure, evidence-based historical subscription classifier.
 * Groups all events for a subscription merchant and determines authoritative status + evidence
 * WITHOUT ever assuming cancellation merely because payments stopped.
 */
function classifyHistoricalSubscription(events = [], existingSub = null, options = {}) {
  const now = options.now ? new Date(options.now) : new Date();
  const sorted = [...events]
    .filter((ev) => !isExcludedUnpaidReminder(ev))
    .sort((a, b) => {
      const da = new Date(a.payment_date || a.created_at || 0).getTime();
      const db = new Date(b.payment_date || b.created_at || 0).getTime();
      return da - db;
    });

  const subMeta = parseJsonSafe(existingSub?.metadata, {}) || {};
  const userCorrected = new Set(Array.isArray(subMeta.user_corrected_fields) ? subMeta.user_corrected_fields : []);

  const completedEvents = sorted.filter(
    (e) => String(e.payment_status || "completed").toLowerCase() === "completed"
  );
  const cancelledEvents = sorted.filter(
    (e) =>
      String(e.payment_status || "").toLowerCase() === "cancelled" ||
      String(e.subscription_status || "").toLowerCase() === "cancelled"
  );
  const expiredEvents = sorted.filter(
    (e) =>
      String(e.payment_status || "").toLowerCase() === "expired" ||
      String(e.subscription_status || "").toLowerCase() === "expired"
  );
  const pausedEvents = sorted.filter(
    (e) =>
      String(e.payment_status || "").toLowerCase() === "paused" ||
      String(e.subscription_status || "").toLowerCase() === "paused"
  );
  const trialEvents = sorted.filter(
    (e) => String(e.payment_status || "").toLowerCase() === "trial"
  );
  const failedEvents = sorted.filter(
    (e) => String(e.payment_status || "").toLowerCase() === "failed"
  );

  const latestEvent = sorted[sorted.length - 1] || null;
  const earliestEvent = sorted[0] || null;
  const latestCompleted = completedEvents[completedEvents.length - 1] || null;
  const latestCancel = cancelledEvents[cancelledEvents.length - 1] || null;
  const latestExpired = expiredEvents[expiredEvents.length - 1] || null;
  const latestPaused = pausedEvents[pausedEvents.length - 1] || null;
  const latestTrial = trialEvents[trialEvents.length - 1] || null;
  const latestFailed = failedEvents[failedEvents.length - 1] || null;

  const firstDetectedAt =
    subMeta.subscription_start_date ||
    existingSub?.first_detected_at ||
    earliestEvent?.payment_date ||
    earliestEvent?.created_at ||
    existingSub?.created_at ||
    null;

  const lastPaymentDate =
    latestCompleted?.payment_date ||
    latestCompleted?.created_at ||
    existingSub?.last_payment_date ||
    null;

  const lastDetectedAt =
    latestEvent?.payment_date ||
    latestEvent?.created_at ||
    existingSub?.last_detected_at ||
    lastPaymentDate ||
    null;

  const cycleResolution = resolveBillingCycle({
    explicitCycle: userCorrected.has("billing_cycle") ? existingSub?.billing_cycle : latestCompleted?.billing_cycle || existingSub?.billing_cycle || latestEvent?.billing_cycle,
    events: completedEvents,
  });
  const billingCycle = cycleResolution.billing_cycle;
  const latestExplicitRenewal = latestCompleted?.renewal_type === "confirmed" ? latestCompleted?.next_billing_date : null;
  const nextBillingDate = latestExplicitRenewal || existingSub?.next_billing_date || null;

  const lastCompletedTime = latestCompleted
    ? new Date(latestCompleted.payment_date || latestCompleted.created_at).getTime()
    : 0;
  const latestCancelTime = latestCancel
    ? new Date(latestCancel.payment_date || latestCancel.created_at).getTime()
    : 0;
  const latestExpiredTime = latestExpired
    ? new Date(latestExpired.payment_date || latestExpired.created_at).getTime()
    : 0;
  const latestPausedTime = latestPaused
    ? new Date(latestPaused.payment_date || latestPaused.created_at).getTime()
    : 0;
  const latestFailedTime = latestFailed
    ? new Date(latestFailed.payment_date || latestFailed.created_at).getTime()
    : 0;

  let status = "needs_verification";
  let statusConfidence = 55;
  const statusEvidence = [];
  let cancellationDate = existingSub?.cancellation_date || null;
  let cancellationEvidence = existingSub?.cancellation_evidence || null;
  let potentiallyForgotten = false;

  const existingStatus = String(existingSub?.status || "").toLowerCase();
  const hasManualVerification =
    Boolean(existingSub?.status_verified_at) ||
    ((userCorrected.has("status") || userCorrected.has("subscription_status")) &&
      ALLOWED_VERIFIED_STATUSES.has(existingStatus));

  if (hasManualVerification && ALLOWED_VERIFIED_STATUSES.has(existingStatus)) {
    status = existingStatus;
    statusConfidence = 100;
    statusEvidence.push(
      `Status confirmed as "${existingStatus}" by user verification${
        existingSub?.status_verified_at ? ` on ${formatIsoDateLabel(existingSub.status_verified_at)}` : ""
      }`
    );
    if (status === "cancelled" && !cancellationEvidence) {
      cancellationEvidence = "Manually marked cancelled by user";
      cancellationDate = cancellationDate || existingSub?.status_verified_at || now;
    }
  } else if (latestCancel && latestCancelTime >= lastCompletedTime) {
    status = "cancelled";
    statusConfidence = 96;
    cancellationDate = latestCancel.payment_date || latestCancel.created_at || cancellationDate;
    cancellationEvidence = describeEventSummary(latestCancel);
    statusEvidence.push(
      `Cancellation confirmation detected on ${formatIsoDateLabel(cancellationDate) || "record"}`
    );
    if (completedEvents.length > 0) {
      statusEvidence.push(`Preceded by ${completedEvents.length} completed payment(s)`);
    }
  } else if (latestExpired && latestExpiredTime >= lastCompletedTime) {
    status = "expired";
    statusConfidence = 92;
    statusEvidence.push(
      `${describeEventSummary(latestExpired)} on ${
        formatIsoDateLabel(latestExpired.payment_date || latestExpired.created_at) || "record"
      }`
    );
  } else if (latestPaused && latestPausedTime >= lastCompletedTime) {
    status = "paused";
    statusConfidence = 90;
    statusEvidence.push(
      `Subscription pause confirmation detected on ${
        formatIsoDateLabel(latestPaused.payment_date || latestPaused.created_at) || "record"
      }`
    );
  } else if (completedEvents.length === 0 && latestTrial) {
    const trialDaysAgo = daysBetween(latestTrial.payment_date || latestTrial.created_at, now);
    if (trialDaysAgo !== null && trialDaysAgo <= 45) {
      status = "trial";
      statusConfidence = 82;
      statusEvidence.push(
        `Trial activation detected ${trialDaysAgo} day(s) ago with no paid charge yet`
      );
    } else {
      status = "needs_verification";
      statusConfidence = 58;
      statusEvidence.push(
        `Trial detected on ${
          formatIsoDateLabel(latestTrial.payment_date || latestTrial.created_at) || "record"
        } with no conversion or expiry confirmation`
      );
      potentiallyForgotten = true;
    }
  } else if (completedEvents.length > 0 || (existingSub && existingStatus === "active" && existingSub.source === "manual")) {
    const refPaymentDate = lastPaymentDate || existingSub?.last_payment_date || existingSub?.created_at;
    const daysSinceLastPay = daysBetween(refPaymentDate, now);
    const windowDays = expectedBillingWindowDays(billingCycle);
    const nextRenewalDays = nextBillingDate ? daysBetween(now, nextBillingDate) : null;
    const hasFutureRenewal = nextBillingDate && new Date(nextBillingDate).getTime() >= now.getTime() - 3 * 86400000;

    if (latestFailed && latestFailedTime > lastCompletedTime) {
      status = "needs_verification";
      statusConfidence = 62;
      potentiallyForgotten = daysSinceLastPay !== null && daysSinceLastPay >= 45;
      statusEvidence.push(
        `Payment failure detected on ${formatIsoDateLabel(latestFailed.payment_date || latestFailed.created_at)} after last payment`
      );
      statusEvidence.push("No explicit cancellation notice found; verify if subscription is still active");
    } else if (
      (daysSinceLastPay !== null && daysSinceLastPay <= windowDays) ||
      (hasFutureRenewal && (daysSinceLastPay === null || daysSinceLastPay <= windowDays + 14))
    ) {
      status = "active";
      statusConfidence = 94;
      statusEvidence.push(
        daysSinceLastPay !== null
          ? `Recent payment detected ${daysSinceLastPay} day(s) ago (${formatIsoDateLabel(refPaymentDate)}), within ${billingCycle} cycle`
          : `Active renewal schedule detected`
      );
      if (nextRenewalDays !== null && hasFutureRenewal) {
        statusEvidence.push(`Next expected billing date: ${formatIsoDateLabel(nextBillingDate)}`);
      }
    } else {
      status = "needs_verification";
      statusConfidence = 55;
      potentiallyForgotten = daysSinceLastPay === null || daysSinceLastPay >= 60;
      statusEvidence.push(
        daysSinceLastPay !== null
          ? `Last payment detected ${daysSinceLastPay} day(s) ago (${formatIsoDateLabel(refPaymentDate)})`
          : "Historical payment activity detected without recent charge"
      );
      statusEvidence.push(
        "No recent payment email and no cancellation confirmation found — cannot assume cancelled"
      );
    }
  } else {
    status = "needs_verification";
    statusConfidence = 50;
    statusEvidence.push("Historical subscription signal found without enough confirmation details");
  }

  const emailIdSet = new Set();
  for (const ev of sorted) {
    if (ev.email_id) emailIdSet.add(ev.email_id);
  }
  if (existingSub?.last_email_id) emailIdSet.add(existingSub.last_email_id);

  const timeline = sorted.map((ev) => ({
    id: ev.id || null,
    event_type: describeEventType(ev),
    summary: describeEventSummary(ev),
    date: ev.payment_date || ev.created_at || null,
    amount: Number(ev.amount) || 0,
    currency: ev.currency || existingSub?.currency || "INR",
    payment_status: ev.payment_status || "completed",
    source: ev.source || existingSub?.source || "gmail",
    email_id: ev.email_id || null,
    gmail_account_email: ev.gmail_account_email || existingSub?.gmail_account_email || null,
  }));

  const latestAmountEvent = [...completedEvents].reverse()[0] || [...sorted].reverse()[0];
  const primaryAmount = Number(existingSub?.amount || latestAmountEvent?.amount || 0);
  const primaryCurrency = existingSub?.currency || latestAmountEvent?.currency || "INR";

  const firstSuccessfulPaymentDate =
    completedEvents[0]?.payment_date || completedEvents[0]?.created_at || null;

  const grossCompletedSpend = completedEvents.reduce(
    (sum, ev) => sum + (Number(ev.amount) || 0),
    0
  );

  // Subtract standalone unflipped refunds without double-subtracting charges
  // whose original payment row was already switched to payment_status='refunded'
  const flippedOriginalIds = new Set(
    sorted
      .filter((e) => {
        const ps = String(e.payment_status || "").toLowerCase();
        const m = parseJsonSafe(e.metadata, {}) || {};
        return ps === "refunded" && m.original_payment_status === "completed";
      })
      .map((e) => Number(e.id))
      .filter(Boolean)
  );
  const standaloneRefundSpend = sorted
    .filter((e) => {
      if (String(e.payment_status || "").toLowerCase() !== "refunded") return false;
      const m = parseJsonSafe(e.metadata, {}) || {};
      if (m.related_payment_id && flippedOriginalIds.has(Number(m.related_payment_id))) {
        return false;
      }
      if (flippedOriginalIds.has(Number(e.id))) return false;
      return true;
    })
    .reduce((sum, e) => sum + (Number(e.amount) || 0), 0);

  const originalSpend = Math.max(0, grossCompletedSpend - standaloneRefundSpend);
  const statusForRenewal = status === "active" ? "active" : status === "trial" ? "trial" : status;
  const renewal = userCorrected.has("next_billing_date") && existingSub?.next_billing_date
    ? { next_billing_date: existingSub.next_billing_date, renewal_type: existingSub.renewal_type || "confirmed", reason: "Preserved user-corrected renewal date." }
    : existingSub?.renewal_type === "confirmed" && existingSub?.next_billing_date
      ? { next_billing_date: existingSub.next_billing_date, renewal_type: "confirmed", reason: "Preserved explicitly confirmed renewal date." }
      : calculateRenewalDate({
          status: statusForRenewal,
          explicitRenewalDate: latestExplicitRenewal,
          lastPaymentDate,
          billingCycle,
          hasRecurringEvidence: completedEvents.length >= 2 || Boolean(latestCompleted?.payment_type === "subscription"),
          completedCount: completedEvents.length,
          source: existingSub?.source || latestCompleted?.source || "gmail",
        });

  return {
    status: status === "paused" ? "previously_active" : status,
    raw_status: status,
    status_confidence: statusConfidence,
    status_evidence: statusEvidence,
    first_detected_at: firstDetectedAt,
    first_successful_payment_date: firstSuccessfulPaymentDate,
    last_detected_at: lastDetectedAt,
    last_payment_date: lastPaymentDate,
    cancellation_date: cancellationDate,
    cancellation_evidence: cancellationEvidence,
    potentially_forgotten: potentiallyForgotten,
    billing_cycle: billingCycle,
    next_billing_date: renewal.next_billing_date,
    renewal_type: renewal.renewal_type,
    renewal_reason: renewal.reason,
    amount: primaryAmount,
    currency: primaryCurrency,
    completed_payments_count: completedEvents.length,
    total_events_count: sorted.length,
    gross_completed_original: Math.round((grossCompletedSpend + Number.EPSILON) * 100) / 100,
    refunded_original: Math.round((standaloneRefundSpend + Number.EPSILON) * 100) / 100,
    historical_spend_original: Math.round((originalSpend + Number.EPSILON) * 100) / 100,
    historical_email_ids: Array.from(emailIdSet).slice(-25),
    timeline,
  };
}

/**
 * Synchronizes unified `subscriptions` records from historical `payments` (including cancelled,
 * expired, paused, trial, and needs_verification groups) using strictly scoped merchant grouping.
 */
async function syncHistoricalSubscriptionsForConnection(userId, connectionId = null, gmailEmail = null) {
  const connConditions = ["user_id = ?"];
  const connParams = [userId];
  if (connectionId || gmailEmail) {
    connConditions.push("(gmail_connection_id = ? OR LOWER(gmail_account_email) = LOWER(?))");
    connParams.push(connectionId || 0, gmailEmail || "");
  }

  const [paymentRows] = await db.query(
    `SELECT *
     FROM payments
     WHERE ${connConditions.join(" AND ")}
       AND ignored_at IS NULL
       AND normalized_merchant IS NOT NULL
       AND normalized_merchant != ''
       AND normalized_merchant != 'unknown'
       AND payment_status != 'unpaid'
       AND UPPER(COALESCE(category, '')) != 'UNPAID'
       AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.classification_reason')), '') NOT IN ('unconfirmed_reminder', 'invoice_unpaid')
       AND (
         payment_type = 'subscription'
         OR category IN ('SUBSCRIPTION', 'CANCELLED', 'EXPIRED', 'PAUSED', 'REFUNDED')
         OR payment_status IN ('cancelled', 'expired', 'paused', 'refunded')
         OR (payment_status = 'failed' AND billing_cycle IS NOT NULL)
       )
     ORDER BY payment_date ASC, id ASC`,
    connParams
  );

  // Group events by (account_scope_key, normalized_merchant) and split distinct plans/tiers independently
  const merchantBuckets = new Map();
  for (const row of paymentRows) {
    if (isExcludedUnpaidReminder(row)) continue;
    const scopeKey = row.account_scope_key || "source:gmail";
    const mKey = `${scopeKey}|${row.normalized_merchant}`;
    if (!merchantBuckets.has(mKey)) merchantBuckets.set(mKey, []);
    merchantBuckets.get(mKey).push(row);
  }

  const grouped = new Map();
  for (const [mKey, rows] of merchantBuckets.entries()) {
    const planGroups = new Map();
    const unbucketedLifecycle = [];
    for (const r of rows) {
      const ps = String(r.payment_status || "").toLowerCase();
      const disc = getPlanDiscriminator(r);
      if (ps === "completed" || disc) {
        const gKey = `${mKey}|${disc || "default"}`;
        if (!planGroups.has(gKey)) planGroups.set(gKey, []);
        planGroups.get(gKey).push(r);
      } else {
        unbucketedLifecycle.push(r);
      }
    }
    const keys = [...planGroups.keys()];
    if (keys.length === 1 && unbucketedLifecycle.length) {
      planGroups.get(keys[0]).push(...unbucketedLifecycle);
    } else if (unbucketedLifecycle.length && keys.length > 1) {
      // Attach neutral lifecycle notice to latest group unless explicitly matched
      planGroups.get(keys[keys.length - 1]).push(...unbucketedLifecycle);
    }
    for (const [gKey, evs] of planGroups.entries()) {
      grouped.set(gKey, evs);
    }
  }

  let syncedCount = 0;

  for (const events of grouped.values()) {
    // STRICT ELIGIBILITY: Do NOT create or update historical subscriptions without >= 1 completed payment
    const completedWithMeta = events.filter((e) => String(e.payment_status || "").toLowerCase() === "completed");
    if (completedWithMeta.length === 0) continue;

    const sample = completedWithMeta[completedWithMeta.length - 1] || events[events.length - 1];
    const scopeKey = sample.account_scope_key || "source:gmail";
    const normMerchant = sample.normalized_merchant;

    const [existingRows] = await db.query(
      `SELECT *
       FROM subscriptions
       WHERE user_id = ?
         AND account_scope_key = ?
         AND normalized_merchant = ?
       ORDER BY id ASC`,
      [userId, scopeKey, normMerchant]
    );
    const existingSub = findMatchingSubscriptionRow({
      ...sample,
      plan_name: sample.plan_name || parseJsonSafe(sample.metadata, {})?.plan_name || null,
      normalized_merchant: normMerchant,
    }, existingRows);
    const classified = classifyHistoricalSubscription(events, existingSub);
    const existingMetaForCorrections = parseJsonSafe(existingSub?.metadata, {}) || {};
    const correctedFields = new Set(Array.isArray(existingMetaForCorrections.user_corrected_fields) ? existingMetaForCorrections.user_corrected_fields : []);
    const persistedStatus = correctedFields.has("status") || correctedFields.has("subscription_status") || existingSub?.status_verified_at
      ? existingSub.status
      : classified.status;
    const persistedStatusConfidence = correctedFields.has("status") || correctedFields.has("subscription_status") || existingSub?.status_verified_at
      ? existingSub.status_confidence || 100
      : classified.status_confidence;
    const persistedStatusEvidence = correctedFields.has("status") || correctedFields.has("subscription_status") || existingSub?.status_verified_at
      ? parseJsonSafe(existingSub.status_evidence, classified.status_evidence)
      : classified.status_evidence;
    const persistedBillingCycle = correctedFields.has("billing_cycle") ? existingSub.billing_cycle : classified.billing_cycle;
    const persistedRenewalDate = correctedFields.has("next_billing_date") ? existingSub.next_billing_date : classified.next_billing_date;
    const persistedRenewalType = correctedFields.has("next_billing_date") ? existingSub.renewal_type : classified.renewal_type;
    const canonicalRow = completedWithMeta[completedWithMeta.length - 1] || sample;
    const mergedMeta = {
      ...(parseJsonSafe(existingSub?.metadata, {}) || {}),
      ...(parseJsonSafe(canonicalRow.metadata, {}) || {}),
      user_corrected_fields: existingMetaForCorrections.user_corrected_fields || [],
      historical_recovery: true,
    };

    if (existingSub) {
      await db.query(
        `UPDATE subscriptions
         SET status = ?,
             billing_cycle = ?,
             renewal_type = ?,
             historical_source = COALESCE(historical_source, 'gmail_historical_scan'),
             first_detected_at = COALESCE(?, first_detected_at),
             last_detected_at = COALESCE(?, last_detected_at),
             last_payment_date = COALESCE(?, last_payment_date),
             next_billing_date = ?,
             cancellation_date = COALESCE(?, cancellation_date),
             cancellation_evidence = COALESCE(?, cancellation_evidence),
             status_confidence = ?,
             status_evidence = ?,
             historical_email_ids = ?,
             metadata = ?,
             updated_at = NOW()
         WHERE id = ? AND user_id = ?`,
        [
          persistedStatus,
          persistedBillingCycle || "unknown",
          persistedRenewalType || "not_detected",
          classified.first_detected_at ? new Date(classified.first_detected_at) : null,
          classified.last_detected_at ? new Date(classified.last_detected_at) : null,
          classified.last_payment_date ? new Date(classified.last_payment_date) : null,
          persistedRenewalDate ? formatIsoDateLabel(persistedRenewalDate) : null,
          classified.cancellation_date ? new Date(classified.cancellation_date) : null,
          classified.cancellation_evidence,
          persistedStatusConfidence,
          JSON.stringify(persistedStatusEvidence),
          JSON.stringify(classified.historical_email_ids),
          JSON.stringify(mergedMeta),
          existingSub.id,
          userId,
        ]
      );
    } else {
      await db.query(
        `INSERT INTO subscriptions (
           user_id, service_name, normalized_merchant, amount, currency, billing_cycle,
           next_billing_date, renewal_type, status, source, source_id, gmail_account_email, gmail_connection_id,
           last_payment_date, last_payment_id, last_email_id, category, confidence, metadata,
           historical_source, first_detected_at, last_detected_at, cancellation_date,
           cancellation_evidence, status_confidence, status_evidence, historical_email_ids
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SUBSCRIPTION', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          userId,
          canonicalRow.service_name,
          normMerchant,
          classified.amount,
          classified.currency,
          classified.billing_cycle || "unknown",
          classified.next_billing_date ? formatIsoDateLabel(classified.next_billing_date) : null,
          classified.renewal_type || "not_detected",
          classified.status,
          canonicalRow.source || "gmail",
          canonicalRow.source_id || canonicalRow.email_id || `hist_${canonicalRow.id}`,
          canonicalRow.gmail_account_email || gmailEmail || null,
          canonicalRow.gmail_connection_id || connectionId || null,
          classified.last_payment_date ? new Date(classified.last_payment_date) : null,
          canonicalRow.payment_id || null,
          canonicalRow.email_id || null,
          canonicalRow.confidence || 85,
          JSON.stringify(mergedMeta),
          "gmail_historical_scan",
          classified.first_detected_at ? new Date(classified.first_detected_at) : null,
          classified.last_detected_at ? new Date(classified.last_detected_at) : null,
          classified.cancellation_date ? new Date(classified.cancellation_date) : null,
          classified.cancellation_evidence,
          classified.status_confidence,
          JSON.stringify(classified.status_evidence),
          JSON.stringify(classified.historical_email_ids),
        ]
      );
    }

    syncedCount += 1;
  }

  return syncedCount;
}

/**
 * Runs a historical Gmail scan for one connection inside an async job record.
 */
async function executeHistoricalScanJob(jobId, userId, connections, options = {}) {
  if (activeHistoricalJobs.has(jobId)) return;
  activeHistoricalJobs.add(jobId);

  try {
    await db.query(
      "UPDATE historical_scan_jobs SET status = 'running', started_at = UTC_TIMESTAMP(), error_code = NULL, error_message = NULL WHERE id = ?",
      [jobId]
    );

    let totalScanned = 0;
    let totalCandidates = 0;
    let totalNewPayments = 0;
    let totalMatchedSubs = 0;

    for (const conn of connections) {
      if (!conn.refresh_token_encrypted) continue;
      const refreshToken = decrypt(conn.refresh_token_encrypted);

      const [existingRows] = await db.query(
        `SELECT email_id FROM payments
         WHERE user_id = ?
           AND (gmail_connection_id = ? OR (gmail_connection_id IS NULL AND LOWER(gmail_account_email) = LOWER(?)))
           AND email_id IS NOT NULL
           AND payment_status IN ('completed', 'refunded', 'cancelled', 'expired', 'paused')`,
        [userId, conn.id, conn.email]
      );
      const existingEmailIds = new Set(existingRows.map((r) => r.email_id));

      const scanResult = await fetchHistoricalSubscriptionEmails(refreshToken, {
        lookbackMonths: options.lookbackMonths || 24,
        afterDate: options.afterDate,
        beforeDate: options.beforeDate,
        maxResults: options.maxResults || 350,
        existingEmailIds,
        onProgress: async (prog) => {
          await db.query(
            "UPDATE historical_scan_jobs SET scanned_emails = ?, total_candidates = ? WHERE id = ?",
            [totalScanned + (prog.scannedCount || 0), totalCandidates + (prog.totalCandidates || 0), jobId]
          );
        },
      });

      totalCandidates += scanResult.totalCandidates || 0;
      totalScanned += scanResult.emails.length;

      const detected = scanResult.emails.map(detectPayment).filter(Boolean);
      for (const payment of detected) {
        const outcome = await persistDetectedEmailPayment(
          userId,
          conn.email,
          conn.id,
          payment,
          "gmail_historical_recovery"
        );
        if (outcome.inserted) totalNewPayments += 1;
      }

      const synced = await syncHistoricalSubscriptionsForConnection(userId, conn.id, conn.email);
      totalMatchedSubs += synced;
    }

    // Also include existing non-Gmail subscriptions in match tally
    if (connections.length === 0) {
      totalMatchedSubs = await syncHistoricalSubscriptionsForConnection(userId, null, null);
    }

    await db.query(
      `UPDATE historical_scan_jobs
       SET status = 'completed',
           scanned_emails = ?,
           total_candidates = ?,
           matched_subscriptions = ?,
           new_payments_found = ?,
           completed_at = UTC_TIMESTAMP()
       WHERE id = ?`,
      [totalScanned, totalCandidates, totalMatchedSubs, totalNewPayments, jobId]
    );
  } catch (err) {
    const isQuota = isQuotaError(err);
    const isAuth = isAuthRevokedError(err);
    const errCode = isAuth ? "AUTH_EXPIRED" : isQuota ? "QUOTA_EXCEEDED" : "SCAN_FAILED";
    const safeMsg = isAuth
      ? "Your Gmail authorization has expired. Please reconnect Gmail to run a historical scan."
      : isQuota
      ? "Gmail API rate limit reached. Please retry in a few minutes."
      : err.message || "Historical scan failed.";

    await db.query(
      `UPDATE historical_scan_jobs
       SET status = ?,
           error_code = ?,
           error_message = ?,
           completed_at = UTC_TIMESTAMP()
       WHERE id = ?`,
      [isQuota ? "rate_limited" : "failed", errCode, safeMsg, jobId]
    );
  } finally {
    activeHistoricalJobs.delete(jobId);
  }
}

/**
 * Starts or returns an active historical scan job without blocking the dashboard.
 */
async function startHistoricalScanJob(userId, options = {}) {
  const lookbackMonths = Math.min(Math.max(Number(options.lookbackMonths || 24), 1), 60);
  const account = options.account || options.email || null;
  const retryJobId = options.retryJobId ? Number(options.retryJobId) : null;

  // Locate target Gmail connection(s) scoped strictly to userId
  let connQuery = `SELECT id, user_id, email, refresh_token_encrypted, sync_status
                   FROM gmail_connections
                   WHERE user_id = ? AND (sync_status != 'disconnected' OR sync_status IS NULL)`;
  const connParams = [userId];
  if (account && account !== "all") {
    connQuery += " AND LOWER(email) = LOWER(?)";
    connParams.push(account);
  } else if (!account) {
    connQuery += " AND is_active = 1";
  }
  connQuery += " ORDER BY is_active DESC, id ASC";

  const [connections] = await db.query(connQuery, connParams);
  if (!connections.length) {
    return {
      success: false,
      code: "NOT_CONNECTED",
      message: "Connect a Gmail account first to run historical subscription recovery.",
    };
  }

  const expiredConn = connections.find((c) => c.sync_status === "auth_expired" || !c.refresh_token_encrypted);
  if (expiredConn && connections.length === 1) {
    return {
      success: false,
      code: "AUTH_EXPIRED",
      email: expiredConn.email,
      message: "Gmail authorization expired. Please reconnect your account to scan history.",
    };
  }

  const validConns = connections.filter((c) => c.sync_status !== "auth_expired" && c.refresh_token_encrypted);
  const primaryConn = validConns[0] || connections[0];

  // Prevent duplicate concurrent scan jobs for this user/connection
  const [runningJobs] = await db.query(
    `SELECT *
     FROM historical_scan_jobs
     WHERE user_id = ?
       AND status IN ('queued', 'running')
       AND updated_at >= DATE_SUB(UTC_TIMESTAMP(), INTERVAL 10 MINUTE)
     ORDER BY id DESC
     LIMIT 1`,
    [userId]
  );

  if (runningJobs.length) {
    return {
      success: true,
      already_running: true,
      job: runningJobs[0],
    };
  }

  const endDate = new Date();
  const startDate = new Date();
  startDate.setUTCMonth(startDate.getUTCMonth() - lookbackMonths);

  let retryCount = 0;
  if (retryJobId) {
    const [prevJobs] = await db.query(
      "SELECT retry_count FROM historical_scan_jobs WHERE id = ? AND user_id = ?",
      [retryJobId, userId]
    );
    retryCount = (prevJobs[0]?.retry_count || 0) + 1;
  }

  const [insertRes] = await db.query(
    `INSERT INTO historical_scan_jobs (
       user_id, gmail_connection_id, account_email, lookback_months,
       scan_start_date, scan_end_date, status, retry_count
     )
     VALUES (?, ?, ?, ?, ?, ?, 'queued', ?)`,
    [
      userId,
      account === "all" ? null : primaryConn.id,
      account === "all" ? "all" : primaryConn.email,
      lookbackMonths,
      formatIsoDateLabel(startDate),
      formatIsoDateLabel(endDate),
      retryCount,
    ]
  );

  const jobId = insertRes.insertId;

  if (options.waitForCompletion) {
    await executeHistoricalScanJob(jobId, userId, validConns, { ...options, lookbackMonths });
  } else {
    setImmediate(() => {
      executeHistoricalScanJob(jobId, userId, validConns, { ...options, lookbackMonths }).catch((err) => {
        console.error("[historicalRecovery] Background scan error:", err.message);
      });
    });
  }

  const [jobRows] = await db.query("SELECT * FROM historical_scan_jobs WHERE id = ?", [jobId]);
  return {
    success: true,
    already_running: false,
    job: jobRows[0],
  };
}

/**
 * Retrieves status of the requested or latest historical scan job for the user.
 */
async function getHistoricalScanStatus(userId, jobId = null) {
  let rows;
  if (jobId) {
    [rows] = await db.query(
      "SELECT * FROM historical_scan_jobs WHERE id = ? AND user_id = ? LIMIT 1",
      [jobId, userId]
    );
  } else {
    [rows] = await db.query(
      "SELECT * FROM historical_scan_jobs WHERE user_id = ? ORDER BY id DESC LIMIT 1",
      [userId]
    );
  }
  return rows[0] || null;
}

/**
 * Builds the complete Historical Subscription Recovery report and analytics for the user,
 * strictly isolated by user_id and selected account.
 */
async function getHistoricalRecoveryReport(userId, options = {}) {
  const accountFilter = await getAccountPaymentFilter(userId, options.account);
  if (accountFilter.invalidAccount) {
    const err = new Error("Selected Gmail account is not connected to this user.");
    err.status = 404;
    throw err;
  }

  // Ensure existing historical payment series are reflected in subscriptions
  await syncHistoricalSubscriptionsForConnection(userId, null, null);

  const [userRows] = await db.query("SELECT base_currency FROM users WHERE id = ?", [userId]);
  const baseCurrency =
    normalizeCurrencyCode(options.baseCurrency || userRows[0]?.base_currency || "INR") || "INR";
  const fxResult = await getExchangeRates(baseCurrency, userId);

  const subWhere = accountFilter.subscriptionWhereClause.replace(
    /\b(user_id|source|gmail_connection_id|gmail_account_email)\b/g,
    "subscriptions.$1"
  );

  const [subRows] = await db.query(
    `SELECT subscriptions.*
     FROM subscriptions
     WHERE ${subWhere}
       AND EXISTS (
         SELECT 1
         FROM payments p_chk
         WHERE p_chk.user_id = subscriptions.user_id
           AND p_chk.ignored_at IS NULL
           AND p_chk.payment_status = 'completed'
           AND UPPER(COALESCE(p_chk.category, '')) != 'UNPAID'
           AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(p_chk.metadata, '$.classification_reason')), '') NOT IN ('unconfirmed_reminder', 'invoice_unpaid')
           AND p_chk.normalized_merchant COLLATE utf8mb4_unicode_ci = subscriptions.normalized_merchant COLLATE utf8mb4_unicode_ci
           AND p_chk.account_scope_key COLLATE utf8mb4_unicode_ci = subscriptions.account_scope_key COLLATE utf8mb4_unicode_ci
       )
     ORDER BY COALESCE(subscriptions.last_payment_date, subscriptions.last_detected_at, subscriptions.created_at) DESC`,
    accountFilter.subscriptionParams
  );

  const payWhere = accountFilter.whereClause.replace(
    /\b(user_id|source|gmail_connection_id|gmail_account_email|ignored_at)\b/g,
    "payments.$1"
  );

  const [paymentRows] = await db.query(
    `SELECT *
     FROM payments
     WHERE ${payWhere}
       AND payment_status != 'unpaid'
       AND UPPER(COALESCE(category, '')) != 'UNPAID'
       AND COALESCE(JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.classification_reason')), '') NOT IN ('unconfirmed_reminder', 'invoice_unpaid')
       AND (
         payment_type = 'subscription'
         OR category IN ('SUBSCRIPTION', 'CANCELLED', 'EXPIRED', 'PAUSED', 'REFUNDED')
         OR payment_status IN ('cancelled', 'expired', 'paused', 'refunded')
         OR (payment_status = 'failed' AND billing_cycle IS NOT NULL)
       )
     ORDER BY payment_date ASC, id ASC`,
    accountFilter.params
  );

  const eventsByKey = new Map();
  for (const p of paymentRows) {
    if (isExcludedUnpaidReminder(p)) continue;
    const key = `${p.account_scope_key || "source:gmail"}|${p.normalized_merchant || normalizeMerchantName(p.service_name)}`;
    if (!eventsByKey.has(key)) eventsByKey.set(key, []);
    eventsByKey.get(key).push(p);
  }

  const now = new Date();
  const oneYearAgo = new Date(now);
  oneYearAgo.setUTCFullYear(oneYearAgo.getUTCFullYear() - 1);
  const currentMonthPrefix = now.toISOString().slice(0, 7);

  let totalHistoricalSpendBase = 0;
  let yearlyHistoricalSpendBase = 0;
  let monthlyHistoricalSpendBase = 0;

  const statusCounts = {
    total_discovered: 0,
    cancelled: 0,
    expired: 0,
    previously_active: 0,
    needs_verification: 0,
    potentially_forgotten: 0,
  };

  const subscriptions = [];
  const seenKeys = new Set();

  for (const sub of subRows) {
    if (isExcludedUnpaidReminder(sub)) continue;
    const scopeKey = sub.account_scope_key || `source:${String(sub.source || "manual").toLowerCase()}`;
    const normMerchant = sub.normalized_merchant || normalizeMerchantName(sub.service_name);
    const planDisc = getPlanDiscriminator(sub) || "default";
    const dedupKey = `${scopeKey}|${normMerchant}|${planDisc}`;

    // Deduplicate same-account same-plan rows while keeping multiple distinct plans on same merchant independent
    if (seenKeys.has(dedupKey)) continue;
    seenKeys.add(dedupKey);

    const merchantEvents = eventsByKey.get(`${scopeKey}|${normMerchant}`) || [];
    const events = splitAndMatchEventsForSub(sub, merchantEvents);
    const classified = classifyHistoricalSubscription(events, sub, { now });

    // STRICT ELIGIBILITY GATE:
    // 1. Must have >= 1 confirmed completed payment (never unpaid/failed/pending/refund-only notices)
    if (classified.completed_payments_count < 1) continue;

    // 2. Past-only History Page: exclude currently Active subscriptions
    if (classified.status === "active") continue;

    // Calculate net historical spend in baseCurrency (completed minus standalone unflipped refunds)
    const flippedIds = new Set(
      events
        .filter((e) => {
          const ps = String(e.payment_status || "").toLowerCase();
          const m = parseJsonSafe(e.metadata, {}) || {};
          return ps === "refunded" && m.original_payment_status === "completed";
        })
        .map((e) => Number(e.id))
        .filter(Boolean)
    );

    let serviceGrossBase = 0;
    let serviceRefundBase = 0;
    let serviceYearlyBase = 0;
    let serviceMonthlyBase = 0;

    for (const ev of events) {
      const ps = String(ev.payment_status || "").toLowerCase();
      const amt = Number(ev.amount) || 0;
      const curr = normalizeCurrencyCode(ev.currency) || "INR";
      const conv = convertAmount(amt, curr, baseCurrency, fxResult?.rates);
      const val = conv.is_converted ? conv.converted_amount : (curr === baseCurrency ? amt : 0);

      if (ps === "completed") {
        serviceGrossBase += val;
        const evDate = ev.payment_date || ev.created_at;
        if (evDate) {
          const d = new Date(evDate);
          if (!Number.isNaN(d.getTime())) {
            if (d >= oneYearAgo) serviceYearlyBase += val;
            if (d.toISOString().slice(0, 7) === currentMonthPrefix) serviceMonthlyBase += val;
          }
        }
      } else if (ps === "refunded") {
        const m = parseJsonSafe(ev.metadata, {}) || {};
        const alreadyFlipped = flippedIds.has(Number(ev.id)) || (m.related_payment_id && flippedIds.has(Number(m.related_payment_id)));
        if (!alreadyFlipped) {
          serviceRefundBase += val;
        }
      }
    }

    const serviceNetBase = Math.max(0, serviceGrossBase - serviceRefundBase);
    totalHistoricalSpendBase += serviceNetBase;
    yearlyHistoricalSpendBase += Math.max(0, serviceYearlyBase - serviceRefundBase);
    monthlyHistoricalSpendBase += Math.max(0, serviceMonthlyBase - serviceRefundBase);

    const amountConv = convertAmount(
      classified.amount,
      normalizeCurrencyCode(classified.currency) || "INR",
      baseCurrency,
      fxResult?.rates
    );

    statusCounts.total_discovered += 1;
    if (statusCounts[classified.status] !== undefined) {
      statusCounts[classified.status] += 1;
    }
    if (classified.potentially_forgotten) {
      statusCounts.potentially_forgotten += 1;
    }

    subscriptions.push({
      id: sub.id,
      service_name: sub.service_name,
      normalized_merchant: normMerchant,
      plan_name: sub.plan_name || parseJsonSafe(sub.metadata, {})?.plan_name || null,
      provider_subscription_id: sub.provider_subscription_id || null,
      amount: classified.amount,
      currency: classified.currency,
      converted_amount: amountConv.is_converted ? amountConv.converted_amount : null,
      base_currency: baseCurrency,
      billing_cycle: classified.billing_cycle,
      next_billing_date: null,
      status: classified.status,
      status_confidence: classified.status_confidence,
      status_evidence: classified.status_evidence,
      status_verified_at: sub.status_verified_at || null,
      first_detected_at: classified.first_detected_at,
      first_successful_payment_date: classified.first_successful_payment_date,
      last_detected_at: classified.last_detected_at,
      last_payment_date: classified.last_payment_date,
      cancellation_date: classified.cancellation_date,
      cancellation_evidence: classified.cancellation_evidence,
      potentially_forgotten: classified.potentially_forgotten,
      completed_payments_count: classified.completed_payments_count,
      total_events_count: classified.total_events_count,
      gross_completed_original: classified.gross_completed_original,
      refunded_original: classified.refunded_original,
      historical_spend_original: classified.historical_spend_original,
      historical_spend_base: Math.round((serviceNetBase + Number.EPSILON) * 100) / 100,
      net_completed_amount: Math.round((serviceNetBase + Number.EPSILON) * 100) / 100,
      refunded_amount_base: Math.round((serviceRefundBase + Number.EPSILON) * 100) / 100,
      source: sub.source || "gmail",
      gmail_account_email: sub.gmail_account_email || null,
      historical_source: sub.historical_source || "gmail_historical_scan",
      last_email_id: sub.last_email_id || classified.historical_email_ids[0] || null,
      timeline: classified.timeline,
    });
  }

  // Apply optional status filter after authoritative classification
  const statusFilter = options.status ? String(options.status).toLowerCase() : null;
  const filteredList =
    statusFilter && statusFilter !== "all"
      ? subscriptions.filter((s) => s.status === statusFilter)
      : subscriptions;

  const latestScan = await getHistoricalScanStatus(userId);

  return {
    summary: {
      ...statusCounts,
      base_currency: baseCurrency,
      total_historical_spend: Math.round((totalHistoricalSpendBase + Number.EPSILON) * 100) / 100,
      yearly_historical_spend: Math.round((yearlyHistoricalSpendBase + Number.EPSILON) * 100) / 100,
      monthly_historical_spend: Math.round((monthlyHistoricalSpendBase + Number.EPSILON) * 100) / 100,
    },
    subscriptions: filteredList,
    latest_scan: latestScan,
  };
}

/**
 * Manually verifies / updates a subscription's lifecycle status with audit trail & evidence.
 */
async function verifyHistoricalSubscriptionStatus(userId, subId, payload = {}) {
  const newStatus = String(payload.status || "").toLowerCase();
  if (!ALLOWED_VERIFIED_STATUSES.has(newStatus)) {
    const err = new Error("Choose a valid verification status (active, cancelled, expired, or paused).");
    err.status = 400;
    throw err;
  }

  const [rows] = await db.query(
    "SELECT * FROM subscriptions WHERE id = ? AND user_id = ? LIMIT 1",
    [subId, userId]
  );
  if (!rows.length) {
    const err = new Error("Subscription not found.");
    err.status = 404;
    throw err;
  }

  const sub = rows[0];
  const existingMeta = parseObject(sub.metadata);
  const verifiedAt = new Date();
  const nextMeta = withUserCorrections(existingMeta, { status: sub.status }, { status: newStatus });

  const existingEvidence = parseJsonSafe(sub.status_evidence, []);
  const evidenceArr = Array.isArray(existingEvidence) ? [...existingEvidence] : [];
  const note = payload.note ? String(payload.note).trim().slice(0, 240) : null;
  evidenceArr.unshift(
    note
      ? `Verified as "${newStatus}" by user: ${note}`
      : `Status manually confirmed as "${newStatus}" on ${formatIsoDateLabel(verifiedAt)}`
  );

  const cancellationDate =
    newStatus === "cancelled" ? sub.cancellation_date || verifiedAt : null;
  const cancellationEvidence =
    newStatus === "cancelled"
      ? sub.cancellation_evidence || note || "Marked cancelled by user confirmation"
      : sub.cancellation_evidence;

  await db.query(
    `UPDATE subscriptions
     SET status = ?,
         status_confidence = 100,
         status_verified_at = ?,
         status_evidence = ?,
         cancellation_date = ?,
         cancellation_evidence = ?,
         metadata = ?,
         updated_at = NOW()
     WHERE id = ? AND user_id = ?`,
    [
      newStatus,
      verifiedAt,
      JSON.stringify(evidenceArr.slice(0, 8)),
      cancellationDate,
      cancellationEvidence,
      JSON.stringify(nextMeta),
      subId,
      userId,
    ]
  );

  if (sub.source_id) {
    await db.query(
      `UPDATE payments
       SET subscription_status = ?
       WHERE user_id = ? AND source = ? AND source_id = ? AND payment_type = 'subscription'`,
      [newStatus, userId, sub.source, sub.source_id]
    );
  }

  return {
    success: true,
    id: sub.id,
    status: newStatus,
    status_confidence: 100,
    status_verified_at: verifiedAt.toISOString(),
    status_evidence: evidenceArr.slice(0, 8),
  };
}

module.exports = {
  classifyHistoricalSubscription,
  syncHistoricalSubscriptionsForConnection,
  startHistoricalScanJob,
  getHistoricalScanStatus,
  getHistoricalRecoveryReport,
  verifyHistoricalSubscriptionStatus,
  expectedBillingWindowDays,
};
