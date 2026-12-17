// backend/src/routes/receiptRoutes.js
/**
 * SubSense AI — Receipt Upload & Ingestion Routes
 *
 * Handles authenticated receipt upload, safe validation, extraction,
 * transactional persistence (saving records as subscriptions, payments, or both),
 * and user-isolated retrieval and preview.
 */

const express = require("express");
const multer = require("multer");
const path = require("path");
const fs = require("fs");
const crypto = require("crypto");
const authMiddleware = require("../middleware/middleware");
const { pool: db } = require("../config/db");
const {
  validateReceiptFile,
  computeFileHash,
  extractReceiptData,
  MAX_FILE_SIZE,
} = require("../services/receiptExtractionService");
const { normalizeMerchantName } = require("../utils/merchantNormalizer");
const { getSourceAdapter } = require("../services/sourceAdapters");
const {
  findCrossSourceDuplicatePayment,
  syncSubscriptionFromCandidate,
  getSourceStrength,
} = require("../services/subscriptionPipelineService");

const router = express.Router();

// Ensure safe, private storage directory exists outside of webroot
const RECEIPTS_DIR = path.resolve(__dirname, "../../storage/receipts");
if (!fs.existsSync(RECEIPTS_DIR)) {
  fs.mkdirSync(RECEIPTS_DIR, { recursive: true, mode: 0o700 });
}

// Multer memory storage (allows safe in-memory inspection and magic byte verification before saving to disk)
const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: MAX_FILE_SIZE,
    files: 1,
  },
});

// Validation helpers
function isValidIsoDate(str) {
  if (!str || typeof str !== "string") return false;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return false;
  const d = new Date(str);
  return !isNaN(d.getTime()) && d.toISOString().slice(0, 10) === str;
}

const ALLOWED_SAVE_TYPES = new Set(["both", "subscription", "payment"]);
const ALLOWED_BILLING_CYCLES = new Set([
  "monthly",
  "yearly",
  "quarterly",
  "half-yearly",
  "weekly",
  "daily",
  "custom",
  "unknown",
]);

/**
 * POST /api/receipts/upload
 * Securely uploads a receipt file (PDF, JPG, PNG), computes hash, extracts billing data,
 * and records a pending receipt entity in MySQL. Cleans up stored file if database write fails.
 */
router.post(
  "/upload",
  authMiddleware,
  (req, res, next) => {
    upload.single("receipt")(req, res, (err) => {
      if (err) {
        if (err.code === "LIMIT_FILE_SIZE") {
          return res.status(400).json({ error: "File exceeds the 5MB maximum file size limit." });
        }
        return res.status(400).json({ error: err.message || "Failed to parse uploaded file." });
      }
      next();
    });
  },
  async (req, res) => {
    let destinationPath = null;
    try {
      const file = req.file;
      if (!file) {
        return res.status(400).json({ error: "Please select a receipt file to upload." });
      }

      // 1. Strict validation (MIME, size, magic bytes)
      try {
        validateReceiptFile(file);
      } catch (valErr) {
        return res.status(400).json({ error: valErr.message });
      }

      const fileHash = computeFileHash(file.buffer);

      // 2. Check for duplicate receipt by hash for this user
      const [existing] = await db.query(
        "SELECT id, original_filename, merchant_name, amount, invoice_reference, status, created_at FROM receipts WHERE user_id = ? AND file_hash = ? LIMIT 1",
        [req.user.id, fileHash]
      );

      const isDuplicate = existing.length > 0;
      const existingRecord = isDuplicate ? existing[0] : null;

      // 3. Save file safely with generated unguessable filename
      const ext = path.extname(file.originalname).toLowerCase() || ".pdf";
      const safeFilename = `receipt_${req.user.id}_${Date.now()}_${crypto.randomBytes(6).toString("hex")}${ext}`;
      destinationPath = path.join(RECEIPTS_DIR, safeFilename);

      fs.writeFileSync(destinationPath, file.buffer);

      // 4. Extract billing data
      const extractionResult = await extractReceiptData({
        buffer: file.buffer,
        mimeType: file.mimetype,
        filename: file.originalname,
      });

      const extData = extractionResult.extracted;

      // 5. Insert receipt record into database
      const [insertResult] = await db.query(
        `INSERT INTO receipts
         (user_id, original_filename, storage_path, mime_type, file_size, file_hash, extracted_data,
          merchant_name, amount, currency, invoice_reference, payment_date, billing_cycle,
          next_renewal_date, status, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'processed', NOW(), NOW())`,
        [
          req.user.id,
          file.originalname.slice(0, 255),
          safeFilename,
          file.mimetype,
          file.size,
          fileHash,
          JSON.stringify(extData),
          extData.merchant_name || null,
          extData.amount || null,
          extData.currency || "INR",
          extData.invoice_reference || null,
          extData.payment_date || null,
          extData.billing_cycle || null,
          extData.next_renewal_date || null,
        ]
      );

      const receiptId = insertResult.insertId;

      return res.status(201).json({
        success: true,
        receipt_id: receiptId,
        is_duplicate: isDuplicate,
        duplicate_details: existingRecord
          ? {
              id: existingRecord.id,
              merchant_name: existingRecord.merchant_name,
              amount: existingRecord.amount,
              uploaded_at: existingRecord.created_at,
            }
          : null,
        method: extractionResult.method,
        confidence: extractionResult.confidence,
        is_complete: extractionResult.is_complete,
        extracted: extData,
        file: {
          name: file.originalname,
          size: file.size,
          type: file.mimetype,
        },
      });
    } catch (error) {
      // Clean up orphaned stored file on processing failure
      if (destinationPath && fs.existsSync(destinationPath)) {
        try {
          fs.unlinkSync(destinationPath);
        } catch {}
      }
      console.error("[receiptRoutes] Upload error:", error);
      return res.status(500).json({ error: error.message || "Failed to process receipt upload." });
    }
  }
);

/**
 * POST /api/receipts/:id/save
 * Transactionally saves reviewed receipt information as a subscription, a payment record, or both.
 * Enforces server-side validation, idempotency on retries, and strict separation between tables.
 */
router.post("/:id/save", authMiddleware, async (req, res) => {
  const receiptId = req.params.id;
  const userId = req.user.id;

  // Validate receipt ID format
  if (!receiptId || !/^\d+$/.test(String(receiptId))) {
    return res.status(400).json({ error: "Invalid receipt ID format." });
  }

  // 1. Verify receipt exists and belongs to this user
  const [receipts] = await db.query(
    "SELECT * FROM receipts WHERE id = ? AND user_id = ?",
    [receiptId, userId]
  );

  if (!receipts.length) {
    return res.status(404).json({ error: "Receipt not found or unauthorized." });
  }

  const receipt = receipts[0];
  const {
    save_as = "both",
    service_name,
    amount,
    currency = "INR",
    billing_cycle = "monthly",
    payment_date,
    next_billing_date,
    category = "Other",
    invoice_reference,
    payment_type = "subscription",
    notes,
  } = req.body;

  // 2. Strict Server-Side Validation
  if (!ALLOWED_SAVE_TYPES.has(save_as)) {
    return res.status(400).json({
      error: `Invalid save option '${save_as}'. Must be 'both', 'subscription', or 'payment'.`,
    });
  }

  const merchantName = (service_name || receipt.merchant_name || "").trim();
  if (!merchantName) {
    return res.status(400).json({ error: "Service or merchant name is required." });
  }

  const numericAmount = parseFloat(amount !== undefined ? amount : receipt.amount);
  if (isNaN(numericAmount) || numericAmount <= 0 || !Number.isFinite(numericAmount)) {
    return res.status(400).json({ error: "Please provide a valid positive payment amount." });
  }

  const finalCurrency = (currency || receipt.currency || "INR").trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(finalCurrency)) {
    return res.status(400).json({ error: "Currency must be a valid 3-letter ISO code (e.g. INR, USD, EUR)." });
  }

  const rawDate = payment_date || receipt.payment_date;
  const finalDate = rawDate
    ? (isValidIsoDate(rawDate) ? rawDate : new Date(rawDate).toISOString().slice(0, 10))
    : new Date().toISOString().slice(0, 10);

  const finalCycle = (billing_cycle || receipt.billing_cycle || "unknown").toLowerCase();
  if (save_as !== "payment" && !ALLOWED_BILLING_CYCLES.has(finalCycle)) {
    return res.status(400).json({
      error: `Invalid billing frequency '${finalCycle}'. Supported cycles: monthly, yearly, quarterly, half-yearly, weekly, unknown.`,
    });
  }

  const rawNextDate = next_billing_date || receipt.next_renewal_date;
  const finalNextDate = rawNextDate && isValidIsoDate(rawNextDate) ? rawNextDate : null;
  const finalRef = (invoice_reference || receipt.invoice_reference || "").trim();
  const normalizedMerchant = normalizeMerchantName(merchantName);

  const receiptAdapter = getSourceAdapter("receipt");
  const candidate = receiptAdapter.normalize(
    {
      service_name: merchantName,
      amount: numericAmount,
      currency: finalCurrency,
      billing_cycle: finalCycle,
      payment_date: finalDate,
      next_billing_date: finalNextDate,
      save_as,
      payment_type,
      invoice_reference: finalRef,
      notes,
      category,
    },
    { receipt_id: receipt.id, original_filename: receipt.original_filename }
  );

  // 3. Database Transaction
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();

    let createdSubscriptionId = null;
    let createdPaymentId = null;

    // Save Payment History Record (with cross-source deduplication against Gmail/SMS)
    if (save_as === "payment" || save_as === "both") {
      const paymentSourceId = finalRef
        ? `receipt_${receipt.id}_${finalRef}`
        : `receipt_${receipt.id}_payment`;

      const crossDup = await findCrossSourceDuplicatePayment(connection, userId, {
        ...candidate,
        payment_id: finalRef || null,
        payment_status: "completed",
      });

      if (crossDup && String(crossDup.source || "").toLowerCase() !== "receipt") {
        createdPaymentId = crossDup.id;
        let dupMeta = {};
        try {
          dupMeta = typeof crossDup.metadata === "string" ? JSON.parse(crossDup.metadata) : crossDup.metadata || {};
        } catch {
          dupMeta = {};
        }
        const linked = Array.isArray(dupMeta.linked_sources) ? dupMeta.linked_sources : [crossDup.source];
        if (!linked.includes("receipt")) linked.push("receipt");
        if (getSourceStrength("receipt", candidate.confidence) <= getSourceStrength(crossDup.source, crossDup.confidence) && Math.abs(Number(crossDup.amount) - numericAmount) > 0.01) {
          dupMeta.source_conflicts = [...(Array.isArray(dupMeta.source_conflicts) ? dupMeta.source_conflicts : []), { field: "amount", kept: crossDup.amount, kept_source: crossDup.source, ignored: numericAmount, ignored_source: "receipt" }].slice(-5);
        }
        await connection.query("UPDATE payments SET metadata = ? WHERE id = ? AND user_id = ?", [
          JSON.stringify({ ...dupMeta, linked_sources: linked, receipt_id: receipt.id }),
          crossDup.id,
          userId,
        ]);
      } else {
        const isSub = payment_type === "subscription" || save_as === "both";
        const paymentCategory = isSub ? "SUBSCRIPTION" : "PAYMENT";

        const [paymentInsert] = await connection.query(
          `INSERT INTO payments
           (user_id, service_name, normalized_merchant, amount, currency, payment_date,
            payment_type, billing_cycle, next_billing_date, renewal_type, category, source, source_id,
            payment_id, payment_status, metadata, created_at)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'receipt', ?, ?, 'completed', ?, NOW())
           ON DUPLICATE KEY UPDATE
             service_name = VALUES(service_name),
             amount = VALUES(amount),
             currency = VALUES(currency),
             payment_date = VALUES(payment_date),
             next_billing_date = VALUES(next_billing_date),
             renewal_type = VALUES(renewal_type),
             category = VALUES(category),
             payment_status = 'completed',
             metadata = VALUES(metadata)`,
          [
            userId,
            merchantName,
            normalizedMerchant,
            numericAmount,
            finalCurrency,
            finalDate,
            isSub ? "subscription" : "payment",
            isSub ? candidate.billing_cycle : null,
            isSub ? candidate.next_billing_date : null,
            isSub ? candidate.renewal_type : "not_detected",
            paymentCategory,
            paymentSourceId,
            finalRef || `REC-${receipt.id}`,
            JSON.stringify({
              ...candidate.metadata,
              receipt_id: receipt.id,
              original_filename: receipt.original_filename,
              invoice_reference: finalRef || null,
              notes: notes || null,
            }),
          ]
        );

        createdPaymentId = paymentInsert.insertId || receipt.saved_payment_id || null;
        if (!createdPaymentId || createdPaymentId === 0) {
          const [existingPay] = await connection.query(
            "SELECT id FROM payments WHERE user_id = ? AND source = 'receipt' AND source_id = ?",
            [userId, paymentSourceId]
          );
          if (existingPay.length > 0) createdPaymentId = existingPay[0].id;
        }
      }
    }

    // Reconcile Subscription via Centralized Pipeline (if requested)
    if (save_as === "subscription" || save_as === "both") {
      const subOutcome = await syncSubscriptionFromCandidate(connection, userId, {
        ...candidate,
        payment_id: finalRef || `REC-${receipt.id}`,
      });
      createdSubscriptionId = subOutcome.subscription_id;
    }

    // Update receipt entity with terminal status and saved foreign keys
    const newStatus =
      save_as === "both"
        ? "saved_both"
        : save_as === "subscription"
        ? "saved_subscription"
        : "saved_payment";

    await connection.query(
      `UPDATE receipts
       SET status = ?,
           merchant_name = ?,
           amount = ?,
           currency = ?,
           invoice_reference = ?,
           payment_date = ?,
           billing_cycle = ?,
           next_renewal_date = ?,
           saved_subscription_id = ?,
           saved_payment_id = ?,
           updated_at = NOW()
       WHERE id = ? AND user_id = ?`,
      [
        newStatus,
        merchantName,
        numericAmount,
        finalCurrency,
        finalRef || null,
        finalDate,
        finalCycle,
        finalNextDate,
        createdSubscriptionId,
        createdPaymentId,
        receipt.id,
        userId,
      ]
    );

    // Commit transaction
    await connection.commit();

    return res.json({
      success: true,
      message:
        save_as === "both"
          ? "Successfully saved subscription and recorded payment history from receipt."
          : save_as === "subscription"
          ? "Successfully saved subscription from receipt."
          : "Successfully recorded payment history from receipt.",
      receipt_id: receipt.id,
      saved_as: save_as,
      subscription_id: createdSubscriptionId,
      payment_id: createdPaymentId,
      record: {
        service_name: merchantName,
        amount: numericAmount,
        currency: finalCurrency,
        payment_date: finalDate,
        billing_cycle: finalCycle,
        next_billing_date: finalNextDate,
      },
    });
  } catch (error) {
    await connection.rollback();
    console.error("[receiptRoutes] Transaction rollback error:", error);
    return res.status(500).json({ error: error.message || "Failed to save receipt record." });
  } finally {
    connection.release();
  }
});

/**
 * GET /api/receipts
 * Returns uploaded receipts belonging strictly to the authenticated user.
 */
router.get("/", authMiddleware, async (req, res) => {
  try {
    const [receipts] = await db.query(
      `SELECT id, original_filename, mime_type, file_size, merchant_name, amount, currency,
              invoice_reference, payment_date, billing_cycle, next_renewal_date, status,
              saved_subscription_id, saved_payment_id, created_at
       FROM receipts
       WHERE user_id = ?
       ORDER BY id DESC
       LIMIT 50`,
      [req.user.id]
    );

    res.json({ receipts });
  } catch (error) {
    console.error("[receiptRoutes] List error:", error);
    res.status(500).json({ error: "Failed to fetch receipts." });
  }
});

/**
 * GET /api/receipts/:id
 * Fetches single receipt metadata with user data isolation.
 */
router.get("/:id", authMiddleware, async (req, res) => {
  try {
    const [receipts] = await db.query(
      `SELECT id, original_filename, mime_type, file_size, file_hash, extracted_data,
              merchant_name, amount, currency, invoice_reference, payment_date, billing_cycle,
              next_renewal_date, status, saved_subscription_id, saved_payment_id, created_at
       FROM receipts
       WHERE id = ? AND user_id = ?`,
      [req.params.id, req.user.id]
    );

    if (!receipts.length) {
      return res.status(404).json({ error: "Receipt not found." });
    }

    res.json({ receipt: receipts[0] });
  } catch (error) {
    console.error("[receiptRoutes] Get error:", error);
    res.status(500).json({ error: "Failed to fetch receipt." });
  }
});

/**
 * GET /api/receipts/:id/file
 * Securely streams or previews the user's uploaded receipt document.
 * Strictly checks user ownership and blocks path traversal attempts.
 */
router.get("/:id/file", authMiddleware, async (req, res) => {
  try {
    const [receipts] = await db.query(
      "SELECT id, original_filename, storage_path, mime_type FROM receipts WHERE id = ? AND user_id = ?",
      [req.params.id, req.user.id]
    );

    if (!receipts.length) {
      return res.status(404).json({ error: "Receipt file not found or unauthorized." });
    }

    const receipt = receipts[0];
    const resolvedPath = path.resolve(RECEIPTS_DIR, receipt.storage_path);

    // Directory traversal defense: ensure resolved path is strictly within RECEIPTS_DIR
    if (!resolvedPath.startsWith(RECEIPTS_DIR)) {
      return res.status(403).json({ error: "Access denied: invalid file path." });
    }

    if (!fs.existsSync(resolvedPath)) {
      return res.status(404).json({ error: "Physical receipt document is no longer available." });
    }

    res.setHeader("Content-Type", receipt.mime_type || "application/octet-stream");
    res.setHeader(
      "Content-Disposition",
      `inline; filename="${encodeURIComponent(receipt.original_filename)}"`
    );
    res.sendFile(resolvedPath);
  } catch (error) {
    console.error("[receiptRoutes] File preview error:", error);
    res.status(500).json({ error: "Failed to load receipt file." });
  }
});

module.exports = router;
