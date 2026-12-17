/**
 * SubSense AI — Milestone 1 Verification Suite:
 * RBI AA Eligibility, Sandbox Bank Consent Lifecycle, Account Selection,
 * Webhook Security, Deduplication, Gmail Overlap Preview & Isolation
 */

const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });

process.env.BANK_SANDBOX_WEBHOOK_SECRET =
  process.env.BANK_SANDBOX_WEBHOOK_SECRET || "subsense-sandbox-webhook-secret-2026";

const assert = require("assert");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const { pool: db, initializeDatabase } = require("./src/config/db");
const app = require("./src/app");

async function apiJson(baseUrl, pathname, { method = "GET", token = null, body = null, headers = {} } = {}) {
  const reqHeaders = {
    ...(body !== null ? { "Content-Type": "application/json" } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...headers,
  };
  const res = await fetch(`${baseUrl}${pathname}`, {
    method,
    headers: reqHeaders,
    body: body !== null ? (typeof body === "string" ? body : JSON.stringify(body)) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  return { status: res.status, json };
}

async function run() {
  console.log("=================================================================");
  console.log("   BANK INTEGRATION MILESTONE 1: AA SANDBOX & FOUNDATION SUITE   ");
  console.log("=================================================================");

  let server = null;
  let userAId = null;
  let userBId = null;

  try {
    await initializeDatabase();
    const ts = Date.now();
    const secret = process.env.JWT_SECRET || "subsense-jwt-secret-key-2025";

    const [uA] = await db.query(
      "INSERT INTO users (name, email, password_hash, base_currency, email_verified) VALUES ('Bank Test A', ?, 'hash', 'INR', 1)",
      [`bank_test_a_${ts}@test.local`]
    );
    const [uB] = await db.query(
      "INSERT INTO users (name, email, password_hash, base_currency, email_verified) VALUES ('Bank Test B', ?, 'hash', 'INR', 1)",
      [`bank_test_b_${ts}@test.local`]
    );
    userAId = uA.insertId;
    userBId = uB.insertId;

    const tokenA = jwt.sign({ id: userAId, email: `bank_test_a_${ts}@test.local` }, secret, { expiresIn: "15m" });
    const tokenB = jwt.sign({ id: userBId, email: `bank_test_b_${ts}@test.local` }, secret, { expiresIn: "15m" });

    server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const addr = server.address();
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1. Provider catalog & fail-closed regulated partner check
    console.log("--- 1. Provider Eligibility & Live Partner Fail-Closed Check ---");
    const providersRes = await apiJson(baseUrl, "/api/bank/providers", { token: tokenA });
    assert.strictEqual(providersRes.status, 200);
    const sandboxProvider = providersRes.json.providers.find((p) => p.id === "aa_sandbox");
    const liveProvider = providersRes.json.providers.find((p) => p.id === "sahamati_fiu_partner");
    assert(sandboxProvider && sandboxProvider.available === true, "Sandbox provider should be available in dev/test");
    assert(liveProvider && liveProvider.available === false, "Unconfigured live FIU partner must fail closed");

    const liveConnectAttempt = await apiJson(baseUrl, "/api/bank/connect", {
      method: "POST",
      token: tokenA,
      body: { provider: "sahamati_fiu_partner" },
    });
    assert.strictEqual(liveConnectAttempt.status, 503);
    assert.strictEqual(liveConnectAttempt.json.code, "PROVIDER_NOT_CONFIGURED");

    // 2. User starts bank authorization -> Pending only, NOT Active; Cancellation flow
    console.log("--- 2. Consent Start (Pending) & Cancellation Callback ---");
    const startCancelRes = await apiJson(baseUrl, "/api/bank/connect", {
      method: "POST",
      token: tokenA,
      body: { provider: "aa_sandbox", fetchFrequency: "DAILY", consentValidityDays: 90 },
    });
    assert.strictEqual(startCancelRes.status, 201);
    assert.strictEqual(startCancelRes.json.status, "Pending");
    assert(startCancelRes.json.disclosure?.neverCollected?.length >= 2);

    const cancelUrl = new URL(startCancelRes.json.authorizationUrl);
    const cancelState = cancelUrl.searchParams.get("state");
    assert(cancelState, "Signed state token must be attached to authorizationUrl");

    const cancelCbRes = await apiJson(baseUrl, "/api/bank/callback", {
      method: "POST",
      token: tokenA,
      body: { state: cancelState, status: "cancelled" },
    });
    assert.strictEqual(cancelCbRes.status, 200);
    assert.strictEqual(cancelCbRes.json.authorized, false);
    assert.strictEqual(cancelCbRes.json.status, "Cancelled");

    // State token replay must be rejected
    const replayRes = await apiJson(baseUrl, "/api/bank/callback", {
      method: "POST",
      token: tokenA,
      body: { state: cancelState, status: "approved" },
    });
    assert.strictEqual(replayRes.status, 409);

    // 3. Approval callback activates connection, consent, and masked accounts
    console.log("--- 3. Sandbox Approval Callback, Account Selection & Sync ---");
    const startApproveRes = await apiJson(baseUrl, "/api/bank/connect", {
      method: "POST",
      token: tokenA,
      body: { provider: "aa_sandbox", fetchFrequency: "DAILY", consentValidityDays: 90 },
    });
    assert.strictEqual(startApproveRes.status, 201);
    const approveUrl = new URL(startApproveRes.json.authorizationUrl);
    const approveState = approveUrl.searchParams.get("state");

    const approveCbRes = await apiJson(baseUrl, "/api/bank/callback", {
      method: "POST",
      token: tokenA,
      body: { state: approveState, status: "approved" },
    });
    assert.strictEqual(approveCbRes.status, 200);
    assert.strictEqual(approveCbRes.json.authorized, true);
    assert.strictEqual(approveCbRes.json.status, "Active");
    assert.strictEqual(approveCbRes.json.accounts.length, 2);

    const activeConnectionId = approveCbRes.json.connectionId;
    const primaryAcctId = approveCbRes.json.accounts[0].id;

    // Seed matching Gmail Netflix ₹649 payment on 2026-11-05 to verify Gmail-Bank overlap without altering Gmail
    await db.query(
      `INSERT INTO payments
         (user_id, payment_type, service_name, normalized_merchant, amount, currency, source, payment_date, payment_status, email_id, source_id)
       VALUES (?, 'subscription', 'Netflix', 'Netflix', 649.00, 'INR', 'gmail', '2026-11-05 10:00:00', 'completed', ?, ?)`,
      [userAId, `sbx_gmail_nflx_${ts}`, `gmail_sbx_${ts}`]
    );

    const [[paymentsBeforeSync]] = await db.query(
      "SELECT COUNT(*) AS cnt FROM payments WHERE user_id = ?",
      [userAId]
    );

    const syncRes1 = await apiJson(baseUrl, "/api/bank/sync", {
      method: "POST",
      token: tokenA,
      body: { connectionId: activeConnectionId },
    });
    assert.strictEqual(syncRes1.status, 200);
    assert.strictEqual(syncRes1.json.source, "BANK_SANDBOX");
    assert(
      syncRes1.json.totalDatasetTransactions >= 200 && syncRes1.json.totalDatasetTransactions <= 300,
      `Expected 200-300 synthetic transactions, got ${syncRes1.json.totalDatasetTransactions}`
    );
    assert.strictEqual(syncRes1.json.insertedCount, syncRes1.json.fetchedCount);
    assert.strictEqual(syncRes1.json.duplicateCount, 0);
    assert.strictEqual(syncRes1.json.detectionErrors.length, 0);
    assert(syncRes1.json.lastSyncedAt, "Last synced timestamp must be returned on success");

    // Verify Ground-Truth detection accuracy (monthly, annual, variable utility, zero false positives)
    const gt = syncRes1.json.groundTruthEvaluation;
    assert(gt, "Ground truth evaluation summary must be included in sandbox sync");
    assert.strictEqual(
      gt.detectedExpectedCount,
      gt.expectedRecurringTotal,
      `Expected all ${gt.expectedRecurringTotal} recurring ground-truth patterns, missed: ${JSON.stringify(gt.missedExpected)}`
    );
    assert.strictEqual(
      gt.falsePositivesCount,
      0,
      `Unexpected false positives detected: ${JSON.stringify(gt.falsePositives)}`
    );

    // Repeat sync must prevent duplicates completely
    const syncRes2 = await apiJson(baseUrl, "/api/bank/sync", {
      method: "POST",
      token: tokenA,
      body: { connectionId: activeConnectionId },
    });
    assert.strictEqual(syncRes2.status, 200);
    assert.strictEqual(syncRes2.json.insertedCount, 0);
    assert.strictEqual(syncRes2.json.duplicateCount, syncRes1.json.fetchedCount);

    // 4. Verify database records, variable/uncertain classification, false-positive rejections & Payments/Subscriptions UI APIs
    console.log("--- 4. Database Storage (BANK_SANDBOX), Recurrence Precision & Payments/Subscriptions API ---");
    const [bankTxnRows] = await db.query(
      "SELECT source, merchant, amount, currency, transaction_date, direction, category FROM bank_transactions WHERE user_id = ? ORDER BY transaction_date ASC",
      [userAId]
    );
    assert.strictEqual(bankTxnRows.length, syncRes1.json.fetchedCount);
    assert(bankTxnRows.every((r) => r.source === "BANK_SANDBOX"), "All synced sandbox records must carry source BANK_SANDBOX");

    const [[paymentsAfterSync]] = await db.query(
      "SELECT COUNT(*) AS cnt FROM payments WHERE user_id = ?",
      [userAId]
    );
    assert.strictEqual(paymentsAfterSync.cnt, paymentsBeforeSync.cnt, "Bank sync must not modify or pollute Gmail/manual payments table");

    const txnRes = await apiJson(baseUrl, "/api/bank/transactions", { token: tokenA });
    assert.strictEqual(txnRes.status, 200);
    assert.strictEqual(txnRes.json.transactions.length, syncRes1.json.fetchedCount);

    const netflixCand = txnRes.json.recurringCandidates.find((c) => c.merchant === "Netflix");
    const spotifyCand = txnRes.json.recurringCandidates.find((c) => c.merchant === "Spotify");
    const ytCand = txnRes.json.recurringCandidates.find((c) => c.merchant === "YouTube Premium");
    const primeCand = txnRes.json.recurringCandidates.find((c) => c.merchant === "Amazon Prime");
    const elecCand = txnRes.json.recurringCandidates.find((c) => c.merchant === "Tata Power Electricity");
    const bbCand = txnRes.json.recurringCandidates.find((c) => c.merchant === "JioFiber Broadband");
    const insCand = txnRes.json.recurringCandidates.find((c) => c.merchant === "HDFC Ergo Insurance");
    const emiCand = txnRes.json.recurringCandidates.find((c) => c.merchant === "ICICI Home Loan EMI");
    const airtelCand = txnRes.json.recurringCandidates.find((c) => c.merchant === "Airtel Postpaid");

    assert(netflixCand && netflixCand.occurrences === 12 && netflixCand.detectedFrequency === "monthly" && netflixCand.classification === "confirmed");
    assert.strictEqual(netflixCand.gmailOverlapDetected, true);
    assert(spotifyCand && spotifyCand.occurrences === 12 && spotifyCand.detectedFrequency === "monthly" && spotifyCand.classification === "confirmed");
    assert(ytCand && ytCand.occurrences === 12 && ytCand.detectedFrequency === "monthly" && ytCand.classification === "confirmed");
    assert(primeCand && primeCand.occurrences === 2 && primeCand.detectedFrequency === "yearly" && primeCand.classification === "confirmed");
    assert(elecCand && elecCand.occurrences === 12 && elecCand.detectedFrequency === "monthly" && elecCand.classification === "candidate");
    assert(bbCand && bbCand.occurrences === 12 && bbCand.detectedFrequency === "monthly" && bbCand.classification === "confirmed");
    assert(insCand && insCand.occurrences === 2 && insCand.detectedFrequency === "yearly" && insCand.classification === "confirmed");
    assert(emiCand && emiCand.occurrences === 12 && emiCand.detectedFrequency === "monthly" && emiCand.classification === "confirmed");
    assert(airtelCand && airtelCand.occurrences === 2 && airtelCand.detectedFrequency === "monthly" && airtelCand.classification === "candidate");

    // Verify false-positive traps were cleanly rejected
    for (const trap of ["Amazon Shopping", "Amazon Fresh", "Swiggy Food", "Swiggy Instamart", "Zomato", "Blinkit", "BigBasket", "Uber India", "Flipkart", "Apple Store BKC"]) {
      assert(!txnRes.json.recurringCandidates.some((c) => c.merchant === trap), `${trap} must NOT be detected as recurring`);
    }

    // Payments API & Dashboard must expose individual debit BANK_SANDBOX transactions (excluding credits/refunds)
    const paymentsListRes = await apiJson(baseUrl, "/api/payments", { token: tokenA });
    assert.strictEqual(paymentsListRes.status, 200);
    const debitBankPayments = paymentsListRes.json.payments.filter((p) => p.source === "BANK_SANDBOX");
    assert(debitBankPayments.length >= 245, `Expected ~250 debit BANK_SANDBOX payments, got ${debitBankPayments.length}`);

    const dashboardRes = await apiJson(baseUrl, "/api/payments/dashboard", { token: tokenA });
    assert.strictEqual(dashboardRes.status, 200);
    assert(dashboardRes.json.payment_history.filter((p) => p.source === "BANK_SANDBOX").length >= 245);

    // Verify POTENTIAL_RECURRING classification in Payments & database WITHOUT auto-creating confirmed active subscriptions
    const subsRes = await apiJson(baseUrl, "/api/subscriptions", { token: tokenA });
    assert.strictEqual(subsRes.status, 200);
    const sbxSubs = subsRes.json.subscriptions.filter((s) => s.source === "BANK_SANDBOX");
    assert.strictEqual(
      sbxSubs.filter((s) => s.subscription_status === "active").length,
      0,
      "Phase 1: BANK_SANDBOX recurring patterns must NOT automatically create confirmed active subscriptions"
    );

    const [potRows] = await db.query(
      "SELECT merchant, payment_rail, recurring_classification FROM bank_transactions WHERE user_id = ? AND recurring_classification = 'POTENTIAL_RECURRING'",
      [userAId]
    );
    const potMerchants = new Set(potRows.map((r) => r.merchant));
    for (const expectedPot of ["Netflix", "Spotify", "YouTube Premium", "Amazon Prime", "JioFiber Broadband", "Tata Power Electricity", "Airtel Postpaid"]) {
      assert(potMerchants.has(expectedPot), `${expectedPot} must be marked POTENTIAL_RECURRING in bank_transactions`);
    }
    for (const excludedMerch of ["ICICI Home Loan EMI", "HDFC Ergo Insurance", "Amazon Shopping"]) {
      assert(!potMerchants.has(excludedMerch), `${excludedMerch} must NOT be marked as recurring subscription`);
    }

    const potApiPayments = debitBankPayments.filter((p) => p.recurring_classification === "POTENTIAL_RECURRING");
    assert(potApiPayments.some((p) => p.service_name === "Netflix" && p.payment_rail === "UPI" && p.is_potential_recurring === true));
    assert(potApiPayments.some((p) => p.service_name === "Spotify" && p.payment_rail === "UPI" && p.is_potential_recurring === true));

    // Production environment guard: sandbox sync and sandbox records must never leak in production
    const prevEnv = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = "production";
      const prodSync = await apiJson(baseUrl, "/api/bank/sync", {
        method: "POST",
        token: tokenA,
        body: { connectionId: activeConnectionId },
      });
      assert.strictEqual(prodSync.status, 403);
      assert.strictEqual(prodSync.json.code, "SANDBOX_ONLY");

      const prodPayments = await apiJson(baseUrl, "/api/payments", { token: tokenA });
      assert.strictEqual(prodPayments.json.payments.filter((p) => p.source === "BANK_SANDBOX").length, 0);

      const prodSubs = await apiJson(baseUrl, "/api/subscriptions", { token: tokenA });
      assert.strictEqual(prodSubs.json.subscriptions.filter((s) => s.source === "BANK_SANDBOX").length, 0);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }

    // Toggle account selection
    const toggleRes = await apiJson(baseUrl, `/api/bank/accounts/${primaryAcctId}/selection`, {
      method: "PATCH",
      token: tokenA,
      body: { is_selected: false },
    });
    assert.strictEqual(toggleRes.status, 200);
    assert.strictEqual(toggleRes.json.is_selected, false);

    // 5. Cross-user isolation
    console.log("--- 5. Cross-User Isolation Verification ---");
    const userBSyncAttempt = await apiJson(baseUrl, "/api/bank/sync", {
      method: "POST",
      token: tokenB,
      body: { connectionId: activeConnectionId },
    });
    assert.strictEqual(userBSyncAttempt.status, 404);
    const userBDeleteAttempt = await apiJson(baseUrl, `/api/bank/connections/${activeConnectionId}`, {
      method: "DELETE",
      token: tokenB,
    });
    assert.strictEqual(userBDeleteAttempt.status, 404);

    // 6. Webhook signature verification + Consent Revocation + Expired consent enforcement
    console.log("--- 6. Webhook Signature, Consent Revocation & Expiry Handling ---");
    const consentsRes = await apiJson(baseUrl, "/api/bank/consents", { token: tokenA });
    const activeConsentRef = consentsRes.json.consents.find((c) => c.connection_id === activeConnectionId).consent_reference;

    const webhookPayload = JSON.stringify({
      eventType: "CONSENT_REVOKED",
      consentReference: activeConsentRef,
      mode: "sandbox",
      reason: "User revoked via AA handle",
    });

    const badWebhook = await apiJson(baseUrl, "/api/bank/webhook", {
      method: "POST",
      body: webhookPayload,
      headers: { "x-bank-webhook-signature": "0000deadbeef" },
    });
    assert.strictEqual(badWebhook.status, 401);

    const validSig = crypto
      .createHmac("sha256", process.env.BANK_SANDBOX_WEBHOOK_SECRET)
      .update(webhookPayload)
      .digest("hex");

    const goodWebhook = await apiJson(baseUrl, "/api/bank/webhook", {
      method: "POST",
      body: webhookPayload,
      headers: { "x-bank-webhook-signature": validSig },
    });
    assert.strictEqual(goodWebhook.status, 200);
    assert.strictEqual(goodWebhook.json.newStatus, "Revoked");

    // Sync must fail cleanly when consent/connection is Revoked
    const revokedSync = await apiJson(baseUrl, "/api/bank/sync", {
      method: "POST",
      token: tokenA,
      body: { connectionId: activeConnectionId },
    });
    assert.strictEqual(revokedSync.status, 403);

    // Test Expired consent stopping sync on a fresh connection
    const startExpRes = await apiJson(baseUrl, "/api/bank/connect", {
      method: "POST",
      token: tokenA,
      body: { provider: "aa_sandbox" },
    });
    const expState = new URL(startExpRes.json.authorizationUrl).searchParams.get("state");
    const expApprove = await apiJson(baseUrl, "/api/bank/callback", {
      method: "POST",
      token: tokenA,
      body: { state: expState, status: "approved" },
    });
    const expConnId = expApprove.json.connectionId;
    await db.query(
      "UPDATE bank_consents SET expires_at = DATE_SUB(NOW(), INTERVAL 1 DAY) WHERE connection_id = ?",
      [expConnId]
    );

    const expiredSync = await apiJson(baseUrl, "/api/bank/sync", {
      method: "POST",
      token: tokenA,
      body: { connectionId: expConnId },
    });
    assert.strictEqual(expiredSync.status, 403);

    const disconnectRes = await apiJson(baseUrl, `/api/bank/connections/${expConnId}`, {
      method: "DELETE",
      token: tokenA,
    });
    assert.strictEqual(disconnectRes.status, 200);
    assert.strictEqual(disconnectRes.json.status, "Revoked");

    console.log("=================================================================");
    console.log("  ALL BANK INTEGRATION MILESTONE 1 SANDBOX TESTS PASSED!         ");
    console.log("=================================================================");
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    if (userAId) {
      await db.query("DELETE FROM users WHERE id = ?", [userAId]);
    }
    if (userBId) {
      await db.query("DELETE FROM users WHERE id = ?", [userBId]);
    }
    await db.end();
  }
}

run().catch((err) => {
  console.error("BANK MILESTONE 1 TEST SUITE FAILED:", err);
  process.exit(1);
});
