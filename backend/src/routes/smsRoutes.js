const express = require("express");
const crypto = require("crypto");
const multer = require("multer");
const { rateLimit } = require("express-rate-limit");
const auth = require("../middleware/middleware");
const { pool: db } = require("../config/db");
const {
  extractSms,
  parseSmsDeterministically,
  splitSmsBatchText,
  redactSensitiveSmsText,
  validateFile,
  validateSmsTextFile,
  hashContent,
} = require("../services/smsExtractionService");
const { getSourceAdapter } = require("../services/sourceAdapters");
const {
  buildTransactionFingerprint,
  findOriginalDebitForReversalOrRefund,
  findMatchingGmailPayments,
  findCrossSourceDuplicatePayment,
  syncSubscriptionFromCandidate,
  getSourceStrength,
} = require("../services/subscriptionPipelineService");
const { extractExternalRef } = require("../utils/crossSourceMatcher");
const { normalizeMerchantName } = require("../utils/merchantNormalizer");
const { parseObject, withUserCorrections } = require("../utils/editAudit");
const {
  registerOrUpdateMobileDevice,
  getUserMobileDevices,
  revokeMobileDevice,
  ingestSingleAutoSms,
  startHistoricalScanJob,
  processHistoricalScanBatch,
  getHistoricalScanStatus,
} = require("../services/smsAutoIngestService");
const {
  getSmsForwardingStatus,
  setupSmsForwarding,
  verifySmsForwarding,
  disconnectSmsForwarding,
} = require("../services/smsForwardingService");

const router = express.Router();
const uploadImage = multer({ storage: multer.memoryStorage(), limits: { fileSize: 5 * 1024 * 1024, files: 1 } });
const uploadTextFile = multer({ storage: multer.memoryStorage(), limits: { fileSize: 2 * 1024 * 1024, files: 1 } });

const enumStatus = {
  Successful: "completed",
  Failed: "failed",
  Pending: "pending",
  Refunded: "refunded",
  Unknown: "needs_review",
};
const enumType = {
  Subscription: "subscription",
  "Subscription Renewal": "subscription",
  Payment: "payment",
  Refund: "payment",
  Credit: "payment",
  Reversal: "payment",
  Other: "payment",
  Unknown: "payment",
};
const validDirections = new Set(["DEBIT", "CREDIT", "REFUND", "FAILED", "PENDING", "REVERSAL", "UNKNOWN"]);

const aiLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 30,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => String(req.user?.id || "anon"),
  message: { error: "SMS analysis limit reached. Please try again later." },
});

const autoSmsLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => String(req.user?.id || "anon"),
  message: { error: "Automatic SMS ingestion limit reached. Please retry shortly." },
});

const smsForwardingLimit = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 12,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => String(req.user?.id || "anon"),
  message: { error: "SMS forwarding checks are temporarily rate limited. Please try again later." },
});

function validateYmd(value) {
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const parsed = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value ? value : null;
}

function resolveDirectionAndStatus(extracted = {}) {
  const rawDir = String(extracted.transaction_direction || "").toUpperCase().trim();
  const txType = String(extracted.transaction_type || "");
  const txStatus = String(extracted.status || "Unknown");

  let direction = validDirections.has(rawDir) ? rawDir : "UNKNOWN";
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
  else if (direction === "DEBIT") status = enumStatus[txStatus] || "completed";
  else status = enumStatus[txStatus] || "needs_review";

  return { direction, status };
}

function buildImportStatus(extracted = {}) {
  if (!extracted || extracted.needs_review || extracted.status === "Unknown" || extracted.transaction_direction === "UNKNOWN") {
    return "needs_review";
  }
  return "awaiting_review";
}

async function analyzeAndStageSingleSms({ userId, text, file, contentHash, senderInfo = null, batchId = null }) {
  const [existingByHash] = await db.query(
    "SELECT id, extracted_data, status, raw_text, parsing_method, possible_matches_json FROM sms_imports WHERE user_id = ? AND content_hash = ?",
    [userId, contentHash]
  );

  if (existingByHash.length) {
    const existingRow = existingByHash[0];
    const parsedExtracted = parseObject(existingRow.extracted_data);
    const possibleMatches = Array.isArray(existingRow.possible_matches_json)
      ? existingRow.possible_matches_json
      : typeof existingRow.possible_matches_json === "string"
      ? JSON.parse(existingRow.possible_matches_json || "[]")
      : [];
    return {
      success: true,
      duplicate: true,
      duplicate_reason: "exact_sms_content",
      import_id: existingRow.id,
      extracted: parsedExtracted,
      status: existingRow.status,
      raw_text: existingRow.raw_text || parsedExtracted.original_sms || null,
      parsing_method: existingRow.parsing_method || parsedExtracted.parsing_method || "deterministic",
      possible_matches: possibleMatches,
      duplicate_warning: {
        type: "exact_sms_duplicate",
        message: "This exact SMS message was already imported earlier.",
      },
    };
  }

  const extracted = await extractSms({ text, file, sender_info: senderInfo });
  if (!extracted.merchant_name && !extracted.amount && !extracted.billing_processor) {
    const err = new Error("We couldn't identify payment information in this message.");
    err.code = "malformed_or_non_financial";
    throw err;
  }

  const normMerchant = normalizeMerchantName(extracted.merchant_name || "unknown");
  const { direction, status: payStatus } = resolveDirectionAndStatus(extracted);
  const fp =
    extracted.amount && extracted.transaction_date
      ? buildTransactionFingerprint({
          user_id: userId,
          normalized_merchant: normMerchant,
          amount: extracted.amount,
          currency: extracted.currency || "INR",
          transaction_date: extracted.transaction_date,
          transaction_direction: direction,
          account_last4: extracted.account_last4 || null,
        })
      : null;

  const candidateObj = {
    user_id: userId,
    source: "sms",
    service_name: extracted.merchant_name || "Unknown",
    normalized_merchant: normMerchant,
    amount: extracted.amount || 0,
    currency: extracted.currency || "INR",
    payment_date: extracted.transaction_date || null,
    transaction_date: extracted.transaction_date || null,
    payment_status: payStatus,
    transaction_direction: direction,
    payment_id: extracted.transaction_id || null,
    transaction_reference: extracted.transaction_id || null,
    account_last4: extracted.account_last4 || null,
    transaction_fingerprint: fp,
  };

  const possibleMatches = await findMatchingGmailPayments(db, userId, candidateObj);
  const existingDupPayment = await findCrossSourceDuplicatePayment(db, userId, candidateObj, { autoMergeOnly: true });

  let duplicateWarning = null;
  if (existingDupPayment) {
    duplicateWarning = {
      type: existingDupPayment.source === "sms" ? "duplicate_sms_transaction" : "cross_source_match",
      existing_payment_id: existingDupPayment.id,
      existing_source: existingDupPayment.source,
      message:
        existingDupPayment.source === "sms"
          ? `Matches an existing SMS transaction (#${existingDupPayment.id}). Saving will prevent duplicate spending.`
          : `Matches an existing ${existingDupPayment.source.toUpperCase()} transaction for ${existingDupPayment.service_name} (${existingDupPayment.currency} ${Number(existingDupPayment.amount).toFixed(2)}). Confirming will link both sources into one payment.`,
    };
  } else if (possibleMatches.length > 0) {
    duplicateWarning = {
      type: possibleMatches[0].match_level === "strong" ? "strong_cross_source_match" : "possible_cross_source_match",
      existing_payment_id: possibleMatches[0].payment_id_row,
      existing_source: possibleMatches[0].source,
      message: `Uncertain match (${possibleMatches[0].confidence}% confidence) with ${possibleMatches[0].source.toUpperCase()} payment for ${possibleMatches[0].service_name}. It will be kept separate unless you reject it.`,
    };
  }

  const stageStatus = buildImportStatus(extracted);
  const safeRawText = text ? redactSensitiveSmsText(text) : extracted.original_sms || null;

  const [insert] = await db.query(
    `INSERT INTO sms_imports
      (user_id, content_hash, extracted_data, original_extracted_data, sender_info, raw_text, fingerprint, parsing_method, batch_id, possible_matches_json, status)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      userId,
      contentHash,
      JSON.stringify(extracted),
      JSON.stringify(extracted),
      extracted.sender_info || senderInfo || null,
      safeRawText,
      fp,
      extracted.parsing_method || "deterministic",
      batchId,
      JSON.stringify(possibleMatches),
      stageStatus,
    ]
  );

  return {
    success: true,
    duplicate: false,
    import_id: insert.insertId,
    extracted,
    status: stageStatus,
    raw_text: safeRawText,
    parsing_method: extracted.parsing_method || "deterministic",
    possible_matches: possibleMatches,
    duplicate_warning: duplicateWarning,
  };
}

router.post("/parse", auth, aiLimit, async (req, res) => {
  const text = typeof req.body?.text === "string" ? req.body.text.trim() : "";
  const senderInfo = typeof req.body?.sender === "string" ? req.body.sender.trim().slice(0, 120) : null;
  if (!text || text.length > 20000) {
    return res.status(400).json({ error: "Paste an SMS message (up to 20,000 characters) to analyze." });
  }
  try {
    const result = await analyzeAndStageSingleSms({
      userId: req.user.id,
      text,
      file: null,
      contentHash: hashContent(text),
      senderInfo,
    });
    return res.json(result);
  } catch (error) {
    const isRejectedOrUnparsed = Boolean(error.code) || error.message.includes("couldn't identify") || error.message.includes("not payment transactions") || error.message.includes("too short");
    if (!isRejectedOrUnparsed) console.error("[smsRoutes] Analysis failed:", error.message);
    return res.status(isRejectedOrUnparsed ? 422 : 503).json({
      error: error.message || "SMS analysis is temporarily unavailable. Please try again.",
      rejection_reason: error.code || null,
    });
  }
});

router.post(
  "/parse-image",
  auth,
  aiLimit,
  (req, res, next) =>
    uploadImage.single("image")(req, res, (err) =>
      err ? res.status(400).json({ error: "Please upload a valid PNG, JPG or JPEG image under 5 MB." }) : next()
    ),
  async (req, res) => {
    try {
      validateFile(req.file);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }
    try {
      const result = await analyzeAndStageSingleSms({
        userId: req.user.id,
        text: "",
        file: req.file,
        contentHash: hashContent(req.file.buffer),
      });
      return res.json(result);
    } catch (error) {
      const isRejectedOrUnparsed = error.message.includes("couldn't identify");
      if (!isRejectedOrUnparsed) console.error("[smsRoutes] Screenshot analysis failed:", error.message);
      return res.status(isRejectedOrUnparsed ? 422 : 503).json({
        error: isRejectedOrUnparsed ? error.message : "SMS screenshot analysis is temporarily unavailable.",
      });
    }
  }
);

router.post(
  "/parse-file",
  auth,
  aiLimit,
  (req, res, next) =>
    uploadTextFile.single("file")(req, res, (err) =>
      err ? res.status(400).json({ error: "Please upload a valid .txt or .csv SMS file under 2 MB." }) : next()
    ),
  async (req, res) => {
    try {
      validateSmsTextFile(req.file);
    } catch (error) {
      return res.status(400).json({ error: error.message });
    }

    const rawFileText = req.file.buffer.toString("utf8");
    const messages = splitSmsBatchText(rawFileText).slice(0, 50);
    if (messages.length === 0) {
      return res.status(400).json({ error: "No SMS messages were found in the uploaded file." });
    }

    const batchId = `batch_${crypto.randomBytes(6).toString("hex")}`;
    const items = [];
    const summary = {
      total: messages.length,
      parsed: 0,
      needs_review: 0,
      duplicates: 0,
      failed_or_rejected: 0,
    };

    for (let i = 0; i < messages.length; i++) {
      const smsText = messages[i];
      try {
        // Pre-check deterministically first for fast safe batch reporting
        const det = parseSmsDeterministically(smsText);
        if (det.is_rejected) {
          summary.failed_or_rejected++;
          items.push({
            index: i,
            success: false,
            rejected: true,
            reason: det.rejection_reason,
            error: det.rejection_message,
            snippet: redactSensitiveSmsText(smsText).slice(0, 140),
          });
          continue;
        }
        const staged = await analyzeAndStageSingleSms({
          userId: req.user.id,
          text: smsText,
          file: null,
          contentHash: hashContent(smsText),
          batchId,
        });
        if (staged.duplicate) summary.duplicates++;
        else if (staged.status === "needs_review") summary.needs_review++;
        else summary.parsed++;

        items.push({ index: i, ...staged });
      } catch (err) {
        summary.failed_or_rejected++;
        items.push({
          index: i,
          success: false,
          rejected: true,
          reason: err.code || "parse_failed",
          error: err.message,
          snippet: redactSensitiveSmsText(smsText).slice(0, 140),
        });
      }
    }

    return res.json({
      success: true,
      batch_id: batchId,
      summary,
      items,
    });
  }
);

router.post("/confirm", auth, async (req, res) => {
  const { import_id: importId, extracted, create_subscription: createSubscription = false } = req.body || {};
  if (!/^\d+$/.test(String(importId || "")) || !extracted || typeof extracted !== "object" || Array.isArray(extracted)) {
    return res.status(400).json({ error: "Import ID and reviewed details are required." });
  }

  const merchant = typeof extracted.merchant_name === "string" ? extracted.merchant_name.trim().slice(0, 255) : "";
  const amount = Number(extracted.amount);
  const currency = String(extracted.currency || "INR").toUpperCase();
  const { direction, status } = resolveDirectionAndStatus(extracted);

  if (!merchant || !Number.isFinite(amount) || amount <= 0 || amount > 9999999999) {
    return res.status(400).json({ error: "Enter a merchant name and valid positive amount." });
  }
  if (!/^[A-Z]{3}$/.test(currency)) {
    return res.status(400).json({ error: "Enter a valid 3-letter currency code." });
  }

  const dateValue = validateYmd(extracted.transaction_date);
  if (extracted.transaction_date && !dateValue) {
    return res.status(400).json({ error: "Enter a valid transaction date (YYYY-MM-DD)." });
  }
  const timeValue =
    typeof extracted.transaction_time === "string" && /^\d{2}:\d{2}(:\d{2})?$/.test(extracted.transaction_time.trim())
      ? extracted.transaction_time.trim().length === 5
        ? `${extracted.transaction_time.trim()}:00`
        : extracted.transaction_time.trim()
      : "12:00:00";
  const dateSql = dateValue ? `${dateValue} ${timeValue}` : null;

  let nextRenewal = validateYmd(extracted.next_renewal_date);
  const reference = typeof extracted.transaction_id === "string" ? extracted.transaction_id.trim().slice(0, 120) : "";
  const cycleMap = {
    Daily: "daily",
    Weekly: "weekly",
    Monthly: "monthly",
    Quarterly: "quarterly",
    "Half-Yearly": "half-yearly",
    Yearly: "yearly",
  };
  const cycle = cycleMap[extracted.billing_cycle] || null;
  const type = enumType[extracted.transaction_type] || "payment";

  // Strict guard: only successful DEBIT recurring payments can create a subscription
  const isDebitCompleted = direction === "DEBIT" && status === "completed";
  const recurringType = type === "subscription";
  const subscriptionRequested = Boolean(createSubscription) && isDebitCompleted && recurringType;

  if (Boolean(createSubscription)) {
    if (!isDebitCompleted) {
      return res.status(400).json({
        error: "Only confirmed completed debit transactions can be added as Subscriptions.",
      });
    }
    if (recurringType && !cycle) {
      return res.status(400).json({ error: "Choose a billing cycle before adding this subscription." });
    }
  }

  if (!nextRenewal && subscriptionRequested && cycle) {
    const baseDate = dateValue || validateYmd(extracted.subscription_start_date) || new Date().toISOString().slice(0, 10);
    const [year, month, day] = baseDate.split("-").map(Number);
    const d = new Date(Date.UTC(year, month - 1, day));
    if (cycle === "daily") d.setUTCDate(d.getUTCDate() + 1);
    else if (cycle === "weekly") d.setUTCDate(d.getUTCDate() + 7);
    else {
      const months = { monthly: 1, quarterly: 3, "half-yearly": 6, yearly: 12 }[cycle];
      const targetMonthIndex = month - 1 + months;
      const targetYear = year + Math.floor(targetMonthIndex / 12);
      const targetMonth = targetMonthIndex % 12;
      const lastDay = new Date(Date.UTC(targetYear, targetMonth + 1, 0)).getUTCDate();
      d.setUTCFullYear(targetYear, targetMonth, Math.min(day, lastDay));
    }
    nextRenewal = d.toISOString().slice(0, 10);
  }

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    await connection.query("SELECT id FROM users WHERE id = ? FOR UPDATE", [req.user.id]);
    const [rows] = await connection.query(
      "SELECT * FROM sms_imports WHERE id = ? AND user_id = ? FOR UPDATE",
      [importId, req.user.id]
    );
    if (!rows.length) {
      await connection.rollback();
      return res.status(404).json({ error: "SMS import not found." });
    }

    const lockedRow = rows[0];
    if (lockedRow.status === "confirmed") {
      await connection.commit();
      return res.json({
        success: true,
        duplicate: true,
        payment_id: lockedRow.payment_id,
        subscription_id: lockedRow.subscription_id,
        message: "This SMS import was already confirmed earlier.",
      });
    }
    if (lockedRow.status === "rejected") {
      await connection.rollback();
      return res.status(409).json({ error: "This SMS import was previously rejected." });
    }
    if (lockedRow.status === "duplicate") {
      await connection.commit();
      return res.json({
        success: true,
        duplicate: true,
        payment_id: lockedRow.payment_id,
        subscription_id: lockedRow.subscription_id,
        message: "This transaction already matched an existing payment without duplicating spending.",
      });
    }

    const sourceId = `sms_${lockedRow.content_hash}`;
    const originalExtracted = parseObject(lockedRow.original_extracted_data || lockedRow.extracted_data);
    const fieldCorrections = Object.fromEntries(
      Object.keys(extracted)
        .filter((key) => JSON.stringify(extracted[key] ?? null) !== JSON.stringify(originalExtracted[key] ?? null))
        .map((key) => [
          key,
          { original: originalExtracted[key] ?? null, corrected: extracted[key] ?? null, source: "user" },
        ])
    );

    const smsAdapter = getSourceAdapter("sms");
    const candidate = smsAdapter.normalize(
      {
        ...extracted,
        merchant_name: merchant,
        amount,
        currency,
        transaction_direction: direction,
        billing_cycle: cycle || "unknown",
        next_renewal_date: nextRenewal,
        create_subscription: subscriptionRequested,
        source_id: sourceId,
      },
      {
        user_id: req.user.id,
        import_id: importId,
        content_hash: lockedRow.content_hash,
        source_id: sourceId,
      }
    );

    const fingerprint =
      dateValue
        ? buildTransactionFingerprint({
            user_id: req.user.id,
            normalized_merchant: candidate.normalized_merchant,
            amount,
            currency,
            transaction_date: dateValue,
            transaction_direction: direction,
            account_last4: extracted.account_last4 || null,
          })
        : lockedRow.fingerprint || null;

    // Cross-source + Ref-ID + Fingerprint duplicate check inside serialized transaction
    const crossDup = await findCrossSourceDuplicatePayment(connection, req.user.id, {
      ...candidate,
      user_id: req.user.id,
      payment_status: status,
      transaction_direction: direction,
      payment_id: reference || null,
      transaction_reference: reference || null,
      transaction_fingerprint: fingerprint,
    });

    if (crossDup) {
      let dupMeta = parseObject(crossDup.metadata);
      const linkedSources = Array.isArray(dupMeta.linked_sources) ? dupMeta.linked_sources : [crossDup.source];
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
          sms_import_id: Number(importId),
          transaction_reference: reference || null,
          bank_name: extracted.bank_name || null,
          account_last4: extracted.account_last4 || null,
          upi_id: extracted.upi_id || null,
          matched_at: new Date().toISOString(),
        },
      };

      const extRefExisting = extractExternalRef(crossDup);
      if (
        getSourceStrength("sms", candidate.confidence) <= getSourceStrength(crossDup.source, crossDup.confidence) &&
        Math.abs(Number(crossDup.amount) - amount) > 0.01
      ) {
        dupMeta.source_conflicts = [
          ...(Array.isArray(dupMeta.source_conflicts) ? dupMeta.source_conflicts : []),
          { field: "amount", kept: crossDup.amount, kept_source: crossDup.source, ignored: amount, ignored_source: "sms" },
        ].slice(-5);
      }

      await connection.query(
        `UPDATE payments
         SET metadata = ?,
             payment_id = COALESCE(NULLIF(?, ''), payment_id),
             transaction_fingerprint = COALESCE(transaction_fingerprint, ?)
         WHERE id = ? AND user_id = ?`,
        [JSON.stringify(dupMeta), extRefExisting ? "" : reference || "", fingerprint, crossDup.id, req.user.id]
      );

      let linkedSubId = null;
      if (subscriptionRequested && cycle) {
        const subOutcome = await syncSubscriptionFromCandidate(connection, req.user.id, {
          ...candidate,
          payment_id: reference || sourceId,
        });
        linkedSubId = subOutcome.subscription_id;
      }

      await connection.query(
        "UPDATE sms_imports SET status = 'duplicate', payment_id = ?, subscription_id = ?, fingerprint = COALESCE(fingerprint, ?) WHERE id = ? AND user_id = ?",
        [crossDup.id, linkedSubId, fingerprint, importId, req.user.id]
      );
      await connection.commit();
      return res.json({
        success: true,
        duplicate: true,
        matched_source: crossDup.source,
        payment_id: crossDup.id,
        subscription_id: linkedSubId,
        message: `Matched existing ${String(crossDup.source || "payment").toUpperCase()} transaction without duplicating spending.`,
      });
    }

    // Link REFUND / REVERSAL back to original completed debit when available
    let relatedPaymentId = null;
    if (direction === "REFUND" || direction === "REVERSAL") {
      const origDebit = await findOriginalDebitForReversalOrRefund(connection, req.user.id, {
        normalized_merchant: candidate.normalized_merchant,
        amount,
        currency,
        transaction_reference: reference || null,
        payment_id: reference || null,
      });
      if (origDebit) relatedPaymentId = origDebit.id;
    }

    const normalized = normalizeMerchantName(merchant);
    const saveStatus = status;
    const paymentType = subscriptionRequested ? "subscription" : "payment";
    const paymentCategory =
      direction === "CREDIT"
        ? "CREDIT"
        : direction === "REVERSAL"
        ? "REVERSAL"
        : direction === "REFUND"
        ? "REFUND"
        : saveStatus === "failed"
        ? "FAILED"
        : saveStatus === "pending"
        ? "PENDING"
        : saveStatus === "needs_review"
        ? "NEEDS_REVIEW"
        : subscriptionRequested
        ? "SUBSCRIPTION"
        : "PAYMENT";

    const [payment] = await connection.query(
      `INSERT INTO payments
        (user_id, service_name, normalized_merchant, amount, currency, payment_date, payment_type,
         billing_cycle, next_billing_date, renewal_type, payment_id, payment_status, category,
         source, source_id, confidence, transaction_direction, bank_name, account_last4,
         transaction_fingerprint, related_payment_id, metadata, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'sms', ?, ?, ?, ?, ?, ?, ?, ?, NOW())`,
      [
        req.user.id,
        merchant,
        normalized,
        amount,
        currency,
        dateSql,
        paymentType,
        subscriptionRequested ? cycle : null,
        subscriptionRequested ? candidate.next_billing_date : null,
        subscriptionRequested ? candidate.renewal_type : "not_detected",
        reference || sourceId,
        saveStatus,
        paymentCategory,
        sourceId,
        candidate.confidence,
        direction,
        extracted.bank_name || null,
        extracted.account_last4 || null,
        fingerprint,
        relatedPaymentId,
        JSON.stringify({
          ...candidate.metadata,
          sms_import_id: Number(importId),
          transaction_reference: reference || null,
          transaction_type: extracted.transaction_type,
          transaction_direction: direction,
          sender_info: extracted.sender_info || lockedRow.sender_info || null,
          related_payment_id: relatedPaymentId,
          evidence: Array.isArray(extracted.evidence) ? extracted.evidence.slice(0, 6) : [],
          original_extracted_data: originalExtracted,
          field_corrections: fieldCorrections,
          user_corrected_fields: Object.keys(fieldCorrections),
        }),
      ]
    );

    let subscriptionId = null;
    if (subscriptionRequested && cycle) {
      const subOutcome = await syncSubscriptionFromCandidate(connection, req.user.id, {
        ...candidate,
        payment_id: reference || sourceId,
        payment_status: saveStatus,
      });
      subscriptionId = subOutcome.subscription_id;
    }

    const updatedExtracted = {
      ...extracted,
      merchant_name: merchant,
      amount,
      currency,
      transaction_direction: direction,
      needs_review: saveStatus === "needs_review",
    };

    await connection.query(
      `UPDATE sms_imports
       SET extracted_data = ?,
           original_extracted_data = COALESCE(original_extracted_data, ?),
           field_corrections = ?,
           fingerprint = COALESCE(fingerprint, ?),
           status = 'confirmed',
           payment_id = ?,
           subscription_id = ?
       WHERE id = ? AND user_id = ?`,
      [
        JSON.stringify(updatedExtracted),
        JSON.stringify(originalExtracted),
        JSON.stringify(fieldCorrections),
        fingerprint,
        payment.insertId,
        subscriptionId,
        importId,
        req.user.id,
      ]
    );

    await connection.commit();
    return res.json({
      success: true,
      payment_id: payment.insertId,
      subscription_id: subscriptionId,
      related_payment_id: relatedPaymentId,
      payment_status: saveStatus,
      transaction_direction: direction,
      category: paymentCategory,
    });
  } catch (error) {
    await connection.rollback();
    console.error("[smsRoutes] Confirmation failed:", error.message);
    return res.status(500).json({ error: "Unable to save the reviewed transaction. Please try again." });
  } finally {
    connection.release();
  }
});

router.post("/imports/:id/reject", auth, async (req, res) => {
  const id = String(req.params.id || "");
  if (!/^\d+$/.test(id)) return res.status(400).json({ error: "Valid SMS import ID is required." });
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 240) : "Rejected by user during review";

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query("SELECT id, status, field_corrections FROM sms_imports WHERE id = ? AND user_id = ? FOR UPDATE", [id, req.user.id]);
    if (!rows.length) {
      await connection.rollback();
      return res.status(404).json({ error: "SMS import not found." });
    }
    if (rows[0].status === "confirmed") {
      await connection.rollback();
      return res.status(409).json({ error: "Confirmed SMS imports cannot be rejected." });
    }
    const corrections = {
      ...parseObject(rows[0].field_corrections),
      _review_action: { action: "rejected", reason, source: "user", updated_at: new Date().toISOString() },
    };
    await connection.query(
      "UPDATE sms_imports SET status = 'rejected', field_corrections = ? WHERE id = ? AND user_id = ?",
      [JSON.stringify(corrections), id, req.user.id]
    );
    await connection.commit();
    return res.json({ success: true, status: "rejected", message: "SMS import dismissed without creating a payment." });
  } catch (error) {
    await connection.rollback();
    console.error("[smsRoutes] Reject failed:", error.message);
    return res.status(500).json({ error: "Unable to reject SMS import." });
  } finally {
    connection.release();
  }
});

router.put("/imports/:id", auth, async (req, res) => {
  const id = String(req.params.id || "");
  const extracted = req.body?.extracted;
  if (!/^\d+$/.test(id) || !extracted || typeof extracted !== "object" || Array.isArray(extracted)) {
    return res.status(400).json({ error: "Valid SMS import details are required." });
  }

  const merchant = String(extracted.merchant_name || "").trim().slice(0, 255);
  const amount = Number(extracted.amount);
  const currency = String(extracted.currency || "").toUpperCase();
  const transactionDate = validateYmd(extracted.transaction_date);
  const nextRenewal = validateYmd(extracted.next_renewal_date);
  const billingCycle = String(extracted.billing_cycle || "unknown").toLowerCase();
  const validCycles = new Set(["daily", "weekly", "monthly", "quarterly", "yearly", "half-yearly", "unknown"]);

  if (!merchant || !Number.isFinite(amount) || amount <= 0) return res.status(400).json({ error: "Merchant and a positive amount are required." });
  if (!/^[A-Z]{3}$/.test(currency)) return res.status(400).json({ error: "Enter a valid 3-letter currency code." });
  if (extracted.transaction_date && !transactionDate) return res.status(400).json({ error: "Enter a valid transaction date." });
  if (extracted.next_renewal_date && !nextRenewal) return res.status(400).json({ error: "Enter a valid next renewal date." });
  if (!validCycles.has(billingCycle)) return res.status(400).json({ error: "Choose a valid billing cycle." });

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [rows] = await connection.query("SELECT * FROM sms_imports WHERE id = ? AND user_id = ? FOR UPDATE", [id, req.user.id]);
    if (!rows.length) {
      await connection.rollback();
      return res.status(404).json({ error: "SMS import not found." });
    }
    const row = rows[0];
    if (row.status !== "confirmed" || !row.payment_id) {
      await connection.rollback();
      return res.status(409).json({ error: "Only saved SMS imports can be edited here." });
    }
    const [payments] = await connection.query("SELECT * FROM payments WHERE id = ? AND user_id = ? FOR UPDATE", [row.payment_id, req.user.id]);
    if (!payments.length) {
      await connection.rollback();
      return res.status(404).json({ error: "The saved payment could not be found." });
    }

    const payment = payments[0];
    const current = parseObject(row.extracted_data);
    const original = parseObject(row.original_extracted_data || row.extracted_data);
    const corrections = { ...parseObject(row.field_corrections) };
    for (const key of Object.keys(extracted)) {
      if (JSON.stringify(extracted[key] ?? null) !== JSON.stringify(original[key] ?? null)) {
        corrections[key] = {
          original: original[key] ?? null,
          corrected: extracted[key] ?? null,
          source: "user",
          corrected_at: new Date().toISOString(),
        };
      }
    }

    const merged = {
      ...current,
      ...extracted,
      merchant_name: merchant,
      amount,
      currency,
      transaction_date: transactionDate,
      next_renewal_date: nextRenewal,
      billing_cycle: extracted.billing_cycle || "Unknown",
    };
    const { direction, status: mappedStatus } = resolveDirectionAndStatus(merged);
    const mappedType = enumType[merged.transaction_type] || payment.payment_type;
    const category =
      direction === "CREDIT"
        ? "CREDIT"
        : direction === "REVERSAL"
        ? "REVERSAL"
        : mappedStatus === "refunded"
        ? "REFUND"
        : mappedStatus === "failed"
        ? "FAILED"
        : mappedStatus === "pending"
        ? "PENDING"
        : mappedStatus === "needs_review"
        ? "NEEDS_REVIEW"
        : mappedType === "subscription"
        ? "SUBSCRIPTION"
        : "PAYMENT";

    const paymentUpdates = {
      service_name: merchant,
      amount,
      currency,
      payment_date: transactionDate ? `${transactionDate} 12:00:00` : null,
      payment_type: mappedType,
      payment_status: mappedStatus,
      billing_cycle: billingCycle === "unknown" ? null : billingCycle,
      next_billing_date: nextRenewal,
      category,
    };

    const paymentMeta = withUserCorrections(
      payment.metadata,
      payment,
      Object.fromEntries(Object.entries(paymentUpdates).filter(([key]) => key in payment))
    );
    paymentMeta.sms_import_id = Number(id);
    paymentMeta.original_extracted_data = original;
    paymentMeta.field_corrections = corrections;
    if (typeof merged.notes === "string") paymentMeta.notes = merged.notes.slice(0, 2000);

    await connection.query(
      `UPDATE payments
       SET service_name = ?, normalized_merchant = ?, amount = ?, currency = ?,
           payment_date = COALESCE(?, payment_date), payment_type = ?, payment_status = ?,
           billing_cycle = ?, next_billing_date = ?, category = ?, transaction_direction = ?, metadata = ?
       WHERE id = ? AND user_id = ?`,
      [
        merchant,
        normalizeMerchantName(merchant),
        amount,
        currency,
        transactionDate ? `${transactionDate} 12:00:00` : null,
        mappedType,
        mappedStatus,
        paymentUpdates.billing_cycle,
        nextRenewal,
        category,
        direction,
        JSON.stringify(paymentMeta),
        row.payment_id,
        req.user.id,
      ]
    );

    if (row.subscription_id) {
      const [subs] = await connection.query("SELECT * FROM subscriptions WHERE id = ? AND user_id = ? FOR UPDATE", [row.subscription_id, req.user.id]);
      if (subs.length) {
        const sub = subs[0];
        const subMeta = withUserCorrections(sub.metadata, sub, {
          service_name: merchant,
          amount,
          currency,
          billing_cycle: paymentUpdates.billing_cycle,
          next_billing_date: nextRenewal,
          subscription_start_date: validateYmd(merged.subscription_start_date),
          status: merged.subscription_status || sub.status,
          category: merged.category || sub.category,
          notes: merged.notes || "",
        });
        subMeta.sms_import_id = Number(id);
        subMeta.subscription_start_date = validateYmd(merged.subscription_start_date) || subMeta.subscription_start_date || null;
        subMeta.notes = String(merged.notes || "").slice(0, 2000);
        subMeta.original_extracted_data = parseObject(subMeta.original_extracted_data || original);
        subMeta.field_corrections = corrections;

        await connection.query(
          `UPDATE subscriptions
           SET service_name = ?, normalized_merchant = ?, amount = ?, currency = ?,
               billing_cycle = ?, next_billing_date = ?, status = ?, category = ?,
               last_payment_date = COALESCE(?, last_payment_date), metadata = ?, updated_at = NOW()
           WHERE id = ? AND user_id = ?`,
          [
            merchant,
            normalizeMerchantName(merchant),
            amount,
            currency,
            paymentUpdates.billing_cycle,
            nextRenewal,
            String(merged.subscription_status || sub.status).toLowerCase(),
            String(merged.category || sub.category || "SUBSCRIPTION"),
            transactionDate ? `${transactionDate} 12:00:00` : null,
            JSON.stringify(subMeta),
            row.subscription_id,
            req.user.id,
          ]
        );
      }
    }

    await connection.query(
      "UPDATE sms_imports SET extracted_data = ?, field_corrections = ? WHERE id = ? AND user_id = ?",
      [JSON.stringify(merged), JSON.stringify(corrections), id, req.user.id]
    );
    await connection.commit();
    return res.json({ success: true, message: "SMS payment and linked subscription updated.", extracted: merged });
  } catch (error) {
    await connection.rollback();
    console.error("[smsRoutes] Edit failed:", error.message);
    return res.status(500).json({ error: "Unable to update the saved SMS record." });
  } finally {
    connection.release();
  }
});

router.get("/imports", auth, async (req, res) => {
  try {
    const [imports] = await db.query(
      `SELECT id, extracted_data, sender_info, raw_text, parsing_method, possible_matches_json,
              device_id, ingest_mode, scan_job_id, status, payment_id, subscription_id, created_at
       FROM sms_imports
       WHERE user_id = ?
       ORDER BY id DESC
       LIMIT 50`,
      [req.user.id]
    );

    const parsedImports = imports.map((item) => {
      const extracted = typeof item.extracted_data === "string" ? parseObject(item.extracted_data) : item.extracted_data || {};
      const possibleMatches =
        typeof item.possible_matches_json === "string"
          ? JSON.parse(item.possible_matches_json || "[]")
          : item.possible_matches_json || [];
      return {
        ...item,
        extracted_data: extracted,
        possible_matches: Array.isArray(possibleMatches) ? possibleMatches : [],
      };
    });

    const summary = {
      total: parsedImports.length,
      confirmed: parsedImports.filter((i) => i.status === "confirmed").length,
      needs_review: parsedImports.filter((i) => i.status === "needs_review").length,
      awaiting_review: parsedImports.filter((i) => i.status === "awaiting_review").length,
      duplicate: parsedImports.filter((i) => i.status === "duplicate").length,
      rejected: parsedImports.filter((i) => i.status === "rejected").length,
    };

    const [devices, scanState] = await Promise.all([
      getUserMobileDevices(req.user.id).catch(() => []),
      getHistoricalScanStatus(req.user.id).catch(() => ({ job: null, recent_jobs: [] })),
    ]);

    return res.json({
      imports: parsedImports,
      summary,
      devices,
      latest_scan: scanState.job || null,
    });
  } catch (error) {
    console.error("[smsRoutes] History failed:", error.message);
    return res.status(500).json({ error: "Failed to load SMS import history." });
  }
});

// ======================================================
// AUTOMATIC ANDROID SMS INGESTION, HISTORICAL SCANS & DEVICES
// ======================================================

router.get("/forwarding/status", auth, async (req, res) => {
  try {
    return res.json(await getSmsForwardingStatus(req.user.id));
  } catch (error) {
    console.error("[smsRoutes] Forwarding status failed:", error.message);
    return res.status(500).json({ error: "Unable to load SMS forwarding status." });
  }
});

router.post("/forwarding/setup", auth, smsForwardingLimit, async (req, res) => {
  try {
    const method = typeof req.body?.method === "string" ? req.body.method.trim() : "";
    return res.json(await setupSmsForwarding(req.user.id, method));
  } catch (error) {
    return res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : "Unable to start SMS forwarding setup." });
  }
});

router.post("/forwarding/verify", auth, smsForwardingLimit, async (req, res) => {
  try {
    return res.json(await verifySmsForwarding(req.user.id));
  } catch (error) {
    if (!error.statusCode) console.error("[smsRoutes] Forwarding verification failed:", error.message);
    return res.status(error.statusCode || 500).json({ error: error.statusCode ? error.message : "Unable to verify SMS forwarding." });
  }
});

router.delete("/forwarding/disconnect", auth, smsForwardingLimit, async (req, res) => {
  try {
    return res.json(await disconnectSmsForwarding(req.user.id));
  } catch (error) {
    console.error("[smsRoutes] Forwarding disconnect failed:", error.message);
    return res.status(500).json({ error: "Unable to disconnect SMS forwarding." });
  }
});

router.post("/devices/register", auth, async (req, res) => {
  try {
    const device = await registerOrUpdateMobileDevice(req.user.id, req.body || {});
    return res.json({ success: true, device });
  } catch (error) {
    return res.status(error.statusCode || 500).json({ error: error.message || "Unable to register mobile device." });
  }
});

router.get("/devices", auth, async (req, res) => {
  try {
    const devices = await getUserMobileDevices(req.user.id);
    return res.json({ devices });
  } catch (error) {
    console.error("[smsRoutes] Devices list failed:", error.message);
    return res.status(500).json({ error: "Unable to load registered devices." });
  }
});

router.post("/devices/:id/revoke", auth, async (req, res) => {
  const id = String(req.params.id || "");
  if (!/^\d+$/.test(id)) return res.status(400).json({ error: "Valid device ID is required." });
  try {
    const result = await revokeMobileDevice(req.user.id, id);
    return res.json(result);
  } catch (error) {
    return res.status(error.statusCode || 500).json({ error: error.message || "Unable to revoke mobile device." });
  }
});

router.post("/auto-ingest", auth, autoSmsLimit, async (req, res) => {
  try {
    const payload = req.body && typeof req.body === "object" && !Array.isArray(req.body) ? req.body : null;
    if (!payload) return res.status(400).json({ error: "Transaction SMS payload is required." });
    const result = await ingestSingleAutoSms(req.user.id, payload, { ingest_mode: "android_live" });
    if (result.outcome === "rejected") {
      return res.status(422).json({
        success: false,
        outcome: "rejected",
        rejection_reason: result.reason,
        error: result.error,
      });
    }
    return res.json({ success: true, ...result });
  } catch (error) {
    if (!error.statusCode) console.error("[smsRoutes] Auto-ingest failed:", error.message);
    return res.status(error.statusCode || 500).json({ error: error.message || "Unable to process automatic SMS transaction." });
  }
});

router.post("/historical-scan/start", auth, autoSmsLimit, async (req, res) => {
  try {
    const job = await startHistoricalScanJob(req.user.id, req.body || {});
    return res.status(201).json({ success: true, job });
  } catch (error) {
    return res.status(error.statusCode || 500).json({ error: error.message || "Unable to start historical SMS scan." });
  }
});

router.post("/historical-scan/batch", auth, autoSmsLimit, async (req, res) => {
  try {
    const { scan_job_id, device_id, messages, finalize } = req.body || {};
    if (!Array.isArray(messages) || messages.length > 100) {
      return res.status(400).json({ error: "Provide 0 to 100 filtered SMS items per batch." });
    }
    const result = await processHistoricalScanBatch(req.user.id, {
      scan_job_id,
      device_id,
      messages,
      finalize: Boolean(finalize),
    });
    return res.json(result);
  } catch (error) {
    if (!error.statusCode) console.error("[smsRoutes] Historical batch failed:", error.message);
    return res.status(error.statusCode || 500).json({ error: error.message || "Unable to process historical SMS batch." });
  }
});

router.get("/historical-scan/status", auth, async (req, res) => {
  try {
    const data = await getHistoricalScanStatus(req.user.id, req.query?.jobId || null);
    return res.json(data);
  } catch (error) {
    console.error("[smsRoutes] Scan status failed:", error.message);
    return res.status(500).json({ error: "Unable to load historical SMS scan status." });
  }
});

module.exports = router;
