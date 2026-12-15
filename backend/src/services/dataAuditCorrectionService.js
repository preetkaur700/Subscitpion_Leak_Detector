const { pool: db } = require("../config/db");
const { normalizeMerchantName } = require("../utils/merchantNormalizer");
const {
  evaluateSubscriptionStatus,
  normalizeStatus,
} = require("./subscriptionPipelineService");

const MIGRATION_KEY = "audit_correction_v2_20261213";
const BACKUP_TABLE = "subscriptions_audit_backup_20261213";

function parseJsonSafe(val, fallback = {}) {
  if (!val) return fallback;
  if (typeof val === "object") return val;
  try {
    return JSON.parse(val);
  } catch {
    return fallback;
  }
}

function scoreCanonicalRow(row) {
  let score = 0;
  const meta = parseJsonSafe(row.metadata, {});
  const userCorrected = Array.isArray(meta.user_corrected_fields) ? meta.user_corrected_fields : [];
  if (row.status_verified_at) score += 10000;
  if (userCorrected.length > 0) score += 5000;
  const normSt = String(row.status || "").toLowerCase();
  if (normSt && normSt !== "upcoming") score += 1000;
  if (normSt === "cancelled" || normSt === "expired" || normSt === "paused") score += 250;
  if (normSt === "needs_verification" && (row.evidence_summary || "").includes("No completed")) score += 200;
  if (row.next_billing_date) score += 120;
  if (row.renewal_type && row.renewal_type !== "not_detected") score += 60;
  if (row.last_payment_id) score += 40;
  if (row.last_payment_date) score += 30;
  score += Math.min(Number(row.confidence) || 0, 100);
  return score;
}

/**
 * Runs an idempotent, backed-up historical cleanup & audit correction pass over `subscriptions`:
 * 1. Creates an additive snapshot table (`subscriptions_audit_backup_20261213`) before modifying any row.
 * 2. Merges duplicate `subscriptions` rows that share identical `(user_id, account_scope_key, normalized_merchant, amount, currency, billing_cycle)`.
 * 3. Normalizes legacy `'upcoming'` statuses against verified `payments` records.
 * 4. Flags non-manual active rows with zero completed charges (failed/refunded/unpaid/pending only) as `'needs_verification'`.
 * 5. Repairs missing `renewal_type` (`'not_detected'` -> `'estimated'`) whenever `next_billing_date` is set.
 *
 * Manual user corrections (`status_verified_at` / `user_corrected_fields`) and source payment tables remain preserved.
 */
async function runDataAuditCorrectionMigration(connOrDb = null, options = {}) {
  const runner = connOrDb || db;
  const force = Boolean(options.force);

  await runner.query(`
    CREATE TABLE IF NOT EXISTS audit_migrations (
      migration_key VARCHAR(120) NOT NULL PRIMARY KEY,
      applied_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
      report_json JSON NULL
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci
  `);

  if (!force) {
    const [existingMig] = await runner.query(
      "SELECT migration_key FROM audit_migrations WHERE migration_key = ? LIMIT 1",
      [MIGRATION_KEY]
    );
    if (existingMig.length > 0) {
      return { alreadyApplied: true, migrationKey: MIGRATION_KEY };
    }
  }

  // 1. Additive full snapshot backup prior to any mutation (excluding STORED GENERATED columns)
  await runner.query(`CREATE TABLE IF NOT EXISTS ${BACKUP_TABLE} LIKE subscriptions`);
  const [subColumns] = await runner.query("SHOW COLUMNS FROM subscriptions");
  const writableCols = subColumns
    .filter((col) => !String(col.Extra || "").toUpperCase().includes("GENERATED"))
    .map((col) => `\`${col.Field}\``);
  const colList = writableCols.join(", ");
  const selectColList = writableCols.map((c) => `s.${c}`).join(", ");
  await runner.query(`
    INSERT INTO ${BACKUP_TABLE} (${colList})
    SELECT ${selectColList} FROM subscriptions s
    WHERE NOT EXISTS (SELECT 1 FROM ${BACKUP_TABLE} b WHERE b.id = s.id)
  `);

  const [[backupCountRow]] = await runner.query(`SELECT COUNT(*) AS cnt FROM ${BACKUP_TABLE}`);
  const [allSubs] = await runner.query("SELECT * FROM subscriptions ORDER BY id ASC");

  const report = {
    migrationKey: MIGRATION_KEY,
    backupTable: BACKUP_TABLE,
    backedUpRows: Number(backupCountRow?.cnt || 0),
    initialSubscriptionRows: allSubs.length,
    duplicateGroupsMerged: 0,
    duplicateRowsRemoved: 0,
    statusesCorrected: 0,
    flaggedNeedsVerification: 0,
    renewalTypesRepaired: 0,
    manualReviewItems: [],
  };

  // 2. Group exact duplicates by logical tier & merge safely
  const groups = new Map();
  for (const row of allSubs) {
    const normM = row.normalized_merchant || normalizeMerchantName(row.service_name || "");
    const amtKey = Math.round((Number(row.amount) || 0) * 100);
    const currKey = String(row.currency || "INR").toUpperCase();
    const cycleKey = String(row.billing_cycle || "unknown").toLowerCase();
    const scopeKey = String(row.account_scope_key || `source:${String(row.source || "").toLowerCase()}`);
    const key = `${row.user_id}::${scopeKey}::${normM}::${amtKey}::${currKey}::${cycleKey}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(row);
  }

  const survivingRows = [];
  for (const [, rows] of groups.entries()) {
    if (rows.length === 1) {
      survivingRows.push(rows[0]);
      continue;
    }

    report.duplicateGroupsMerged += 1;
    const sorted = [...rows].sort((a, b) => {
      const diff = scoreCanonicalRow(b) - scoreCanonicalRow(a);
      if (diff !== 0) return diff;
      return b.id - a.id;
    });

    const keeper = { ...sorted[0] };
    const duplicateIds = sorted.slice(1).map((r) => r.id);

    // Preserve earliest detected date and richest evidence metadata onto keeper
    const firstDetectedDates = sorted
      .map((r) => (r.first_detected_at ? new Date(r.first_detected_at) : null))
      .filter((d) => d && !Number.isNaN(d.getTime()))
      .sort((a, b) => a - b);
    const mergedFirstDetected = firstDetectedDates[0] || keeper.first_detected_at;
    const bestLastPaymentDate =
      keeper.last_payment_date || sorted.find((r) => r.last_payment_date)?.last_payment_date || null;
    const bestLastPaymentId =
      keeper.last_payment_id || sorted.find((r) => r.last_payment_id)?.last_payment_id || null;
    const bestLastEmailId =
      keeper.last_email_id || sorted.find((r) => r.last_email_id)?.last_email_id || null;

    await runner.query(
      `UPDATE subscriptions
       SET first_detected_at = COALESCE(?, first_detected_at),
           last_payment_date = COALESCE(?, last_payment_date),
           last_payment_id = COALESCE(?, last_payment_id),
           last_email_id = COALESCE(?, last_email_id)
       WHERE id = ?`,
      [mergedFirstDetected, bestLastPaymentDate, bestLastPaymentId, bestLastEmailId, keeper.id]
    );

    if (duplicateIds.length > 0) {
      await runner.query(
        `DELETE FROM subscriptions WHERE id IN (${duplicateIds.map(() => "?").join(",")})`,
        duplicateIds
      );
      report.duplicateRowsRemoved += duplicateIds.length;
    }

    survivingRows.push({
      ...keeper,
      first_detected_at: mergedFirstDetected,
      last_payment_date: bestLastPaymentDate,
      last_payment_id: bestLastPaymentId,
      last_email_id: bestLastEmailId,
    });
  }

  // 3. Audit each surviving subscription row for invalid status / missing renewal_type
  for (const sub of survivingRows) {
    const normMerchant = sub.normalized_merchant || normalizeMerchantName(sub.service_name || "");
    const rawStatus = String(sub.status || "").toLowerCase();
    const meta = parseJsonSafe(sub.metadata, {});
    const isManuallyVerified = Boolean(sub.status_verified_at);
    const isBankSource = ["bank_sandbox", "bank"].includes(String(sub.source || "").toLowerCase());

    let nextStatus = rawStatus;
    let nextRenewalType = sub.renewal_type || "not_detected";
    let nextBillingDate = sub.next_billing_date;
    let nextEvidenceSummary = sub.evidence_summary;
    let nextStatusEvidence = sub.status_evidence;
    let changed = false;

    if (isManuallyVerified) {
      if (rawStatus === "upcoming") {
        nextStatus = "active";
        changed = true;
      }
      if (nextBillingDate && nextRenewalType === "not_detected") {
        nextRenewalType = "estimated";
        changed = true;
      }
    } else if (!isBankSource) {
      // Load matching payment evidence for this user + merchant + account scope
      const scopeSql =
        String(sub.source || "").toLowerCase() === "gmail" && sub.account_scope_key
          ? "(account_scope_key = ? OR source IN ('sms', 'receipt'))"
          : "(account_scope_key = ? OR source = ?)";
      const scopeParam =
        String(sub.source || "").toLowerCase() === "gmail" && sub.account_scope_key
          ? [sub.account_scope_key]
          : [sub.account_scope_key || `source:${String(sub.source || "").toLowerCase()}`, sub.source || "manual"];

      const [matchedPayments] = await runner.query(
        `SELECT *
         FROM payments
         WHERE user_id = ?
           AND normalized_merchant = ?
           AND ignored_at IS NULL
           AND ${scopeSql}
         ORDER BY payment_date ASC, id ASC`,
        [sub.user_id, normMerchant, ...scopeParam]
      );

      const completedPayments = matchedPayments.filter(
        (p) =>
          String(p.payment_status || "").toLowerCase() === "completed" &&
          String(p.transaction_direction || "DEBIT").toUpperCase() !== "CREDIT" &&
          !["REFUND", "REFUNDED", "CREDIT", "UNPAID", "FAILED", "PENDING", "NEEDS_REVIEW"].includes(
            String(p.category || "").toUpperCase()
          )
      );

      if (sub.source !== "manual" && completedPayments.length === 0 && rawStatus !== "trial" && rawStatus !== "cancelled") {
        if (rawStatus !== "needs_verification" || nextBillingDate) {
          nextStatus = "needs_verification";
          nextBillingDate = null;
          nextRenewalType = "not_detected";
          nextEvidenceSummary =
            "No completed charge confirmed (only failed/refunded/unpaid/pending event found); flagged for review.";
          nextStatusEvidence = JSON.stringify([nextEvidenceSummary]);
          changed = true;
          report.flaggedNeedsVerification += 1;
          report.manualReviewItems.push({
            id: sub.id,
            user_id: sub.user_id,
            service_name: sub.service_name,
            reason: nextEvidenceSummary,
          });
        }
      } else if (rawStatus === "upcoming") {
        const evalRes = evaluateSubscriptionStatus(matchedPayments, sub);
        nextStatus = evalRes.status;
        nextBillingDate = evalRes.next_billing_date;
        nextRenewalType = evalRes.renewal_type;
        nextEvidenceSummary = evalRes.evidence_summary;
        nextStatusEvidence = JSON.stringify(evalRes.status_evidence || []);
        changed = true;
        if (nextStatus === "needs_verification") {
          report.flaggedNeedsVerification += 1;
        }
      } else {
        const normalized = normalizeStatus(rawStatus);
        if (normalized !== rawStatus) {
          nextStatus = normalized;
          changed = true;
        }
      }

      if (nextStatus === "active" && nextBillingDate && nextRenewalType === "not_detected") {
        nextRenewalType = meta.renewal_type && meta.renewal_type !== "not_detected" ? meta.renewal_type : "estimated";
        changed = true;
        report.renewalTypesRepaired += 1;
      }
    } else {
      // Bank source row normalization + fix any stale cross-source cancellation pollution
      if (rawStatus === "cancelled" && !isManuallyVerified) {
        const { detectBankRecurringSummary } = require("../modules/bankIntegration/bank.sync.service");
        const bankSummary = await detectBankRecurringSummary(sub.user_id).catch(() => ({ recurringCandidates: [] }));
        const matchedCand = (bankSummary.recurringCandidates || []).find(
          (c) => normalizeMerchantName(c.merchant || "") === normMerchant
        );
        if (matchedCand && Array.isArray(matchedCand.events) && matchedCand.events.length > 0 && !matchedCand.requiresConfirmation) {
          const evalBank = evaluateSubscriptionStatus(matchedCand.events, { ...sub, status: null, cancellation_evidence: null });
          if (evalBank.status === "active") {
            nextStatus = "active";
            nextBillingDate = evalBank.next_billing_date;
            nextRenewalType = evalBank.renewal_type;
            nextEvidenceSummary = evalBank.evidence_summary;
            nextStatusEvidence = JSON.stringify(evalBank.status_evidence || []);
            changed = true;
          }
        }
      }
      const normalized = normalizeStatus(nextStatus);
      if (normalized !== nextStatus) {
        nextStatus = normalized;
        changed = true;
      }
      if (nextStatus === "active" && nextBillingDate && nextRenewalType === "not_detected") {
        nextRenewalType = "estimated";
        changed = true;
        report.renewalTypesRepaired += 1;
      }
    }

    if (changed) {
      if (nextStatus !== rawStatus) {
        report.statusesCorrected += 1;
      }
      await runner.query(
        `UPDATE subscriptions
         SET status = ?,
             next_billing_date = ?,
             renewal_type = ?,
             evidence_summary = COALESCE(?, evidence_summary),
             status_evidence = COALESCE(?, status_evidence),
             updated_at = NOW()
         WHERE id = ?`,
        [
          nextStatus,
          nextBillingDate || null,
          nextRenewalType,
          nextEvidenceSummary || null,
          typeof nextStatusEvidence === "string"
            ? nextStatusEvidence
            : nextStatusEvidence
            ? JSON.stringify(nextStatusEvidence)
            : null,
          sub.id,
        ]
      );
    }
  }

  const [[finalCountRow]] = await runner.query("SELECT COUNT(*) AS cnt FROM subscriptions");
  report.finalSubscriptionRows = Number(finalCountRow?.cnt || 0);

  await runner.query(
    `INSERT INTO audit_migrations (migration_key, report_json)
     VALUES (?, ?)
     ON DUPLICATE KEY UPDATE applied_at = NOW(), report_json = VALUES(report_json)`,
    [MIGRATION_KEY, JSON.stringify(report)]
  );

  return report;
}

module.exports = {
  runDataAuditCorrectionMigration,
  BACKUP_TABLE,
  MIGRATION_KEY,
};
