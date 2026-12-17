const { pool: db } = require("../config/db");
const { decrypt } = require("../utils/encryption");
const {
  fetchSubscriptionEmails,
  getConnectedGmailEmail,
  fetchGmailHistoryMessages,
  setupGmailWatch,
} = require("./gmailServices");
const { detectPayment } = require("./subscriptionDetector");
const { evaluateUserNotifications } = require("./notificationService");
const { normalizeMerchantName } = require("../utils/merchantNormalizer");
const {
  isQuotaError,
  isNetworkError,
  isAuthRevokedError,
  getRetryAfterSeconds,
} = require("../utils/gmailErrors");
const { formatCalendarDate } = require("../utils/dateUtils");
const {
  syncSubscriptionFromCandidate,
  findCrossSourceDuplicatePayment,
  buildTransactionFingerprint,
  getSourceStrength,
} = require("./subscriptionPipelineService");
const { extractExternalRef } = require("../utils/crossSourceMatcher");

// In-memory concurrency locks to prevent overlapping history syncs per connection ID
const activeHistorySyncs = new Set();
const CURRENT_DETECTION_VERSION = "v2_universal_ai";
let detectionVersionColumnVerified = false;

async function ensureDetectionVersionColumn() {
  if (detectionVersionColumnVerified) return;
  try {
    const [cols] = await db.query("SHOW COLUMNS FROM gmail_connections LIKE 'detection_version'");
    if (!cols.length) {
      await db.query("ALTER TABLE gmail_connections ADD COLUMN detection_version VARCHAR(32) NULL DEFAULT NULL");
    }
    detectionVersionColumnVerified = true;
  } catch (err) {
    console.warn("[gmailSyncService] Unable to verify detection_version column:", err.message);
  }
}

/**
 * Validates whether a history ID is a valid numeric string or number
 */
function isNumericHistoryId(val) {
  if (val === null || val === undefined) return false;
  const str = String(val).trim();
  return /^\d+$/.test(str);
}

const { classifyMerchantCategory } = require("../config/merchantCatalog");

/**
 * Classifies service category based on catalog metadata, name and billing cycle text
 */
function classifyPayment(payment) {
  return classifyMerchantCategory(payment?.service_name || "", payment || {});
}

/**
 * Persists a single detected email transaction to MySQL with:
 * - Multi-email duplicate transaction detection (by email_id, payment_id, and same-day un-ID'd fallback)
 * - Preservation of distinct legitimate transactions (different payment_id or different billing dates)
 * - Refund handling that preserves and updates the related original payment without creating completed charges
 * - Strict separation: only confirmed completed recurring payments populate the `subscriptions` table
 */
async function persistDetectedEmailPayment(userId, gmailEmail, connectionId, payment, detectedVia = "gmail_receipt_scan") {
  if (!payment || !userId) {
    return { inserted: false, duplicate: false, refunded: false };
  }

  payment = { ...payment };
  const candidateSourceId = payment.source_email_id || payment.email_id || null;
  let priorEditMetadata = {};
  if (candidateSourceId) {
    const [editedRows] = await db.query("SELECT service_name, amount, currency, payment_date, payment_type, payment_status, billing_cycle, next_billing_date, category, subscription_status, metadata FROM payments WHERE user_id = ? AND email_id = ? LIMIT 1", [userId, candidateSourceId]);
    const prior = editedRows[0];
    if (prior) {
      try { priorEditMetadata = typeof prior.metadata === "string" ? JSON.parse(prior.metadata) : prior.metadata || {}; } catch { priorEditMetadata = {}; }
      const corrected = new Set(Array.isArray(priorEditMetadata.user_corrected_fields) ? priorEditMetadata.user_corrected_fields : []);
      for (const field of ["service_name", "amount", "currency", "payment_type", "payment_status", "billing_cycle", "next_billing_date", "category", "subscription_status"]) if (corrected.has(field)) payment[field] = prior[field];
      if (corrected.has("payment_date")) payment.payment_date = prior.payment_date;
    }
  }

  const merchantCategory = classifyPayment(payment);
  const classificationCategory =
    payment.category ||
    (payment.payment_type === "subscription"
      ? "SUBSCRIPTION"
      : payment.payment_type === "payment"
      ? "PAYMENT"
      : "NEEDS_REVIEW");
  const confidence = payment.confidence || (payment.amount > 0 && payment.currency ? 94 : 70);
  const normalizedMerchant = normalizeMerchantName(payment.service_name);
  const sourceId = payment.source_email_id || payment.email_id || null;
  const paymentStatus = payment.payment_status || "completed";
  const paymentDateCalendar = formatCalendarDate(payment.payment_date, true);
  const accountSql = "(gmail_connection_id = ? OR (gmail_connection_id IS NULL AND LOWER(gmail_account_email) = LOWER(?)))";

  const baseMetadata = {
    ...priorEditMetadata,
    raw_service_name: payment.service_name,
    merchant_name: payment.merchant_name || payment.service_name,
    product_name: payment.product_name || null,
    plan_name: payment.plan_name || null,
    merchant_category: merchantCategory,
    payment_method: payment.payment_method || null,
    billing_provider: payment.billing_provider || null,
    is_ai_service: Boolean(payment.is_ai_service),
    tax_amount: payment.tax_amount ?? null,
    discount_amount: payment.discount_amount ?? null,
    classification: classificationCategory,
    classification_reason: payment.classification_reason || null,
    lifecycle_evidence: payment.lifecycle_evidence || null,
    provider_subscription_id: payment.provider_subscription_id || null,
    renewal_type: payment.renewal_type || "not_detected",
    has_recurring_signal: Boolean(payment.has_recurring_signal),
    has_mandate: Boolean(payment.has_mandate),
    has_explicit_activation: Boolean(payment.has_explicit_activation),
    email_id: sourceId,
    payment_id: payment.payment_id || null,
    detected_via: detectedVia,
  };
  if (Array.isArray(priorEditMetadata.user_corrected_fields)) baseMetadata.user_corrected_fields = priorEditMetadata.user_corrected_fields;
  if (priorEditMetadata.original_values) baseMetadata.original_values = priorEditMetadata.original_values;
  if (priorEditMetadata.field_provenance) baseMetadata.field_provenance = priorEditMetadata.field_provenance;
  if (priorEditMetadata.notes) baseMetadata.notes = priorEditMetadata.notes;

  // 1. Refund notification handling:
  // Never create a new completed payment. Link and update the original transaction if found, preserving history.
  if (paymentStatus === "refunded") {
    let relatedOriginal = null;
    if (payment.payment_id) {
      const [byTxnId] = await db.query(
        `SELECT id, email_id, payment_id, metadata
         FROM payments
         WHERE user_id = ? AND ${accountSql} AND payment_id = ? AND payment_status = 'completed'
         ORDER BY payment_date DESC, id DESC
         LIMIT 1`,
        [userId, connectionId, gmailEmail, payment.payment_id]
      );
      relatedOriginal = byTxnId[0] || null;
    }

    if (!relatedOriginal && normalizedMerchant && normalizedMerchant !== "unknown") {
      const [byMerchantAmt] = await db.query(
        `SELECT id, email_id, payment_id, metadata
         FROM payments
         WHERE user_id = ? AND ${accountSql} AND normalized_merchant = ? AND amount = ? AND currency = ? AND payment_status = 'completed'
         ORDER BY payment_date DESC, id DESC
         LIMIT 1`,
        [userId, connectionId, gmailEmail, normalizedMerchant, payment.amount, payment.currency]
      );
      relatedOriginal = byMerchantAmt[0] || null;
    }

    if (relatedOriginal) {
      let existingMeta = {};
      try {
        existingMeta =
          typeof relatedOriginal.metadata === "string"
            ? JSON.parse(relatedOriginal.metadata)
            : relatedOriginal.metadata || {};
      } catch {
        existingMeta = {};
      }
      const updatedOrigMeta = JSON.stringify({
        ...existingMeta,
        original_payment_status: "completed",
        refund_status: "refunded",
        refund_email_id: sourceId,
        refunded_at: new Date().toISOString(),
      });

      await db.query(
        `UPDATE payments
         SET payment_status = 'refunded',
             metadata = ?
         WHERE id = ? AND user_id = ? AND ${accountSql}`,
        [updatedOrigMeta, relatedOriginal.id, userId, connectionId, gmailEmail]
      );
    }

    const refundMetadata = JSON.stringify({
      ...baseMetadata,
      related_payment_id: relatedOriginal ? relatedOriginal.id : null,
      refund_recorded: true,
    });

    await db.query(
      `INSERT INTO payments (
         user_id, payment_type, service_name, normalized_merchant, amount, currency, billing_cycle,
         next_billing_date, payment_date, email_id, payment_id, source, source_id, category,
         confidence, payment_status, subscription_status, gmail_account_email, gmail_connection_id, metadata
       )
       VALUES (?, ?, ?, ?, ?, ?, ?, NULL, ?, ?, ?, 'gmail', ?, 'REFUNDED', ?, 'refunded', ?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         payment_status = 'refunded',
         category = 'REFUNDED',
         metadata = VALUES(metadata)`,
      [
        userId,
        payment.payment_type || "unclassified",
        payment.service_name,
        normalizedMerchant,
        payment.amount,
        payment.currency,
        payment.billing_cycle || null,
        payment.payment_date,
        sourceId,
        payment.payment_id,
        sourceId,
        confidence,
        payment.subscription_status || "cancelled",
        gmailEmail,
        connectionId,
        refundMetadata,
      ]
    );

    console.log(
      `[PaymentSync] userId=${userId} merchant="${payment.service_name}" status="refunded" relatedOriginalId=${relatedOriginal ? relatedOriginal.id : "none"}`
    );
    return { inserted: false, duplicate: false, refunded: true, relatedOriginalId: relatedOriginal?.id || null };
  }

  // 2. Duplicate Transaction Check across different email formats for completed payments
  if (paymentStatus === "completed") {
    let existingDup = null;

    if (payment.payment_id) {
      // Same user & identical external transaction ID with a different email_id -> same transaction!
      const [dupByTxnId] = await db.query(
        `SELECT id, email_id, payment_id, metadata
         FROM payments
         WHERE user_id = ? AND ${accountSql} AND payment_id = ? AND payment_status = 'completed'
           AND (email_id IS NULL OR email_id != ?)
         LIMIT 1`,
        [userId, connectionId, gmailEmail, payment.payment_id, sourceId || ""]
      );
      existingDup = dupByTxnId[0] || null;
    } else if (normalizedMerchant && normalizedMerchant !== "unknown" && paymentDateCalendar) {
      // Missing payment_id: only match same-day same-merchant same-amount if the new email lacks a distinct payment_id
      const [dupSameDay] = await db.query(
        `SELECT id, email_id, payment_id, metadata
         FROM payments
         WHERE user_id = ? AND ${accountSql} AND normalized_merchant = ? AND amount = ? AND currency = ?
           AND payment_status = 'completed'
           AND DATE(payment_date) = ?
           AND (email_id IS NULL OR email_id != ?)
         LIMIT 1`,
        [userId, connectionId, gmailEmail, normalizedMerchant, payment.amount, payment.currency, paymentDateCalendar, sourceId || ""]
      );
      existingDup = dupSameDay[0] || null;
    }

    if (existingDup) {
      let existingMeta = {};
      try {
        existingMeta =
          typeof existingDup.metadata === "string"
            ? JSON.parse(existingDup.metadata)
            : existingDup.metadata || {};
      } catch {
        existingMeta = {};
      }
      const relatedEmails = Array.isArray(existingMeta.duplicate_email_ids)
        ? existingMeta.duplicate_email_ids
        : [];
      if (sourceId && !relatedEmails.includes(sourceId)) {
        relatedEmails.push(sourceId);
      }

      await db.query(
        `UPDATE payments SET metadata = ? WHERE id = ? AND user_id = ? AND ${accountSql}`,
        [JSON.stringify({ ...existingMeta, duplicate_email_ids: relatedEmails }), existingDup.id, userId, connectionId, gmailEmail]
      );

      console.log(
        `[PaymentSync] userId=${userId} merchant="${payment.service_name}" status="duplicate_skipped" existingPaymentId=${existingDup.id} txnId="${payment.payment_id || "none"}"`
      );
      return { inserted: false, duplicate: true, refunded: false };
    }
  }

  // Check prior row status before cross-source / upsert so we know whether a Gmail email was already linked
  let priorPaymentStatus = null;
  if (sourceId) {
    const [priorRows] = await db.query(
      "SELECT id, source, payment_status FROM payments WHERE user_id = ? AND email_id = ? LIMIT 1",
      [userId, sourceId]
    );
    if (priorRows.length) {
      priorPaymentStatus = priorRows[0].payment_status || null;
      if (String(priorRows[0].source || "").toLowerCase() !== "gmail" && priorPaymentStatus === "completed") {
        return {
          inserted: false,
          reprocessed: false,
          duplicate: true,
          matched_cross_source: true,
          existing_payment_id: priorRows[0].id,
          refunded: false,
        };
      }
    }
  }

  const gmailTransactionDirection =
    paymentStatus === "failed"
      ? "FAILED"
      : paymentStatus === "pending"
      ? "PENDING"
      : paymentStatus === "refunded"
      ? "REFUND"
      : paymentStatus === "completed"
      ? "DEBIT"
      : "UNKNOWN";

  const gmailFingerprint =
    paymentStatus === "completed" && Number(payment.amount) > 0 && paymentDateCalendar
      ? buildTransactionFingerprint({
          user_id: userId,
          normalized_merchant: normalizedMerchant,
          amount: payment.amount,
          currency: payment.currency,
          transaction_date: paymentDateCalendar,
          transaction_direction: "DEBIT",
        })
      : null;

  // 2b. Cross-source matching BEFORE insert (Case 4: SMS/Receipt arrived first, Gmail arrives later)
  // Auto-merges ONLY high-confidence ("strong") matches; uncertain ("possible") candidates stay separate!
  if (paymentStatus === "completed") {
    const crossDup = await findCrossSourceDuplicatePayment(
      db,
      userId,
      {
        source: "gmail",
        normalized_merchant: normalizedMerchant,
        service_name: payment.service_name,
        amount: payment.amount,
        currency: payment.currency,
        payment_date: payment.payment_date,
        transaction_date: paymentDateCalendar,
        payment_id: payment.payment_id,
        transaction_reference: payment.payment_id,
        payment_status: paymentStatus,
        transaction_direction: "DEBIT",
        transaction_fingerprint: gmailFingerprint,
      },
      { autoMergeOnly: true }
    );

    if (crossDup && String(crossDup.source || "").toLowerCase() !== "gmail") {
      let existingMeta = {};
      try {
        existingMeta = typeof crossDup.metadata === "string" ? JSON.parse(crossDup.metadata) : crossDup.metadata || {};
      } catch {
        existingMeta = {};
      }
      const linked = Array.isArray(existingMeta.linked_sources)
        ? [...existingMeta.linked_sources]
        : [crossDup.source];
      if (!linked.includes("gmail")) linked.push("gmail");

      const updatedMeta = {
        ...existingMeta,
        linked_sources: linked,
        cross_source_refs: {
          ...(existingMeta.cross_source_refs || {}),
          [crossDup.source]: crossDup.source_id,
          gmail: sourceId,
        },
        primary_gmail_id: sourceId,
        gmail_evidence: {
          email_id: sourceId,
          payment_id: payment.payment_id || null,
          gmail_account_email: gmailEmail,
          gmail_connection_id: connectionId,
          billing_cycle: payment.billing_cycle || null,
          next_billing_date: payment.next_billing_date || null,
          detected_via: detectedVia,
          matched_at: new Date().toISOString(),
        },
        ...(payment.plan_name && !existingMeta.plan_name ? { plan_name: payment.plan_name } : {}),
        ...(payment.billing_provider && !existingMeta.billing_provider ? { billing_provider: payment.billing_provider } : {}),
      };

      const userCorrected = new Set(Array.isArray(existingMeta.user_corrected_fields) ? existingMeta.user_corrected_fields : []);
      const existingExtRef = extractExternalRef(crossDup);
      const upgradeAsSub =
        !userCorrected.has("payment_type") &&
        (classificationCategory === "SUBSCRIPTION" || payment.payment_type === "subscription");

      await db.query(
        `UPDATE payments
         SET email_id = COALESCE(email_id, ?),
             gmail_account_email = COALESCE(gmail_account_email, ?),
             gmail_connection_id = COALESCE(gmail_connection_id, ?),
             payment_id = COALESCE(NULLIF(?, ''), payment_id),
             transaction_fingerprint = COALESCE(transaction_fingerprint, ?),
             payment_type = CASE WHEN ? THEN 'subscription' ELSE payment_type END,
             category = CASE WHEN ? THEN 'SUBSCRIPTION' ELSE category END,
             billing_cycle = CASE WHEN ? AND (billing_cycle IS NULL OR billing_cycle = 'unknown') THEN ? ELSE billing_cycle END,
             next_billing_date = COALESCE(next_billing_date, ?),
             renewal_type = COALESCE(NULLIF(renewal_type, 'not_detected'), ?),
             provider_subscription_id = COALESCE(provider_subscription_id, ?),
             metadata = ?
         WHERE id = ? AND user_id = ?`,
        [
          sourceId,
          gmailEmail,
          connectionId,
          existingExtRef ? "" : payment.payment_id || "",
          gmailFingerprint,
          upgradeAsSub ? 1 : 0,
          upgradeAsSub ? 1 : 0,
          upgradeAsSub ? 1 : 0,
          payment.billing_cycle || null,
          payment.next_billing_date || null,
          payment.renewal_type || "not_detected",
          payment.provider_subscription_id || null,
          JSON.stringify(updatedMeta),
          crossDup.id,
          userId,
        ]
      );

      let matchedSubId = null;
      const isSubLifecycle =
        classificationCategory === "SUBSCRIPTION" || payment.payment_type === "subscription";
      if (isSubLifecycle && normalizedMerchant && normalizedMerchant !== "unknown") {
        const subOutcome = await syncSubscriptionFromCandidate(db, userId, {
          service_name: payment.service_name,
          normalized_merchant: normalizedMerchant,
          plan_name: payment.plan_name || baseMetadata.plan_name || null,
          provider_subscription_id: payment.provider_subscription_id || null,
          amount: Number(crossDup.amount) || payment.amount,
          currency: crossDup.currency || payment.currency,
          billing_cycle: payment.billing_cycle || crossDup.billing_cycle || "unknown",
          next_billing_date: payment.next_billing_date || crossDup.next_billing_date || null,
          renewal_type: payment.renewal_type || "not_detected",
          payment_date: payment.payment_date || crossDup.payment_date || new Date(),
          payment_type: "subscription",
          payment_status: "completed",
          subscription_status: payment.subscription_status || "active",
          source: "gmail",
          source_id: sourceId,
          gmail_account_email: gmailEmail,
          gmail_connection_id: connectionId,
          email_id: sourceId,
          payment_id: existingExtRef || payment.payment_id || null,
          confidence: Math.max(confidence, Number(crossDup.confidence) || 0),
          lifecycle_evidence: payment.lifecycle_evidence || payment.classification_reason || null,
          metadata: updatedMeta,
        });
        matchedSubId = subOutcome?.subscription_id || null;
        if (matchedSubId) {
          await db.query(
            "UPDATE sms_imports SET subscription_id = COALESCE(subscription_id, ?) WHERE payment_id = ? AND user_id = ?",
            [matchedSubId, crossDup.id, userId]
          );
        }
      }

      console.log(
        `[PaymentSync] userId=${userId} merchant="${payment.service_name}" status="cross_source_matched_${crossDup.source}" existingPaymentId=${crossDup.id}`
      );
      return {
        inserted: false,
        reprocessed: false,
        duplicate: true,
        matched_cross_source: true,
        existing_payment_id: crossDup.id,
        subscription_id: matchedSubId,
        refunded: false,
      };
    }
  }

  const metadataJson = JSON.stringify(baseMetadata);

  const [result] = await db.query(
    `INSERT INTO payments (
       user_id, payment_type, service_name, normalized_merchant, amount, currency, billing_cycle,
       next_billing_date, renewal_type, provider_subscription_id, payment_date, email_id, payment_id,
       source, source_id, category, confidence, payment_status, subscription_status,
       gmail_account_email, gmail_connection_id, transaction_direction, transaction_fingerprint, metadata
     )
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'gmail', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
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
       payment_id = VALUES(payment_id),
       payment_date = VALUES(payment_date),
       source = VALUES(source),
       source_id = VALUES(source_id),
       category = VALUES(category),
       confidence = VALUES(confidence),
       payment_status = VALUES(payment_status),
       subscription_status = VALUES(subscription_status),
       gmail_account_email = VALUES(gmail_account_email),
       gmail_connection_id = VALUES(gmail_connection_id),
       transaction_direction = COALESCE(VALUES(transaction_direction), transaction_direction),
       transaction_fingerprint = COALESCE(VALUES(transaction_fingerprint), transaction_fingerprint),
       metadata = VALUES(metadata)`,
    [
      userId,
      payment.payment_type,
      payment.service_name,
      normalizedMerchant,
      payment.amount,
      payment.currency,
      payment.billing_cycle,
      payment.next_billing_date,
      payment.renewal_type || "not_detected",
      payment.provider_subscription_id || null,
      payment.payment_date,
      sourceId,
      payment.payment_id,
      sourceId,
      classificationCategory,
      confidence,
      paymentStatus,
      payment.subscription_status || "active",
      gmailEmail,
      connectionId,
      gmailTransactionDirection,
      gmailFingerprint,
      metadataJson,
    ]
  );

  // Cancellation lifecycle sync: mark matching user/account payments & reconcile subscription
  if (paymentStatus === "cancelled" && normalizedMerchant && normalizedMerchant !== "unknown") {
    await db.query(
      `UPDATE payments
       SET subscription_status = 'cancelled'
       WHERE user_id = ?
         AND ${accountSql}
         AND normalized_merchant = ?
         AND payment_type = 'subscription'
         AND payment_status = 'completed'
         AND subscription_status != 'cancelled'`,
      [userId, connectionId, gmailEmail, normalizedMerchant]
    );
  }

  // Centralized pipeline reconciliation for confirmed completed recurring payments,
  // trials, cancellations, expirations, and pauses (disambiguates distinct plans on same merchant)
  const isSubscriptionLifecycleEvent =
    ["cancelled", "expired", "paused", "trial"].includes(paymentStatus) ||
    (paymentStatus === "completed" &&
      (classificationCategory === "SUBSCRIPTION" || payment.payment_type === "subscription"));

  if (isSubscriptionLifecycleEvent && normalizedMerchant && normalizedMerchant !== "unknown") {
    await syncSubscriptionFromCandidate(db, userId, {
      service_name: payment.service_name,
      normalized_merchant: normalizedMerchant,
      plan_name: payment.plan_name || baseMetadata.plan_name || null,
      provider_subscription_id: payment.provider_subscription_id || null,
      amount: payment.amount,
      currency: payment.currency,
      billing_cycle: payment.billing_cycle || "unknown",
      next_billing_date: payment.next_billing_date || null,
      renewal_type: payment.renewal_type || "not_detected",
      payment_date: payment.payment_date || new Date(),
      payment_type: payment.payment_type || "subscription",
      payment_status: paymentStatus,
      subscription_status: payment.subscription_status || paymentStatus,
      source: "gmail",
      source_id: sourceId,
      gmail_account_email: gmailEmail,
      gmail_connection_id: connectionId,
      email_id: sourceId,
      payment_id: payment.payment_id || null,
      confidence,
      lifecycle_evidence: payment.lifecycle_evidence || payment.classification_reason || null,
      metadata: baseMetadata,
    });
  }

  const insertedNew = priorPaymentStatus === null && result.affectedRows >= 1;
  const reprocessedUpgrade =
    priorPaymentStatus !== null &&
    priorPaymentStatus !== "completed" &&
    paymentStatus === "completed";
  return {
    inserted: insertedNew || reprocessedUpgrade,
    reprocessed: reprocessedUpgrade,
    duplicate: !(insertedNew || reprocessedUpgrade),
    refunded: false,
  };
}


/**
 * Core synchronization workflow for an authenticated user.
 * Finds the user's active (or specified) Gmail connection and synchronizes it.
 *
 * @param {number|string} userId
 * @param {object} options - { connectionId: number, onlyNew: boolean, maxResults: number }
 * @returns {Promise<object>}
 */
async function syncUser(userId, options = { onlyNew: true, maxResults: 50 }) {
  let connId = options?.connectionId || options?.connection_id;
  let account = options?.account || options?.email;
  let conn;

  // Case 1: Synchronize ALL connected inboxes for this user
  if (account === "all") {
    const [allConns] = await db.query(
      `SELECT id, user_id, email, refresh_token_encrypted, last_synced_at, sync_status, history_id, watch_expiration
       FROM gmail_connections
       WHERE user_id = ? AND (sync_status != 'disconnected' OR sync_status IS NULL)
       ORDER BY (sync_status = 'active') DESC, is_active DESC, id ASC`,
      [userId]
    );

    if (!allConns.length) {
      return { success: false, code: "NOT_CONNECTED", message: "Connect Gmail before scanning for subscriptions." };
    }

    const results = [];
    let totalEmails = 0;
    let totalPayments = 0;
    let newPayments = 0;
    let duplicatesSkipped = 0;
    let anySuccess = false;

    for (const c of allConns) {
      const res = await syncConnection(c.id, options, userId);
      results.push(res);
      if (res.success) {
        anySuccess = true;
        totalEmails += res.total_emails || 0;
        totalPayments += res.payments_detected || 0;
        newPayments += res.new_payments || 0;
        duplicatesSkipped += res.duplicates_skipped || 0;
      }
    }

    if (anySuccess) {
      return {
        success: true,
        account: "all",
        total_accounts: allConns.length,
        total_emails: totalEmails,
        payments_detected: totalPayments,
        new_payments: newPayments,
        duplicates_skipped: duplicatesSkipped,
        results,
      };
    }

    const firstAuthExpired = results.find((r) => r.code === "AUTH_EXPIRED");
    return {
      success: false,
      code: firstAuthExpired ? "AUTH_EXPIRED" : "SYNC_ERROR",
      message: firstAuthExpired?.message || "Failed to synchronize connected Gmail accounts.",
      results,
    };
  }

  // Case 2: Specific connection ID or specific mailbox email requested
  if (connId || account) {
    const query = connId
      ? `SELECT id, user_id, email, refresh_token_encrypted, last_synced_at, sync_status, history_id, watch_expiration
         FROM gmail_connections
         WHERE id = ? AND user_id = ?`
      : `SELECT id, user_id, email, refresh_token_encrypted, last_synced_at, sync_status, history_id, watch_expiration
         FROM gmail_connections
         WHERE user_id = ? AND LOWER(email) = LOWER(?)`;
    const params = connId ? [connId, userId] : [userId, account];

    const [conns] = await db.query(query, params);
    conn = conns[0];
    if (!conn) {
      // Check if connectionId belongs to another user to enforce cross-tenant authorization
      if (connId) {
        const [otherConns] = await db.query("SELECT id FROM gmail_connections WHERE id = ?", [connId]);
        if (otherConns.length > 0) {
          return { success: false, code: "FORBIDDEN", message: "Access denied to this Gmail connection." };
        }
      }
      return { success: false, code: "CONNECTION_NOT_FOUND", message: "Gmail connection not found for this user." };
    }

    // Explicit account selected: strictly sync this account and never silently fall back
    return syncConnection(conn.id, options, userId);
  }

  // Case 3: Default sync - look up the active connection for this user
  // Prioritize active and healthy (sync_status = 'active') connections over expired or errored ones
  const [activeConns] = await db.query(
    `SELECT id, user_id, email, refresh_token_encrypted, last_synced_at, sync_status, history_id, watch_expiration
     FROM gmail_connections
     WHERE user_id = ? AND is_active = 1 AND (sync_status != 'disconnected' OR sync_status IS NULL)
     ORDER BY (sync_status = 'active') DESC, updated_at DESC, id DESC
     LIMIT 1`,
    [userId]
  );
  conn = activeConns[0];

  // If active connection is missing or expired, check if any healthy connection is available for this user
  if (!conn || conn.sync_status === "auth_expired") {
    const [healthyConns] = await db.query(
      `SELECT id, user_id, email, refresh_token_encrypted, last_synced_at, sync_status, history_id, watch_expiration
       FROM gmail_connections
       WHERE user_id = ? AND sync_status = 'active' AND (sync_status != 'disconnected' OR sync_status IS NULL)
       ORDER BY is_active DESC, updated_at DESC, id DESC
       LIMIT 1`,
      [userId]
    );
    if (healthyConns[0]) {
      conn = healthyConns[0];
    }
  }

  // If still no connection in gmail_connections, check users table cache
  if (!conn) {
    const [users] = await db.query(
      "SELECT id, email, gmail_email, refresh_token_encrypted FROM users WHERE id = ?",
      [userId]
    );
    const user = users[0];
    if (user?.refresh_token_encrypted && user?.gmail_email) {
      await db.query(
        `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status)
         VALUES (?, ?, ?, 1, 'active')
         ON DUPLICATE KEY UPDATE refresh_token_encrypted = VALUES(refresh_token_encrypted), is_active = 1, sync_status = 'active'`,
        [user.id, user.gmail_email, user.refresh_token_encrypted]
      );
      const [recheck] = await db.query(
        "SELECT id, user_id, email, refresh_token_encrypted, last_synced_at, sync_status FROM gmail_connections WHERE user_id = ? AND is_active = 1 LIMIT 1",
        [userId]
      );
      conn = recheck[0];
    }
  }

  if (!conn) {
    return { success: false, code: "NOT_CONNECTED", message: "Connect Gmail before scanning for subscriptions." };
  }

  return syncConnection(conn.id, options, userId);
}

/**
 * Synchronizes an individual Gmail connection record by ID.
 * Works for any connected account (primary or secondary) independently.
 */
async function syncConnection(connectionId, options = { onlyNew: true, maxResults: 50 }, callingUserId = null) {
  await ensureDetectionVersionColumn();

  const [conns] = await db.query(
    `SELECT gc.id, gc.user_id, gc.email, gc.refresh_token_encrypted, gc.last_synced_at,
            gc.sync_status, gc.history_id, gc.watch_expiration, gc.retry_after, gc.sync_attempts,
            gc.detection_version
     FROM gmail_connections gc
     WHERE gc.id = ?`,
    [connectionId]
  );
  const conn = conns[0];
  if (!conn) {
    return { success: false, code: "CONNECTION_NOT_FOUND", message: "Gmail connection not found." };
  }

  // User authorization check: Connection must belong to calling user!
  if (callingUserId && String(conn.user_id) !== String(callingUserId)) {
    return { success: false, code: "FORBIDDEN", message: "Access denied to this Gmail connection." };
  }

  if (!conn.refresh_token_encrypted) {
    return { success: false, code: "NOT_CONNECTED", message: "Account credentials missing or disconnected." };
  }

  // Check if connection is marked auth_expired
  if (conn.sync_status === "auth_expired") {
    return {
      success: false,
      connection_id: conn.id,
      email: conn.email,
      code: "AUTH_EXPIRED",
      message: "Your Gmail authorization has expired or was revoked. Reconnect this account to continue syncing.",
    };
  }

  // Check if connection is currently in backoff from previous quota / rate-limit error
  if (conn.retry_after && new Date(conn.retry_after) > new Date()) {
    const remainingSec = Math.ceil((new Date(conn.retry_after).getTime() - Date.now()) / 1000);
    return {
      success: false,
      connection_id: conn.id,
      email: conn.email,
      code: "RATE_LIMITED",
      message: `Gmail API rate limit active. Retrying automatically in ${remainingSec} seconds.`,
      retry_after: conn.retry_after,
      retry_after_seconds: remainingSec,
    };
  }

  await db.query("UPDATE gmail_connections SET sync_status = 'syncing' WHERE id = ?", [conn.id]);

  try {
    const refreshToken = decrypt(conn.refresh_token_encrypted);
    const gmailEmail = conn.email;
    console.log(`[GMAIL SYNC] userId: ${conn.user_id}, connectionId: ${conn.id}, mailbox: ${gmailEmail}`);

    // Clean up any legacy false-positive unconfirmed trial records with service_name = 'Unknown'
    await db.query(
      "DELETE FROM payments WHERE user_id = ? AND (gmail_connection_id = ? OR (gmail_connection_id IS NULL AND LOWER(gmail_account_email) = LOWER(?))) AND service_name = 'Unknown'",
      [conn.user_id, conn.id, gmailEmail]
    );

    // Skip ONLY already-finalized payments (completed / refunded).
    // Emails previously saved as NEEDS_REVIEW, UNPAID, TRIAL, or PENDING remain eligible for safe reprocessing!
    const [existingRows] = await db.query(
      `SELECT email_id FROM payments
       WHERE user_id = ?
         AND (gmail_connection_id = ? OR (gmail_connection_id IS NULL AND LOWER(gmail_account_email) = LOWER(?)))
         AND email_id IS NOT NULL
         AND payment_status IN ('completed', 'refunded')
         AND category IN ('SUBSCRIPTION', 'PAYMENT', 'REFUNDED')`,
      [conn.user_id, conn.id, gmailEmail]
    );
    const existingEmailIds = new Set(existingRows.map((r) => r.email_id));

    // Automatically run a full historical scan when:
    // - explicit reprocess requested, OR onlyNew === false
    // - zero finalized payments exist yet
    // - connection hasn't run a backfill under the current universal AI detection engine version
    const needsHistoricalReprocess =
      Boolean(options?.reprocess) ||
      options?.onlyNew === false ||
      existingEmailIds.size === 0 ||
      conn.detection_version !== CURRENT_DETECTION_VERSION;

    const afterDate = needsHistoricalReprocess ? null : conn.last_synced_at;
    const effectiveMaxResults = needsHistoricalReprocess
      ? Math.max(options?.maxResults || 100, 150)
      : (options?.maxResults || 50);

    if (needsHistoricalReprocess) {
      console.log(
        `[GMAIL SYNC] Running historical reprocessing pass for connection ${conn.id} (reprocess=${Boolean(options?.reprocess)}, prevVersion=${conn.detection_version || "none"}, targetVersion=${CURRENT_DETECTION_VERSION})`
      );
    }

    const emails = await fetchSubscriptionEmails(refreshToken, effectiveMaxResults, afterDate, existingEmailIds);
    const payments = emails.map(detectPayment).filter(Boolean);

    let newPayments = 0;
    let reprocessedPayments = 0;
    let duplicatesSkipped = 0;

    for (const payment of payments) {
      const outcome = await persistDetectedEmailPayment(
        conn.user_id,
        gmailEmail,
        conn.id,
        payment,
        needsHistoricalReprocess ? "gmail_historical_reprocess" : "gmail_receipt_scan"
      );
      if (outcome.reprocessed) reprocessedPayments += 1;
      if (outcome.inserted) newPayments += 1;
      else if (outcome.duplicate) duplicatesSkipped += 1;
    }

    // Process explicitly tagged transaction SMS emails through the existing SMS
    // pipeline whenever this mailbox is synchronized. A Gmail setup failure
    // must not interrupt normal receipt and subscription scanning.
    try {
      const { syncSmsForwardingForGmail } = require("./smsForwardingService");
      await syncSmsForwardingForGmail(conn.user_id, gmailEmail);
    } catch (smsForwardingError) {
      console.warn(`[gmailSyncService] SMS forwarding poll failed for user ${conn.user_id}:`, smsForwardingError.message);
    }

    // Attempt watch registration only if missing or within 24h of expiration (watch lasts 7 days)
    let watchInfo = null;
    let watchRenewalResult = { attempted: false, success: false, error: null };
    const needsWatchRenewal =
      !conn.watch_expiration ||
      new Date(conn.watch_expiration) <= new Date(Date.now() + 24 * 3600 * 1000);

    if (needsWatchRenewal && process.env.GOOGLE_PUBSUB_TOPIC) {
      watchRenewalResult.attempted = true;
      try {
        watchInfo = await setupGmailWatch(refreshToken);
        if (watchInfo) {
          watchRenewalResult.success = true;
          watchRenewalResult.expiration = watchInfo.expiration;
          watchRenewalResult.historyId = watchInfo.historyId;
          console.log(`[gmailSyncService] Watch registered successfully for connection ${conn.id} (${conn.email}). Expires: ${watchInfo.expiration?.toISOString()}`);
        } else {
          watchRenewalResult.skipped = true;
          watchRenewalResult.reason = "NOT_CONFIGURED";
        }
      } catch (watchErr) {
        watchRenewalResult.success = false;
        watchRenewalResult.error = watchErr.message;
        watchRenewalResult.isQuota = isQuotaError(watchErr);
        console.warn(`[gmailSyncService] Watch registration failed for connection ${conn.id}:`, watchErr.message);
      }
    } else {
      watchRenewalResult.skipped = true;
      watchRenewalResult.reason = conn.watch_expiration ? "WATCH_STILL_VALID" : "NOT_CONFIGURED";
      if (conn.watch_expiration) {
        watchRenewalResult.expiration = new Date(conn.watch_expiration);
      }
    }

    await db.query(
      `UPDATE gmail_connections
       SET last_synced_at = UTC_TIMESTAMP(),
           sync_status = 'active',
           last_error = NULL,
           history_id = COALESCE(?, history_id),
           watch_expiration = COALESCE(?, watch_expiration),
           detection_version = ?,
           sync_attempts = 0,
           retry_after = NULL
       WHERE id = ?`,
      [watchInfo?.historyId || null, watchInfo?.expiration || null, CURRENT_DETECTION_VERSION, conn.id]
    );

    // If active in users table, update users table as well
    await db.query(
      `UPDATE users
       SET gmail_last_synced_at = UTC_TIMESTAMP(),
           gmail_sync_status = 'active',
           gmail_last_error = NULL
       WHERE id = ? AND gmail_email = ?`,
      [conn.user_id, conn.email]
    );

    await evaluateUserNotifications(conn.user_id, conn.email);

    return {
      success: true,
      connection_id: conn.id,
      email: conn.email,
      total_emails: emails.length,
      payments_detected: payments.length,
      new_payments: newPayments,
      reprocessed_payments: reprocessedPayments,
      historical_reprocessed: needsHistoricalReprocess,
      duplicates_skipped: duplicatesSkipped,
      candidates_rejected: Math.max(0, emails.length - payments.length),
      watch_renewal: watchRenewalResult,
    };
  } catch (error) {
    console.error(`[gmailSyncService] Sync connection failed for ${conn.id} (${conn.email}):`, error.message);
    const isQuota = isQuotaError(error);
    const isNetwork = isNetworkError(error);
    const isRevoked = isAuthRevokedError(error);
    const isCredentialCorruption =
      error.message.includes("Invalid initialization vector") ||
      error.message.includes("token format must be") ||
      error.message.includes("Token decryption failed") ||
      error.message.includes("bad decrypt");

    // Case 1: Rate limit or Quota error - Do NOT mark auth_expired and do NOT report success!
    if (isQuota) {
      const attempts = (conn.sync_attempts || 0) + 1;
      const delaySec = getRetryAfterSeconds(error, attempts);
      const errorMsg = `Gmail API quota limit reached ('Units per minute per user'). Retrying automatically in ${delaySec}s.`;
      await db.query(
        `UPDATE gmail_connections
         SET sync_status = 'rate_limited',
             last_error = ?,
             retry_after = DATE_ADD(NOW(), INTERVAL ? SECOND),
             sync_attempts = ?
         WHERE id = ?`,
        [errorMsg, delaySec, attempts, conn.id]
      );
      return {
        success: false,
        connection_id: conn.id,
        email: conn.email,
        code: "RATE_LIMITED",
        message: errorMsg,
        retry_after_seconds: delaySec,
      };
    }

    // Case 2: Permanent auth revocation or credential corruption
    if (isRevoked || isCredentialCorruption) {
      const errorMsg = isCredentialCorruption
        ? "Gmail authorization credentials corrupted or unreadable. Please reconnect your account."
        : "Your Gmail authorization has expired or was revoked. Reconnect this account to continue syncing.";

      await db.query(
        `UPDATE gmail_connections
         SET sync_status = 'auth_expired',
             last_error = ?,
             sync_attempts = sync_attempts + 1
         WHERE id = ?`,
        [errorMsg, conn.id]
      );
      await db.query(
        "UPDATE users SET gmail_sync_status = 'auth_expired', gmail_last_error = ? WHERE id = ? AND gmail_email = ?",
        [errorMsg, conn.user_id, conn.email]
      );
      await evaluateUserNotifications(conn.user_id, conn.email).catch(() => {});
      return {
        success: false,
        connection_id: conn.id,
        email: conn.email,
        code: "AUTH_EXPIRED",
        message: errorMsg,
      };
    }

    // Case 3: Transient network or generic error
    const attempts = (conn.sync_attempts || 0) + 1;
    const delaySec = isNetwork ? Math.min(300, attempts * 60) : 60;
    const errorMsg = error.message.slice(0, 500);
    await db.query(
      `UPDATE gmail_connections
       SET sync_status = 'error',
           last_error = ?,
           retry_after = DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? SECOND),
           sync_attempts = ?
       WHERE id = ?`,
      [errorMsg, delaySec, attempts, conn.id]
    );
    return {
      success: false,
      connection_id: conn.id,
      email: conn.email,
      code: isNetwork ? "NETWORK_ERROR" : "SYNC_ERROR",
      message: errorMsg,
    };
  }
}

/**
 * Incremental history sync triggered by Pub/Sub push notification.
 * Uses Gmail history.list to fetch only newly added messages.
 */
async function syncGmailHistory(connectionId, newHistoryId) {
  if (activeHistorySyncs.has(connectionId)) {
    return { success: true, message: "History sync already in progress for this connection.", skipped: true };
  }

  activeHistorySyncs.add(connectionId);
  try {
    const [conns] = await db.query(
      `SELECT gc.id, gc.user_id, gc.email, gc.refresh_token_encrypted, gc.history_id
       FROM gmail_connections gc
       WHERE gc.id = ?`,
      [connectionId]
    );
    const conn = conns[0];
    if (!conn || !conn.refresh_token_encrypted) {
      return { success: false, code: "NOT_CONNECTED", message: "Connection not active" };
    }

    // Idempotency: skip if already synced up to or beyond this historyId (safely validate numeric)
    if (isNumericHistoryId(conn.history_id) && isNumericHistoryId(newHistoryId)) {
      if (BigInt(conn.history_id) >= BigInt(newHistoryId)) {
        return { success: true, message: "History ID already processed.", skipped: true };
      }
    }

    const refreshToken = decrypt(conn.refresh_token_encrypted);

    // If no start history ID was previously saved, do standard targeted sync and save history ID
    if (!conn.history_id) {
      const res = await syncConnection(conn.id, { onlyNew: true });
      if (res && res.success) {
        await db.query(
          "UPDATE gmail_connections SET history_id = ?, last_webhook_at = UTC_TIMESTAMP() WHERE id = ?",
          [newHistoryId, conn.id]
        );
      }
      return res;
    }

    try {
      const { emails, latestHistoryId } = await fetchGmailHistoryMessages(refreshToken, conn.history_id);
      const payments = emails.map(detectPayment).filter(Boolean);

      for (const payment of payments) {
        const outcome = await persistDetectedEmailPayment(
          conn.user_id,
          conn.email,
          conn.id,
          payment,
          "gmail_history_webhook"
        );
        if (outcome.inserted) newPayments++;
      }

      const finalHistoryId = newHistoryId || latestHistoryId;
      await db.query(
        `UPDATE gmail_connections
         SET history_id = ?,
             last_webhook_at = UTC_TIMESTAMP(),
             last_synced_at = UTC_TIMESTAMP(),
             sync_status = 'active'
         WHERE id = ?`,
        [finalHistoryId, conn.id]
      );

      if (payments.length > 0) {
        await evaluateUserNotifications(conn.user_id, conn.email);
      }

      return {
        success: true,
        new_payments: newPayments,
        total_history_emails: emails.length,
        history_id: finalHistoryId,
      };
    } catch (err) {
      if (isQuotaError(err)) {
        console.warn(`[gmailSyncService] Quota error during history sync for connection ${conn.id}. Halting to prevent cascade.`);
        const attempts = (conn.sync_attempts || 0) + 1;
        const delaySec = getRetryAfterSeconds(err, attempts);
        const errMsg = `Gmail API quota limit reached during history sync. Retrying automatically in ${delaySec}s.`;
        await db.query(
          `UPDATE gmail_connections
           SET sync_status = 'rate_limited',
               last_error = ?,
               retry_after = DATE_ADD(NOW(), INTERVAL ? SECOND),
               sync_attempts = ?
           WHERE id = ?`,
          [errMsg, delaySec, attempts, conn.id]
        );
        return {
          success: false,
          code: "RATE_LIMITED",
          message: errMsg,
          retry_after_seconds: delaySec,
        };
      }

      if (err.code === "HISTORY_EXPIRED" || err.isHistoryExpired || err.status === 404) {
        console.warn(
          `[gmailSyncService] History ID ${conn.history_id} expired (HTTP 404). Performing controlled recovery full sync for connection ${conn.id}.`
        );
        // Controlled full sync on stale history ID ensures no messages in the gap are lost
        const recoverySync = await syncConnection(conn.id, { onlyNew: false, maxResults: 100 });
        if (recoverySync && recoverySync.success) {
          await db.query(
            "UPDATE gmail_connections SET history_id = ?, last_webhook_at = UTC_TIMESTAMP() WHERE id = ?",
            [newHistoryId, conn.id]
          );
        }
        return {
          ...recoverySync,
          recoveredFromHistoryExpiry: true,
        };
      }

      console.warn(`[gmailSyncService] History sync failed: ${err.message}. Falling back to standard sync.`);
      const fallback = await syncConnection(conn.id, { onlyNew: true });
      if (fallback && fallback.success) {
        await db.query(
          "UPDATE gmail_connections SET history_id = ?, last_webhook_at = UTC_TIMESTAMP() WHERE id = ?",
          [newHistoryId, conn.id]
        );
      }
      return fallback;
    }
  } finally {
    activeHistorySyncs.delete(connectionId);
  }
}

module.exports = {
  syncUser,
  syncConnection,
  syncGmailHistory,
  persistDetectedEmailPayment,
  classifyPayment,
  isAuthRevokedError,
  isQuotaError,
  isNetworkError,
  getRetryAfterSeconds,
  isNumericHistoryId,
};
