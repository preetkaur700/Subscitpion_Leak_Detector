const { pool: db } = require("../../config/db");
const { normalizeMerchantName } = require("../../utils/merchantNormalizer");
const { evaluateCrossSourceMatch } = require("../../utils/crossSourceMatcher");
const {
  resolveBillingCycle,
  syncSubscriptionFromCandidate,
} = require("../../services/subscriptionPipelineService");
const { isSandboxEnabled } = require("./bank.provider");

function toYmd(val) {
  if (!val) return null;
  if (val instanceof Date) return Number.isNaN(val.getTime()) ? null : val.toISOString().slice(0, 10);
  const s = String(val).trim();
  return /^\d{4}-\d{2}-\d{2}/.test(s) ? s.slice(0, 10) : null;
}

function computeGapMetrics(dates = []) {
  const unique = [...new Set(dates.map(toYmd).filter(Boolean))].sort();
  if (unique.length < 2) return { gaps: [], avgGap: null, maxGapJitter: null };
  const gaps = [];
  for (let i = 1; i < unique.length; i += 1) {
    const prev = new Date(`${unique[i - 1]}T00:00:00Z`);
    const curr = new Date(`${unique[i]}T00:00:00Z`);
    const diff = Math.round((curr - prev) / 86400000);
    if (diff > 0) gaps.push(diff);
  }
  if (!gaps.length) return { gaps: [], avgGap: null, maxGapJitter: null };
  const avgGap = gaps.reduce((a, b) => a + b, 0) / gaps.length;
  const maxGapJitter = Math.max(...gaps.map((g) => Math.abs(g - avgGap)));
  return { gaps, avgGap, maxGapJitter };
}

async function detectBankRecurringSummary(userId) {
  const allowSandbox = process.env.NODE_ENV !== "production" && isSandboxEnabled();
  const envClause = allowSandbox
    ? "(bt.environment = 'live' OR (bt.environment = 'statement' AND bt.source = 'BANK_STATEMENT') OR (bt.environment = 'sandbox' AND bt.source = 'BANK_SANDBOX'))"
    : "(bt.environment = 'live' OR (bt.environment = 'statement' AND bt.source = 'BANK_STATEMENT'))";

  const [txns] = await db.query(
    `SELECT bt.id, bt.account_id, bt.external_transaction_id, bt.merchant, bt.amount, bt.currency,
            bt.transaction_date, bt.direction, bt.category, bt.source, bt.environment,
            bt.payment_rail, bt.payment_status, bt.upi_reference, bt.upi_vpa, bt.narration_summary,
            bt.recurring_classification, bt.merchant_needs_review, bt.extraction_confidence,
            ba.bank_name, ba.masked_account_number
     FROM bank_transactions bt
     JOIN bank_accounts ba ON ba.id = bt.account_id
     WHERE bt.user_id = ? AND ${envClause}
     ORDER BY bt.transaction_date DESC, bt.id DESC`,
    [userId]
  );

  const statusBreakdown = { completed: 0, pending: 0, failed: 0, refunded: 0 };
  const railBreakdown = {};
  for (const t of txns) {
    const st = String(t.payment_status || "completed").toLowerCase();
    statusBreakdown[st] = (statusBreakdown[st] || 0) + 1;
    const rl = String(t.payment_rail || "OTHER").toUpperCase();
    railBreakdown[rl] = (railBreakdown[rl] || 0) + 1;
  }

  const [gmailPayments] = await db.query(
    `SELECT id, service_name, normalized_merchant, amount, currency, payment_date, created_at
     FROM payments
     WHERE user_id = ? AND source = 'gmail' AND ignored_at IS NULL`,
    [userId]
  );
  const [existingSubscriptions] = await db.query(
    `SELECT id, user_id, service_name, normalized_merchant, plan_name, provider_subscription_id,
            amount, currency, billing_cycle, next_billing_date, renewal_type, source, source_id, metadata
     FROM subscriptions
     WHERE user_id = ? AND status NOT IN ('cancelled', 'expired')`,
    [userId]
  );

  const grouped = new Map();
  const rejectedPatterns = [];

  // Sort chronological ASC for gap calculation when grouping recurring candidates
  const chronologicalTxns = [...txns].sort(
    (a, b) => new Date(a.transaction_date) - new Date(b.transaction_date) || a.id - b.id
  );
  for (const t of chronologicalTxns) {
    if (t.direction !== "Debit" || t.category === "Refund/Reversal") continue;
    if (t.payment_status && String(t.payment_status).toLowerCase() !== "completed") continue;
    const normMerchKey = normalizeMerchantName(t.merchant);
    if (
      t.merchant_needs_review ||
      !normMerchKey ||
      ["unknown", "unknown merchant", "needs review"].includes(normMerchKey)
    ) {
      rejectedPatterns.push({
        merchant: t.merchant,
        occurrences: 1,
        category: t.category,
        reason: "ambiguous_or_missing_merchant",
      });
      continue;
    }
    const key = `${t.account_id}::${normMerchKey}::${t.currency}`;
    if (!grouped.has(key)) grouped.set(key, []);
    grouped.get(key).push(t);
  }

  const recurringCandidates = [];
  for (const [, list] of grouped.entries()) {
    const latest = list[list.length - 1];
    if (list.length < 2) {
      rejectedPatterns.push({
        merchant: latest.merchant,
        occurrences: list.length,
        category: latest.category,
        reason: "single_non_recurring_transaction",
      });
      continue;
    }

    const amounts = list.map((x) => Number(x.amount));
    const avgAmount = amounts.reduce((a, b) => a + b, 0) / amounts.length;
    const maxDeviationPct =
      Math.max(...amounts.map((a) => Math.abs(a - avgAmount) / Math.max(avgAmount, 1))) * 100;

    const { avgGap, maxGapJitter } = computeGapMetrics(list.map((x) => x.transaction_date));
    const cycleRes = resolveBillingCycle({
      events: list.map((x) => ({ payment_date: x.transaction_date })),
    });
    const detectedFrequency = cycleRes.billing_cycle !== "unknown" ? cycleRes.billing_cycle : "irregular";

    if (detectedFrequency === "irregular" || (avgGap !== null && avgGap < 5)) {
      rejectedPatterns.push({
        merchant: latest.merchant,
        occurrences: list.length,
        category: latest.category,
        reason: "irregular_non_periodic_interval",
      });
      continue;
    }

    // Prevent variable irregular retail purchases from falsely passing if cadence jitter + high variance combine
    const isUtilityOrSubCategory = ["Utility/Bill", "Subscription", "Loan/EMI", "Insurance"].includes(latest.category);
    if (!isUtilityOrSubCategory && maxDeviationPct > 25 && (maxGapJitter === null || maxGapJitter > 3)) {
      rejectedPatterns.push({
        merchant: latest.merchant,
        occurrences: list.length,
        category: latest.category,
        reason: "high_amount_variance_and_schedule_jitter",
      });
      continue;
    }

    const isVariableAmount = maxDeviationPct > 15;
    const isBorderlineCount = detectedFrequency !== "yearly" && list.length < 3;
    const isConfirmed = !isVariableAmount && !isBorderlineCount;

    let confidence = isConfirmed ? 82 : 62;
    if (list.length >= 6) confidence += 10;
    else if (list.length >= 3) confidence += 6;
    if (maxGapJitter !== null && maxGapJitter <= 2.5) confidence += 5;
    if (isVariableAmount) confidence -= 6;
    confidence = Math.max(45, Math.min(96, confidence));

    const normMerch = normalizeMerchantName(latest.merchant).toLowerCase();
    const latestYmd = toYmd(latest.transaction_date);
    const gmailOverlap = gmailPayments.find((gp) => {
      const gpMerch = normalizeMerchantName(gp.normalized_merchant || gp.service_name || "").toLowerCase();
      if (!gpMerch || gpMerch !== normMerch) return false;
      const amtDiff = Math.abs(Number(gp.amount) - Number(latest.amount));
      if (amtDiff > Math.max(2, Number(latest.amount) * 0.05)) return false;
      const gpDate = toYmd(gp.payment_date || gp.created_at);
      if (!gpDate || !latestYmd) return false;
      const diffDays = Math.abs(
        (new Date(`${latestYmd}T00:00:00Z`) - new Date(`${gpDate}T00:00:00Z`)) / 86400000
      );
      return diffDays <= 3;
    });

    const obligationType =
      latest.category === "Loan/EMI"
        ? "loan_emi"
        : latest.category === "Insurance"
          ? "insurance"
          : latest.category === "Utility/Bill"
            ? "utility"
            : "subscription";

    const railCounts = {};
    for (const item of list) {
      const r = String(item.payment_rail || "OTHER").toUpperCase();
      railCounts[r] = (railCounts[r] || 0) + 1;
    }
    const primaryRail = Object.entries(railCounts).sort((a, b) => b[1] - a[1])[0]?.[0] || "OTHER";

    const candidate = {
      userId,
      accountId: latest.account_id,
      merchant: latest.merchant,
      category: latest.category,
      obligationType,
      classification: isConfirmed ? "confirmed" : "candidate",
      recurringClassification: "POTENTIAL_RECURRING",
      isPotentialRecurring: true,
      autoCreatedSubscription: false,
      primaryRail,
      transactionIds: list.map((item) => item.id),
      bankName: latest.bank_name,
      maskedAccountNumber: latest.masked_account_number,
      sources: [...new Set(list.map((item) => item.source))],
      occurrences: list.length,
      averageAmount: Math.round((avgAmount + Number.EPSILON) * 100) / 100,
      latestAmount: Number(latest.amount),
      amountVariancePct: Math.round(maxDeviationPct * 10) / 10,
      currency: latest.currency,
      detectedFrequency,
      confidence,
      requiresConfirmation: !isConfirmed,
      uncertainReason: isVariableAmount
        ? `Variable billing amounts (${Math.round(maxDeviationPct)}% range) across regular ${detectedFrequency} dates.`
        : isBorderlineCount
          ? `Only ${list.length} recurring ${detectedFrequency} charges observed so far; verify before confirming.`
          : null,
      gmailOverlapDetected: Boolean(gmailOverlap),
      gmailPaymentId: gmailOverlap ? gmailOverlap.id : null,
      lastTransactionDate: latest.transaction_date,
      events: list.map((item) => ({
        payment_date: item.transaction_date,
        payment_status: "completed",
        payment_type: "subscription",
        billing_cycle: detectedFrequency,
        transaction_direction: "DEBIT",
        amount: Number(item.amount),
        currency: item.currency,
        source: item.source,
      })),
    };

    // Link historical bank cadence to an existing subscription only as an
    // evidence hint. This path never creates or updates a subscription.
    const subscriptionMatches = existingSubscriptions
      .map((subscription) => ({
        subscription,
        match: evaluateCrossSourceMatch(
          {
            ...subscription,
            normalized_merchant: subscription.normalized_merchant || normalizeMerchantName(subscription.service_name),
          },
          {
            user_id: userId,
            source: "BANK_STATEMENT",
            service_name: candidate.merchant,
            normalized_merchant: normMerch,
            amount: candidate.averageAmount,
            currency: candidate.currency,
            billing_cycle: candidate.detectedFrequency,
          }
        ),
      }))
      .filter((item) => item.match.is_match)
      .sort((a, b) => b.match.confidence - a.match.confidence);
    if (subscriptionMatches.length) {
      candidate.matchedSubscription = {
        id: subscriptionMatches[0].subscription.id,
        service_name: subscriptionMatches[0].subscription.service_name,
        confidence: subscriptionMatches[0].match.confidence,
        reasons: subscriptionMatches[0].match.reasons,
      };
    }
    recurringCandidates.push(candidate);
  }

  const candidateConfidenceByKey = new Map(
    recurringCandidates.map((c) => [`${c.accountId}::${normalizeMerchantName(c.merchant)}::${c.currency}`, c])
  );
  const enrichedTxns = txns.map((t) => {
    const normKey = normalizeMerchantName(t.merchant);
    const cand = candidateConfidenceByKey.get(`${t.account_id}::${normKey}::${t.currency}`) || null;
    const isPotRec = Boolean(t.recurring_classification === "POTENTIAL_RECURRING" || (cand && !t.merchant_needs_review));
    return {
      ...t,
      merchant_needs_review: Boolean(t.merchant_needs_review),
      is_potential_recurring: isPotRec,
      recurring_classification: isPotRec ? "POTENTIAL_RECURRING" : t.recurring_classification || null,
      potential_recurring_cycle: cand?.detectedFrequency || null,
      confidence: Number(
        (isPotRec && cand?.confidence) ||
          t.extraction_confidence ||
          (t.merchant_needs_review ? 35 : 85)
      ),
    };
  });

  return { txns: enrichedTxns, recurringCandidates, rejectedPatterns, statusBreakdown, railBreakdown };
}

module.exports = {
  detectBankRecurringSummary,
};
