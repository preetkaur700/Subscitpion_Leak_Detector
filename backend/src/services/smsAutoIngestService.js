const crypto = require("crypto");
const { pool: db } = require("../config/db");
const {
  parseSmsDeterministically,
  redactSensitiveSmsText,
  hashContent,
} = require("./smsExtractionService");
const { getSourceAdapter } = require("./sourceAdapters");
const {
  buildTransactionFingerprint,
  findOriginalDebitForReversalOrRefund,
  findMatchingGmailPayments,
  findCrossSourceDuplicatePayment,
  detectRecurringSmsCadence,
  getSourceStrength,
} = require("./subscriptionPipelineService");
const { extractExternalRef } = require("../utils/crossSourceMatcher");
const { normalizeMerchantName } = require("../utils/merchantNormalizer");
const { parseObject } = require("../utils/editAudit");

const ENUM_STATUS = {
  Successful: "completed",
  Failed: "failed",
  Pending: "pending",
  Refunded: "refunded",
  Unknown: "needs_review",
};

const VALID_DIRECTIONS = new Set(["DEBIT", "CREDIT", "REFUND", "FAILED", "PENDING", "REVERSAL", "UNKNOWN"]);

function validateYmd(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : null;
}

function normalizeTimeString(value) {
  if (typeof value !== "string") return "12:00:00";
  const t = value.trim();
  if (/^\d{2}:\d{2}:\d{2}$/.test(t)) return t;
  if (/^\d{2}:\d{2}$/.test(t)) return `${t}:00`;
  return "12:00:00";
}

function resolveAutoDirectionAndStatus(extracted = {}) {
  const rawDir = String(extracted.transaction_direction || "").toUpperCase().trim();
  const txType = String(extracted.transaction_type || "");
  const txStatus = String(extracted.status || "Unknown");

  let direction = VALID_DIRECTIONS.has(rawDir) ? rawDir : "UNKNOWN";
  if (direction === "UNKNOWN") {
    if (txType === "Reversal") direction = "REVERSAL";
    else if (txType === "Refund") direction = "REFUND";
    else if (txType === "Credit") direction = "CREDIT";
    else if (txStatus === "Failed") direction = "FAILED";
    else if (txStatus === "Pending") direction = "PENDING";
    else if (txStatus === "Refunded") direction = "REFUND";
    else if (txStatus === "Successful") direction = "DEBIT";
  }

  let status = "needs_review";
  if (direction === "REVERSAL" || direction === "REFUND") status = "refunded";
  else if (direction === "FAILED") status = "failed";
  else if (direction === "PENDING") status = "pending";
  else if (direction === "CREDIT") status = "completed";
  else if (direction === "DEBIT") status = ENUM_STATUS[txStatus] || "completed";
  else status = ENUM_STATUS[txStatus] || "needs_review";

  return { direction, status };
}

/**
 * Registers or updates an Android mobile device for the authenticated user
 * and synchronizes its `source_connections` entry (`source = 'sms'`).
 */
async function registerOrUpdateMobileDevice(userId, payload = {}) {
  const deviceId = typeof payload.device_id === "string" ? payload.device_id.trim().slice(0, 128) : "";
  if (!deviceId) {
    const err = new Error("A valid device_id is required.");
    err.statusCode = 400;
    throw err;
  }

  const deviceName = typeof payload.device_name === "string" && payload.device_name.trim()
    ? payload.device_name.trim().slice(0, 120)
    : "Android Device";
  const platform = String(payload.platform || "android").toLowerCase().slice(0, 24);
  const appVersion = typeof payload.app_version === "string" ? payload.app_version.trim().slice(0, 32) : null;
  const autoSmsEnabled = payload.auto_sms_enabled === false ? 0 : 1;
  const readSmsGranted = payload.read_sms_granted ? 1 : 0;
  const receiveSmsGranted = payload.receive_sms_granted ? 1 : 0;

  await db.query(
    `INSERT INTO mobile_devices
      (user_id, device_id, device_name, platform, app_version, auto_sms_enabled, read_sms_granted, receive_sms_granted, last_sync_at, revoked_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, NULL)
     ON DUPLICATE KEY UPDATE
       device_name = VALUES(device_name),
       platform = VALUES(platform),
       app_version = COALESCE(VALUES(app_version), app_version),
       auto_sms_enabled = VALUES(auto_sms_enabled),
       read_sms_granted = VALUES(read_sms_granted),
       receive_sms_granted = VALUES(receive_sms_granted),
       revoked_at = NULL,
       updated_at = NOW()`,
    [userId, deviceId, deviceName, platform, appVersion, autoSmsEnabled, readSmsGranted, receiveSmsGranted]
  );

  await db.query(
    `INSERT INTO source_connections (user_id, source, status, account_identifier, last_synced_at, last_error)
     VALUES (?, 'sms', 'connected', ?, NOW(), NULL)
     ON DUPLICATE KEY UPDATE
       status = 'connected',
       account_identifier = VALUES(account_identifier),
       last_error = NULL,
       updated_at = NOW()`,
    [userId, deviceName]
  );

  const [rows] = await db.query(
    `SELECT id, user_id, device_id, device_name, platform, app_version, auto_sms_enabled,
            read_sms_granted, receive_sms_granted, last_sync_at, revoked_at, created_at, updated_at
     FROM mobile_devices
     WHERE user_id = ? AND device_id = ?
     LIMIT 1`,
    [userId, deviceId]
  );
  return rows[0];
}

async function getUserMobileDevices(userId) {
  const [rows] = await db.query(
    `SELECT id, device_id, device_name, platform, app_version, auto_sms_enabled,
            read_sms_granted, receive_sms_granted, last_sync_at, revoked_at, created_at, updated_at
     FROM mobile_devices
     WHERE user_id = ?
     ORDER BY (revoked_at IS NULL) DESC, updated_at DESC, id DESC`,
    [userId]
  );
  return rows;
}

async function revokeMobileDevice(userId, deviceRowId) {
  const [rows] = await db.query(
    "SELECT id, device_id FROM mobile_devices WHERE id = ? AND user_id = ? LIMIT 1",
    [deviceRowId, userId]
  );
  if (!rows.length) {
    const err = new Error("Mobile device not found.");
    err.statusCode = 404;
    throw err;
  }

  await db.query(
    "UPDATE mobile_devices SET revoked_at = NOW(), auto_sms_enabled = 0, updated_at = NOW() WHERE id = ? AND user_id = ?",
    [deviceRowId, userId]
  );

  const [activeRemaining] = await db.query(
    "SELECT COUNT(*) AS cnt FROM mobile_devices WHERE user_id = ? AND revoked_at IS NULL AND auto_sms_enabled = 1",
    [userId]
  );
  if ((activeRemaining[0]?.cnt || 0) === 0) {
    await db.query(
      "UPDATE source_connections SET status = 'not_connected', updated_at = NOW() WHERE user_id = ? AND source = 'sms'",
      [userId]
    );
  }

  return { success: true, revoked: true, id: Number(deviceRowId) };
}

async function assertActiveDeviceIfProvided(conn, userId, deviceId) {
  if (!deviceId) return null;
  const cleanId = String(deviceId).trim().slice(0, 128);
  const [rows] = await conn.query(
    "SELECT id, revoked_at, auto_sms_enabled FROM mobile_devices WHERE user_id = ? AND device_id = ? LIMIT 1",
    [userId, cleanId]
  );
  if (rows.length && rows[0].revoked_at) {
    const err = new Error("This mobile device has been revoked. Please reconnect in settings.");
    err.statusCode = 403;
    throw err;
  }
  return rows[0] || null;
}

/**
 * Ingests a single live or historical Android SMS transaction atomically.
 * Enforces deterministic OTP/promo filtering, transaction fingerprinting, cross-source Gmail matching,
 * NEEDS_REVIEW gating for uncertain extractions, and multi-payment recurring cadence detection.
 */
async function ingestSingleAutoSms(userId, payload = {}, options = {}) {
  const ingestMode = options.ingest_mode || (payload.ingest_mode === "android_historical" ? "android_historical" : "android_live");
  const scanJobId = options.scan_job_id || payload.scan_job_id || null;
  const deviceId = typeof payload.device_id === "string" && payload.device_id.trim() ? payload.device_id.trim().slice(0, 128) : null;
  const senderId = typeof payload.sender_id === "string" && payload.sender_id.trim()
    ? payload.sender_id.trim().slice(0, 120)
    : typeof payload.sender_info === "string" && payload.sender_info.trim()
    ? payload.sender_info.trim().slice(0, 120)
    : null;

  const rawInputText = typeof (payload.redacted_sms ?? payload.text) === "string"
    ? String(payload.redacted_sms ?? payload.text).trim()
    : "";

  const parsedFromText = rawInputText
    ? parseSmsDeterministically(rawInputText, { sender_info: senderId })
    : null;

  if (parsedFromText?.is_rejected) {
    return {
      outcome: "rejected",
      reason: parsedFromText.rejection_reason,
      error: parsedFromText.rejection_message,
    };
  }

  // Merge deterministic extraction with normalized on-device fields without inventing missing values
  const mergedExtracted = {
    ...(parsedFromText || {}),
    merchant_name: parsedFromText?.merchant_name || (typeof payload.merchant_name === "string" && payload.merchant_name.trim() ? payload.merchant_name.trim().slice(0, 120) : null),
    amount: parsedFromText?.amount || (Number(payload.amount) > 0 ? Math.round(Number(payload.amount) * 100) / 100 : null),
    currency: parsedFromText?.currency || (/^[A-Za-z]{3}$/.test(payload.currency || "") ? payload.currency.toUpperCase() : null),
    transaction_date: parsedFromText?.transaction_date || validateYmd(payload.transaction_date),
    transaction_time: parsedFromText?.transaction_time || (typeof payload.transaction_time === "string" ? payload.transaction_time.trim().slice(0, 16) : null),
    transaction_id: parsedFromText?.transaction_id || (typeof payload.transaction_id === "string" && payload.transaction_id.trim() ? payload.transaction_id.trim().slice(0, 120) : null),
    transaction_direction: parsedFromText?.transaction_direction && parsedFromText.transaction_direction !== "UNKNOWN"
      ? parsedFromText.transaction_direction
      : VALID_DIRECTIONS.has(String(payload.transaction_direction || "").toUpperCase())
      ? String(payload.transaction_direction).toUpperCase()
      : "UNKNOWN",
    bank_name: parsedFromText?.bank_name || (typeof payload.bank_name === "string" && payload.bank_name.trim() ? payload.bank_name.trim().slice(0, 120) : null),
    account_last4: parsedFromText?.account_last4 || (typeof payload.account_last4 === "string" && /^\d{4}$/.test(payload.account_last4.trim()) ? payload.account_last4.trim() : null),
    upi_id: parsedFromText?.upi_id || (typeof payload.upi_id === "string" && payload.upi_id.trim() ? payload.upi_id.trim().slice(0, 120) : null),
    sender_info: senderId || parsedFromText?.sender_info || null,
    billing_cycle: parsedFromText?.billing_cycle || payload.billing_cycle || "Unknown",
    transaction_type: parsedFromText?.transaction_type || payload.transaction_type || "Unknown",
    status: parsedFromText?.status || payload.status || "Unknown",
    parsing_method: rawInputText ? "android_hybrid_deterministic" : "android_normalized",
    original_sms: rawInputText ? redactSensitiveSmsText(rawInputText) : null,
  };

  if (!mergedExtracted.merchant_name && !mergedExtracted.amount && !mergedExtracted.billing_processor) {
    return {
      outcome: "rejected",
      reason: "malformed_or_non_financial",
      error: "No financial transaction information could be extracted.",
    };
  }

  const contentHash =
    typeof payload.content_hash === "string" && /^[a-f0-9]{64}$/i.test(payload.content_hash.trim())
      ? payload.content_hash.trim().toLowerCase()
      : hashContent(
          rawInputText ||
            [
              mergedExtracted.merchant_name || "",
              mergedExtracted.amount || "",
              mergedExtracted.currency || "INR",
              mergedExtracted.transaction_date || "",
              mergedExtracted.transaction_direction || "",
              mergedExtracted.transaction_id || "",
            ].join("|")
        );

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query("SELECT id FROM users WHERE id = ? FOR UPDATE", [userId]);
    await assertActiveDeviceIfProvided(connection, userId, deviceId);

    // 1. Exact SMS content_hash idempotency (prevents historical <-> live duplicate replays)
    const [existingImport] = await connection.query(
      "SELECT id, status, payment_id, subscription_id FROM sms_imports WHERE user_id = ? AND content_hash = ? LIMIT 1 FOR UPDATE",
      [userId, contentHash]
    );

    if (existingImport.length) {
      await connection.commit();
      return {
        outcome: "duplicate",
        duplicate_reason: "exact_sms_content",
        import_id: existingImport[0].id,
        payment_id: existingImport[0].payment_id || null,
        subscription_id: existingImport[0].subscription_id || null,
      };
    }

    const normMerchant = normalizeMerchantName(mergedExtracted.merchant_name || "unknown");
    const { direction, status: payStatus } = resolveAutoDirectionAndStatus(mergedExtracted);
    const dateValue = validateYmd(mergedExtracted.transaction_date);
    const timeValue = normalizeTimeString(mergedExtracted.transaction_time);
    const dateSql = dateValue ? `${dateValue} ${timeValue}` : null;
    const reference = mergedExtracted.transaction_id || null;

    const fingerprint =
      mergedExtracted.amount && dateValue
        ? buildTransactionFingerprint({
            user_id: userId,
            normalized_merchant: normMerchant,
            amount: mergedExtracted.amount,
            currency: mergedExtracted.currency || "INR",
            transaction_date: dateValue,
            transaction_direction: direction,
            account_last4: mergedExtracted.account_last4 || null,
          })
        : null;

    const sourceId = `sms_${contentHash}`;
    const smsAdapter = getSourceAdapter("sms");
    const candidate = smsAdapter.normalize(
      {
        ...mergedExtracted,
        merchant_name: mergedExtracted.merchant_name || "Unknown",
        amount: mergedExtracted.amount || 0,
        currency: mergedExtracted.currency || "INR",
        transaction_direction: direction,
        status: payStatus === "completed" ? "Successful" : payStatus === "failed" ? "Failed" : payStatus === "pending" ? "Pending" : payStatus === "refunded" ? "Refunded" : "Unknown",
        create_subscription: false,
        source_id: sourceId,
      },
      {
        user_id: userId,
        content_hash: contentHash,
        source_id: sourceId,
      }
    );

    const candidateForMatch = {
      ...candidate,
      user_id: userId,
      payment_status: payStatus,
      transaction_direction: direction,
      payment_id: reference,
      transaction_reference: reference,
      transaction_fingerprint: fingerprint,
    };

    const possibleMatches = await findMatchingGmailPayments(connection, userId, candidateForMatch);

    // 2. Determine whether uncertain -> hold in sms_imports(needs_review) ONLY without writing to payments!
    const isUncertain =
      !mergedExtracted.merchant_name ||
      normMerchant === "unknown" ||
      !mergedExtracted.amount ||
      Number(mergedExtracted.amount) <= 0 ||
      !dateValue ||
      direction === "UNKNOWN" ||
      Boolean(mergedExtracted.needs_review);

    if (isUncertain) {
      const [impIns] = await connection.query(
        `INSERT INTO sms_imports
          (user_id, content_hash, extracted_data, original_extracted_data, sender_info, raw_text,
           fingerprint, parsing_method, device_id, ingest_mode, scan_job_id, possible_matches_json, status)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'needs_review')`,
        [
          userId,
          contentHash,
          JSON.stringify(mergedExtracted),
          JSON.stringify(mergedExtracted),
          senderId || mergedExtracted.sender_info || null,
          mergedExtracted.original_sms,
          fingerprint,
          mergedExtracted.parsing_method,
          deviceId,
          ingestMode,
          scanJobId,
          JSON.stringify(possibleMatches),
        ]
      );
      await connection.commit();
      return {
        outcome: "needs_review",
        import_id: impIns.insertId,
        extracted: mergedExtracted,
        possible_matches: possibleMatches,
      };
    }

    // 3. Strong duplicate check against Gmail, Receipt, Historical SMS, or Live SMS
    const crossDup = await findCrossSourceDuplicatePayment(connection, userId, candidateForMatch, { autoMergeOnly: true });
    if (crossDup) {
      let dupMeta = parseObject(crossDup.metadata);
      const linkedSources = Array.isArray(dupMeta.linked_sources) ? [...dupMeta.linked_sources] : [crossDup.source];
      if (!linkedSources.includes("sms")) linkedSources.push("sms");
      dupMeta = {
        ...dupMeta,
        linked_sources: linkedSources,
        cross_source_refs: {
          ...(dupMeta.cross_source_refs || {}),
          ...(crossDup.source ? { [crossDup.source]: crossDup.source_id || crossDup.email_id || crossDup.id } : {}),
          sms: sourceId,
        },
        sms_evidence: {
          transaction_reference: reference,
          bank_name: mergedExtracted.bank_name || null,
          account_last4: mergedExtracted.account_last4 || null,
          upi_id: mergedExtracted.upi_id || null,
          ingest_mode: ingestMode,
          device_id: deviceId,
          matched_at: new Date().toISOString(),
        },
      };

      const extRefExisting = extractExternalRef(crossDup);
      if (
        getSourceStrength("sms", candidate.confidence) <= getSourceStrength(crossDup.source, crossDup.confidence) &&
        Math.abs(Number(crossDup.amount) - Number(mergedExtracted.amount)) > 0.01
      ) {
        dupMeta.source_conflicts = [
          ...(Array.isArray(dupMeta.source_conflicts) ? dupMeta.source_conflicts : []),
          { field: "amount", kept: crossDup.amount, kept_source: crossDup.source, ignored: mergedExtracted.amount, ignored_source: "sms" },
        ].slice(-5);
      }

      await connection.query(
        `UPDATE payments
         SET metadata = ?,
             payment_id = COALESCE(NULLIF(?, ''), payment_id),
             transaction_fingerprint = COALESCE(transaction_fingerprint, ?)
         WHERE id = ? AND user_id = ?`,
        [JSON.stringify(dupMeta), extRefExisting ? "" : reference || "", fingerprint, crossDup.id, userId]
      );

      // Re-evaluate cadence cleanly if the matched existing row was missing recurring promotion
      let linkedSubId = null;
      if (payStatus === "completed" && direction === "DEBIT") {
        const cadence = await detectRecurringSmsCadence(connection, userId, {
          ...candidate,
          id: crossDup.id,
          payment_id: extRefExisting || reference || sourceId,
          payment_date: crossDup.payment_date || dateSql,
          payment_status: "completed",
          transaction_direction: "DEBIT",
          has_mandate_signal: Boolean(mergedExtracted.has_mandate_signal),
        });
        if (cadence.detected) linkedSubId = cadence.subscription_id;
      }

      const [impIns] = await connection.query(
        `INSERT INTO sms_imports
          (user_id, content_hash, extracted_data, original_extracted_data, sender_info, raw_text,
           fingerprint, parsing_method, device_id, ingest_mode, scan_job_id, possible_matches_json,
           status, payment_id, subscription_id)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'duplicate', ?, ?)`,
        [
          userId,
          contentHash,
          JSON.stringify(mergedExtracted),
          JSON.stringify(mergedExtracted),
          senderId || mergedExtracted.sender_info || null,
          mergedExtracted.original_sms,
          fingerprint,
          mergedExtracted.parsing_method,
          deviceId,
          ingestMode,
          scanJobId,
          JSON.stringify(possibleMatches),
          crossDup.id,
          linkedSubId,
        ]
      );

      if (deviceId) {
        await connection.query("UPDATE mobile_devices SET last_sync_at = NOW() WHERE user_id = ? AND device_id = ?", [userId, deviceId]);
      }
      await connection.commit();
      return {
        outcome: "duplicate",
        duplicate_reason: "cross_source_or_fingerprint_match",
        matched_source: crossDup.source,
        import_id: impIns.insertId,
        payment_id: crossDup.id,
        subscription_id: linkedSubId,
      };
    }

    // 4. Link REFUND / REVERSAL back to original completed debit if found
    let relatedPaymentId = null;
    if (direction === "REFUND" || direction === "REVERSAL") {
      const origDebit = await findOriginalDebitForReversalOrRefund(connection, userId, {
        normalized_merchant: normMerchant,
        amount: mergedExtracted.amount,
        currency: mergedExtracted.currency || "INR",
        transaction_reference: reference,
        payment_id: reference,
      });
      if (origDebit) relatedPaymentId = origDebit.id;
    }

    const paymentCategory =
      direction === "CREDIT"
        ? "CREDIT"
        : direction === "REVERSAL"
        ? "REVERSAL"
        : direction === "REFUND"
        ? "REFUND"
        : payStatus === "failed"
        ? "FAILED"
        : payStatus === "pending"
        ? "PENDING"
        : "PAYMENT";

    const [paymentIns] = await connection.query(
      `INSERT INTO payments
        (user_id, service_name, normalized_merchant, amount, currency, payment_date, payment_type,
         billing_cycle, next_billing_date, renewal_type, payment_id, payment_status, category,
         source, source_id, confidence, transaction_direction, bank_name, account_last4,
         transaction_fingerprint, related_payment_id, metadata, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'payment', ?, NULL, 'not_detected', ?, ?, ?, 'sms', ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        userId,
        mergedExtracted.merchant_name,
        normMerchant,
        mergedExtracted.amount,
        mergedExtracted.currency || "INR",
        dateSql,
        mergedExtracted.billing_cycle && mergedExtracted.billing_cycle !== "Unknown"
          ? String(mergedExtracted.billing_cycle).toLowerCase()
          : null,
        reference || sourceId,
        payStatus,
        paymentCategory,
        sourceId,
        candidate.confidence,
        direction,
        mergedExtracted.bank_name || null,
        mergedExtracted.account_last4 || null,
        fingerprint,
        relatedPaymentId,
        JSON.stringify({
          ...candidate.metadata,
          ingest_mode: ingestMode,
          device_id: deviceId,
          sms_scan_job_id: scanJobId,
          transaction_reference: reference,
          related_payment_id: relatedPaymentId,
          evidence: Array.isArray(mergedExtracted.evidence) ? mergedExtracted.evidence.slice(0, 6) : [],
        }),
      ]
    );

    // 5. Evaluate recurring subscription cadence across historical + live SMS + Gmail
    let subscriptionId = null;
    let recurringDetected = null;
    if (payStatus === "completed" && direction === "DEBIT") {
      const cadence = await detectRecurringSmsCadence(connection, userId, {
        ...candidate,
        id: paymentIns.insertId,
        payment_id: reference || sourceId,
        payment_date: dateSql,
        payment_status: "completed",
        transaction_direction: "DEBIT",
        has_mandate_signal: Boolean(mergedExtracted.has_mandate_signal),
        billing_cycle: mergedExtracted.billing_cycle && mergedExtracted.billing_cycle !== "Unknown"
          ? String(mergedExtracted.billing_cycle).toLowerCase()
          : "unknown",
        lifecycle_evidence: Array.isArray(mergedExtracted.evidence) ? mergedExtracted.evidence.join(" ") : "",
      });
      if (cadence.detected) {
        subscriptionId = cadence.subscription_id;
        recurringDetected = cadence;
      }
    }

    const [impIns] = await connection.query(
      `INSERT INTO sms_imports
        (user_id, content_hash, extracted_data, original_extracted_data, sender_info, raw_text,
         fingerprint, parsing_method, device_id, ingest_mode, scan_job_id, possible_matches_json,
         status, payment_id, subscription_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'confirmed', ?, ?)`,
      [
        userId,
        contentHash,
        JSON.stringify(mergedExtracted),
        JSON.stringify(mergedExtracted),
        senderId || mergedExtracted.sender_info || null,
        mergedExtracted.original_sms,
        fingerprint,
        mergedExtracted.parsing_method,
        deviceId,
        ingestMode,
        scanJobId,
        JSON.stringify(possibleMatches),
        paymentIns.insertId,
        subscriptionId,
      ]
    );

    if (deviceId) {
      await connection.query("UPDATE mobile_devices SET last_sync_at = NOW() WHERE user_id = ? AND device_id = ?", [userId, deviceId]);
    }
    await connection.query(
      "UPDATE source_connections SET last_synced_at = NOW(), status = 'connected' WHERE user_id = ? AND source = 'sms'",
      [userId]
    );

    await connection.commit();
    return {
      outcome: "saved",
      import_id: impIns.insertId,
      payment_id: paymentIns.insertId,
      subscription_id: subscriptionId,
      recurring_detected: recurringDetected,
      category: recurringDetected ? "SUBSCRIPTION" : paymentCategory,
      payment_status: payStatus,
      transaction_direction: direction,
    };
  } catch (err) {
    await connection.rollback();
    throw err;
  } finally {
    connection.release();
  }
}

async function startHistoricalScanJob(userId, { device_id, lookback_days = 365, total_candidates = 0 }) {
  const cleanDevice = typeof device_id === "string" ? device_id.trim().slice(0, 128) : "";
  if (!cleanDevice) {
    const err = new Error("device_id is required to start a historical SMS scan.");
    err.statusCode = 400;
    throw err;
  }
  const conn = await db.getConnection();
  try {
    await assertActiveDeviceIfProvided(conn, userId, cleanDevice);
  } finally {
    conn.release();
  }

  const boundedDays = Math.max(7, Math.min(1825, Number(lookback_days) || 365));
  const totalCand = Math.max(0, Number(total_candidates) || 0);

  const [ins] = await db.query(
    `INSERT INTO sms_scan_jobs (user_id, device_id, status, total_candidates, lookback_days)
     VALUES (?, ?, 'running', ?, ?)`,
    [userId, cleanDevice, totalCand, boundedDays]
  );

  const [rows] = await db.query("SELECT * FROM sms_scan_jobs WHERE id = ? AND user_id = ? LIMIT 1", [ins.insertId, userId]);
  return rows[0];
}

async function processHistoricalScanBatch(userId, { scan_job_id, device_id, messages = [], finalize = false }) {
  if (!/^\d+$/.test(String(scan_job_id || ""))) {
    const err = new Error("Valid scan_job_id is required.");
    err.statusCode = 400;
    throw err;
  }
  const [jobRows] = await db.query(
    "SELECT * FROM sms_scan_jobs WHERE id = ? AND user_id = ? LIMIT 1",
    [scan_job_id, userId]
  );
  if (!jobRows.length) {
    const err = new Error("Historical SMS scan job not found.");
    err.statusCode = 404;
    throw err;
  }
  const job = jobRows[0];
  if (device_id && String(device_id).trim() !== job.device_id) {
    const err = new Error("Device mismatch for historical SMS scan job.");
    err.statusCode = 403;
    throw err;
  }

  const batchList = Array.isArray(messages) ? messages.slice(0, 100) : [];
  let savedDelta = 0;
  let dupDelta = 0;
  let reviewDelta = 0;
  let rejectedDelta = 0;
  const detectedSubIds = new Set();
  const itemResults = [];

  for (let i = 0; i < batchList.length; i++) {
    const item = batchList[i];
    const res = await ingestSingleAutoSms(
      userId,
      { ...item, device_id: job.device_id },
      { ingest_mode: "android_historical", scan_job_id: job.id }
    );
    if (res.outcome === "saved") {
      savedDelta++;
      if (res.subscription_id) detectedSubIds.add(res.subscription_id);
    } else if (res.outcome === "duplicate") {
      dupDelta++;
      if (res.subscription_id) detectedSubIds.add(res.subscription_id);
    } else if (res.outcome === "needs_review") {
      reviewDelta++;
    } else {
      rejectedDelta++;
    }
    itemResults.push({ index: i, ...res });
  }

  const processedDelta = batchList.length;
  await db.query(
    `UPDATE sms_scan_jobs
     SET total_candidates = GREATEST(total_candidates, processed_count + ?),
         processed_count = processed_count + ?,
         saved_count = saved_count + ?,
         duplicate_count = duplicate_count + ?,
         needs_review_count = needs_review_count + ?,
         rejected_count = rejected_count + ?,
         subscriptions_detected = subscriptions_detected + ?,
         last_batch_at = NOW(),
         status = CASE WHEN ? THEN 'completed' ELSE status END,
         completed_at = CASE WHEN ? THEN NOW() ELSE completed_at END
     WHERE id = ? AND user_id = ?`,
    [
      processedDelta,
      processedDelta,
      savedDelta,
      dupDelta,
      reviewDelta,
      rejectedDelta,
      detectedSubIds.size,
      finalize ? 1 : 0,
      finalize ? 1 : 0,
      job.id,
      userId,
    ]
  );

  const [updatedRows] = await db.query("SELECT * FROM sms_scan_jobs WHERE id = ? AND user_id = ? LIMIT 1", [job.id, userId]);
  return {
    success: true,
    job: updatedRows[0],
    batch_summary: {
      processed: processedDelta,
      saved: savedDelta,
      duplicates: dupDelta,
      needs_review: reviewDelta,
      rejected: rejectedDelta,
      subscriptions_detected: [...detectedSubIds],
    },
    items: itemResults,
  };
}

async function getHistoricalScanStatus(userId, jobId = null) {
  let targetJob = null;
  if (jobId && /^\d+$/.test(String(jobId))) {
    const [rows] = await db.query("SELECT * FROM sms_scan_jobs WHERE id = ? AND user_id = ? LIMIT 1", [jobId, userId]);
    targetJob = rows[0] || null;
  } else {
    const [rows] = await db.query("SELECT * FROM sms_scan_jobs WHERE user_id = ? ORDER BY id DESC LIMIT 1", [userId]);
    targetJob = rows[0] || null;
  }

  const [recentJobs] = await db.query(
    "SELECT id, device_id, status, total_candidates, processed_count, saved_count, duplicate_count, needs_review_count, rejected_count, subscriptions_detected, lookback_days, started_at_compat, created_at, completed_at FROM (SELECT *, created_at AS started_at_compat FROM sms_scan_jobs WHERE user_id = ? ORDER BY id DESC LIMIT 10) t",
    [userId]
  );

  return { job: targetJob, recent_jobs: recentJobs };
}

module.exports = {
  registerOrUpdateMobileDevice,
  getUserMobileDevices,
  revokeMobileDevice,
  ingestSingleAutoSms,
  startHistoricalScanJob,
  processHistoricalScanBatch,
  getHistoricalScanStatus,
};
