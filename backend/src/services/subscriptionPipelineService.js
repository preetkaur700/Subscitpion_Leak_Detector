/**
 * Universal Subscription Detection & Status Pipeline
 *
 * Centralized engine shared by ALL ingestion sources (Gmail, SMS, Receipt, Manual, Integrations)
 * to guarantee uniform:
 * - Billing cycle detection (Weekly / Monthly / Quarterly / Half-Yearly / Yearly / Custom / Unknown)
 * - Pure UTC month-end & leap-year renewal calculation (Confirmed / Estimated / Not detected)
 * - Authoritative 6-state status classification (ACTIVE, TRIAL, PAUSED, CANCELLED, EXPIRED, NEEDS_VERIFICATION)
 * - Evidence preservation without assuming "active" from a bare charge or "cancelled" from missing payments
 * - Cross-source transaction deduplication & multi-subscription-per-merchant disambiguation
 */

const crypto = require("crypto");
const { pool: db } = require("../config/db");
const { normalizeMerchantName } = require("../utils/merchantNormalizer");
const { formatCalendarDate } = require("../utils/dateUtils");
const { evaluateTransactionMatch, extractExternalRef } = require("../utils/crossSourceMatcher");

function diffCalendarDays(startIso, endIso) {
  if (!startIso || !endIso) return null;
  const d1 = new Date(`${startIso}T00:00:00Z`);
  const d2 = new Date(`${endIso}T00:00:00Z`);
  if (Number.isNaN(d1.getTime()) || Number.isNaN(d2.getTime())) return null;
  return Math.round((d2.getTime() - d1.getTime()) / 86400000);
}

const VALID_STATUSES = new Set([
  "active",
  "trial",
  "paused",
  "cancelled",
  "expired",
  "needs_verification",
]);

const VALID_CYCLES = new Set([
  "daily",
  "weekly",
  "monthly",
  "quarterly",
  "half-yearly",
  "yearly",
  "custom",
  "unknown",
]);

const SOURCE_STRENGTH = {
  manual: 100,
  apple_app_store: 95,
  google_play: 95,
  gmail: 85,
  gmail_historical_scan: 85,
  gmail_historical_recovery: 85,
  receipt: 78,
  sms: 68,
  unknown: 30,
};

function getSourceStrength(source = "unknown", confidence = 0) {
  const base = SOURCE_STRENGTH[String(source || "").toLowerCase()] || 50;
  const confBoost = Number.isFinite(Number(confidence)) ? Number(confidence) * 0.05 : 0;
  return base + confBoost;
}

function normalizeStatus(status) {
  const s = String(status || "").toLowerCase().trim();
  if (!s) return "needs_verification";
  if (s === "canceled") return "cancelled";
  if (s === "upcoming") return "active"; // Never store or emit 'upcoming' as a subscription status
  if (s === "inactive") return "paused";
  if (s === "needs_review" || s === "unknown" || s === "unverified") return "needs_verification";
  return VALID_STATUSES.has(s) ? s : "needs_verification";
}

function normalizeBillingCycle(rawCycle, textHint = "") {
  const combined = `${String(rawCycle || "")} ${String(textHint || "")}`.toLowerCase().trim();
  const direct = String(rawCycle || "").toLowerCase().trim();

  if (direct && ["weekly", "monthly", "quarterly", "half-yearly", "yearly", "daily", "custom", "unknown"].includes(direct)) {
    if (direct !== "unknown") return { cycle: direct, customDays: null };
  }

  if (/\b(half[- ]?yearly|semi[- ]?annual(?:ly)?|biannual(?:ly)?|bi[- ]?annual(?:ly)?|every\s+6\s+months?|6\s+months?)\b/i.test(combined)) {
    return { cycle: "half-yearly", customDays: null };
  }
  if (/\b(quarterly|every\s+quarter|per\s+quarter|every\s+3\s+months?|3\s+months?)\b/i.test(combined)) {
    return { cycle: "quarterly", customDays: null };
  }
  if (/\b(yearly|annually|annual|per\s+year|every\s+year|every\s+12\s+months?|12\s+months?|\/yr\b|\/year\b)\b/i.test(combined)) {
    return { cycle: "yearly", customDays: null };
  }
  if (/\b(monthly|per\s+month|every\s+month|month-to-month|\/mo\b|\/month\b)\b/i.test(combined)) {
    return { cycle: "monthly", customDays: null };
  }
  if (/\b(weekly|per\s+week|every\s+week|\/wk\b|\/week\b)\b/i.test(combined)) {
    return { cycle: "weekly", customDays: null };
  }
  if (/\b(daily|every\s+day|per\s+day)\b/i.test(combined)) {
    return { cycle: "daily", customDays: null };
  }

  // Custom interval detection: e.g. "every 14 days", "every 2 weeks", "every 45 days", "every 2 months"
  const customMatch = combined.match(/\bevery\s+(\d{1,3})\s*(days?|weeks?|months?|years?)\b/i);
  if (customMatch) {
    const count = Number(customMatch[1]);
    const unit = customMatch[2].toLowerCase();
    if (unit.startsWith("day")) {
      if (count === 1) return { cycle: "daily", customDays: 1 };
      if (count === 7) return { cycle: "weekly", customDays: 7 };
      if (count >= 28 && count <= 31) return { cycle: "monthly", customDays: count };
      if (count > 0) return { cycle: "custom", customDays: count };
    }
    if (unit.startsWith("week")) {
      if (count === 1) return { cycle: "weekly", customDays: 7 };
      return { cycle: "custom", customDays: count * 7 };
    }
    if (unit.startsWith("month")) {
      if (count === 1) return { cycle: "monthly", customDays: null };
      if (count === 3) return { cycle: "quarterly", customDays: null };
      if (count === 6) return { cycle: "half-yearly", customDays: null };
      if (count === 12) return { cycle: "yearly", customDays: null };
      return { cycle: "custom", customDays: count * 30 };
    }
    if (unit.startsWith("year")) {
      if (count === 1) return { cycle: "yearly", customDays: null };
      return { cycle: "custom", customDays: count * 365 };
    }
  }

  return { cycle: "unknown", customDays: null };
}

/**
 * Infers a reliable billing cycle ONLY when sufficient multi-payment history exists
 * (>= 2 completed payments with consistent interval). Single payment -> "unknown".
 */
function resolveBillingCycle({ explicitCycle = null, textHint = "", events = [], providerCycle = null } = {}) {
  const fromProvider = providerCycle ? normalizeBillingCycle(providerCycle) : { cycle: "unknown", customDays: null };
  if (fromProvider.cycle !== "unknown") {
    return { billing_cycle: fromProvider.cycle, custom_interval_days: fromProvider.customDays, cycle_source: "provider_schedule" };
  }

  const fromExplicit = normalizeBillingCycle(explicitCycle, textHint);
  if (fromExplicit.cycle !== "unknown") {
    return { billing_cycle: fromExplicit.cycle, custom_interval_days: fromExplicit.customDays, cycle_source: "explicit_text" };
  }

  // Analyze historical interval gaps across completed events
  const completedDates = events
    .filter((e) => String(e.payment_status || "completed").toLowerCase() === "completed")
    .map((e) => formatCalendarDate(e.payment_date || e.created_at, true))
    .filter(Boolean);
  const uniqueDays = [...new Set(completedDates)].sort();

  if (uniqueDays.length >= 2) {
    const gaps = [];
    for (let i = 1; i < uniqueDays.length; i++) {
      const diff = diffCalendarDays(uniqueDays[i - 1], uniqueDays[i]);
      if (diff !== null && diff > 0) gaps.push(diff);
    }
    if (gaps.length > 0) {
      const sortedGaps = [...gaps].sort((a, b) => a - b);
      const mid = Math.floor(sortedGaps.length / 2);
      const medianGap = sortedGaps.length % 2
        ? sortedGaps[mid]
        : (sortedGaps[mid - 1] + sortedGaps[mid]) / 2;
      const within = (target, tolerance) =>
        gaps.filter((gap) => Math.abs(gap - target) <= tolerance).length >= Math.ceil(gaps.length * 2 / 3);
      // Calendar billing drifts around month-end and leap years. A median with
      // limited outlier tolerance is more stable than comparing every gap to a mean.
      if (within(7, 2)) return { billing_cycle: "weekly", custom_interval_days: null, cycle_source: "historical_cadence" };
      if (within(30.44, 5)) return { billing_cycle: "monthly", custom_interval_days: null, cycle_source: "historical_cadence" };
      if (within(91.31, 8)) return { billing_cycle: "quarterly", custom_interval_days: null, cycle_source: "historical_cadence" };
      if (within(182.62, 10)) return { billing_cycle: "half-yearly", custom_interval_days: null, cycle_source: "historical_cadence" };
      if (within(365.25, 12)) return { billing_cycle: "yearly", custom_interval_days: null, cycle_source: "historical_cadence" };
      const customConsistent = gaps.length >= 2 && gaps.filter((gap) => Math.abs(gap - medianGap) <= Math.max(3, medianGap * 0.15)).length >= Math.ceil(gaps.length * 2 / 3);
      if (medianGap >= 10 && customConsistent) {
        return { billing_cycle: "custom", custom_interval_days: Math.round(medianGap), cycle_source: "historical_cadence" };
      }
    }
  }

  return { billing_cycle: "unknown", custom_interval_days: null, cycle_source: "insufficient_evidence" };
}

/**
 * Advances a YYYY-MM-DD calendar date by one billing cycle in pure UTC,
 * properly clamping month-end days (e.g., Jan 31 -> Feb 28 / Feb 29 leap year)
 * and leap-day annual steps (e.g., Feb 29, 2024 -> Feb 28, 2025).
 */
function addBillingCycleUtc(baseDateInput, cycle, customIntervalDays = null) {
  const iso = formatCalendarDate(baseDateInput, true);
  if (!iso || !cycle || cycle === "unknown") return null;

  const [year, month, day] = iso.split("-").map(Number);
  const d = new Date(Date.UTC(year, month - 1, day));
  if (Number.isNaN(d.getTime())) return null;

  const normalized = String(cycle).toLowerCase().trim();
  if (normalized === "daily") {
    d.setUTCDate(d.getUTCDate() + 1);
    return d.toISOString().slice(0, 10);
  }
  if (normalized === "weekly") {
    d.setUTCDate(d.getUTCDate() + 7);
    return d.toISOString().slice(0, 10);
  }
  if (normalized === "custom") {
    const stepDays = Number(customIntervalDays);
    if (!Number.isFinite(stepDays) || stepDays <= 0) return null;
    d.setUTCDate(d.getUTCDate() + Math.round(stepDays));
    return d.toISOString().slice(0, 10);
  }

  const monthOffsetMap = {
    monthly: 1,
    quarterly: 3,
    "half-yearly": 6,
    yearly: 12,
  };
  const monthsToAdd = monthOffsetMap[normalized];
  if (!monthsToAdd) return null;

  const totalMonths = month - 1 + monthsToAdd;
  const targetYear = year + Math.floor(totalMonths / 12);
  const targetMonth = totalMonths % 12;
  const lastDayOfTargetMonth = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
  const clampedDay = Math.min(day, lastDayOfTargetMonth);

  return new Date(Date.UTC(targetYear, targetMonth, clampedDay)).toISOString().slice(0, 10);
}

/**
 * Priority-ordered renewal date engine:
 * 1. Explicit provider schedule date -> confirmed
 * 2. Explicit date parsed from document (email / SMS / receipt / manual) -> confirmed
 * 3. Reliable historical cadence computation (ONLY if active/trial and cycle known) -> estimated
 * 4. Insufficient evidence / non-renewing status -> null + not_detected (never invented)
 */
function calculateRenewalDate({
  status,
  providerRenewalDate = null,
  explicitRenewalDate = null,
  lastPaymentDate = null,
  billingCycle = "unknown",
  customIntervalDays = null,
  hasRecurringEvidence = false,
  completedCount = 0,
  source = "gmail",
} = {}) {
  const normStatus = normalizeStatus(status);
  if (["cancelled", "expired", "paused", "needs_verification"].includes(normStatus)) {
    return {
      next_billing_date: null,
      renewal_type: "not_detected",
      reason: `Renewal not scheduled because status is ${normStatus}.`,
    };
  }

  const providerIso = providerRenewalDate ? formatCalendarDate(providerRenewalDate) : null;
  if (providerIso) {
    return {
      next_billing_date: providerIso,
      renewal_type: "confirmed",
      reason: "Confirmed by integrated provider subscription schedule.",
    };
  }

  const explicitIso = explicitRenewalDate ? formatCalendarDate(explicitRenewalDate) : null;
  if (explicitIso) {
    return {
      next_billing_date: explicitIso,
      renewal_type: "confirmed",
      reason: "Explicit renewal date stated in billing confirmation or user entry.",
    };
  }

  // Only estimate when status is active or trial AND cycle is known AND recurring evidence is present
  const cycleNorm = String(billingCycle || "unknown").toLowerCase();
  const eligibleToEstimate =
    cycleNorm !== "unknown" &&
    VALID_CYCLES.has(cycleNorm) &&
    lastPaymentDate &&
    (hasRecurringEvidence || completedCount >= 2 || source === "manual");

  if (eligibleToEstimate) {
    const estimatedIso = addBillingCycleUtc(lastPaymentDate, cycleNorm, customIntervalDays);
    if (estimatedIso) {
      return {
        next_billing_date: estimatedIso,
        renewal_type: "estimated",
        reason: `Estimated using verified ${cycleNorm} billing cycle from ${formatCalendarDate(lastPaymentDate, true)}.`,
      };
    }
  }

  return {
    next_billing_date: null,
    renewal_type: "not_detected",
    reason: "Insufficient explicit date or billing cycle history to determine renewal.",
  };
}

function expectedBillingWindowDays(cycle, customDays = null) {
  const c = String(cycle || "unknown").toLowerCase();
  if (c === "daily") return 5;
  if (c === "weekly") return 16;
  if (c === "quarterly") return 110;
  if (c === "half-yearly") return 205;
  if (c === "yearly") return 395;
  if (c === "custom" && Number(customDays) > 0) return Math.round(Number(customDays) * 1.4) + 7;
  if (c === "monthly") return 45;
  return 45;
}

function parseMetaSafe(raw) {
  if (!raw) return {};
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

/**
 * Centralized Universal Status Classification Engine.
 * Produces one of: 'active' | 'trial' | 'paused' | 'cancelled' | 'expired' | 'needs_verification'
 * along with confidence and plain-language evidence.
 */
function evaluateSubscriptionStatus(events = [], existingSub = null, options = {}) {
  const now = options.now ? new Date(options.now) : new Date();
  const sorted = [...events].sort((a, b) => {
    const da = new Date(a.payment_date || a.created_at || 0).getTime();
    const dbTime = new Date(b.payment_date || b.created_at || 0).getTime();
    return da - dbTime;
  });

  const subMeta = parseMetaSafe(existingSub?.metadata);
  const userCorrected = new Set(Array.isArray(subMeta.user_corrected_fields) ? subMeta.user_corrected_fields : []);

  const completedEvents = sorted.filter((e) => String(e.payment_status || "completed").toLowerCase() === "completed");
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
    (e) =>
      String(e.payment_status || "").toLowerCase() === "trial" ||
      String(e.subscription_status || "").toLowerCase() === "trial"
  );
  const failedEvents = sorted.filter((e) => String(e.payment_status || "").toLowerCase() === "failed");
  const mandateEvents = sorted.filter((e) => parseMetaSafe(e.metadata).has_mandate || parseMetaSafe(e.metadata).lifecycle_signal === "mandate_created");

  const latestCompleted = completedEvents[completedEvents.length - 1] || null;
  const latestCancel = cancelledEvents[cancelledEvents.length - 1] || null;
  const latestExpired = expiredEvents[expiredEvents.length - 1] || null;
  const latestPaused = pausedEvents[pausedEvents.length - 1] || null;
  const latestTrial = trialEvents[trialEvents.length - 1] || null;
  const latestFailed = failedEvents[failedEvents.length - 1] || null;
  const latestMandate = mandateEvents[mandateEvents.length - 1] || null;

  const toMs = (ev) => (ev ? new Date(ev.payment_date || ev.created_at || 0).getTime() : 0);
  const lastCompletedMs = toMs(latestCompleted);
  const latestCancelMs = toMs(latestCancel);
  const latestExpiredMs = toMs(latestExpired);
  const latestPausedMs = toMs(latestPaused);
  const latestFailedMs = toMs(latestFailed);
  const latestMandateMs = toMs(latestMandate);

  // Resolve cycle intelligently (Explicit -> Provider -> History -> 'unknown')
  const latestCompletedMeta = parseMetaSafe(latestCompleted?.metadata);
  const cycleResolution = resolveBillingCycle({
    explicitCycle:
      (userCorrected.has("billing_cycle") ? existingSub?.billing_cycle : null) ||
      latestCompleted?.billing_cycle ||
      existingSub?.billing_cycle ||
      sorted[sorted.length - 1]?.billing_cycle,
    textHint: `${latestCompletedMeta.classification_reason || ""} ${subMeta.classification_reason || ""}`,
    events: sorted,
    providerCycle: existingSub?.source === "google_play" || existingSub?.source === "apple_app_store" ? existingSub?.billing_cycle : null,
  });
  const billingCycle = cycleResolution.billing_cycle;
  const customIntervalDays = cycleResolution.custom_interval_days;

  const lastPaymentDate =
    latestCompleted?.payment_date ||
    latestCompleted?.created_at ||
    existingSub?.last_payment_date ||
    null;

  const existingStatus = existingSub?.status ? normalizeStatus(existingSub.status) : null;
  const hasManualVerification =
    Boolean(existingSub?.status_verified_at) ||
    ((userCorrected.has("status") || userCorrected.has("subscription_status")) &&
      existingStatus &&
      existingStatus !== "needs_verification");

  let status = "needs_verification";
  let confidence = 55;
  const evidence = [];
  let cancellationDate = existingSub?.cancellation_date || null;
  let cancellationEvidence = existingSub?.cancellation_evidence || null;
  let potentiallyForgotten = false;

  const daysSinceLastCompleted = lastPaymentDate
    ? Math.max(0, Math.floor((now.getTime() - new Date(lastPaymentDate).getTime()) / 86400000))
    : null;

  const latestMeta = parseMetaSafe(sorted[sorted.length - 1]?.metadata);
  const hasExplicitActivationOrRecurring =
    completedEvents.length >= 2 ||
    Boolean(latestCompletedMeta.has_recurring_signal) ||
    latestCompleted?.payment_type === "subscription" && billingCycle !== "unknown" ||
    Boolean(latestMandate) ||
    existingSub?.source === "manual" ||
    existingSub?.source === "google_play" ||
    existingSub?.source === "apple_app_store";

  if (hasManualVerification) {
    status = existingStatus;
    confidence = 100;
    evidence.push(`Status verified manually by user as ${status.toUpperCase()}.`);
    if (status === "cancelled" && !cancellationEvidence) {
      cancellationEvidence = "Manually marked cancelled by user";
      cancellationDate = cancellationDate || existingSub?.status_verified_at || now;
    }
  } else if (latestCancel && latestCancelMs >= lastCompletedMs) {
    status = "cancelled";
    confidence = 96;
    cancellationDate = latestCancel.payment_date || latestCancel.created_at || cancellationDate;
    cancellationEvidence = parseMetaSafe(latestCancel.metadata).lifecycle_evidence || "Explicit cancellation confirmation";
    evidence.push(`Cancellation confirmed on ${formatCalendarDate(cancellationDate, true) || "record"}.`);
    if (completedEvents.length > 0) {
      evidence.push(`Preceded by ${completedEvents.length} completed transaction(s).`);
    }
  } else if (latestExpired && latestExpiredMs >= lastCompletedMs) {
    status = "expired";
    confidence = 92;
    evidence.push(
      `${parseMetaSafe(latestExpired.metadata).lifecycle_evidence || "Subscription expired"} (${formatCalendarDate(
        latestExpired.payment_date || latestExpired.created_at,
        true
      ) || "record"}).`
    );
  } else if (latestPaused && latestPausedMs >= lastCompletedMs) {
    status = "paused";
    confidence = 90;
    evidence.push(
      `Subscription pause confirmation detected (${formatCalendarDate(
        latestPaused.payment_date || latestPaused.created_at,
        true
      ) || "record"}).`
    );
  } else if (completedEvents.length === 0 && latestTrial) {
    const trialDaysAgo = Math.max(
      0,
      Math.floor((now.getTime() - new Date(latestTrial.payment_date || latestTrial.created_at).getTime()) / 86400000)
    );
    if (trialDaysAgo <= 45) {
      status = "trial";
      confidence = 85;
      evidence.push(`Trial started ${trialDaysAgo} day(s) ago with no expiration or charge yet.`);
    } else {
      status = "needs_verification";
      confidence = 58;
      potentiallyForgotten = true;
      evidence.push(`Trial detected ${trialDaysAgo} day(s) ago without conversion or expiry confirmation.`);
    }
  } else if (completedEvents.length === 0 && latestMandate && latestMandateMs > 0) {
    status = "active";
    confidence = 84;
    evidence.push("Recurring auto-debit mandate confirmed.");
  } else if (completedEvents.length > 0 || (existingSub && existingSub.source === "manual" && existingStatus === "active")) {
    const windowDays = expectedBillingWindowDays(billingCycle, customIntervalDays);

    if (latestFailed && latestFailedMs > lastCompletedMs) {
      status = "needs_verification";
      confidence = 60;
      potentiallyForgotten = daysSinceLastCompleted !== null && daysSinceLastCompleted >= 45;
      evidence.push(
        `Payment failure detected on ${formatCalendarDate(latestFailed.payment_date || latestFailed.created_at, true)} after prior charge.`
      );
      evidence.push("No cancellation confirmation found; verify whether access continues.");
    } else if (
      billingCycle === "unknown" &&
      completedEvents.length <= 1 &&
      existingSub?.source !== "manual" &&
      !latestMandate &&
      !latestCompletedMeta.has_explicit_activation
    ) {
      status = "needs_verification";
      confidence = 55;
      evidence.push("Single recurring signal detected with unknown billing cycle; confirm cycle and renewal.");
    } else if (existingSub?.source === "manual") {
      status = existingStatus === "cancelled" || existingStatus === "paused" || existingStatus === "expired" ? existingStatus : "active";
      confidence = 100;
      evidence.push("User-entered recurring subscription.");
    } else if (
      subMeta.uncertain_recurring_candidate ||
      latestMeta.uncertain_recurring_candidate ||
      latestCompletedMeta.uncertain_recurring_candidate
    ) {
      status = "needs_verification";
      confidence = Math.min(72, Math.max(58, Number(existingSub?.confidence || 65)));
      evidence.push(
        subMeta.candidate_reason ||
          latestMeta.candidate_reason ||
          "Recurring pattern detected with variable amounts or limited history; confirm before marking active."
      );
    } else if (daysSinceLastCompleted !== null && daysSinceLastCompleted <= windowDays) {
      status = "active";
      confidence = hasExplicitActivationOrRecurring ? 94 : 82;
      evidence.push(
        `Payment detected ${daysSinceLastCompleted} day(s) ago (${formatCalendarDate(lastPaymentDate, true)}), consistent with ${billingCycle} schedule.`
      );
    } else {
      status = "needs_verification";
      confidence = 52;
      potentiallyForgotten = daysSinceLastCompleted === null || daysSinceLastCompleted >= 60;
      evidence.push(
        daysSinceLastCompleted !== null
          ? `Last completed payment was ${daysSinceLastCompleted} day(s) ago (${formatCalendarDate(lastPaymentDate, true)}) with no recent renewal.`
          : "No recent payment or cancellation confirmation found."
      );
      evidence.push("Missing recent payments do not confirm cancellation — manual verification recommended.");
    }
  } else {
    status = "needs_verification";
    confidence = 48;
    evidence.push(
      latestMeta.classification_reason ||
        "Subscription signal detected without confirmed completed charge or provider schedule."
    );
  }

  // Compute authoritative renewal metadata using Priority Order
  const explicitRenewal =
    (userCorrected.has("next_billing_date") ? existingSub?.next_billing_date : null) ||
    latestCompleted?.next_billing_date ||
    existingSub?.next_billing_date ||
    null;

  const providerRenewal =
    existingSub?.source === "google_play" || existingSub?.source === "apple_app_store"
      ? existingSub?.next_billing_date
      : null;

  // Respect existing explicit flag if already recorded
  const candidateRenewal =
    existingSub?.renewal_type === "confirmed" && existingSub?.next_billing_date
      ? { next_billing_date: formatCalendarDate(existingSub.next_billing_date), renewal_type: "confirmed" }
      : calculateRenewalDate({
          status,
          providerRenewalDate: providerRenewal,
          explicitRenewalDate:
            existingSub?.renewal_type === "estimated" ? null : explicitRenewal,
          lastPaymentDate,
          billingCycle,
          customIntervalDays,
          hasRecurringEvidence: hasExplicitActivationOrRecurring,
          completedCount: completedEvents.length,
          source: existingSub?.source || latestCompleted?.source || "gmail",
        });

  return {
    status,
    status_confidence: confidence,
    status_evidence: evidence,
    evidence_summary: evidence[0] || "Subscription detected",
    billing_cycle: billingCycle,
    custom_interval_days: customIntervalDays,
    cycle_source: cycleResolution.cycle_source,
    next_billing_date: candidateRenewal.next_billing_date,
    renewal_type: candidateRenewal.renewal_type,
    renewal_reason: candidateRenewal.reason,
    last_payment_date: lastPaymentDate,
    cancellation_date: cancellationDate,
    cancellation_evidence: cancellationEvidence,
    potentially_forgotten: potentiallyForgotten,
  };
}

/**
 * Determines whether a new transaction belongs to an existing subscription record
 * OR should be created as a separate subscription under the same merchant.
 */
function findMatchingSubscriptionRow(candidate, existingRows = []) {
  if (!existingRows.length) return null;

  const candProvId = candidate.provider_subscription_id ? String(candidate.provider_subscription_id).trim() : null;
  const candPlan = candidate.plan_name ? String(candidate.plan_name).toLowerCase().trim() : null;
  const candMeta = parseMetaSafe(candidate.metadata);
  const candProduct = String(candidate.product_name || candMeta.product_name || "").trim().toLowerCase();
  const candAmount = Number(candidate.amount) || 0;
  const candCurr = String(candidate.currency || "INR").toUpperCase();
  const candCycle = candidate.billing_cycle && candidate.billing_cycle !== "unknown" ? String(candidate.billing_cycle).toLowerCase() : null;

  // 1. Exact provider_subscription_id match always wins
  if (candProvId) {
    const exactProv = existingRows.find(
      (r) => r.provider_subscription_id && String(r.provider_subscription_id).trim() === candProvId
    );
    if (exactProv) return exactProv;
  }

  for (const row of existingRows) {
    const rowProvId = row.provider_subscription_id ? String(row.provider_subscription_id).trim() : null;
    // Different provider subscription IDs -> NEVER merge two separate subscriptions from same merchant!
    if (candProvId && rowProvId && candProvId !== rowProvId) {
      continue;
    }

    const rowMeta = parseMetaSafe(row.metadata);
    const rowPlan = (row.plan_name || rowMeta.plan_name)
      ? String(row.plan_name || rowMeta.plan_name).toLowerCase().trim()
      : null;
    const rowProduct = String(rowMeta.product_name || "").trim().toLowerCase();

    // Distinct non-empty plans on same merchant (e.g. Spotify Individual vs Family, ChatGPT Plus vs Pro) -> separate!
    if (candPlan && rowPlan && candPlan !== rowPlan) {
      continue;
    }
    if (candProduct && rowProduct && candProduct !== rowProduct) continue;

    // Amount/currency tier check when both amounts are positive (>20% gap & same cycle = distinct subscription plan!)
    const rowAmount = Number(row.amount) || 0;
    const rowCurr = String(row.currency || "INR").toUpperCase();
    const rowCycle = row.billing_cycle && row.billing_cycle !== "unknown" ? String(row.billing_cycle).toLowerCase() : null;

    if (candAmount > 0 && rowAmount > 0 && candCurr !== rowCurr) continue;
    if (candCycle && rowCycle && candCycle !== rowCycle) continue;

    if (candAmount > 0 && rowAmount > 0 && candCurr === rowCurr) {
      const maxAmt = Math.max(candAmount, rowAmount);
      const pctDiff = Math.abs(candAmount - rowAmount) / maxAmt;
      const sameKnownCycle = candCycle && rowCycle && candCycle === rowCycle;
      if (sameKnownCycle && pctDiff > 0.25 && !candPlan) {
        continue;
      }
      if (!candCycle && !rowCycle && pctDiff > 0.25) {
        continue;
      }
    }

    return row;
  }

  return null;
}

function buildTransactionFingerprint({
  user_id,
  normalized_merchant,
  service_name,
  amount,
  currency,
  transaction_date,
  payment_date,
  transaction_direction,
  payment_status,
  account_last4,
}) {
  const normMerchant = normalized_merchant || normalizeMerchantName(service_name || "");
  const calDate = formatCalendarDate(transaction_date || payment_date, true) || "";
  const amt = Number.isFinite(Number(amount)) ? Number(amount).toFixed(2) : "0.00";
  const curr = String(currency || "INR").toUpperCase().trim();
  const dir = String(transaction_direction || payment_status || "DEBIT").toUpperCase().trim();
  const acct = String(account_last4 || "").trim();
  const raw = [String(user_id || 0), normMerchant, amt, curr, calDate, dir, acct].join("|");
  return crypto.createHash("sha256").update(raw).digest("hex");
}

/**
 * Finds the original completed DEBIT transaction for an incoming REFUND or REVERSAL.
 */
async function findOriginalDebitForReversalOrRefund(connOrDb, userId, candidate) {
  const runner = connOrDb || db;
  const normMerchant = candidate.normalized_merchant || normalizeMerchantName(candidate.service_name || "");
  const extRef = extractExternalRef(candidate);

  // 1. Exact transaction reference match against an earlier completed debit
  if (extRef) {
    const [byRef] = await runner.query(
      `SELECT id, service_name, normalized_merchant, amount, currency, payment_date, source, payment_id
       FROM payments
       WHERE user_id = ?
         AND ignored_at IS NULL
         AND payment_status = 'completed'
         AND (COALESCE(transaction_direction, 'DEBIT') = 'DEBIT')
         AND (LOWER(payment_id) = ? OR LOWER(JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.transaction_reference'))) = ?)
       ORDER BY payment_date DESC, id DESC
       LIMIT 1`,
      [userId, extRef, extRef]
    );
    if (byRef.length) return byRef[0];
  }

  // 2. Fallback: matching merchant + amount + currency within prior 30 days
  const amt = Number(candidate.amount) || 0;
  const curr = String(candidate.currency || "INR").toUpperCase();
  if (normMerchant && normMerchant !== "unknown" && amt > 0) {
    const [byMerchant] = await runner.query(
      `SELECT id, service_name, normalized_merchant, amount, currency, payment_date, source, payment_id
       FROM payments
       WHERE user_id = ?
         AND normalized_merchant = ?
         AND currency = ?
         AND ABS(amount - ?) <= 0.05
         AND ignored_at IS NULL
         AND payment_status = 'completed'
         AND (COALESCE(transaction_direction, 'DEBIT') = 'DEBIT')
       ORDER BY payment_date DESC, id DESC
       LIMIT 1`,
      [userId, normMerchant, curr, amt]
    );
    if (byMerchant.length) return byMerchant[0];
  }

  return null;
}

/**
 * Finds possible or strong Gmail/Receipt payment matches for an SMS candidate.
 */
async function findMatchingGmailPayments(connOrDb, userId, candidate, options = {}) {
  const runner = connOrDb || db;
  const [rows] = await runner.query(
    `SELECT id, user_id, source, source_id, service_name, normalized_merchant, amount, currency,
            payment_date, payment_status, category, payment_id, gmail_account_email,
            billing_cycle, transaction_direction, account_last4, metadata
     FROM payments
     WHERE user_id = ?
       AND source IN ('gmail', 'receipt', 'manual')
       AND ignored_at IS NULL
     ORDER BY payment_date DESC, id DESC
     LIMIT 250`,
    [userId]
  );

  const txCandidate = { ...candidate, user_id: userId };
  const matches = [];
  for (const row of rows) {
    const evalRes = evaluateTransactionMatch(txCandidate, row, options.rules);
    if (evalRes.is_match) {
      matches.push({
        payment_id_row: row.id,
        source: row.source,
        service_name: row.service_name,
        amount: Number(row.amount) || 0,
        currency: row.currency || "INR",
        payment_date: row.payment_date,
        payment_status: row.payment_status,
        external_ref: extractExternalRef(row),
        gmail_account_email: row.gmail_account_email || null,
        ...evalRes,
      });
    }
  }
  matches.sort((a, b) => b.confidence - a.confidence);
  return matches.slice(0, 5);
}

/**
 * Checks whether an incoming transaction duplicates an existing transaction across
 * Gmail, SMS, or Receipts prioritizing:
 *  1. External bank / UPI transaction reference ID
 *  2. Deterministic transaction fingerprint (same user/merchant/amount/currency/date/direction/account)
 *  3. Cross-source transaction matcher (±2 days, merchant+amount+currency, excluding distinct ref IDs)
 *
 * IMPORTANT: Never automatically merges uncertain ("possible") matches — only "strong" matches!
 */
async function findCrossSourceDuplicatePayment(conn, userId, candidate, options = {}) {
  const autoMergeOnly = options.autoMergeOnly !== false;
  const normMerchant = candidate.normalized_merchant || normalizeMerchantName(candidate.service_name);
  const extRef = extractExternalRef(candidate);
  const incomingDir = String(candidate.transaction_direction || "").toUpperCase();
  const incomingSource = String(candidate.source || "").toLowerCase();

  // Priority 1: Exact external transaction reference ID (must not mismatch direction)
  if (extRef) {
    const [byRef] = await conn.query(
      `SELECT id, user_id, source, source_id, service_name, normalized_merchant, amount, currency,
              payment_date, payment_status, category, payment_id, email_id, billing_cycle,
              next_billing_date, transaction_direction, account_last4, confidence, metadata
       FROM payments
       WHERE user_id = ?
         AND ignored_at IS NULL
         AND (LOWER(payment_id) = ? OR LOWER(JSON_UNQUOTE(JSON_EXTRACT(metadata, '$.transaction_reference'))) = ?)
       LIMIT 10`,
      [userId, extRef, extRef]
    );
    for (const row of byRef) {
      const rowDir = String(row.transaction_direction || (row.payment_status === "refunded" ? "REFUND" : "DEBIT")).toUpperCase();
      if (!incomingDir || incomingDir === "UNKNOWN" || rowDir === incomingDir) {
        return row;
      }
    }
  }

  // Priority 2: Exact transaction fingerprint (only auto-merge when external refs & accounts don't conflict)
  const fp = candidate.transaction_fingerprint || buildTransactionFingerprint({
    ...candidate,
    user_id: userId,
    normalized_merchant: normMerchant,
  });
  if (fp) {
    const [byFp] = await conn.query(
      `SELECT id, user_id, source, source_id, service_name, normalized_merchant, amount, currency,
              payment_date, payment_status, category, payment_id, email_id, billing_cycle,
              next_billing_date, transaction_direction, account_last4, confidence, metadata
       FROM payments
       WHERE user_id = ?
         AND transaction_fingerprint = ?
         AND ignored_at IS NULL
       LIMIT 5`,
      [userId, fp]
    );
    for (const row of byFp) {
      const rowExtRef = extractExternalRef(row);
      if (extRef && rowExtRef && extRef !== rowExtRef) continue;
      // Same-source distinct payments on same day without ref match must evaluate via matcher
      const rowLast4 = row.account_last4 || null;
      const candLast4 = candidate.account_last4 || null;
      if (rowLast4 && candLast4 && String(rowLast4) !== String(candLast4) && !extRef) continue;
      return row;
    }
  }

  // Priority 3: Cross-source ±2 day window evaluated via evaluateTransactionMatch
  const calDate = formatCalendarDate(candidate.payment_date || candidate.transaction_date, true);
  if (normMerchant && normMerchant !== "unknown" && calDate && Number(candidate.amount) > 0) {
    const [byWindow] = await conn.query(
      `SELECT id, user_id, source, source_id, service_name, normalized_merchant, amount, currency,
              payment_date, payment_status, category, payment_id, email_id, billing_cycle,
              next_billing_date, transaction_direction, account_last4, confidence, metadata
       FROM payments
       WHERE user_id = ?
         AND normalized_merchant = ?
         AND currency = ?
         AND ABS(amount - ?) <= 0.05
         AND payment_status = ?
         AND ignored_at IS NULL
         AND payment_date IS NOT NULL
         AND ABS(DATEDIFF(DATE(payment_date), ?)) <= 2
       ORDER BY id ASC
       LIMIT 10`,
      [userId, normMerchant, candidate.currency || "INR", Number(candidate.amount), candidate.payment_status || "completed", calDate]
    );
    for (const row of byWindow) {
      // Never auto-merge different same-source rows across different calendar days via ±2d lag window
      if (incomingSource && String(row.source || "").toLowerCase() === incomingSource) {
        const rowDay = formatCalendarDate(row.payment_date, true);
        if (rowDay && rowDay !== calDate && !extRef) continue;
      }
      const evalRes = evaluateTransactionMatch({ ...candidate, user_id: userId }, row);
      if (autoMergeOnly ? evalRes.auto_merge_safe : evalRes.is_match) {
        return row;
      }
    }
  }

  return null;
}

/**
 * Reconciles an incoming cross-source subscription or payment into `subscriptions`
 * using the centralized status, cycle, and renewal engine.
 */
async function syncSubscriptionFromCandidate(connOrDb, userId, candidate) {
  const runner = connOrDb || db;
  const normMerchant = candidate.normalized_merchant || normalizeMerchantName(candidate.service_name);
  const scopeKey =
    candidate.source === "gmail"
      ? candidate.gmail_account_email
        ? `gmail-email:${String(candidate.gmail_account_email).toLowerCase()}`
        : candidate.gmail_connection_id
        ? `gmail-connection:${candidate.gmail_connection_id}`
        : "gmail-unassigned"
      : `source:${String(candidate.source || "manual").toLowerCase()}`;

  const [candidates] = await runner.query(
    `SELECT *
     FROM subscriptions
     WHERE user_id = ?
       AND normalized_merchant = ?
       AND (
         account_scope_key = ?
         OR (? IN ('sms', 'receipt') AND source IN ('gmail', 'sms', 'receipt', 'manual'))
         OR (source = ? AND source_id = ?)
       )
     ORDER BY (account_scope_key = ?) DESC, id ASC`,
    [
      userId,
      normMerchant,
      scopeKey,
      String(candidate.source || "manual").toLowerCase(),
      String(candidate.source || "manual").toLowerCase(),
      candidate.source_id || "",
      scopeKey,
    ]
  );

  // Match in same scope first, OR match across Gmail/SMS/Receipt/Manual when amount/currency/plan agree
  const sameScopeRows = candidates.filter((r) => r.account_scope_key === scopeKey);
  let targetRow = null;

  if (["sms", "receipt"].includes(String(candidate.source || "").toLowerCase())) {
    const crossMatched = findMatchingSubscriptionRow(candidate, candidates);
    if (
      crossMatched &&
      Math.abs(Number(crossMatched.amount) - Number(candidate.amount || 0)) <= 1 &&
      String(crossMatched.currency || "INR").toUpperCase() === String(candidate.currency || "INR").toUpperCase()
    ) {
      targetRow = crossMatched;
    }
  }

  if (!targetRow) {
    targetRow = findMatchingSubscriptionRow(candidate, sameScopeRows);
  }

  // If still no match and this looks like a weaker SMS conflicting report (<= 20% difference on same merchant/cycle),
  // reconcile against strongest existing subscription row instead of inventing a duplicate subscription!
  // Conflicting amount tiers remain separate candidates. A weaker source report
  // is not enough evidence to merge unlike subscriptions across source scopes.

  // Gather related payment history scoped safely to this subscription's account/source scope
  const candSource = String(candidate.source || "manual").toLowerCase();
  const scopeFilterSql =
    candSource === "gmail"
      ? `(account_scope_key = ? OR source IN ('sms', 'receipt'))`
      : ["sms", "receipt"].includes(candSource)
      ? `(account_scope_key = ? OR source IN ('gmail', 'sms', 'receipt', 'manual'))`
      : `(account_scope_key = ?)`;

  const [relatedPayments] = await runner.query(
    `SELECT *
     FROM payments
     WHERE user_id = ?
       AND normalized_merchant = ?
       AND ignored_at IS NULL
       AND ${scopeFilterSql}
       AND (
         payment_type = 'subscription'
         OR category IN ('SUBSCRIPTION', 'CANCELLED', 'EXPIRED', 'PAUSED', 'TRIAL')
         OR payment_status IN ('cancelled', 'expired', 'paused', 'trial')
         OR (payment_status = 'failed' AND billing_cycle IS NOT NULL)
       )
     ORDER BY payment_date ASC, id ASC`,
    [userId, normMerchant, scopeKey]
  );

  const mergedEvents =
    Array.isArray(candidate.related_events) && candidate.related_events.length > 0
      ? candidate.related_events
      : relatedPayments.length > 0
        ? relatedPayments
        : [candidate];
  const classified = evaluateSubscriptionStatus(mergedEvents, targetRow || candidate);
  const incomingStrength = getSourceStrength(candidate.source, candidate.confidence);

  if (targetRow) {
    const existingMeta = parseMetaSafe(targetRow.metadata);
    const correctedFields = new Set(Array.isArray(existingMeta.user_corrected_fields) ? existingMeta.user_corrected_fields : []);
    const existingStrength = getSourceStrength(targetRow.source, targetRow.confidence);
    const existingSources = Array.isArray(targetRow.sources_json)
      ? targetRow.sources_json
      : parseMetaSafe(targetRow.sources_json);
    const sourceSet = new Set([
      ...(Array.isArray(existingSources) ? existingSources : [targetRow.source]),
      candidate.source,
    ].filter(Boolean));

    const conflictLog = Array.isArray(existingMeta.source_conflicts) ? [...existingMeta.source_conflicts] : [];
    const preserveStronger = existingStrength > incomingStrength;
    if (
      preserveStronger &&
      Number(candidate.amount) > 0 &&
      Number(targetRow.amount) > 0 &&
      Math.abs(Number(candidate.amount) - Number(targetRow.amount)) > 0.01
    ) {
      conflictLog.push({
        field: "amount",
        kept: targetRow.amount,
        kept_source: targetRow.source,
        ignored: candidate.amount,
        ignored_source: candidate.source,
        detected_at: new Date().toISOString(),
      });
    }

    const incomingMeta = parseMetaSafe(candidate.metadata);
    const updatedMeta = {
      ...existingMeta,
      ...(preserveStronger ? {} : incomingMeta),
      user_corrected_fields: [...correctedFields],
      plan_name: correctedFields.has("plan_name")
        ? existingMeta.plan_name || targetRow.plan_name || null
        : incomingMeta.plan_name || existingMeta.plan_name || candidate.plan_name || targetRow.plan_name || null,
      payment_method: incomingMeta.payment_method || existingMeta.payment_method || null,
      billing_provider: incomingMeta.billing_provider || existingMeta.billing_provider || null,
      product_name: correctedFields.has("product_name") ? existingMeta.product_name || null : incomingMeta.product_name || existingMeta.product_name || null,
      merchant_name: correctedFields.has("service_name") ? existingMeta.merchant_name || null : incomingMeta.merchant_name || existingMeta.merchant_name || null,
      merchant_category: incomingMeta.merchant_category || existingMeta.merchant_category || null,
      evidence_type: candidate.lifecycle_evidence || existingMeta.evidence_type || "recurring_detection",
      source_conflicts: conflictLog.slice(-5),
    };

    const nextAmount = correctedFields.has("amount")
      ? Number(targetRow.amount)
      : preserveStronger
      ? Number(targetRow.amount)
      : Number(candidate.amount) > 0
      ? Number(candidate.amount)
      : Number(targetRow.amount);

    const nextCycle =
      correctedFields.has("billing_cycle")
        ? targetRow.billing_cycle
        : targetRow.billing_cycle && targetRow.billing_cycle !== "unknown" && preserveStronger
        ? targetRow.billing_cycle
        : classified.billing_cycle;
    const nextCurrency = correctedFields.has("currency") ? targetRow.currency : candidate.currency || targetRow.currency || "INR";
    const nextPlanName = correctedFields.has("plan_name") ? targetRow.plan_name || existingMeta.plan_name || null : candidate.plan_name || targetRow.plan_name || null;
    const nextServiceName = correctedFields.has("service_name") ? targetRow.service_name : preserveStronger ? targetRow.service_name : candidate.service_name || targetRow.service_name;
    const nextProviderId = correctedFields.has("provider_subscription_id") ? targetRow.provider_subscription_id : candidate.provider_subscription_id || targetRow.provider_subscription_id || null;
    const nextStatus = correctedFields.has("status") || correctedFields.has("subscription_status") || targetRow.status_verified_at
      ? targetRow.status
      : classified.status;
    const nextBillingDate = correctedFields.has("next_billing_date")
      ? targetRow.next_billing_date
      : classified.next_billing_date;
    const nextRenewalType = correctedFields.has("next_billing_date")
      ? targetRow.renewal_type
      : classified.renewal_type;
    const nextStatusConfidence = correctedFields.has("status") || correctedFields.has("subscription_status") || targetRow.status_verified_at
      ? targetRow.status_confidence || 100
      : classified.status_confidence;
    const nextStatusEvidence = correctedFields.has("status") || correctedFields.has("subscription_status") || targetRow.status_verified_at
      ? parseMetaSafe(targetRow.status_evidence) || classified.status_evidence
      : classified.status_evidence;

    await runner.query(
      `UPDATE subscriptions
       SET service_name = ?,
           plan_name = COALESCE(?, plan_name),
           provider_subscription_id = COALESCE(?, provider_subscription_id),
           amount = ?,
           currency = COALESCE(?, currency),
           billing_cycle = ?,
           next_billing_date = ?,
           renewal_type = ?,
           status = ?,
           status_confidence = ?,
           status_evidence = ?,
           evidence_summary = ?,
           cancellation_date = COALESCE(?, cancellation_date),
           cancellation_evidence = COALESCE(?, cancellation_evidence),
           sources_json = ?,
           last_payment_date = COALESCE(?, last_payment_date),
           last_payment_id = COALESCE(?, last_payment_id),
           last_email_id = COALESCE(?, last_email_id),
           metadata = ?,
           updated_at = NOW()
       WHERE id = ? AND user_id = ?`,
      [
        nextServiceName,
        nextPlanName,
        nextProviderId,
        nextAmount,
        nextCurrency,
        nextCycle,
        nextBillingDate,
        nextRenewalType,
        nextStatus,
        nextStatusConfidence,
        JSON.stringify(nextStatusEvidence),
        classified.evidence_summary,
        classified.cancellation_date ? new Date(classified.cancellation_date) : null,
        classified.cancellation_evidence,
        JSON.stringify([...sourceSet]),
        classified.last_payment_date ? new Date(classified.last_payment_date) : null,
        candidate.payment_id || null,
        candidate.email_id || null,
        JSON.stringify(updatedMeta),
        targetRow.id,
        userId,
      ]
    );

    return {
      subscription_id: targetRow.id,
      created: false,
      classified,
      sources: [...sourceSet],
    };
  }

  // Insert brand-new distinct subscription row
  const insertMeta = {
    ...parseMetaSafe(candidate.metadata),
    plan_name: candidate.plan_name || null,
    evidence_type: candidate.lifecycle_evidence || "recurring_detection",
  };

  const [ins] = await runner.query(
    `INSERT INTO subscriptions (
       user_id, service_name, normalized_merchant, plan_name, provider_subscription_id,
       amount, currency, billing_cycle, next_billing_date, renewal_type,
       status, source, source_id, sources_json, gmail_account_email, gmail_connection_id,
       last_payment_date, last_payment_id, last_email_id, category, confidence,
       first_detected_at, last_detected_at, cancellation_date, cancellation_evidence,
       status_confidence, status_evidence, evidence_summary, metadata
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'SUBSCRIPTION', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      candidate.service_name,
      normMerchant,
      candidate.plan_name || null,
      candidate.provider_subscription_id || null,
      Number(candidate.amount) || 0,
      candidate.currency || "INR",
      classified.billing_cycle,
      classified.next_billing_date,
      classified.renewal_type,
      classified.status,
      candidate.source || "gmail",
      candidate.source_id || null,
      JSON.stringify([candidate.source || "gmail"]),
      candidate.gmail_account_email || null,
      candidate.gmail_connection_id || null,
      classified.last_payment_date ? new Date(classified.last_payment_date) : null,
      candidate.payment_id || null,
      candidate.email_id || null,
      Math.round(Number(candidate.confidence) || 85),
      candidate.payment_date ? new Date(candidate.payment_date) : new Date(),
      candidate.payment_date ? new Date(candidate.payment_date) : new Date(),
      classified.cancellation_date ? new Date(classified.cancellation_date) : null,
      classified.cancellation_evidence,
      classified.status_confidence,
      JSON.stringify(classified.status_evidence),
      classified.evidence_summary,
      JSON.stringify(insertMeta),
    ]
  );

  return {
    subscription_id: ins.insertId,
    created: true,
    classified,
    sources: [candidate.source || "gmail"],
  };
}

/**
 * Evaluates historical + live completed DEBIT transactions for the same merchant/tier
 * to detect recurring subscriptions (weekly, monthly, quarterly, half-yearly, yearly)
 * without classifying a single isolated transaction as a confirmed subscription.
 */
async function detectRecurringSmsCadence(connOrDb, userId, latestPayment) {
  const runner = connOrDb || db;
  if (!latestPayment) return { detected: false, reason: "missing_payment" };

  const payStatus = String(latestPayment.payment_status || "").toLowerCase();
  const dir = String(latestPayment.transaction_direction || "DEBIT").toUpperCase();
  const normMerchant = latestPayment.normalized_merchant || normalizeMerchantName(latestPayment.service_name || "");
  const amt = Number(latestPayment.amount) || 0;
  const curr = String(latestPayment.currency || "INR").toUpperCase();

  if (payStatus !== "completed" || dir !== "DEBIT" || amt <= 0 || !normMerchant || normMerchant === "unknown") {
    return { detected: false, reason: "ineligible_transaction_type" };
  }

  const [rows] = await runner.query(
    `SELECT *
     FROM payments
     WHERE user_id = ?
       AND normalized_merchant = ?
       AND currency = ?
       AND payment_status = 'completed'
       AND COALESCE(transaction_direction, 'DEBIT') = 'DEBIT'
       AND category NOT IN ('CREDIT', 'REFUND', 'REVERSAL', 'FAILED', 'PENDING', 'NEEDS_REVIEW')
       AND ignored_at IS NULL
       AND payment_date IS NOT NULL
     ORDER BY payment_date ASC, id ASC`,
    [userId, normMerchant, curr]
  );

  // Isolate matching price tier (±15% tolerance) so separate plans under same merchant don't mix
  const tierPayments = rows.filter((r) => {
    const rAmt = Number(r.amount) || 0;
    if (rAmt <= 0) return false;
    return Math.abs(rAmt - amt) / Math.max(rAmt, amt) <= 0.15;
  });

  const uniqueDays = [
    ...new Set(
      tierPayments
        .map((r) => formatCalendarDate(r.payment_date || r.created_at, true))
        .filter(Boolean)
    ),
  ].sort();

  const explicitMandate = Boolean(
    latestPayment.has_mandate_signal ||
      latestPayment.metadata?.has_mandate
  );

  const cycleRes = resolveBillingCycle({
    explicitCycle: latestPayment.billing_cycle,
    textHint: latestPayment.lifecycle_evidence || "",
    events: tierPayments,
  });

  // Never classify a single isolated debit as a confirmed subscription unless explicit mandate + valid cycle exist
  if (uniqueDays.length < 2 && !(explicitMandate && cycleRes.billing_cycle !== "unknown")) {
    return {
      detected: false,
      reason: "single_transaction_insufficient_evidence",
      payment_count: uniqueDays.length,
    };
  }

  if (cycleRes.billing_cycle === "unknown") {
    return {
      detected: false,
      reason: "irregular_or_unknown_cadence",
      payment_count: uniqueDays.length,
    };
  }

  // Promote matching tier payment rows (respecting user_corrected_fields)
  const promotableIds = tierPayments
    .filter((r) => {
      const m = parseMetaSafe(r.metadata);
      const corrected = Array.isArray(m.user_corrected_fields) ? m.user_corrected_fields : [];
      return !corrected.includes("payment_type");
    })
    .map((r) => r.id);

  if (promotableIds.length > 0) {
    await runner.query(
      `UPDATE payments
       SET payment_type = 'subscription',
           category = 'SUBSCRIPTION',
           billing_cycle = COALESCE(NULLIF(billing_cycle, 'unknown'), ?)
       WHERE user_id = ? AND id IN (${promotableIds.map(() => "?").join(",")})`,
      [cycleRes.billing_cycle, userId, ...promotableIds]
    );
  }

  const evidenceSummary =
    uniqueDays.length >= 2
      ? `Detected ${uniqueDays.length} recurring ${cycleRes.billing_cycle} payments across ${uniqueDays[0]} to ${uniqueDays[uniqueDays.length - 1]}.`
      : latestPayment.lifecycle_evidence || `Confirmed ${cycleRes.billing_cycle} AutoPay mandate.`;

  const subOutcome = await syncSubscriptionFromCandidate(runner, userId, {
    ...latestPayment,
    normalized_merchant: normMerchant,
    payment_type: "subscription",
    payment_status: "completed",
    billing_cycle: cycleRes.billing_cycle,
    custom_interval_days: cycleRes.custom_interval_days,
    lifecycle_evidence: evidenceSummary,
    metadata: {
      ...(parseMetaSafe(latestPayment.metadata)),
      has_recurring_signal: true,
      has_explicit_activation: explicitMandate || uniqueDays.length >= 2,
      cycle_source: cycleRes.cycle_source,
      detected_cadence_days: uniqueDays.slice(-6),
    },
  });

  return {
    detected: true,
    subscription_id: subOutcome?.subscription_id || null,
    status: subOutcome?.classified?.status || "needs_verification",
    billing_cycle: cycleRes.billing_cycle,
    cycle_source: cycleRes.cycle_source,
    confidence: subOutcome?.classified?.status_confidence || 80,
    evidence: subOutcome?.classified?.status_evidence || [evidenceSummary],
    payment_count: uniqueDays.length,
  };
}

module.exports = {
  VALID_STATUSES,
  VALID_CYCLES,
  SOURCE_STRENGTH,
  getSourceStrength,
  normalizeStatus,
  normalizeBillingCycle,
  resolveBillingCycle,
  addBillingCycleUtc,
  calculateRenewalDate,
  expectedBillingWindowDays,
  evaluateSubscriptionStatus,
  findMatchingSubscriptionRow,
  buildTransactionFingerprint,
  findOriginalDebitForReversalOrRefund,
  findMatchingGmailPayments,
  findCrossSourceDuplicatePayment,
  syncSubscriptionFromCandidate,
  detectRecurringSmsCadence,
};
