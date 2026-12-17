/**
 * SubSense AI Subscription Intelligence & Unused Subscription Evidence Engine
 *
 * Evaluates subscription data strictly based on verified payment records,
 * recurrence patterns, status indicators, and Gmail evidence.
 * Does NOT invent or assume app usage/login data that does not exist in records.
 */

function toDate(value) {
  if (!value) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function formatDate(value) {
  const d = toDate(value);
  if (!d) return "Not detected";
  return new Intl.DateTimeFormat("en-IN", {
    day: "2-digit",
    month: "short",
    year: "numeric",
  }).format(d);
}

function calculateMonthlyCost(amount = 0, billingCycle = "monthly") {
  const a = Number(amount) || 0;
  const cycle = String(billingCycle || "monthly").toLowerCase();
  if (cycle.includes("year")) return a / 12;
  if (cycle.includes("quarter")) return a / 3;
  if (cycle.includes("week")) return a * 4.33;
  return a;
}

/**
 * Analyzes a subscription group and creates an "Unused Subscription Evidence" result.
 * Strictly adheres to factual evidence:
 * - payment frequency & cadence
 * - subscription age & recurring months
 * - recent payment activity (days ago)
 * - renewal history (cycles count)
 * - cancellation/paused/expired status
 * - price changes
 * - repeated recurring charges
 * - available email evidence
 */
function analyzeUnusedSubscriptionEvidence(subscription = {}) {
  const history = Array.isArray(subscription.history) ? subscription.history : [];
  const status = String(subscription.subscription_status || "active").toLowerCase();
  const amount = Number(subscription.amount) || 0;
  const currency = subscription.currency || "INR";
  const symbol = currency === "INR" ? "₹" : "$";
  const cycle = String(subscription.billing_cycle || "monthly").toLowerCase();
  const monthlyCost = calculateMonthlyCost(amount, cycle);
  const estimatedAnnualCost = Math.round(monthlyCost * 12 * 100) / 100;
  const priceChange = Number(subscription.price_change) || 0;
  const previousAmount = subscription.previous_amount !== null && subscription.previous_amount !== undefined
    ? Number(subscription.previous_amount)
    : null;
  const recurringMonths = Number(subscription.recurring_months) || 1;

  // Last detected payment
  const lastPayment = history.length ? history.at(-1) : subscription;
  const lastPaymentDate = toDate(lastPayment.payment_date || lastPayment.created_at || subscription.payment_date || subscription.created_at);
  const daysAgo = lastPaymentDate ? Math.max(0, Math.floor((Date.now() - lastPaymentDate.getTime()) / 86400000)) : null;

  const lastDetectedPayment = {
    date: lastPaymentDate ? lastPaymentDate.toISOString().slice(0, 10) : null,
    formatted_date: formatDate(lastPaymentDate),
    amount: Number(lastPayment.amount) || amount,
    currency: lastPayment.currency || currency,
    days_ago: daysAgo,
  };

  const evidenceFound = [];
  let score = 0;
  let isCandidate = false;
  let statusLabel = "Active & regular";
  let reason = "Regular payment activity with normal billing cadence.";
  let severity = "low";

  // Total recorded spend in history
  const totalSpend = history.reduce((sum, p) => sum + (Number(p.amount) || 0), 0);
  const emailCount = history.filter((p) => p.email_id).length;

  // 1. Status Check (Cancelled / Paused / Expired status with ongoing charges)
  const isCancelledOrPaused = ["cancelled", "paused", "expired"].includes(status);
  if (isCancelledOrPaused) {
    score += 85;
    evidenceFound.push(
      `Service status is marked as "${status.toUpperCase()}", but ${history.length || 1} payment charge(s) are recorded in your billing history.`
    );
    if (daysAgo !== null) {
      evidenceFound.push(`Most recent charge was detected on ${lastDetectedPayment.formatted_date} (${daysAgo} days ago).`);
    }
    statusLabel = "Potentially unused";
    reason = `Subscription was recorded as ${status}, but recurring charges continue to appear in payment records.`;
    severity = "high";
    isCandidate = true;
  }

  // 2. Renewal History & Repeated Recurring Charges
  if (history.length >= 2) {
    evidenceFound.push(
      `Detected ${history.length} recurring billing cycles totaling ${symbol}${totalSpend.toFixed(2)} on auto-pilot.`
    );
    if (history.length >= 6) score += 20;
    else if (history.length >= 3) score += 15;
    else score += 5;
  }

  // 3. Subscription Age & Tenure
  if (recurringMonths >= 12) {
    score += 25;
    evidenceFound.push(
      `Subscription age spans over 1 year (${recurringMonths} months) on continuous auto-renewal.`
    );
  } else if (recurringMonths >= 6) {
    score += 20;
    evidenceFound.push(
      `Subscription age spans ${recurringMonths} months without manual plan confirmation.`
    );
  } else if (recurringMonths >= 4) {
    score += 10;
    evidenceFound.push(`Active recurring duration spans ${recurringMonths} consecutive months.`);
  }

  // 4. Price Changes (Stealth Price Hikes)
  if (priceChange > 0 && previousAmount !== null) {
    score += 15;
    const impact = priceChange * (cycle.includes("year") ? 1 : cycle.includes("quarter") ? 4 : 12);
    evidenceFound.push(
      `Price increased from ${symbol}${previousAmount.toFixed(2)} to ${symbol}${amount.toFixed(2)} (+${symbol}${priceChange.toFixed(2)}/${cycle}), adding ~${symbol}${impact.toFixed(2)}/year without plan review.`
    );
  }

  // 5. High Recurring Cost threshold
  if (monthlyCost >= 1000) {
    score += 15;
    evidenceFound.push(
      `High recurring cost of ${symbol}${monthlyCost.toFixed(2)}/month (${symbol}${estimatedAnnualCost.toFixed(2)}/year) represents a significant financial leak risk if underutilized.`
    );
  } else if (monthlyCost >= 500) {
    score += 10;
  }

  // 6. Payment Cadence & Inactivity Gap
  if (cycle.includes("month") && daysAgo !== null) {
    if (daysAgo > 45) {
      score += 10;
      evidenceFound.push(
        `${daysAgo} days elapsed since last detected monthly payment. Renewal may be lapsed or awaiting silent billing.`
      );
    } else {
      evidenceFound.push(
        `Last payment verified on ${lastDetectedPayment.formatted_date} (${daysAgo} day${daysAgo === 1 ? "" : "s"} ago).`
      );
    }
  } else if (daysAgo !== null) {
    evidenceFound.push(
      `Last payment detected on ${lastDetectedPayment.formatted_date} (${daysAgo} day${daysAgo === 1 ? "" : "s"} ago).`
    );
  }

  // 7. Verified Email Evidence
  if (emailCount > 0) {
    evidenceFound.push(`Verified from ${emailCount} transaction receipt email${emailCount === 1 ? "" : "s"} scanned from Gmail.`);
  }

  // Calculate final confidence percentage (capped appropriately)
  let confidencePercentage = 0;

  if (isCancelledOrPaused) {
    confidencePercentage = Math.min(95, Math.max(88, score));
  } else {
    // For active subscriptions, cap at 85% because we cannot track in-app clicks/logins
    confidencePercentage = Math.min(85, Math.max(15, score));

    if (confidencePercentage >= 65) {
      statusLabel = "Potentially unused";
      severity = "high";
      isCandidate = true;
      if (priceChange > 0) {
        reason = `Repeated auto-renewals over ${recurringMonths} months combined with a recent price hike suggest this subscription may be renewing unmonitored.`;
      } else {
        reason = `Extended auto-renewal tenure (${recurringMonths}+ months) with repeated recurring charges warrants review to ensure you are still utilizing the service.`;
      }
    } else if (confidencePercentage >= 25) {
      statusLabel = "Needs review";
      severity = "medium";
      isCandidate = true;
      if (priceChange > 0) {
        reason = `Recent price increase detected on this recurring service. Review recommended to confirm ongoing value.`;
      } else if (monthlyCost >= 1000) {
        reason = `Substantial recurring expense detected over multiple billing cycles. Verification recommended.`;
      } else {
        reason = `Ongoing recurring charges detected across multiple cycles. Check whether you actively use this service.`;
      }
    } else {
      statusLabel = "Active & regular";
      severity = "low";
      isCandidate = false;
      reason = "Regular payment activity detected with no anomalous recurrence or status patterns.";
    }
  }

  return {
    is_candidate: isCandidate,
    status_label: statusLabel,
    confidence_percentage: confidencePercentage,
    estimated_annual_cost: estimatedAnnualCost,
    last_detected_payment: lastDetectedPayment,
    number_of_recurring_payments: history.length || 1,
    evidence_found: evidenceFound,
    reason,
    severity,
  };
}

/**
 * Computes the overall portfolio Leak Score (0–100)
 *
 * Evaluates:
 * - Percentage of recurring spend tied to Potentially Unused & Needs Review subscriptions
 * - Aggregated confidence percentages of flagged subscriptions
 * - Severe status conflicts (cancelled/paused subscriptions still billing)
 */
function computeLeakScore(subscriptions = [], targetBaseCurrency = null) {
  if (!subscriptions.length) {
    return {
      score: 0,
      risk_level: "Low Risk",
      risk_color: "#38a169", // green
      potential_annual_savings: 0,
      potential_monthly_savings: 0,
      candidates_count: 0,
      potentially_unused_count: 0,
      needs_review_count: 0,
      total_recurring_monthly: 0,
      top_candidate: null,
      candidates: [],
    };
  }

  let totalMonthlySpend = 0;
  let potentiallyUnusedMonthlySpend = 0;
  let needsReviewMonthlySpend = 0;
  let potentiallyUnusedCount = 0;
  let needsReviewCount = 0;
  let statusConflictCount = 0;
  let priceHikeCount = 0;
  let totalWeightedSavings = 0;

  const candidates = [];

  subscriptions.forEach((sub) => {
    const cycle = String(sub.billing_cycle || "monthly").toLowerCase();

    // Financial Data Integrity: Use base-currency converted amount if available
    let effectiveAmount = 0;
    if (sub.converted_amount !== undefined && sub.converted_amount !== null) {
      effectiveAmount = Number(sub.converted_amount) || 0;
    } else if (targetBaseCurrency && sub.currency === targetBaseCurrency) {
      effectiveAmount = Number(sub.amount) || 0;
    } else if (!targetBaseCurrency) {
      effectiveAmount = Number(sub.amount) || 0;
    }

    const monthly = calculateMonthlyCost(effectiveAmount, cycle);
    const status = String(sub.subscription_status || "active").toLowerCase();
    const evidence = sub.unused_evidence || analyzeUnusedSubscriptionEvidence(sub);

    let effectiveAnnualCost = 0;
    if (sub.unused_evidence?.converted_estimated_annual_cost !== undefined && sub.unused_evidence?.converted_estimated_annual_cost !== null) {
      effectiveAnnualCost = Number(sub.unused_evidence.converted_estimated_annual_cost) || 0;
    } else if (effectiveAmount > 0) {
      effectiveAnnualCost = Math.round(monthly * 12 * 100) / 100;
    }

    if (["active", "upcoming", "cancelled", "paused", "expired"].includes(status)) {
      totalMonthlySpend += monthly;
    }

    if (evidence.is_candidate) {
      candidates.push({
        id: sub.id,
        service_name: sub.service_name,
        amount: effectiveAmount,
        original_amount: Number(sub.original_amount !== undefined ? sub.original_amount : sub.amount) || 0,
        currency: targetBaseCurrency || sub.currency || "INR",
        original_currency: sub.original_currency || sub.currency || "INR",
        billing_cycle: sub.billing_cycle || "monthly",
        monthly_cost: monthly,
        status_label: evidence.status_label,
        confidence_percentage: evidence.confidence_percentage,
        estimated_annual_cost: effectiveAnnualCost,
        reason: evidence.reason,
        evidence_found: evidence.evidence_found,
        last_detected_payment: evidence.last_detected_payment,
        number_of_recurring_payments: evidence.number_of_recurring_payments,
        severity: evidence.severity,
      });

      if (evidence.status_label === "Potentially unused") {
        potentiallyUnusedCount += 1;
        potentiallyUnusedMonthlySpend += monthly;
      } else if (evidence.status_label === "Needs review") {
        needsReviewCount += 1;
        needsReviewMonthlySpend += monthly;
      }

      if (["cancelled", "paused", "expired"].includes(status)) {
        statusConflictCount += 1;
      }

      if (sub.price_change > 0) {
        priceHikeCount += 1;
      }

      totalWeightedSavings += effectiveAnnualCost;
    }
  });

  // Sort candidates by confidence descending
  candidates.sort((a, b) => b.confidence_percentage - a.confidence_percentage);

  // Score components calculation
  // 1. Financial exposure: ratio of flagged spend to total recurring spend (0 - 50 pts)
  const spendAtRiskRatio = totalMonthlySpend > 0
    ? (potentiallyUnusedMonthlySpend * 1.0 + needsReviewMonthlySpend * 0.5) / totalMonthlySpend
    : 0;
  const spendScore = Math.min(50, Math.round(spendAtRiskRatio * 50));

  // 2. Count exposure: number of flagged subscriptions (0 - 25 pts)
  const countScore = Math.min(25, potentiallyUnusedCount * 12 + needsReviewCount * 6);

  // 3. Status conflict penalty (e.g. cancelled subscription still charging) (0 - 15 pts)
  const statusScore = Math.min(15, statusConflictCount * 15);

  // 4. Price hike penalty on auto-renewals (0 - 10 pts)
  const hikeScore = Math.min(10, priceHikeCount * 5);

  const rawScore = spendScore + countScore + statusScore + hikeScore;
  const score = Math.max(0, Math.min(100, rawScore));

  let riskLevel = "Low Risk";
  let riskColor = "#38a169"; // green
  if (score >= 75) {
    riskLevel = "Critical Leak";
    riskColor = "#e53e3e"; // red
  } else if (score >= 50) {
    riskLevel = "High Risk";
    riskColor = "#dd6b20"; // orange
  } else if (score >= 25) {
    riskLevel = "Moderate Attention";
    riskColor = "#d69e2e"; // yellow/amber
  }

  const potentialMonthlySavings = (potentiallyUnusedMonthlySpend + needsReviewMonthlySpend);

  return {
    score,
    risk_level: riskLevel,
    risk_color: riskColor,
    potential_annual_savings: Math.round(totalWeightedSavings * 100) / 100,
    potential_monthly_savings: Math.round(potentialMonthlySavings * 100) / 100,
    candidates_count: candidates.length,
    potentially_unused_count: potentiallyUnusedCount,
    needs_review_count: needsReviewCount,
    total_recurring_monthly: Math.round(totalMonthlySpend * 100) / 100,
    top_candidate: candidates[0] || null,
    candidates,
  };
}

module.exports = {
  analyzeUnusedSubscriptionEvidence,
  computeLeakScore,
  calculateMonthlyCost,
  formatDate,
};
