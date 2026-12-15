const { pool: db } = require("../config/db");
const { getSourceAdapter } = require("./sourceAdapters");
const { findCrossSourceCandidates } = require("../utils/crossSourceMatcher");
const { getAccountPaymentFilter } = require("../utils/accountFilter");
const {
  normalizeStatus,
  findCrossSourceDuplicatePayment,
  syncSubscriptionFromCandidate,
  getSourceStrength,
} = require("./subscriptionPipelineService");

/**
 * Unified Subscription Service
 *
 * Provides a source-independent ingestion, persistence, and retrieval layer.
 * All sources (Gmail, Manual, future Google Play / Apple) flow through here.
 */

/**
 * Ingests a raw subscription from a given source for a user.
 *
 * @param {string} sourceName - 'gmail', 'manual', 'google_play', etc.
 * @param {object} rawData - Source-specific payload
 * @param {number|string} userId - Authenticated user ID
 * @param {object} context - Additional metadata (e.g. account email, connection id)
 * @returns {Promise<object>} Persistence result
 */
async function ingestSubscription(sourceName, rawData, userId, context = {}) {
  const adapter = getSourceAdapter(sourceName);
  const normalized = adapter.normalize(rawData, context);

  if (!normalized) {
    throw new Error(`Failed to normalize subscription for source "${sourceName}".`);
  }

  // Audit Log (NO secrets, passwords, or tokens)
  console.log(`[Pipeline] source=${normalized.source} user=${userId} merchant="${normalized.service_name}" cycle=${normalized.billing_cycle || "unknown"} renewalType=${normalized.renewal_type || "not_detected"}`);

  const metadataJson = JSON.stringify(normalized.metadata || {});
  const isTrial = normalized.payment_status === "trial" || normalized.subscription_status === "trial" || (normalized.amount === 0 && normalized.subscription_status === "trial");
  const paymentStatus = isTrial ? "trial" : (normalized.payment_status || "completed");
  const isSubscriptionPayment = normalized.payment_type === "subscription" || Boolean(rawData.create_subscription);

  let paymentIdRow = null;
  let isDuplicate = false;
  let isNew = false;

  // Cross-source transaction duplicate detection (prevents double counting Gmail + SMS + Receipt)
  const crossDup = await findCrossSourceDuplicatePayment(db, userId, {
    ...normalized,
    payment_status: paymentStatus,
    payment_id: normalized.metadata?.payment_id || normalized.metadata?.transaction_reference || null,
  });

  if (crossDup && String(crossDup.source || "").toLowerCase() !== String(normalized.source || "").toLowerCase()) {
    isDuplicate = true;
    paymentIdRow = crossDup.id;
    let existingMeta = {};
    try {
      existingMeta = typeof crossDup.metadata === "string" ? JSON.parse(crossDup.metadata) : crossDup.metadata || {};
    } catch {
      existingMeta = {};
    }
    const linked = Array.isArray(existingMeta.linked_sources) ? existingMeta.linked_sources : [crossDup.source];
    if (!linked.includes(normalized.source)) linked.push(normalized.source);

    const existingStrength = getSourceStrength(crossDup.source, crossDup.confidence);
    const incomingStrength = getSourceStrength(normalized.source, normalized.confidence);
    const updatedMeta = {
      ...existingMeta,
      linked_sources: linked,
      cross_source_refs: {
        ...(existingMeta.cross_source_refs || {}),
        [normalized.source]: normalized.source_id,
      },
    };
    if (incomingStrength <= existingStrength && Math.abs(Number(crossDup.amount) - Number(normalized.amount)) > 0.01) {
      updatedMeta.source_conflicts = [
        ...(Array.isArray(existingMeta.source_conflicts) ? existingMeta.source_conflicts : []),
        { field: "amount", kept: crossDup.amount, kept_source: crossDup.source, ignored: normalized.amount, ignored_source: normalized.source },
      ].slice(-5);
    }

    await db.query(
      "UPDATE payments SET metadata = ?, provider_subscription_id = COALESCE(provider_subscription_id, ?) WHERE id = ? AND user_id = ?",
      [JSON.stringify(updatedMeta), normalized.provider_subscription_id || null, crossDup.id, userId]
    );
  } else {
    // 1. Save payment transaction record into payments table with idempotent source deduplication
    const paymentCategory =
      normalized.category && ["CREDIT", "REVERSAL", "REFUND", "FAILED", "PENDING", "NEEDS_REVIEW", "SUBSCRIPTION", "PAYMENT"].includes(normalized.category)
        ? normalized.category
        : paymentStatus === "failed"
        ? "FAILED"
        : paymentStatus === "pending"
        ? "PENDING"
        : paymentStatus === "refunded"
        ? "REFUND"
        : isSubscriptionPayment
        ? "SUBSCRIPTION"
        : "PAYMENT";

    const [result] = await db.query(
      `INSERT INTO payments (
         user_id, payment_type, service_name, normalized_merchant, amount, currency,
         billing_cycle, next_billing_date, renewal_type, provider_subscription_id, payment_date,
         email_id, payment_id, source, source_id, category, confidence, payment_status,
         subscription_status, gmail_account_email, gmail_connection_id,
         transaction_direction, bank_name, account_last4, transaction_fingerprint,
         metadata, created_at
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NOW())
       ON DUPLICATE KEY UPDATE
         payment_type = VALUES(payment_type),
         service_name = VALUES(service_name),
         normalized_merchant = VALUES(normalized_merchant),
         amount = VALUES(amount),
         currency = VALUES(currency),
         billing_cycle = VALUES(billing_cycle),
         next_billing_date = VALUES(next_billing_date),
         renewal_type = VALUES(renewal_type),
         provider_subscription_id = COALESCE(VALUES(provider_subscription_id), provider_subscription_id),
         payment_date = VALUES(payment_date),
         payment_id = COALESCE(VALUES(payment_id), payment_id),
         category = VALUES(category),
         confidence = VALUES(confidence),
         payment_status = VALUES(payment_status),
         subscription_status = VALUES(subscription_status),
         gmail_account_email = COALESCE(VALUES(gmail_account_email), gmail_account_email),
         gmail_connection_id = COALESCE(VALUES(gmail_connection_id), gmail_connection_id),
         transaction_direction = COALESCE(VALUES(transaction_direction), transaction_direction),
         bank_name = COALESCE(VALUES(bank_name), bank_name),
         account_last4 = COALESCE(VALUES(account_last4), account_last4),
         transaction_fingerprint = COALESCE(VALUES(transaction_fingerprint), transaction_fingerprint),
         metadata = VALUES(metadata)`,
      [
        userId,
        isSubscriptionPayment ? "subscription" : "payment",
        normalized.service_name,
        normalized.normalized_merchant,
        normalized.amount,
        normalized.currency,
        normalized.billing_cycle,
        normalized.next_billing_date,
        normalized.renewal_type || "not_detected",
        normalized.provider_subscription_id || null,
        normalized.payment_date,
        normalized.email_id,
        normalized.metadata?.payment_id || normalized.metadata?.transaction_reference || null,
        normalized.source,
        normalized.source_id,
        paymentCategory,
        normalized.confidence,
        paymentStatus,
        normalized.subscription_status || "needs_verification",
        normalized.gmail_account_email,
        normalized.gmail_connection_id,
        normalized.transaction_direction || null,
        normalized.bank_name || null,
        normalized.account_last4 || null,
        normalized.transaction_fingerprint || null,
        metadataJson,
      ]
    );
    paymentIdRow = result.insertId || null;
    isDuplicate = result.affectedRows === 2;
    isNew = result.affectedRows === 1;
  }

  // 2. Reconcile subscription entity ONLY for subscription/recurring payments & events (never bare regular payments)
  let subOutcome = null;
  if (isSubscriptionPayment && rawData.create_subscription !== false && rawData.save_as !== "payment") {
    subOutcome = await syncSubscriptionFromCandidate(db, userId, {
      ...normalized,
      payment_status: paymentStatus,
    });
  }

  return {
    id: subOutcome?.subscription_id || paymentIdRow,
    payment_id: paymentIdRow,
    subscription_id: subOutcome?.subscription_id || null,
    classified: subOutcome?.classified || null,
    is_new: isNew,
    is_duplicate: isDuplicate,
    normalized,
  };
}

/**
 * Retrieves normalized subscriptions for an authenticated user.
 * Queries the dedicated subscriptions table, keeping subscription entities
 * completely separated from individual payment transaction events.
 *
 * @param {number|string} userId
 * @param {object} options - Filtering options (source, status)
 * @returns {Promise<Array<object>>}
 */
async function getUserSubscriptions(userId, options = {}) {
  const accountFilter = await getAccountPaymentFilter(userId, options.account);
  const params = [...accountFilter.subscriptionParams];
  const subscriptionWhereClause = accountFilter.subscriptionWhereClause.replace(
    /\b(user_id|source|gmail_connection_id|gmail_account_email)\b/g,
    "subscriptions.$1"
  );
  let query = `
    SELECT
      subscriptions.id, subscriptions.user_id, 'subscription' as payment_type,
      subscriptions.service_name, subscriptions.normalized_merchant,
      subscriptions.plan_name, subscriptions.provider_subscription_id,
      subscriptions.amount, subscriptions.currency, subscriptions.billing_cycle,
      subscriptions.next_billing_date, subscriptions.renewal_type,
      subscriptions.last_payment_date as payment_date,
      subscriptions.source, subscriptions.source_id, subscriptions.sources_json,
      subscriptions.category, subscriptions.confidence,
      subscriptions.status as subscription_status,
      subscriptions.status_confidence, subscriptions.status_evidence,
      subscriptions.status_verified_at, subscriptions.evidence_summary,
      subscriptions.first_detected_at, subscriptions.last_detected_at,
      subscriptions.cancellation_date, subscriptions.cancellation_evidence,
      subscriptions.metadata, subscriptions.created_at, subscriptions.updated_at,
      subscriptions.gmail_account_email, subscriptions.gmail_connection_id,
      subscriptions.last_email_id, subscriptions.last_payment_id,
      linked_payment.payment_status AS payment_status,
      linked_payment.payment_id AS payment_id,
      linked_payment.payment_date AS linked_payment_date,
      linked_payment.amount AS linked_payment_amount,
      linked_payment.currency AS linked_payment_currency,
      linked_payment.metadata AS linked_payment_metadata,
      (
        SELECT COUNT(*)
        FROM payments AS pc
        WHERE pc.user_id = subscriptions.user_id
          AND pc.normalized_merchant COLLATE utf8mb4_unicode_ci = subscriptions.normalized_merchant COLLATE utf8mb4_unicode_ci
          AND pc.payment_status = 'completed'
          AND pc.ignored_at IS NULL
          AND (subscriptions.source <> 'gmail' OR (
            (subscriptions.gmail_connection_id IS NOT NULL AND pc.gmail_connection_id = subscriptions.gmail_connection_id)
            OR (subscriptions.gmail_connection_id IS NULL AND pc.gmail_account_email COLLATE utf8mb4_unicode_ci = subscriptions.gmail_account_email COLLATE utf8mb4_unicode_ci)
          ))
      ) AS completed_payments_count
    FROM subscriptions
    LEFT JOIN payments AS linked_payment
      ON linked_payment.id = (
        SELECT p.id
        FROM payments AS p
        WHERE p.user_id = subscriptions.user_id
          AND (
            (subscriptions.last_payment_id IS NOT NULL AND
              p.payment_id COLLATE utf8mb4_unicode_ci = subscriptions.last_payment_id COLLATE utf8mb4_unicode_ci)
            OR (subscriptions.last_email_id IS NOT NULL AND
              p.email_id COLLATE utf8mb4_unicode_ci = subscriptions.last_email_id COLLATE utf8mb4_unicode_ci)
          )
          AND (subscriptions.source <> 'gmail' OR p.gmail_connection_id = subscriptions.gmail_connection_id)
        ORDER BY p.payment_date DESC, p.id DESC
        LIMIT 1
      )
    WHERE ${subscriptionWhereClause}
  `;

  if (options.source) {
    query += " AND subscriptions.source = ?";
    params.push(options.source);
  }

  if (options.status) {
    query += " AND subscriptions.status = ?";
    params.push(options.status);
  } else {
    query += " AND subscriptions.status NOT IN ('pending', 'failed', 'unpaid', 'refunded')";
  }

  if (process.env.NODE_ENV === "production") {
    query += " AND subscriptions.source <> 'BANK_SANDBOX'";
  }

  query += " ORDER BY subscriptions.created_at DESC";

  const [rows] = await db.query(query, params);

  const safeParseMeta = (val) => {
    if (!val) return {};
    if (typeof val === "object") return val;
    try {
      return JSON.parse(val);
    } catch {
      return {};
    }
  };

  const mapped = rows
    // Never surface unpaid/unconfirmed reminder emails masquerading as subscriptions,
    // even if a historical verification status (e.g. 'cancelled') was previously set on them.
    .filter((r) => {
      if (r.source === "gmail") {
        const linkedPayStatus = String(r.payment_status || "").toLowerCase();
        const subMeta = safeParseMeta(r.metadata);
        const payMeta = safeParseMeta(r.linked_payment_metadata);
        const reason = String(subMeta.classification_reason || payMeta.classification_reason || "").toLowerCase();
        const cls = String(subMeta.classification || payMeta.classification || "").toUpperCase();
        const completedCount = Number(r.completed_payments_count || 0);
        const isUnpaidReminder =
          linkedPayStatus === "unpaid" ||
          cls === "UNPAID" ||
          reason === "unconfirmed_reminder" ||
          reason === "invoice_unpaid";

        if (isUnpaidReminder && completedCount === 0) {
          return false;
        }
      }
      return true;
    })
    .map((r) => {
    const parseJson = (val, fallback = null) => {
      if (!val) return fallback;
      if (typeof val === "object") return val;
      try {
        return JSON.parse(val);
      } catch {
        return fallback;
      }
    };

    const parsedMeta = parseJson(r.metadata, {}) || {};
    const parsedPaymentMeta = parseJson(r.linked_payment_metadata, {}) || {};
    const parsedSources = parseJson(r.sources_json, null);
    const parsedEvidence = parseJson(r.status_evidence, null);

    const sourceVal = r.source || "unknown";
    const sourcesList =
      Array.isArray(parsedSources) && parsedSources.length > 0
        ? [...new Set(parsedSources.filter(Boolean))]
        : [sourceVal];
    const resolvedStatus = normalizeStatus(r.subscription_status);
    const resolvedRenewalType =
      r.renewal_type && ["confirmed", "estimated", "not_detected"].includes(r.renewal_type)
        ? r.renewal_type
        : r.next_billing_date
        ? (parsedMeta.renewal_type || "estimated")
        : "not_detected";

    return {
      ...r,
      amount: Number(r.amount) || 0,
      confidence: Number(r.confidence) || 0,
      status_confidence: r.status_confidence !== null && r.status_confidence !== undefined ? Number(r.status_confidence) : Number(r.confidence) || 0,
      subscription_status: resolvedStatus,
      billing_cycle: r.billing_cycle || "unknown",
      renewal_type: resolvedRenewalType,
      status_evidence: Array.isArray(parsedEvidence) ? parsedEvidence : [],
      evidence_summary: r.evidence_summary || parsedMeta.evidence_type || (Array.isArray(parsedEvidence) ? parsedEvidence[0] : null) || null,
      source: sourceVal,
      sources: sourcesList,
      primary_source: sourceVal,
      first_detected: r.first_detected_at || r.created_at || null,
      subscription_start_date: parsedMeta?.subscription_start_date || r.first_detected_at || null,
      metadata: parsedMeta,
      linked_payment_metadata: parsedPaymentMeta,
    };
  });

  // Deduplicate ONLY true legacy duplicate Gmail subscription rows for the same plan/tier,
  // preserving multiple distinct subscriptions under the same merchant.
  const deduped = [];
  const seenGmail = new Map();
  for (const item of mapped) {
    if (item.source === "gmail" && item.normalized_merchant && item.normalized_merchant !== "unknown") {
      const scope = item.gmail_connection_id || String(item.gmail_account_email || "unassigned").toLowerCase();
      const planDisc = String(
        item.provider_subscription_id ||
          item.plan_name ||
          item.metadata?.plan_name ||
          `${Math.round(Number(item.amount) || 0)}|${item.currency || "INR"}|${item.billing_cycle || "unknown"}`
      )
        .toLowerCase()
        .trim();
      const key = `${item.user_id}|${scope}|${item.normalized_merchant}|${planDisc}`;
      const existingIdx = seenGmail.get(key);
      if (existingIdx !== undefined) {
        const existing = deduped[existingIdx];
        const existingScore =
          (existing.subscription_status === "active" ? 2 : 0) +
          (existing.metadata?.plan_name ? 1 : 0) +
          (existing.payment_date ? new Date(existing.payment_date).getTime() / 1e13 : 0);
        const itemScore =
          (item.subscription_status === "active" ? 2 : 0) +
          (item.metadata?.plan_name ? 1 : 0) +
          (item.payment_date ? new Date(item.payment_date).getTime() / 1e13 : 0);
        if (itemScore > existingScore) {
          deduped[existingIdx] = item;
        }
        continue;
      }
      seenGmail.set(key, deduped.length);
    }
    deduped.push(item);
  }

  return deduped;
}

/**
 * Returns potential cross-source match candidates for the authenticated user.
 *
 * @param {number|string} userId
 * @returns {Promise<Array<object>>}
 */
async function getCrossSourceMatches(userId, options = {}) {
  const subscriptions = await getUserSubscriptions(userId, options);
  return findCrossSourceCandidates(subscriptions);
}

module.exports = {
  ingestSubscription,
  getUserSubscriptions,
  getCrossSourceMatches,
};
