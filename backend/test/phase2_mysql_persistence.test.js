// This suite is intentionally opt-in and fails closed unless the explicit
// disposable database settings pass the shared safety guard.
const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("node:crypto");
const { getDisposableTestDatabaseConfig } = require("./helpers/testDatabaseSafety");

const testDbConfig = getDisposableTestDatabaseConfig(process.env);
const { pool } = require("../src/config/db");
const { syncHistoricalSubscriptionsForConnection } = require("../src/services/historicalRecoveryService");
const { findCrossSourceDuplicatePayment } = require("../src/services/subscriptionPipelineService");
const {
  createPendingStatementImport,
  confirmStatementImport,
} = require("../src/modules/bankIntegration/bankStatementService");

let userId;
let fixtureEmail;
const gmailEmail = "phase2-synthetic@example.invalid";
const gmailConnectionId = 922337;

async function insertSyntheticPayment({
  sourceId,
  emailId,
  amount = 129,
  date,
  plan = "Standard",
  status = "completed",
  paymentId = null,
}) {
  const metadata = JSON.stringify({ plan_name: plan, transaction_reference: paymentId || undefined });
  const [result] = await pool.query(
    `INSERT INTO payments (
       user_id, payment_type, service_name, normalized_merchant, amount, currency,
       billing_cycle, payment_date, email_id, payment_id, source, source_id, category,
       confidence, payment_status, subscription_status, gmail_account_email,
       gmail_connection_id, transaction_direction, metadata
     ) VALUES (?, 'payment', 'StreamBox', 'streambox', ?, 'INR', 'monthly', ?, ?, ?,
       'gmail', ?, 'SUBSCRIPTION', 95, ?, 'active', ?, ?, 'DEBIT', ?)` ,
    [userId, amount, date, emailId, paymentId, sourceId, status, gmailEmail, gmailConnectionId, metadata]
  );
  return result.insertId;
}

test.before(async () => {
  // The exported pool also gates all operations on the same database identity.
  const [identity] = await pool.query("SELECT DATABASE() AS database_name");
  assert.equal(identity[0]?.database_name, testDbConfig.database);

  fixtureEmail = `phase2-fixture-${crypto.randomUUID()}@example.invalid`;
  const [result] = await pool.query(
    "INSERT INTO users (name, email, password_hash) VALUES (?, ?, ?)",
    ["Phase 2 Synthetic Fixture", fixtureEmail, "synthetic-test-only"]
  );
  userId = result.insertId;
});

test.after(async () => {
  if (userId && fixtureEmail) {
    await pool.query("DELETE FROM users WHERE id = ? AND email = ?", [userId, fixtureEmail]);
  }
  await pool.end();
});

test("synthetic Gmail payment statuses persist and reload without normalization loss", async () => {
  for (const [index, status] of ["completed", "pending", "failed", "refunded"].entries()) {
    await insertSyntheticPayment({
      sourceId: `phase2-status-${status}`,
      emailId: `phase2-email-${status}`,
      date: `2025-01-${String(index + 10).padStart(2, "0")} 12:00:00`,
      status,
      paymentId: `synthetic-ref-${status}`,
    });
  }
  const [rows] = await pool.query(
    "SELECT payment_status FROM payments WHERE user_id = ? AND source_id LIKE 'phase2-status-%' ORDER BY source_id",
    [userId]
  );
  assert.deepEqual(rows.map((row) => row.payment_status).sort(), ["completed", "failed", "pending", "refunded"]);
});

test("cross-source matching finds one synthetic Gmail transaction without merging distinct plans", async () => {
  const paymentRowId = await insertSyntheticPayment({
    sourceId: "phase2-cross-gmail", emailId: "phase2-cross-email", date: "2025-02-15 12:00:00", paymentId: "utr-phase2-001",
  });
  const matched = await findCrossSourceDuplicatePayment(pool, userId, {
    source: "sms", source_id: "phase2-cross-sms", service_name: "StreamBox", normalized_merchant: "streambox",
    amount: 129, currency: "INR", payment_date: "2025-02-15", payment_status: "completed",
    transaction_direction: "DEBIT", metadata: { transaction_reference: "utr-phase2-001" },
  });
  assert.equal(Number(matched?.id), Number(paymentRowId));

  const separatePlan = await findCrossSourceDuplicatePayment(pool, userId, {
    source: "sms", source_id: "phase2-different-plan", service_name: "StreamBox", normalized_merchant: "streambox",
    amount: 249, currency: "INR", payment_date: "2025-02-15", payment_status: "completed",
    transaction_direction: "DEBIT", metadata: { plan_name: "Premium" },
  });
  assert.equal(separatePlan, null);
});

test("historical Gmail recovery preserves corrected fields after database reload", async () => {
  await insertSyntheticPayment({ sourceId: "phase2-hist-1", emailId: "phase2-hist-email-1", date: "2025-03-15 12:00:00" });
  await insertSyntheticPayment({ sourceId: "phase2-hist-2", emailId: "phase2-hist-email-2", date: "2025-04-15 12:00:00" });

  const correctedMetadata = JSON.stringify({ user_corrected_fields: ["status", "billing_cycle", "next_billing_date"], plan_name: "Standard" });
  await pool.query(
    `INSERT INTO subscriptions (
       user_id, service_name, normalized_merchant, amount, currency, billing_cycle,
       next_billing_date, renewal_type, status, source, source_id, gmail_account_email,
       gmail_connection_id, metadata, status_confidence
     ) VALUES (?, 'StreamBox', 'streambox', 129, 'INR', 'quarterly', '2025-08-22', 'confirmed',
       'paused', 'gmail', 'phase2-history-sub', ?, ?, ?, 100)`,
    [userId, gmailEmail, gmailConnectionId, correctedMetadata]
  );

  await syncHistoricalSubscriptionsForConnection(userId, gmailConnectionId, gmailEmail);
  const [rows] = await pool.query(
    "SELECT status, billing_cycle, next_billing_date, renewal_type, metadata FROM subscriptions WHERE user_id = ? AND source_id = 'phase2-history-sub'",
    [userId]
  );
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, "paused");
  assert.equal(rows[0].billing_cycle, "quarterly");
  assert.equal(String(rows[0].next_billing_date).slice(0, 10), "2025-08-22");
  assert.equal(rows[0].renewal_type, "confirmed");
  const metadata = typeof rows[0].metadata === "string" ? JSON.parse(rows[0].metadata) : rows[0].metadata;
  assert.deepEqual(metadata.user_corrected_fields, ["status", "billing_cycle", "next_billing_date"]);
});

test("synthetic bank statement import writes bank ledger only and does not copy into payments", async () => {
  const paymentCountBefore = await pool.query("SELECT COUNT(*) AS count FROM payments WHERE user_id = ?", [userId]);
  const csv = [
    "Date,Description,Debit,Credit,Reference",
    "2025-05-15,STREAMBOX SUBSCRIPTION,129.00,,PHASE2BANK0001",
  ].join("\n");
  const file = {
    originalname: "phase2-synthetic.csv",
    mimetype: "text/csv",
    size: Buffer.byteLength(csv),
    buffer: Buffer.from(csv, "utf8"),
  };
  const pending = await createPendingStatementImport({ userId, file });
  const result = await confirmStatementImport({ userId, importId: pending.importId, bankName: "Synthetic Test Bank" });
  assert.equal(result.importedCount, 1);

  const [[bankCount]] = await pool.query(
    "SELECT COUNT(*) AS count FROM bank_transactions WHERE user_id = ? AND external_transaction_id = 'PHASE2BANK0001'",
    [userId]
  );
  assert.equal(Number(bankCount.count), 1);
  const [[paymentCountAfter]] = await pool.query("SELECT COUNT(*) AS count FROM payments WHERE user_id = ?", [userId]);
  assert.equal(Number(paymentCountAfter.count), Number(paymentCountBefore[0][0].count));

  const duplicatePending = await createPendingStatementImport({ userId, file });
  const duplicateResult = await confirmStatementImport({ userId, importId: duplicatePending.importId, bankName: "Synthetic Test Bank" });
  assert.equal(duplicateResult.importedCount, 0);
  assert.equal(duplicateResult.duplicateCount, 1);
  const [[bankCountAfterReplay]] = await pool.query(
    "SELECT COUNT(*) AS count FROM bank_transactions WHERE user_id = ? AND external_transaction_id = 'PHASE2BANK0001'",
    [userId]
  );
  assert.equal(Number(bankCountAfterReplay.count), 1);
});
