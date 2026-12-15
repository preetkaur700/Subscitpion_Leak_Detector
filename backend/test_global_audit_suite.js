require("dotenv").config();
const assert = require("assert");
const express = require("express");
const http = require("http");
const jwt = require("jsonwebtoken");
const { pool: db, initializeDatabase } = require("./src/config/db");
const gmailRoutes = require("./src/routes/gmailRoutes");
const paymentRoutes = require("./src/routes/paymentRoutes");
const subscriptionRoutes = require("./src/routes/subscriptionRoutes");
const aiRoutes = require("./src/routes/aiRoutes");
const { getAccountPaymentFilter } = require("./src/utils/accountFilter");
const {
  evaluateSubscriptionStatus,
  syncSubscriptionFromCandidate,
} = require("./src/services/subscriptionPipelineService");
const {
  runDataAuditCorrectionMigration,
  BACKUP_TABLE,
} = require("./src/services/dataAuditCorrectionService");

function makeToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, name: user.name },
    process.env.JWT_SECRET || "subsense_secret",
    { expiresIn: "1h" }
  );
}

async function runTests() {
  console.log("=================================================================");
  console.log("   SUBSENSE AI — APPLICATION-WIDE DATA AUDIT & INTEGRITY SUITE   ");
  console.log("=================================================================");

  await initializeDatabase();

  const app = express();
  app.use(express.json());
  app.use("/api/gmail", gmailRoutes);
  app.use("/api/payments", paymentRoutes);
  app.use("/api/subscriptions", subscriptionRoutes);
  app.use("/api/ai", aiRoutes);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  async function api(method, path, token, body = null) {
    const res = await fetch(`${baseUrl}${path}`, {
      method,
      headers: {
        Authorization: `Bearer ${token}`,
        ...(body ? { "Content-Type": "application/json" } : {}),
      },
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  }

  let testUserId = null;
  let otherUserId = null;

  try {
    const uniq = Date.now();
    const [u1] = await db.query(
      "INSERT INTO users (name, email, password_hash, base_currency) VALUES (?, ?, 'hash', 'INR')",
      ["Audit Test User", `audit_u1_${uniq}@example.com`]
    );
    testUserId = u1.insertId;
    const token = makeToken({ id: testUserId, email: `audit_u1_${uniq}@example.com`, name: "Audit Test User" });

    const [u2] = await db.query(
      "INSERT INTO users (name, email, password_hash, base_currency) VALUES (?, ?, 'hash', 'INR')",
      ["Audit Isolation User", `audit_u2_${uniq}@example.com`]
    );
    otherUserId = u2.insertId;
    const otherToken = makeToken({ id: otherUserId, email: `audit_u2_${uniq}@example.com`, name: "Audit Isolation User" });

    // ---------------------------------------------------------
    // 1. Live DB Migration & Backup Verification
    // ---------------------------------------------------------
    console.log("--- 1. Backup Table & Zero-Duplicate Subscriptions Audit ---");
    const [[bakCnt]] = await db.query(`SELECT COUNT(*) AS cnt FROM ${BACKUP_TABLE}`);
    assert(Number(bakCnt.cnt) >= 581, `Expected backup table >= 581 rows, got ${bakCnt.cnt}`);

    const secondMig = await runDataAuditCorrectionMigration(db);
    assert.strictEqual(secondMig.alreadyApplied, true, "Audit migration should be idempotent");

    const [dupGroups] = await db.query(
      `SELECT user_id, account_scope_key, normalized_merchant, ROUND(amount, 2) amt, currency, COALESCE(billing_cycle,'unknown') cyc, COUNT(*) cnt
       FROM subscriptions
       GROUP BY user_id, account_scope_key, normalized_merchant, amt, currency, cyc
       HAVING cnt > 1`
    );
    assert.strictEqual(dupGroups.length, 0, `Unexpected duplicate subscription tiers found: ${JSON.stringify(dupGroups)}`);

    // Check live User 3 phantom active rows corrected & manual edits preserved
    const [u3BadActive] = await db.query(
      "SELECT normalized_merchant, status FROM subscriptions WHERE user_id = 3 AND status = 'upcoming'"
    );
    assert.strictEqual(u3BadActive.length, 0, "Zero rows on user_id=3 should remain in legacy 'upcoming' status");

    const [[u3Adobe]] = await db.query(
      "SELECT status, status_verified_at FROM subscriptions WHERE user_id = 3 AND normalized_merchant = 'adobe' AND amount = 999.00 LIMIT 1"
    );
    assert.strictEqual(u3Adobe.status, "cancelled", "User-verified manual cancellation on Adobe 999 must be preserved");
    assert(u3Adobe.status_verified_at, "Manual verification timestamp must be preserved");

    const [[u3Msft]] = await db.query(
      "SELECT status FROM subscriptions WHERE user_id = 3 AND normalized_merchant = 'microsoft 365' LIMIT 1"
    );
    assert.strictEqual(u3Msft.status, "needs_verification", "Failed-payment-only Microsoft 365 must be needs_verification");

    const [[u3Canva]] = await db.query(
      "SELECT status FROM subscriptions WHERE user_id = 3 AND normalized_merchant = 'canva' LIMIT 1"
    );
    assert.strictEqual(u3Canva.status, "needs_verification", "Refunded-only Canva must be needs_verification");

    const [[u3BankSpotify]] = await db.query(
      "SELECT status FROM subscriptions WHERE user_id = 3 AND source = 'BANK_SANDBOX' AND normalized_merchant = 'spotify' LIMIT 1"
    );
    assert.strictEqual(u3BankSpotify.status, "active", "BANK_SANDBOX Spotify with 18 completed debits must not inherit Gmail cancellation");

    // ---------------------------------------------------------
    // 2. Gmail Disconnect Preservation + Reconnect Zero Duplicates
    // ---------------------------------------------------------
    console.log("--- 2. Gmail Disconnect Historical Preservation & Reconnect Safety ---");
    const gEmail = `historical_${uniq}@gmail.com`;
    const [gcIns] = await db.query(
      `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status, last_synced_at)
       VALUES (?, ?, 'enc_tok_123', 1, 'active', NOW())`,
      [testUserId, gEmail]
    );
    const connId = gcIns.insertId;
    await db.query(
      "UPDATE users SET refresh_token_encrypted = 'enc_tok_123', gmail_email = ?, gmail_sync_status = 'active', gmail_last_synced_at = NOW() WHERE id = ?",
      [gEmail, testUserId]
    );

    await db.query(
      `INSERT INTO payments (
         user_id, payment_type, service_name, normalized_merchant, amount, currency, billing_cycle,
         next_billing_date, payment_date, created_at, source, email_id, payment_id,
         gmail_account_email, gmail_connection_id, category, confidence, payment_status, subscription_status
       ) VALUES (?, 'subscription', 'ChatGPT Go', 'chatgpt go', 399.00, 'INR', 'monthly',
         '2027-01-05', '2026-12-05 10:00:00', NOW(), 'gmail', 'msg_disc_1', 'pay_disc_1',
         ?, ?, 'SUBSCRIPTION', 96, 'completed', 'active')`,
      [testUserId, gEmail, connId]
    );

    await syncSubscriptionFromCandidate(db, testUserId, {
      service_name: "ChatGPT Go",
      normalized_merchant: "chatgpt go",
      amount: 399,
      currency: "INR",
      billing_cycle: "monthly",
      payment_type: "subscription",
      payment_status: "completed",
      payment_date: "2026-12-05T10:00:00Z",
      next_billing_date: "2027-01-05",
      source: "gmail",
      gmail_account_email: gEmail,
      gmail_connection_id: connId,
      email_id: "msg_disc_1",
      payment_id: "pay_disc_1",
      confidence: 96,
      metadata: JSON.stringify({ has_recurring_signal: true }),
    });

    // Disconnect Gmail
    const discRes = await api("POST", "/api/gmail/disconnect", token, { email: gEmail });
    assert.strictEqual(discRes.status, 200, "Disconnect should succeed");

    const statusAfterDisc = await api("GET", "/api/gmail/status", token);
    assert.strictEqual(statusAfterDisc.data.connected, false, "Gmail status must report disconnected");
    assert.strictEqual(statusAfterDisc.data.accounts[0].sync_status, "disconnected");

    const dashAfterDisc = await api("GET", "/api/payments/dashboard", token);
    assert.strictEqual(dashAfterDisc.status, 200);
    assert.strictEqual(dashAfterDisc.data.gmail_connected, false);
    assert.strictEqual(dashAfterDisc.data.summary.total_payments, 1, "Disconnected Gmail payment must stay visible");
    assert.strictEqual(dashAfterDisc.data.summary.total_spending, 399, "Disconnected Gmail spend must be preserved");
    assert.strictEqual(dashAfterDisc.data.subscription_groups.length, 1, "Disconnected Gmail subscription must stay visible");

    const subsAfterDisc = await api("GET", "/api/subscriptions", token);
    assert.strictEqual(subsAfterDisc.data.subscriptions.length, 1, "GET /api/subscriptions must still show historical Gmail subscription");

    const aiAfterDisc = await api("POST", "/api/ai/ask", token, { question: "How much am I spending?" });
    assert.strictEqual(aiAfterDisc.status, 200);
    assert.strictEqual(aiAfterDisc.data.dataSummary.totalPayments, 1, "AI Insights must preserve disconnected Gmail metrics");
    assert.strictEqual(aiAfterDisc.data.dataSummary.totalSpending, 399);

    // Reconnect same email -> reuses connection id, zero duplicate subscriptions or payments
    await db.query(
      `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status)
       VALUES (?, ?, 'enc_tok_456', 1, 'active')
       ON DUPLICATE KEY UPDATE refresh_token_encrypted = VALUES(refresh_token_encrypted), is_active = 1, sync_status = 'active'`,
      [testUserId, gEmail]
    );
    await syncSubscriptionFromCandidate(db, testUserId, {
      service_name: "ChatGPT Go",
      normalized_merchant: "chatgpt go",
      amount: 399,
      currency: "INR",
      billing_cycle: "monthly",
      payment_type: "subscription",
      payment_status: "completed",
      payment_date: "2026-12-05T10:00:00Z",
      source: "gmail",
      gmail_account_email: gEmail,
      gmail_connection_id: connId,
      email_id: "msg_disc_1",
      payment_id: "pay_disc_1",
      confidence: 96,
      metadata: JSON.stringify({ has_recurring_signal: true }),
    });
    const subsAfterReconn = await api("GET", "/api/subscriptions", token);
    assert.strictEqual(subsAfterReconn.data.subscriptions.length, 1, "Reconnecting Gmail must not duplicate existing subscription");

    // ---------------------------------------------------------
    // 3. Refunds & Credits Visibility vs Spending Exclusion
    // ---------------------------------------------------------
    console.log("--- 3. Refunds & Credits Ledger Separation ---");
    await db.query(
      `INSERT INTO payments (
         user_id, payment_type, service_name, normalized_merchant, amount, currency,
         payment_date, created_at, source, source_id, category, confidence,
         payment_status, transaction_direction, subscription_status
       ) VALUES (?, 'payment', 'Amazon', 'amazon', 1200.00, 'INR',
         NOW(), NOW(), 'manual', ?, 'REFUND', 100, 'refunded', 'CREDIT', 'active')`,
      [testUserId, `manual_ref_${uniq}`]
    );

    const payList = await api("GET", "/api/payments", token);
    assert.strictEqual(payList.status, 200);
    assert.strictEqual(payList.data.counts.total, 1, "Spending debit count must exclude refund/credit");
    assert.strictEqual(payList.data.counts.refund_credit, 1, "Refund/Credit count must be 1");

    const refOnly = await api("GET", "/api/payments?type=refund_credit", token);
    assert.strictEqual(refOnly.data.payments.length, 1);
    assert.strictEqual(refOnly.data.payments[0].payment_status, "refunded");

    const dashWithRef = await api("GET", "/api/payments/dashboard", token);
    assert.strictEqual(dashWithRef.data.summary.total_spending, 399, "Refund must NOT inflate Total Spending");
    assert.strictEqual(dashWithRef.data.refunds_and_credits.length, 1, "Dashboard should expose refunds_and_credits separately");

    // ---------------------------------------------------------
    // 4. Recurring Status Rules (Single Failed / Ambiguous vs Monthly)
    // ---------------------------------------------------------
    console.log("--- 4. Status Engine Rules & Source Isolation ---");
    const singleFailed = evaluateSubscriptionStatus([
      {
        payment_status: "failed",
        transaction_direction: "DEBIT",
        amount: 689,
        currency: "INR",
        billing_cycle: "monthly",
        payment_date: "2026-11-20",
        metadata: { has_recurring_signal: false },
      },
    ]);
    assert.strictEqual(singleFailed.status, "needs_verification", "Single failed payment must never become active");

    const variableUtility = evaluateSubscriptionStatus([
      {
        payment_status: "completed",
        transaction_direction: "DEBIT",
        amount: 1390,
        currency: "INR",
        billing_cycle: "monthly",
        payment_date: "2026-11-15",
        metadata: { uncertain_recurring_candidate: true, candidate_reason: "Variable utility bill" },
      },
    ]);
    assert.strictEqual(variableUtility.status, "needs_verification", "Uncertain recurring pattern stays needs_verification");

    // Verify cross-user isolation on GET /api/payments & GET /api/subscriptions
    const otherSubs = await api("GET", "/api/subscriptions", otherToken);
    assert.strictEqual(otherSubs.data.subscriptions.length, 0, "User 2 must not see User 1 subscriptions");
    const otherPays = await api("GET", "/api/payments", otherToken);
    assert.strictEqual(otherPays.data.payments.length, 0, "User 2 must not see User 1 payments");

    // Verify User 3 (all Gmail disconnected in live DB) sees both Bank Sandbox AND Gmail data!
    const u3Filter = await getAccountPaymentFilter(3);
    assert.strictEqual(u3Filter.isGmailConnected, false, "User 3 has both Gmail connections disconnected");
    assert.strictEqual(u3Filter.effectiveAccount, "all", "Disconnected User 3 defaults to historical all accounts instead of wiping Gmail");
    assert(u3Filter.sourceScopeSql.includes("gmail_connection_id IN"), "User 3 SQL scope retains disconnected Gmail connections");

    // Verify Sandbox production safeguard
    const { isSandboxEnabled } = require("./src/modules/bankIntegration/bank.provider");
    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    assert.strictEqual(isSandboxEnabled(), false, "Bank Sandbox must be strictly disabled in production");
    process.env.NODE_ENV = prevEnv;

    console.log("=================================================================");
    console.log("  ALL APPLICATION-WIDE DATA AUDIT & INTEGRITY TESTS PASSED!      ");
    console.log("=================================================================");
  } finally {
    if (testUserId) await db.query("DELETE FROM users WHERE id = ?", [testUserId]).catch(() => {});
    if (otherUserId) await db.query("DELETE FROM users WHERE id = ?", [otherUserId]).catch(() => {});
    server.close();
  }
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("GLOBAL AUDIT SUITE FAILED:", err);
    process.exit(1);
  });
