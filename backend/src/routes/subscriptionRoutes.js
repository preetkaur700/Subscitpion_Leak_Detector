const express = require("express");
const rateLimit = require("express-rate-limit");
const { pool: db } = require("../config/db");
const authMiddleware = require("../middleware/middleware");
const {
  ingestSubscription,
  getUserSubscriptions,
  getCrossSourceMatches,
} = require("../services/subscriptionService");
const {
  startHistoricalScanJob,
  getHistoricalScanStatus,
  getHistoricalRecoveryReport,
  verifyHistoricalSubscriptionStatus,
} = require("../services/historicalRecoveryService");
const { getSupportedSources } = require("../services/sourceAdapters");
const {
  getSourceStatuses,
  syncGooglePlay,
  syncApple,
  disconnectSource,
} = require("../services/sourceConnectionService");
const { normalizeMerchantName } = require("../utils/merchantNormalizer");
const { parseObject, withUserCorrections } = require("../utils/editAudit");
const { calculateRenewalDate, normalizeBillingCycle } = require("../services/subscriptionPipelineService");
const { maskUpiReference } = require("../modules/bankIntegration/bank.normalizer");
const { isSandboxEnabled } = require("../modules/bankIntegration/bank.provider");

const router = express.Router();

const historicalScanLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.HISTORICAL_SCAN_RATE_LIMIT || 12),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many historical scan requests. Please wait a few minutes and try again." },
});

/**
 * GET /api/subscriptions
 * Retrieves all normalized subscriptions for the authenticated user.
 */
router.get("/", authMiddleware, async (req, res) => {
  try {
    const subscriptions = await getUserSubscriptions(req.user.id, {
      source: req.query.source,
      status: req.query.status,
      account: req.query.account,
    });
    res.json({ subscriptions });
  } catch (error) {
    console.error("Failed to fetch subscriptions:", error);
    res.status(500).json({ error: "Failed to fetch subscriptions." });
  }
});

/**
 * POST /api/subscriptions
 * Unified endpoint to create a subscription from any supported source (defaults to 'manual').
 */
router.post("/", authMiddleware, async (req, res) => {
  try {
    const source = req.body.source || "manual";
    const serviceName = req.body.service_name || req.body.merchant;
    const amount = req.body.amount;

    if (!serviceName || amount === undefined || amount === null || amount === "") {
      return res.status(400).json({ error: "Service name and amount are required." });
    }

    const numericAmount = parseFloat(amount);
    if (isNaN(numericAmount) || numericAmount <= 0) {
      return res.status(400).json({ error: "Please provide a valid positive amount." });
    }

    const result = await ingestSubscription(source, req.body, req.user.id);

    res.status(201).json({
      success: true,
      message: "Subscription recorded successfully.",
      id: result.id,
      subscription: result.normalized,
    });
  } catch (error) {
    console.error("Failed to create subscription:", error);
    res.status(500).json({ error: error.message || "Failed to record subscription." });
  }
});

/**
 * GET /api/subscriptions/sources
 * Returns list of architecturally supported ingestion sources.
 */
router.get("/sources", authMiddleware, (req, res) => {
  res.json({ sources: getSupportedSources() });
});

/**
 * GET /api/subscriptions/sources/status
 * Returns dynamic connection status, sync details, and capabilities for all sources for the user.
 */
router.get("/sources/status", authMiddleware, async (req, res) => {
  try {
    const statuses = await getSourceStatuses(req.user.id);
    res.json({ sources: statuses });
  } catch (error) {
    console.error("Failed to fetch source statuses:", error);
    res.status(500).json({ error: "Failed to evaluate source statuses." });
  }
});

/**
 * POST /api/subscriptions/sync/:source
 * Triggers official verification and ingestion for a specific source.
 */
router.post("/sync/:source", authMiddleware, async (req, res) => {
  try {
    const sourceParam = String(req.params.source || "").toLowerCase().replace(/-/g, "_");

    if (sourceParam === "google_play") {
      const result = await syncGooglePlay(req.user.id, req.body);
      return res.json(result);
    }

    if (sourceParam === "apple" || sourceParam === "apple_app_store") {
      const result = await syncApple(req.user.id, req.body);
      return res.json(result);
    }

    return res.status(400).json({
      error: `Unsupported sync source: "${req.params.source}". Supported sources: google-play, apple.`,
    });
  } catch (error) {
    console.error(`Sync failed for source ${req.params.source}:`, error);
    res.status(400).json({ error: error.message || "Source synchronization failed." });
  }
});

/**
 * DELETE /api/subscriptions/sources/:source
 * Disconnects a connected source for the authenticated user.
 */
router.delete("/sources/:source", authMiddleware, async (req, res) => {
  try {
    const sourceParam = String(req.params.source || "").toLowerCase().replace(/-/g, "_");
    const result = await disconnectSource(req.user.id, sourceParam);
    res.json(result);
  } catch (error) {
    console.error(`Disconnect failed for source ${req.params.source}:`, error);
    res.status(400).json({ error: error.message || "Failed to disconnect source." });
  }
});

/**
 * GET /api/subscriptions/matches
 * Returns candidate duplicate subscriptions discovered across different sources.
 */
router.get("/matches", authMiddleware, async (req, res) => {
  try {
    const matches = await getCrossSourceMatches(req.user.id, { account: req.query.account });
    res.json({ matches });
  } catch (error) {
    console.error("Failed to compute cross-source matches:", error);
    res.status(500).json({ error: "Failed to evaluate cross-source subscription matches." });
  }
});

/**
 * GET /api/subscriptions/historical
 * Retrieves historical subscriptions, timeline history, status evidence, and spend analytics.
 */
router.get("/historical", authMiddleware, async (req, res) => {
  try {
    const report = await getHistoricalRecoveryReport(req.user.id, {
      account: req.query.account,
      status: req.query.status,
      baseCurrency: req.query.base_currency || req.query.currency,
    });
    res.json(report);
  } catch (error) {
    const status = error.status || 500;
    console.error("Failed to fetch historical recovery report:", error.message);
    res.status(status).json({ error: error.message || "Failed to fetch historical subscriptions." });
  }
});

/**
 * POST /api/subscriptions/historical/scan
 * Starts an asynchronous background historical Gmail scan (12-24+ months).
 */
router.post("/historical/scan", authMiddleware, historicalScanLimiter, async (req, res) => {
  try {
    const lookbackMonths = Number(req.body?.lookbackMonths || req.body?.lookback_months || 24);
    const result = await startHistoricalScanJob(req.user.id, {
      lookbackMonths,
      account: req.body?.account || req.body?.email || null,
      afterDate: req.body?.afterDate || null,
      beforeDate: req.body?.beforeDate || null,
      maxResults: Number(req.body?.maxResults || 350),
      retryJobId: req.body?.retryJobId || null,
    });

    if (!result.success) {
      const statusCode =
        result.code === "AUTH_EXPIRED" ? 401 : result.code === "NOT_CONNECTED" ? 409 : 400;
      return res.status(statusCode).json(result);
    }

    return res.status(result.already_running ? 200 : 202).json(result);
  } catch (error) {
    console.error("Failed to start historical Gmail scan:", error.message);
    return res.status(500).json({ error: "Unable to start historical Gmail scan." });
  }
});

/**
 * GET /api/subscriptions/historical/scan/status
 * Checks progress of the current or latest historical Gmail scan job.
 */
router.get("/historical/scan/status", authMiddleware, async (req, res) => {
  try {
    const jobId = req.query.jobId ? Number(req.query.jobId) : null;
    const job = await getHistoricalScanStatus(req.user.id, jobId);
    res.json({ job });
  } catch (error) {
    console.error("Failed to fetch historical scan status:", error.message);
    res.status(500).json({ error: "Unable to fetch historical scan status." });
  }
});

/**
 * POST /api/subscriptions/historical/:id/verify
 * Allows the authenticated user to verify, cancel, or restore a historical subscription's status.
 */
router.post("/historical/:id/verify", authMiddleware, async (req, res) => {
  try {
    const result = await verifyHistoricalSubscriptionStatus(req.user.id, req.params.id, {
      status: req.body?.status,
      note: req.body?.note,
    });
    res.json(result);
  } catch (error) {
    const status = error.status || 500;
    console.error("Failed to verify historical subscription status:", error.message);
    res.status(status).json({ error: error.message || "Failed to verify subscription status." });
  }
});

/**
 * POST /api/subscriptions/confirm-potential-recurring
 * Explicitly confirms a POTENTIAL_RECURRING bank/UPI transaction as a tracked active subscription
 * only after user review & approval, preventing duplicate creation and preserving original bank provenance.
 */
router.post("/confirm-potential-recurring", authMiddleware, async (req, res) => {
  try {
    const userId = req.user.id;
    const body = req.body || {};
    const serviceName = String(body.service_name || "").trim().slice(0, 255);
    const amount = Number(body.amount);
    const currency = String(body.currency || "INR").trim().toUpperCase();
    const rawCycle = String(body.billing_cycle || "monthly").trim().toLowerCase();
    const category = String(body.category || "Subscription").trim().slice(0, 80);
    const explicitNextDate =
      body.next_billing_date && /^\d{4}-\d{2}-\d{2}$/.test(String(body.next_billing_date))
        ? String(body.next_billing_date)
        : null;

    if (!serviceName) {
      return res.status(400).json({ error: "Service name is required." });
    }
    if (!Number.isFinite(amount) || amount <= 0) {
      return res.status(400).json({ error: "Please provide a valid positive amount." });
    }
    if (!/^[A-Z]{3}$/.test(currency)) {
      return res.status(400).json({ error: "Currency must be a valid 3-letter ISO code." });
    }

    const cycleRes = normalizeBillingCycle(rawCycle);
    const billingCycle = cycleRes.cycle !== "unknown" ? cycleRes.cycle : "monthly";
    const normalizedMerchant = normalizeMerchantName(serviceName);

    let bankTxn = null;
    const rawBtId = body.bank_transaction_id ? Number(String(body.bank_transaction_id).replace(/^bank-/, "")) : null;
    if (rawBtId && Number.isInteger(rawBtId) && rawBtId > 0) {
      const [btRows] = await db.query(
        `SELECT bt.id, bt.account_id, bt.external_transaction_id, bt.merchant, bt.amount, bt.currency,
                bt.transaction_date, bt.direction, bt.category, bt.source, bt.environment,
                bt.payment_rail, bt.payment_status, bt.upi_reference, bt.upi_reference_hash,
                bt.recurring_classification, ba.bank_name, ba.masked_account_number
         FROM bank_transactions bt
         JOIN bank_accounts ba ON ba.id = bt.account_id
         WHERE bt.id = ? AND bt.user_id = ?
         LIMIT 1`,
        [rawBtId, userId]
      );
      if (!btRows.length) {
        return res.status(404).json({ error: "Bank transaction not found." });
      }
      bankTxn = btRows[0];
      if (bankTxn.environment === "sandbox" && (process.env.NODE_ENV === "production" || !isSandboxEnabled())) {
        return res.status(403).json({ error: "Sandbox transactions cannot be confirmed in production." });
      }
      if (String(bankTxn.direction).toUpperCase() !== "DEBIT" || String(bankTxn.payment_status).toLowerCase() !== "completed") {
        return res.status(400).json({ error: "Only completed debit transactions can be confirmed as subscriptions." });
      }
    }

    const effectiveSource = bankTxn?.source || (body.source === "BANK_SANDBOX" ? "BANK_SANDBOX" : "Bank");
    const effectiveSourceId = bankTxn
      ? `${String(effectiveSource).toLowerCase()}_${normalizedMerchant}_${bankTxn.account_id}`
      : `confirmed_bank_${normalizedMerchant}_${Date.now()}`;

    // Prevent duplicate subscription creation for the same user & merchant or confirmed bank transaction
    const [existingSubs] = await db.query(
      `SELECT id, service_name, normalized_merchant, amount, currency, billing_cycle, status, source, next_billing_date
       FROM subscriptions
       WHERE user_id = ?
         AND status NOT IN ('cancelled', 'expired')
         AND (
           normalized_merchant = ?
           ${bankTxn ? "OR JSON_EXTRACT(metadata, '$.bank_transaction_id') = ?" : ""}
         )
       LIMIT 1`,
      bankTxn ? [userId, normalizedMerchant, bankTxn.id] : [userId, normalizedMerchant]
    );
    if (existingSubs.length > 0) {
      return res.json({
        success: true,
        already_tracked: true,
        duplicate_prevented: true,
        message: `${existingSubs[0].service_name} is already tracked in Subscriptions.`,
        subscription: existingSubs[0],
      });
    }

    const lastPayDate = bankTxn?.transaction_date ? String(bankTxn.transaction_date).slice(0, 10) : new Date().toISOString().slice(0, 10);
    const renewalCalc = calculateRenewalDate({
      status: "active",
      explicitRenewalDate: explicitNextDate,
      lastPaymentDate: lastPayDate,
      billingCycle,
      hasRecurringEvidence: true,
      source: effectiveSource,
    });

    const maskedRef = bankTxn?.upi_reference ? maskUpiReference(bankTxn.upi_reference) : null;
    const meta = JSON.stringify({
      confirmed_from_potential_recurring: true,
      user_confirmed_at: new Date().toISOString(),
      bank_transaction_id: bankTxn?.id || null,
      bank_account_id: bankTxn?.account_id || null,
      bank_name: bankTxn?.bank_name || null,
      masked_account_number: bankTxn?.masked_account_number || null,
      payment_rail: bankTxn?.payment_rail || body.payment_rail || "UPI",
      masked_upi_reference: maskedRef,
      has_recurring_signal: true,
      has_explicit_activation: true,
      sources: [effectiveSource],
      status_evidence: [
        `Explicitly confirmed by user from ${bankTxn?.payment_rail || "bank"} POTENTIAL_RECURRING transactions (${effectiveSource}).`,
      ],
    });

    const statusEvidenceJson = JSON.stringify([
      `Explicitly confirmed by user from ${bankTxn?.payment_rail || "bank"} POTENTIAL_RECURRING transactions (${effectiveSource}).`,
    ]);
    const sourcesJson = JSON.stringify([effectiveSource]);

    const [ins] = await db.query(
      `INSERT INTO subscriptions
        (user_id, service_name, normalized_merchant, amount, currency, billing_cycle, next_billing_date,
         renewal_type, status, status_confidence, status_verified_at, last_payment_date, last_payment_id,
         source, source_id, confidence, category, evidence_summary, status_evidence, sources_json, metadata, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'active', 100, UTC_TIMESTAMP(), ?, ?, ?, ?, 100, ?, ?, ?, ?, ?, NOW(), NOW())`,
      [
        userId,
        serviceName,
        normalizedMerchant,
        Math.round((amount + Number.EPSILON) * 100) / 100,
        currency,
        billingCycle,
        renewalCalc.next_billing_date,
        explicitNextDate ? "confirmed" : renewalCalc.renewal_type,
        lastPayDate,
        bankTxn?.external_transaction_id || null,
        effectiveSource,
        effectiveSourceId,
        category,
        `User confirmed recurring ${billingCycle} bank/UPI subscription (${effectiveSource}).`,
        statusEvidenceJson,
        sourcesJson,
        meta,
      ]
    );

    const [created] = await db.query(
      "SELECT id, service_name, normalized_merchant, amount, currency, billing_cycle, next_billing_date, renewal_type, status, source, source_id FROM subscriptions WHERE id = ? LIMIT 1",
      [ins.insertId]
    );

    return res.status(201).json({
      success: true,
      already_tracked: false,
      message: `${serviceName} confirmed and added to Subscriptions.`,
      subscription: created[0],
    });
  } catch (error) {
    console.error("Failed to confirm potential recurring subscription:", error.message);
    return res.status(500).json({ error: "Failed to confirm and track subscription." });
  }
});

/**
 * PUT /api/subscriptions/:id
 * Updates an existing subscription belonging to the authenticated user.
 */
router.put("/:id", authMiddleware, async (req, res) => {
  const userId = req.user.id;
  const subId = req.params.id;
  const body = req.body || {};
  const dateOnly = (value) => {
    if (value === null || value === "") return null;
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return undefined;
    const date = new Date(`${value}T00:00:00Z`);
    return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value ? value : undefined;
  };
  const allowedCycles = new Set(["daily", "weekly", "monthly", "quarterly", "yearly", "half-yearly", "custom", "unknown"]);
  const allowedStatuses = new Set(["active", "paused", "cancelled", "expired", "needs_verification", "trial"]);
  if (body.amount !== undefined && (!Number.isFinite(Number(body.amount)) || Number(body.amount) <= 0)) return res.status(400).json({ error: "Enter a positive subscription amount." });
  if (body.currency !== undefined && !/^[A-Za-z]{3}$/.test(String(body.currency))) return res.status(400).json({ error: "Enter a valid 3-letter currency code." });
  if (body.billing_cycle !== undefined && !allowedCycles.has(String(body.billing_cycle).toLowerCase())) return res.status(400).json({ error: "Choose a valid billing cycle." });
  const renewal = body.next_billing_date === undefined ? undefined : dateOnly(body.next_billing_date);
  const started = body.subscription_start_date === undefined ? undefined : dateOnly(body.subscription_start_date);
  if (renewal === undefined || started === undefined) return res.status(400).json({ error: "Enter valid subscription dates." });
  if (body.subscription_status !== undefined && !allowedStatuses.has(String(body.subscription_status).toLowerCase())) return res.status(400).json({ error: "Choose a valid subscription status." });
  if (body.service_name !== undefined && !String(body.service_name).trim()) return res.status(400).json({ error: "Service name cannot be empty." });
  try {
    const [rows] = await db.query("SELECT * FROM subscriptions WHERE id = ? AND user_id = ?", [subId, userId]);
    if (!rows.length) return res.status(404).json({ error: "Subscription not found." });
    const sub = rows[0];
    const updates = {};
    if (body.service_name !== undefined) updates.service_name = String(body.service_name).trim().slice(0, 255);
    if (body.amount !== undefined) updates.amount = Number(body.amount);
    if (body.currency !== undefined) updates.currency = String(body.currency).toUpperCase();
    if (body.billing_cycle !== undefined) updates.billing_cycle = String(body.billing_cycle).toLowerCase();
    if (renewal !== undefined) updates.next_billing_date = renewal;
    if (body.subscription_status !== undefined) updates.status = String(body.subscription_status).toLowerCase();
    if (body.category !== undefined) updates.category = String(body.category).trim().slice(0, 80);
    const originalMeta = parseObject(sub.metadata);
    const metaUpdates = {};
    if (started !== undefined) metaUpdates.subscription_start_date = started;
    if (body.notes !== undefined) metaUpdates.notes = String(body.notes).slice(0, 2000);
    const originalValues = { ...sub, subscription_start_date: originalMeta.subscription_start_date || null, notes: originalMeta.notes || "" };
    const allUpdates = { ...updates, ...metaUpdates };
    if (!Object.keys(allUpdates).length) return res.status(400).json({ error: "No fields provided to update." });
    const metadata = withUserCorrections(originalMeta, originalValues, allUpdates);
    if (started !== undefined) metadata.subscription_start_date = started;
    if (body.notes !== undefined) metadata.notes = String(body.notes).slice(0, 2000);
    const sqlFields = []; const params = [];
    if (updates.service_name !== undefined) { sqlFields.push("service_name = ?", "normalized_merchant = ?"); params.push(updates.service_name, normalizeMerchantName(updates.service_name)); }
    for (const [field, column] of [["amount", "amount"], ["currency", "currency"], ["billing_cycle", "billing_cycle"], ["next_billing_date", "next_billing_date"], ["status", "status"], ["category", "category"]]) {
      if (updates[field] !== undefined) { sqlFields.push(`${column} = ?`); params.push(updates[field]); }
    }
    if (updates.next_billing_date !== undefined) {
      sqlFields.push("renewal_type = ?");
      params.push(updates.next_billing_date ? "confirmed" : "not_detected");
    }
    if (updates.status !== undefined) {
      sqlFields.push("status_verified_at = UTC_TIMESTAMP()", "status_confidence = 100");
    }
    sqlFields.push("metadata = ?", "updated_at = NOW()"); params.push(JSON.stringify(metadata), subId, userId);
    await db.query(`UPDATE subscriptions SET ${sqlFields.join(", ")} WHERE id = ? AND user_id = ?`, params);
    const paymentFields = []; const paymentParams = [];
    if (updates.service_name !== undefined) { paymentFields.push("service_name = ?", "normalized_merchant = ?"); paymentParams.push(updates.service_name, normalizeMerchantName(updates.service_name)); }
    for (const field of ["amount", "currency", "billing_cycle", "next_billing_date", "category"]) {
      if (updates[field] !== undefined) { paymentFields.push(`${field} = ?`); paymentParams.push(updates[field]); }
    }
    if (updates.status !== undefined) { paymentFields.push("subscription_status = ?"); paymentParams.push(updates.status); }
    if (paymentFields.length && sub.source_id) {
      paymentParams.push(userId, sub.source, sub.source_id);
      await db.query(`UPDATE payments SET ${paymentFields.join(", ")} WHERE user_id = ? AND source = ? AND source_id = ?`, paymentParams);
    }
    return res.json({ success: true, message: "Subscription updated successfully." });
  } catch (error) {
    console.error("Failed to update subscription:", error.message);
    return res.status(500).json({ error: "Failed to update subscription." });
  }
/*
  try {
    const subId = req.params.id;
    const userId = req.user.id;
    const {
      service_name,
      amount,
      currency,
      billing_cycle,
      next_billing_date,
      subscription_status,
      category,
    } = req.body;

    // Check ownership in subscriptions table (or fallback to payments)
    const [existing] = await db.query(
      "SELECT id, service_name FROM subscriptions WHERE id = ? AND user_id = ?",
      [subId, userId]
    );

    if (!existing.length) {
      // Fallback check in payments for legacy IDs
      const [legacy] = await db.query(
        "SELECT id, service_name FROM payments WHERE id = ? AND user_id = ?",
        [subId, userId]
      );
      if (!legacy.length) {
        return res.status(404).json({ error: "Subscription not found." });
      }
    }

    const updates = [];
    const params = [];

    if (service_name) {
      updates.push("service_name = ?", "normalized_merchant = ?");
      params.push(service_name.trim(), normalizeMerchantName(service_name));
    }
    if (amount !== undefined) {
      const num = parseFloat(amount);
      if (!isNaN(num) && num > 0) {
        updates.push("amount = ?");
        params.push(num);
      }
    }
    if (currency) {
      updates.push("currency = ?");
      params.push(String(currency).toUpperCase());
    }
    if (billing_cycle) {
      updates.push("billing_cycle = ?");
      params.push(billing_cycle.toLowerCase());
    }
    if (next_billing_date !== undefined) {
      updates.push("next_billing_date = ?");
      params.push(next_billing_date || null);
    }
    if (subscription_status) {
      updates.push("status = ?");
      params.push(subscription_status.toLowerCase());
    }
    if (category) {
      updates.push("category = ?");
      params.push(category);
    }

    if (!updates.length) {
      return res.status(400).json({ error: "No fields provided to update." });
    }

    params.push(subId, userId);
    await db.query(
      `UPDATE subscriptions SET ${updates.join(", ")} WHERE id = ? AND user_id = ?`,
      params
    );

    // Also update payments table if matching
    const payStatus = subscription_status ? subscription_status.toLowerCase() : null;
    if (payStatus) {
      await db.query("UPDATE payments SET subscription_status = ? WHERE id = ? AND user_id = ?", [payStatus, subId, userId]);
    }

    res.json({ success: true, message: "Subscription updated successfully." });
  } catch (error) {
    console.error("Failed to update subscription:", error);
    res.status(500).json({ error: "Failed to update subscription." });
  }
*/
});

/**
 * DELETE /api/subscriptions/:id
 * Removes a subscription record with strict user isolation.
 */
router.delete("/:id", authMiddleware, async (req, res) => {
  try {
    const [result] = await db.query(
      "DELETE FROM subscriptions WHERE id = ? AND user_id = ?",
      [req.params.id, req.user.id]
    );

    // Fallback for legacy payments ID
    if (!result.affectedRows) {
      const [payResult] = await db.query(
        "DELETE FROM payments WHERE id = ? AND user_id = ?",
        [req.params.id, req.user.id]
      );
      if (!payResult.affectedRows) {
        return res.status(404).json({ error: "Subscription not found." });
      }
    }

    res.json({ success: true, message: "Subscription removed successfully." });
  } catch (error) {
    console.error("Failed to delete subscription:", error);
    res.status(500).json({ error: "Failed to delete subscription." });
  }
});

module.exports = router;
