const { pool: db } = require("../../config/db");
const { safeEncrypt, decryptIfEncrypted, validateEncryptionKey } = require("../../utils/encryption");
const { normalizeBankTransaction, maskUpiReference } = require("./bank.normalizer");
const { parseBankStatementUpload } = require("./bankStatementParser");
const { detectBankRecurringSummary } = require("./bank.sync.service");
const { evaluateTransactionMatch } = require("../../utils/crossSourceMatcher");
const { normalizeMerchantName } = require("../../utils/merchantNormalizer");

const PENDING_RETENTION_HOURS = 24;

function serializePreviewPayload(obj) {
  const json = JSON.stringify(obj);
  if (process.env.NODE_ENV === "production") {
    validateEncryptionKey({ required: true });
  }
  const encrypted = safeEncrypt(json);
  return encrypted || json;
}

function deserializePreviewPayload(storedValue) {
  if (!storedValue) return null;
  const raw = decryptIfEncrypted(storedValue);
  if (!raw) return null;
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

async function purgeExpiredStatementPreviews() {
  await db.query(
    `UPDATE bank_statement_imports
     SET status = 'expired', parsed_preview_encrypted = NULL
     WHERE status = 'pending_review' AND expires_at <= NOW()`
  );
}

async function getOrCreateStatementAccount(userId, { bankName = "Bank Statement", accountLast4 = null } = {}) {
  const cleanBank = String(bankName || "Bank Statement").trim().slice(0, 120) || "Bank Statement";
  const cleanLast4 = accountLast4 && /^\d{4}$/.test(String(accountLast4)) ? String(accountLast4) : null;
  const maskedAcct = cleanLast4 ? `XXXX${cleanLast4}` : "XXXXSTMT";
  const extConnRef = `stmt_conn_u${userId}`;
  const extAcctId = `stmt_acct_u${userId}_${cleanLast4 || "default"}`;

  let [connRows] = await db.query(
    `SELECT id FROM bank_connections WHERE user_id = ? AND provider = 'bank_statement' AND mode = 'statement' LIMIT 1`,
    [userId]
  );
  let connectionId = connRows[0]?.id || null;
  if (!connectionId) {
    const [insConn] = await db.query(
      `INSERT INTO bank_connections (user_id, provider, mode, external_reference, status)
       VALUES (?, 'bank_statement', 'statement', ?, 'Active')`,
      [userId, extConnRef]
    );
    connectionId = insConn.insertId;
  }

  let [acctRows] = await db.query(
    `SELECT id FROM bank_accounts WHERE connection_id = ? AND user_id = ? AND external_account_id = ? LIMIT 1`,
    [connectionId, userId, extAcctId]
  );
  if (acctRows[0]?.id) {
    return acctRows[0].id;
  }

  const [insAcct] = await db.query(
    `INSERT INTO bank_accounts
       (connection_id, user_id, external_account_id, masked_account_number, account_type, bank_name, is_selected, status)
     VALUES (?, ?, ?, ?, 'Savings', ?, 1, 'Active')`,
    [connectionId, userId, extAcctId, maskedAcct, cleanBank]
  );
  return insAcct.insertId;
}

function toClientPreviewRow(row) {
  return {
    previewId: row.previewId,
    rowNumber: row.rowNumber,
    included: row.included !== false,
    merchant: row.merchant,
    merchantNeedsReview: Boolean(row.merchantNeedsReview),
    extractionConfidence: row.extractionConfidence,
    amount: row.amount,
    currency: row.currency,
    transactionDate: row.transactionDate,
    valueDate: row.valueDate,
    direction: row.direction,
    category: row.category,
    paymentRail: row.paymentRail,
    paymentStatus: row.paymentStatus,
    upiReference: row.upiReference,
    upiVpa: row.upiVpa,
    narrationSummary: row.narrationSummary,
    warnings: Array.isArray(row.warnings) ? row.warnings : [],
  };
}

async function createPendingStatementImport({ userId, file }) {
  if (process.env.NODE_ENV === "production") {
    validateEncryptionKey({ required: true });
  }
  await purgeExpiredStatementPreviews();

  const parsed = await parseBankStatementUpload({ file, userId, accountId: 1 });

  const [existingImports] = await db.query(
    `SELECT id, original_filename, imported_at, imported_count
     FROM bank_statement_imports
     WHERE user_id = ? AND file_hash = ? AND status = 'imported'
     ORDER BY id DESC LIMIT 1`,
    [userId, parsed.fileHash]
  );

  const encryptedPreview = serializePreviewPayload({ rows: parsed.previewRows });
  const expiresAt = new Date(Date.now() + PENDING_RETENTION_HOURS * 60 * 60 * 1000);

  const [ins] = await db.query(
    `INSERT INTO bank_statement_imports
       (user_id, original_filename, file_hash, mime_type, file_size, file_format,
        bank_name, account_last4, status, total_parsed, warnings_json, parsed_preview_encrypted, expires_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'pending_review', ?, ?, ?, ?)`,
    [
      userId,
      String(file.originalname || "statement").slice(0, 255),
      parsed.fileHash,
      String(file.mimetype || "application/octet-stream").slice(0, 120),
      Number(file.size) || 0,
      parsed.fileFormat,
      parsed.bankName,
      parsed.accountLast4,
      parsed.totalParsed,
      JSON.stringify(parsed.warnings || []),
      encryptedPreview,
      expiresAt,
    ]
  );

  return {
    importId: ins.insertId,
    status: "pending_review",
    fileFormat: parsed.fileFormat,
    originalFilename: String(file.originalname || "statement").slice(0, 255),
    bankName: parsed.bankName,
    accountLast4: parsed.accountLast4,
    isDuplicateFile: existingImports.length > 0,
    duplicateDetails: existingImports[0] || null,
    totalParsed: parsed.totalParsed,
    warnings: parsed.warnings,
    expiresAt: expiresAt.toISOString(),
    transactions: parsed.previewRows.map(toClientPreviewRow),
  };
}

async function getPendingStatementImport(userId, importId) {
  await purgeExpiredStatementPreviews();
  const [rows] = await db.query(
    `SELECT id, user_id, original_filename, file_format, bank_name, account_last4,
            status, total_parsed, warnings_json, parsed_preview_encrypted, expires_at, created_at
     FROM bank_statement_imports
     WHERE id = ? AND user_id = ?
     LIMIT 1`,
    [importId, userId]
  );
  if (!rows.length) {
    const err = new Error("Statement import session not found.");
    err.statusCode = 404;
    throw err;
  }
  const imp = rows[0];
  if (imp.status !== "pending_review") {
    const err = new Error(`Statement import is '${imp.status}' and can no longer be reviewed.`);
    err.statusCode = 409;
    throw err;
  }
  const payload = deserializePreviewPayload(imp.parsed_preview_encrypted);
  if (!payload || !Array.isArray(payload.rows)) {
    const err = new Error("Statement preview payload has expired or could not be decrypted.");
    err.statusCode = 410;
    throw err;
  }
  let warnings = [];
  try {
    warnings = typeof imp.warnings_json === "string" ? JSON.parse(imp.warnings_json) : imp.warnings_json || [];
  } catch {
    warnings = [];
  }
  return {
    importId: imp.id,
    status: imp.status,
    fileFormat: imp.file_format,
    originalFilename: imp.original_filename,
    bankName: imp.bank_name,
    accountLast4: imp.account_last4,
    totalParsed: imp.total_parsed,
    warnings,
    expiresAt: imp.expires_at,
    transactions: payload.rows.map(toClientPreviewRow),
  };
}

async function confirmStatementImport({ userId, importId, reviewedRows = null, bankName = null, accountLast4 = null }) {
  if (process.env.NODE_ENV === "production") {
    validateEncryptionKey({ required: true });
  }
  await purgeExpiredStatementPreviews();

  const [rows] = await db.query(
    `SELECT * FROM bank_statement_imports WHERE id = ? AND user_id = ? LIMIT 1`,
    [importId, userId]
  );
  if (!rows.length) {
    const err = new Error("Statement import session not found.");
    err.statusCode = 404;
    throw err;
  }
  const imp = rows[0];
  if (imp.status !== "pending_review") {
    const err = new Error(`Statement import cannot be confirmed while status is '${imp.status}'.`);
    err.statusCode = 409;
    throw err;
  }

  const payload = deserializePreviewPayload(imp.parsed_preview_encrypted);
  if (!payload || !Array.isArray(payload.rows)) {
    const err = new Error("Statement preview expired or unavailable. Please re-upload your statement.");
    err.statusCode = 410;
    throw err;
  }

  const effectiveBankName = String(bankName || imp.bank_name || "Bank Statement").trim().slice(0, 120);
  const effectiveLast4 =
    accountLast4 && /^\d{4}$/.test(String(accountLast4))
      ? String(accountLast4)
      : imp.account_last4 && /^\d{4}$/.test(String(imp.account_last4))
        ? String(imp.account_last4)
        : null;

  const accountId = await getOrCreateStatementAccount(userId, {
    bankName: effectiveBankName,
    accountLast4: effectiveLast4,
  });

  const editsById = new Map();
  if (Array.isArray(reviewedRows)) {
    for (const r of reviewedRows) {
      if (r && r.previewId) editsById.set(String(r.previewId), r);
    }
  }

  // Load existing non-bank payments to warn/report cross-source matches cleanly
  const [existingPayments] = await db.query(
    `SELECT id, user_id, source, service_name, normalized_merchant, amount, currency,
            payment_date, created_at, payment_id, category, payment_type, payment_status, metadata
     FROM payments
     WHERE user_id = ? AND ignored_at IS NULL AND payment_status = 'completed'`,
    [userId]
  );

  let importedCount = 0;
  let duplicateCount = 0;
  let excludedCount = 0;
  let crossSourceMatchedCount = 0;

  for (const serverRow of payload.rows) {
    const edit = editsById.get(serverRow.previewId);
    if (edit && edit.included === false) {
      excludedCount += 1;
      continue;
    }

    const baseRaw = { ...serverRow.rawTxnForCommit, accountId };
    // Apply safe user review overrides for merchant, rail, category, direction, status
    const userMerchant = edit?.merchant ? String(edit.merchant).trim().slice(0, 191) : null;
    if (userMerchant && !/^(?:unknown|unknown merchant|na)$/i.test(userMerchant)) {
      baseRaw.merchant = userMerchant;
    } else if (!serverRow.merchantNeedsReview && serverRow.merchant) {
      baseRaw.merchant = serverRow.merchant;
    }
    if (edit?.paymentRail) {
      baseRaw.paymentRail = String(edit.paymentRail).trim().toUpperCase();
    }
    if (edit?.direction && ["Debit", "Credit"].includes(edit.direction)) {
      baseRaw.direction = edit.direction;
      baseRaw.type = edit.direction.toUpperCase();
    }
    if (edit?.paymentStatus && ["completed", "pending", "failed", "refunded"].includes(edit.paymentStatus)) {
      baseRaw.paymentStatus = edit.paymentStatus;
    }

    const normalized = normalizeBankTransaction(baseRaw, {
      userId,
      environment: "statement",
      sourceOverride: "BANK_STATEMENT",
    });
    if (!normalized) {
      excludedCount += 1;
      continue;
    }

    // Check cross-source match (Gmail / SMS / Manual / Receipt) without blocking Bank ledger save
    const candidatePaymentObj = {
      user_id: userId,
      source: "BANK_STATEMENT",
      service_name: normalized.merchant,
      normalized_merchant: normalizeMerchantName(normalized.merchant),
      amount: normalized.amount,
      currency: normalized.currency,
      payment_date: normalized.transactionDate,
      payment_id: normalized.externalTransactionId,
      upi_reference: normalized.upiReference,
      upi_reference_hash: normalized.upiReferenceHash,
    };
    const hasCrossSourceHit = existingPayments.some(
      (ep) => evaluateTransactionMatch(candidatePaymentObj, ep)?.is_match
    );
    if (hasCrossSourceHit) {
      crossSourceMatchedCount += 1;
    }

    const finalCategory = edit?.category ? String(edit.category).trim().slice(0, 64) : normalized.category;
    const userFixedAmbiguity = Boolean(userMerchant && !/^(?:unknown|unknown merchant|na)$/i.test(userMerchant));

    const [insRes] = await db.query(
      `INSERT IGNORE INTO bank_transactions
         (user_id, account_id, external_transaction_id, merchant, amount, currency,
          transaction_date, direction, category, payment_rail, payment_status,
          upi_reference, upi_reference_hash, upi_reference_encrypted,
          upi_vpa, upi_vpa_encrypted, narration_summary, narration_summary_encrypted,
          merchant_needs_review, extraction_confidence,
          transaction_hash, source, environment, statement_import_id)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'BANK_STATEMENT', 'statement', ?)`,
      [
        userId,
        accountId,
        normalized.externalTransactionId,
        normalized.merchant,
        normalized.amount,
        normalized.currency,
        normalized.transactionDate,
        normalized.direction,
        finalCategory,
        normalized.paymentRail,
        normalized.paymentStatus,
        normalized.upiReference || (serverRow.rawTxnForCommit?.reference ? maskUpiReference(serverRow.rawTxnForCommit.reference) : null),
        normalized.upiReferenceHash,
        normalized.upiReferenceEncrypted,
        normalized.upiVpa,
        normalized.upiVpaEncrypted,
        normalized.narrationSummary,
        normalized.narrationSummaryEncrypted,
        userFixedAmbiguity ? 0 : normalized.merchantNeedsReview ? 1 : 0,
        userFixedAmbiguity ? 100 : normalized.extractionConfidence,
        normalized.transactionHash,
        importId,
      ]
    );

    if (insRes.affectedRows > 0) {
      importedCount += 1;
    } else {
      duplicateCount += 1;
    }
  }

  // Immediately purge encrypted statement preview payload once imported
  await db.query(
    `UPDATE bank_statement_imports
     SET status = 'imported', bank_name = ?, account_last4 = ?,
         imported_count = ?, duplicate_count = ?, excluded_count = ?,
         parsed_preview_encrypted = NULL, imported_at = NOW()
     WHERE id = ? AND user_id = ?`,
    [effectiveBankName, effectiveLast4, importedCount, duplicateCount, excludedCount, importId, userId]
  );

  // Re-run recurring candidate detection (POTENTIAL_RECURRING only; never auto-confirms active subscriptions)
  const recurringSummary = await detectBankRecurringSummary(userId);
  const potentialIds = [];
  for (const cand of recurringSummary.recurringCandidates) {
    if (["Loan/EMI", "Insurance", "Refund/Reversal"].includes(cand.category)) continue;
    if (Array.isArray(cand.transactionIds)) potentialIds.push(...cand.transactionIds);
  }
  await db.query(
    "UPDATE bank_transactions SET recurring_classification = NULL WHERE user_id = ? AND recurring_classification = 'POTENTIAL_RECURRING'",
    [userId]
  );
  if (potentialIds.length > 0) {
    const uniqueIds = [...new Set(potentialIds)];
    await db.query(
      `UPDATE bank_transactions SET recurring_classification = 'POTENTIAL_RECURRING' WHERE user_id = ? AND id IN (${uniqueIds
        .map(() => "?")
        .join(", ")})`,
      [userId, ...uniqueIds]
    );
  }

  return {
    success: true,
    importId: Number(importId),
    status: "imported",
    bankName: effectiveBankName,
    accountLast4: effectiveLast4,
    importedCount,
    duplicateCount,
    excludedCount,
    crossSourceMatchedCount,
    recurringCandidatesDetected: recurringSummary.recurringCandidates.length,
    autoCreatedSubscriptions: 0,
  };
}

async function cancelStatementImport({ userId, importId }) {
  const [res] = await db.query(
    `UPDATE bank_statement_imports
     SET status = 'cancelled', parsed_preview_encrypted = NULL
     WHERE id = ? AND user_id = ? AND status = 'pending_review'`,
    [importId, userId]
  );
  if (!res.affectedRows) {
    const err = new Error("Pending statement import not found.");
    err.statusCode = 404;
    throw err;
  }
  return { cancelled: true, importId: Number(importId) };
}

async function listStatementImports(userId) {
  await purgeExpiredStatementPreviews();
  const [rows] = await db.query(
    `SELECT id, original_filename, file_format, bank_name, account_last4, status,
            total_parsed, imported_count, duplicate_count, excluded_count,
            expires_at, imported_at, created_at
     FROM bank_statement_imports
     WHERE user_id = ?
     ORDER BY created_at DESC, id DESC
     LIMIT 25`,
    [userId]
  );
  return rows;
}

module.exports = {
  PENDING_RETENTION_HOURS,
  purgeExpiredStatementPreviews,
  getOrCreateStatementAccount,
  createPendingStatementImport,
  getPendingStatementImport,
  confirmStatementImport,
  cancelStatementImport,
  listStatementImports,
};
