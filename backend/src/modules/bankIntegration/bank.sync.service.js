const { pool: db } = require("../../config/db");
const { normalizeMerchantName } = require("../../utils/merchantNormalizer");
const { evaluateCrossSourceMatch } = require("../../utils/crossSourceMatcher");
const {
  resolveBillingCycle,
  syncSubscriptionFromCandidate,
} = require("../../services/subscriptionPipelineService");
const {
  isSandboxEnabled,
  fetchProviderTransactions,
  getProviderMeta,
} = require("./bank.provider");
const { normalizeBankTransaction } = require("./bank.normalizer");
const { validateEncryptionKey } = require("../../utils/encryption");
const { expireStaleConsentsForUser } = require("./bank.consent.service");
const { SANDBOX_GROUND_TRUTH } = require("./sandboxDataset");

const activeSyncLocks = new Set();

async function withRetry(fn, { retries = 2, delayMs = 200 } = {}) {
  let attempt = 0;
  while (true) {
    try {
      return await fn();
    } catch (err) {
      const isTransient = err?.statusCode === 429 || err?.code === "RATE_LIMITED";
      if (!isTransient || attempt >= retries) throw err;
      attempt += 1;
      await new Promise((resolve) => setTimeout(resolve, delayMs * attempt));
    }
  }
}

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

function evaluateSandboxGroundTruth(recurringCandidates = [], rejectedPatterns = []) {
  const detectedByKey = new Map(
    recurringCandidates.map((c) => [normalizeMerchantName(c.merchant), c])
  );

  const missedExpected = [];
  let detectedExpectedCount = 0;

  for (const exp of SANDBOX_GROUND_TRUTH.expectedRecurring) {
    const match = detectedByKey.get(exp.merchantKey);
    if (match && match.detectedFrequency === exp.cycle) {
      detectedExpectedCount += 1;
    } else {
      missedExpected.push({ merchant: exp.merchantKey, expectedCycle: exp.cycle });
    }
  }

  const nonRecurringSet = new Set(SANDBOX_GROUND_TRUTH.expectedNonRecurringMerchants);
  const falsePositives = recurringCandidates
    .filter((c) => nonRecurringSet.has(normalizeMerchantName(c.merchant)))
    .map((c) => ({
      merchant: c.merchant,
      detectedFrequency: c.detectedFrequency,
      occurrences: c.occurrences,
    }));

  const rejectedExpectedNonRecurringCount = rejectedPatterns.filter((r) =>
    nonRecurringSet.has(normalizeMerchantName(r.merchant))
  ).length;

  return {
    expectedRecurringTotal: SANDBOX_GROUND_TRUTH.expectedRecurring.length,
    detectedExpectedCount,
    missedExpected,
    falsePositivesCount: falsePositives.length,
    falsePositives,
    rejectedExpectedNonRecurringCount,
  };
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

async function syncBankConnection({ userId, connectionId = null, accountIds = null }) {
  if (process.env.NODE_ENV === "production") {
    validateEncryptionKey({ required: true });
  }
  await expireStaleConsentsForUser(userId);

  let connection;
  if (connectionId) {
    const [rows] = await db.query(
      `SELECT id, user_id, provider, mode, external_reference, status, last_synced_at
       FROM bank_connections
       WHERE id = ? AND user_id = ?
       LIMIT 1`,
      [connectionId, userId]
    );
    connection = rows[0] || null;
  } else {
    const [rows] = await db.query(
      `SELECT id, user_id, provider, mode, external_reference, status, last_synced_at
       FROM bank_connections
       WHERE user_id = ? AND status = 'Active'
       ORDER BY updated_at DESC, id DESC
       LIMIT 1`,
      [userId]
    );
    connection = rows[0] || null;
  }

  if (!connection) {
    const err = new Error("No active bank connection found for this user.");
    err.statusCode = 404;
    throw err;
  }

  if (connection.status !== "Active") {
    const err = new Error(`Bank connection cannot sync while status is '${connection.status}'.`);
    err.statusCode = 403;
    err.code = `CONNECTION_${String(connection.status || "").toUpperCase()}`;
    throw err;
  }

  const lockKey = `${userId}:${connection.id}`;
  if (activeSyncLocks.has(lockKey)) {
    const err = new Error("Synchronization is already running for this bank connection.");
    err.statusCode = 409;
    err.code = "SYNC_IN_PROGRESS";
    throw err;
  }

  activeSyncLocks.add(lockKey);
  try {
    const [consentRows] = await db.query(
      `SELECT id, consent_reference, data_from, data_to, fetch_frequency, status, expires_at
       FROM bank_consents
       WHERE connection_id = ? AND user_id = ?
       ORDER BY id DESC
       LIMIT 1`,
      [connection.id, userId]
    );

    const consent = consentRows[0];
    if (!consent || consent.status !== "Active" || new Date(consent.expires_at) <= new Date()) {
      const err = new Error("Bank consent is missing, revoked, or expired. Re-authorization is required.");
      err.statusCode = 403;
      err.code = "CONSENT_INACTIVE_OR_EXPIRED";
      throw err;
    }

    if (connection.mode === "sandbox" && (process.env.NODE_ENV === "production" || !isSandboxEnabled())) {
      const err = new Error("Sandbox bank synchronization is disabled in production.");
      err.statusCode = 403;
      err.code = "SANDBOX_ONLY";
      throw err;
    }

    const providerMeta = getProviderMeta(connection.provider);
    if (!providerMeta || !providerMeta.isAvailable()) {
      const err = new Error(providerMeta?.availabilityReason() || "Provider is not configured.");
      err.statusCode = 503;
      err.code = "PROVIDER_NOT_CONFIGURED";
      throw err;
    }

    let accountQuery = `
      SELECT id, external_account_id, masked_account_number, account_type, bank_name, is_selected, status
      FROM bank_accounts
      WHERE connection_id = ? AND user_id = ? AND status = 'Active' AND is_selected = 1
    `;
    const accountParams = [connection.id, userId];

    if (Array.isArray(accountIds) && accountIds.length > 0) {
      accountQuery += ` AND id IN (${accountIds.map(() => "?").join(", ")})`;
      accountParams.push(...accountIds);
    }

    const [accounts] = await db.query(accountQuery, accountParams);
    if (!accounts.length) {
      const err = new Error("No active selected bank accounts found to synchronize.");
      err.statusCode = 400;
      throw err;
    }

    const sourceTag = connection.mode === "sandbox" ? "BANK_SANDBOX" : "Bank";
    const rawTransactions = await withRetry(() =>
      fetchProviderTransactions({
        providerId: connection.provider,
        accounts,
        dataFrom: consent.data_from,
        dataTo: consent.data_to,
      })
    );

    const accountByExternalId = new Map(accounts.map((a) => [a.external_account_id, a.id]));
    const allowedAccountIdSet = new Set(accounts.map((a) => Number(a.id)));

    let insertedCount = 0;
    let duplicateCount = 0;
    let skippedCount = 0;

    for (const raw of rawTransactions) {
      const resolvedAccountId =
        allowedAccountIdSet.has(Number(raw.accountId))
          ? Number(raw.accountId)
          : accountByExternalId.get(raw.externalAccountId) || null;

      if (!resolvedAccountId) {
        skippedCount += 1;
        continue;
      }

      const normalized = normalizeBankTransaction(
        { ...raw, accountId: resolvedAccountId },
        { userId, environment: connection.mode, sourceOverride: sourceTag }
      );
      if (!normalized) {
        skippedCount += 1;
        continue;
      }

      const [result] = await db.query(
        `INSERT IGNORE INTO bank_transactions
           (user_id, account_id, external_transaction_id, merchant, amount, currency,
            transaction_date, direction, category, payment_rail, payment_status,
            upi_reference, upi_reference_hash, upi_reference_encrypted,
            upi_vpa, upi_vpa_encrypted, narration_summary, narration_summary_encrypted,
            merchant_needs_review, extraction_confidence,
            transaction_hash, source, environment)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          normalized.userId,
          normalized.accountId,
          normalized.externalTransactionId,
          normalized.merchant,
          normalized.amount,
          normalized.currency,
          normalized.transactionDate,
          normalized.direction,
          normalized.category,
          normalized.paymentRail,
          normalized.paymentStatus,
          normalized.upiReference,
          normalized.upiReferenceHash,
          normalized.upiReferenceEncrypted,
          normalized.upiVpa,
          normalized.upiVpaEncrypted,
          normalized.narrationSummary,
          normalized.narrationSummaryEncrypted,
          normalized.merchantNeedsReview ? 1 : 0,
          normalized.extractionConfidence ?? null,
          normalized.transactionHash,
          normalized.source,
          normalized.environment,
        ]
      );

      if (result.affectedRows > 0) {
        insertedCount += 1;
      } else {
        duplicateCount += 1;
      }
    }

    // Run recurring payment detection engine on persisted completed debit bank_transactions.
    // Phase 1 rule: Mark recurring patterns as POTENTIAL_RECURRING without automatically creating confirmed active subscriptions.
    const recurringSummary = await detectBankRecurringSummary(userId);
    const detectionErrors = [];
    const potentialRecurringTxnIds = [];

    for (const cand of recurringSummary.recurringCandidates) {
      if (["Loan/EMI", "Insurance", "Refund/Reversal"].includes(cand.category)) continue;
      const candSource = cand.sources?.includes("BANK_SANDBOX") ? "BANK_SANDBOX" : "Bank";
      if (candSource === "BANK_SANDBOX" && (process.env.NODE_ENV === "production" || !isSandboxEnabled())) continue;

      if (Array.isArray(cand.transactionIds)) {
        potentialRecurringTxnIds.push(...cand.transactionIds);
      }
    }

    await db.query(
      "UPDATE bank_transactions SET recurring_classification = NULL WHERE user_id = ? AND recurring_classification = 'POTENTIAL_RECURRING'",
      [userId]
    );
    if (potentialRecurringTxnIds.length > 0) {
      const uniqueIds = [...new Set(potentialRecurringTxnIds)];
      await db.query(
        `UPDATE bank_transactions SET recurring_classification = 'POTENTIAL_RECURRING' WHERE user_id = ? AND id IN (${uniqueIds.map(() => "?").join(", ")})`,
        [userId, ...uniqueIds]
      );
    }

    const confirmedRecurringCount = recurringSummary.recurringCandidates.filter(
      (c) => c.classification === "confirmed"
    ).length;
    const candidateRecurringCount = recurringSummary.recurringCandidates.filter(
      (c) => c.classification === "candidate"
    ).length;
    const potentialRecurringCount = recurringSummary.recurringCandidates.filter(
      (c) => !["Loan/EMI", "Insurance", "Refund/Reversal"].includes(c.category)
    ).length;

    const groundTruthEvaluation =
      connection.mode === "sandbox"
        ? evaluateSandboxGroundTruth(recurringSummary.recurringCandidates, recurringSummary.rejectedPatterns)
        : null;

    await db.query(
      `UPDATE bank_connections SET last_synced_at = NOW(), last_error = NULL WHERE id = ? AND user_id = ?`,
      [connection.id, userId]
    );
    const [[updatedConn]] = await db.query(
      `SELECT last_synced_at FROM bank_connections WHERE id = ? AND user_id = ? LIMIT 1`,
      [connection.id, userId]
    );

    return {
      connectionId: connection.id,
      provider: connection.provider,
      mode: connection.mode,
      source: sourceTag,
      accountsSynced: accounts.length,
      totalDatasetTransactions: rawTransactions.length,
      fetchedCount: rawTransactions.length,
      insertedCount,
      duplicateCount,
      skippedCount,
      recurringCandidatesDetected: recurringSummary.recurringCandidates.length,
      potentialRecurringCount,
      autoCreatedSubscriptions: 0,
      confirmedRecurringCount,
      candidateRecurringCount,
      statusBreakdown: recurringSummary.statusBreakdown,
      railBreakdown: recurringSummary.railBreakdown,
      rejectedPatternsCount: recurringSummary.rejectedPatterns.length,
      falsePositivesCount: groundTruthEvaluation ? groundTruthEvaluation.falsePositivesCount : 0,
      detectionErrors,
      groundTruthEvaluation,
      recurringCandidates: recurringSummary.recurringCandidates,
      rejectedPatterns: recurringSummary.rejectedPatterns,
      lastSyncedAt: updatedConn?.last_synced_at
        ? new Date(updatedConn.last_synced_at).toISOString()
        : new Date().toISOString(),
    };
  } catch (syncErr) {
    await db
      .query(`UPDATE bank_connections SET last_error = ? WHERE id = ? AND user_id = ?`, [
        String(syncErr.message || "Bank sync failed").slice(0, 250),
        connection.id,
        userId,
      ])
      .catch(() => {});
    throw syncErr;
  } finally {
    activeSyncLocks.delete(lockKey);
  }
}

module.exports = {
  syncBankConnection,
  detectBankRecurringSummary,
  evaluateSandboxGroundTruth,
};
