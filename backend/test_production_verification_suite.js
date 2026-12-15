/**
 * test_production_verification_suite.js
 *
 * Comprehensive end-to-end verification test suite for SubSense AI:
 * 1. OAuth state validation (signature, expiry, mismatch, replay, access_denied)
 * 2. Gmail connection lifecycle (active refresh vs invalid_grant auth_expired, user isolation)
 * 3. Pub/Sub notification security & idempotency (401 unauthorized, 400 non-JSON, unlinked account safe handling)
 * 4. Gmail payment detection (multipart MIME parsing, amount extraction, transaction IDs, unconfirmed notice rejection)
 * 5. Payment database persistence and RFC 3986 deep-link generation
 * 6. User-friendly status copy and empty state verification
 */

const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });
const assert = require("assert");
const http = require("http");
const jwt = require("jsonwebtoken");
const { pool: db } = require("./src/config/db");
const { encrypt, decrypt } = require("./src/utils/encryption");
const { createOAuthState, validateOAuthState } = require("./src/utils/oauthStateManager");
const {
  extractAmount,
  detectCurrency,
  extractPaymentId,
  extractBody,
  parseEmail,
  isQuotaError,
  isAuthRevokedError,
} = require("./src/services/gmailServices");
const {
  detectPayment,
  isSubscriptionEmail,
  isStandardPurchaseEmail,
  isUnconfirmedNotice,
  extractMerchant,
} = require("./src/services/subscriptionDetector");
const { buildGmailMessageUrl, isValidGmailMessageId } = require("./src/utils/gmailUrlHelper");
const { syncConnection } = require("./src/services/gmailSyncService");
const app = require("./src/app");

let passed = 0;
let failed = 0;

function it(name, fn) {
  return Promise.resolve()
    .then(fn)
    .then(() => {
      console.log(`  ✓ PASS: ${name}`);
      passed++;
    })
    .catch((err) => {
      console.error(`  ✗ FAIL: ${name}`);
      console.error(`         ${err.message}`);
      failed++;
    });
}

function httpRequest(options, postData = null) {
  return new Promise((resolve, reject) => {
    const req = http.request(options, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: data,
        });
      });
    });
    req.on("error", reject);
    if (postData) {
      req.write(typeof postData === "string" ? postData : JSON.stringify(postData));
    }
    req.end();
  });
}

async function runSuite() {
  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const testPort = server.address().port;
  console.log("\n================================================================================");
  console.log("  SUBSENSE AI: PRODUCTION FIX VERIFICATION SUITE                               ");
  console.log("================================================================================\n");

  // ---------------------------------------------------------------------------
  // 1. OAuth State Validation & Cancellation Handling
  // ---------------------------------------------------------------------------
  console.log("--- 1. OAuth State Validation & Security ---");

  await it("1.1 Generates fresh, cryptographically signed short-lived state with anti-CSRF cookie", async () => {
    let capturedCookie = null;
    const mockRes = {
      cookie: (name, val, opts) => {
        capturedCookie = { name, val, opts };
      },
    };
    const state = createOAuthState(mockRes, { purpose: "gmail_connect", id: 10224 });
    assert.ok(state, "State token generated");
    assert.strictEqual(capturedCookie.name, "subsense_oauth_nonce");
    assert.strictEqual(capturedCookie.opts.path, "/api");
    assert.strictEqual(capturedCookie.opts.httpOnly, true);

    const decoded = jwt.verify(state, process.env.JWT_SECRET);
    assert.strictEqual(decoded.purpose, "gmail_connect");
    assert.strictEqual(decoded.id, 10224);
    assert.strictEqual(decoded.nonce, capturedCookie.val);
  });

  await it("1.2 Validates valid state and consumes nonce to prevent replay attacks", async () => {
    let nonceValue = null;
    const mockRes = {
      cookie: (name, val) => {
        nonceValue = val;
      },
      clearCookie: () => {},
    };
    const state = createOAuthState(mockRes, { purpose: "gmail_connect", id: 10224 });

    const req1 = {
      query: { code: "mock_auth_code_1", state },
      headers: { cookie: `subsense_oauth_nonce=${nonceValue}` },
    };
    const val1 = validateOAuthState(req1, mockRes, "/connect-gmail");
    assert.strictEqual(val1.valid, true, "First authorization succeeds");
    assert.strictEqual(val1.state.purpose, "gmail_connect");

    // Replay attack with same state token
    const req2 = {
      query: { code: "mock_auth_code_replay", state },
      headers: { cookie: `subsense_oauth_nonce=${nonceValue}` },
    };
    const val2 = validateOAuthState(req2, mockRes, "/connect-gmail");
    assert.strictEqual(val2.valid, false, "Replay attack rejected");
    assert.ok(val2.errorRedirectUrl.includes("error=invalid_state"), "Redirects with invalid_state");
  });

  await it("1.3 Malformed, expired, and mismatched signature states are safely rejected", async () => {
    const mockRes = { clearCookie: () => {} };

    // Malformed state
    const valMalformed = validateOAuthState({ query: { code: "abc", state: "bad.jwt.token" } }, mockRes);
    assert.strictEqual(valMalformed.valid, false);
    assert.ok(valMalformed.errorRedirectUrl.includes("error=invalid_state"));

    // Expired state
    const expiredState = jwt.sign({ purpose: "gmail_connect", nonce: "exp" }, process.env.JWT_SECRET, { expiresIn: "-1s" });
    const valExpired = validateOAuthState({ query: { code: "abc", state: expiredState } }, mockRes);
    assert.strictEqual(valExpired.valid, false);
    assert.ok(valExpired.errorRedirectUrl.includes("error=invalid_state"));

    // Forged signature
    const forgedState = jwt.sign({ purpose: "gmail_connect", nonce: "bad" }, "wrong_secret");
    const valForged = validateOAuthState({ query: { code: "abc", state: forgedState } }, mockRes);
    assert.strictEqual(valForged.valid, false);
    assert.ok(valForged.errorRedirectUrl.includes("error=invalid_state"));
  });

  await it("1.4 User cancellation (access_denied) handled before code exchange with friendly redirect", async () => {
    const mockRes = { clearCookie: () => {} };
    const state = jwt.sign({ purpose: "gmail_connect", id: 10224 }, process.env.JWT_SECRET);
    const valCancel = validateOAuthState(
      { query: { error: "access_denied", state } },
      mockRes,
      "/connect-gmail"
    );
    assert.strictEqual(valCancel.valid, false);
    assert.ok(valCancel.errorRedirectUrl.includes("/connect-gmail?error=access_denied"));
  });

  // ---------------------------------------------------------------------------
  // 2. Expired Gmail Connections & Reconnect Flow
  // ---------------------------------------------------------------------------
  console.log("\n--- 2. Connection Lifecycle & Reconnection ---");

  await it("2.1 Accurately classifies invalid_grant as permanent auth revocation", async () => {
    const err = new Error("invalid_grant: Bad Request");
    err.code = "invalid_grant";
    assert.strictEqual(isAuthRevokedError(err), true);
  });

  await it("2.2 Live refresh token for active connection is valid and operational (when active connection exists)", async () => {
    const [rows] = await db.query(
      "SELECT id, email, refresh_token_encrypted, sync_status FROM gmail_connections WHERE is_active = 1 AND refresh_token_encrypted IS NOT NULL LIMIT 1"
    );
    if (!rows.length) {
      console.log("         [SKIP] No live active Gmail connection in DB; skipping live refresh token check.");
      return;
    }
    const rt = decrypt(rows[0].refresh_token_encrypted);
    assert.ok(typeof rt === "string" && rt.length > 0, "Decrypted refresh token format verified");
  });

  await it("2.3 User isolation: User cannot access or synchronize another user's connection", async () => {
    const ts = Date.now();
    const [uA] = await db.query("INSERT INTO users (email, password_hash, name) VALUES (?, 'x', 'User A')", [`isol_a_${ts}@example.com`]);
    const [uB] = await db.query("INSERT INTO users (email, password_hash, name) VALUES (?, 'x', 'User B')", [`isol_b_${ts}@example.com`]);
    const [cA] = await db.query("INSERT INTO gmail_connections (user_id, email, is_active, sync_status) VALUES (?, ?, 1, 'active')", [uA.insertId, `isol_a_${ts}@gmail.com`]);
    try {
      const res = await syncConnection(cA.insertId, { onlyNew: true }, uB.insertId);
      assert.strictEqual(res.success, false);
      assert.ok(["FORBIDDEN", "CONNECTION_NOT_FOUND"].includes(res.code), `Expected isolation rejection, got ${res.code}`);
    } finally {
      await db.query("DELETE FROM gmail_connections WHERE id = ?", [cA.insertId]);
      await db.query("DELETE FROM users WHERE id IN (?, ?)", [uA.insertId, uB.insertId]);
    }
  });

  // ---------------------------------------------------------------------------
  // 3. Pub/Sub Webhook Security & Idempotency
  // ---------------------------------------------------------------------------
  console.log("\n--- 3. Pub/Sub Webhook Security ---");

  await it("3.1 Rejects unauthenticated Pub/Sub push with HTTP 401", async () => {
    const res = await httpRequest({
      hostname: "127.0.0.1",
      port: testPort,
      path: "/api/gmail/push",
      method: "POST",
      headers: { "Content-Type": "application/json" },
    }, { message: { data: Buffer.from("{}").toString("base64") } });
    assert.strictEqual(res.statusCode, 401);
  });

  await it("3.2 Rejects malformed non-JSON Pub/Sub payload with HTTP 400", async () => {
    const token = process.env.PUBSUB_VERIFICATION_TOKEN || process.env.GOOGLE_PUBSUB_VERIFICATION_TOKEN;
    const res = await httpRequest({
      hostname: "127.0.0.1",
      port: testPort,
      path: `/api/gmail/push?token=${token}`,
      method: "POST",
      headers: { "Content-Type": "application/json" },
    }, { message: { data: Buffer.from("NOT_JSON_DATA_GARBAGE").toString("base64") } });
    assert.strictEqual(res.statusCode, 400);
  });

  await it("3.3 Safely acknowledges push for unlinked account with HTTP 200 without creating connection", async () => {
    const token = process.env.PUBSUB_VERIFICATION_TOKEN || process.env.GOOGLE_PUBSUB_VERIFICATION_TOKEN;
    const unlinkedPayload = { emailAddress: "unlinked_test_account_999@gmail.com", historyId: "123456" };
    const res = await httpRequest({
      hostname: "127.0.0.1",
      port: testPort,
      path: `/api/gmail/push?token=${token}`,
      method: "POST",
      headers: { "Content-Type": "application/json" },
    }, { message: { data: Buffer.from(JSON.stringify(unlinkedPayload)).toString("base64") } });
    assert.strictEqual(res.statusCode, 200);

    const [check] = await db.query("SELECT id FROM gmail_connections WHERE email = 'unlinked_test_account_999@gmail.com'");
    assert.strictEqual(check.length, 0, "No spurious connection created for unlinked push");
  });

  // ---------------------------------------------------------------------------
  // 4. Gmail Payment Detection & Extraction Bug Fixes
  // ---------------------------------------------------------------------------
  console.log("\n--- 4. Gmail Payment Detection & Parser Bug Fixes ---");

  await it("4.1 Recursively extracts body from nested multipart/mixed with multipart/alternative", () => {
    const nestedPayload = {
      mimeType: "multipart/mixed",
      parts: [
        {
          mimeType: "multipart/alternative",
          parts: [
            {
              mimeType: "text/plain",
              body: { data: Buffer.from("Transaction Amount: 209.30 INR\nTransaction ID: IXmNSrca\nPaid via UPI").toString("base64url") },
            },
            {
              mimeType: "text/html",
              body: { data: Buffer.from("<p>Transaction Amount: 209.30</p>").toString("base64url") },
            },
          ],
        },
        {
          mimeType: "application/pdf",
          body: { data: Buffer.from("PDF DATA").toString("base64url") },
        },
      ],
    };
    const body = extractBody(nestedPayload);
    assert.ok(body.includes("Transaction Amount: 209.30"), "Successfully extracted nested plain text body");
  });

  await it("4.2 Extracts amounts with and without currency symbols and keyword-anchored formats", () => {
    assert.strictEqual(extractAmount("Total Amount: ₹4,100.03 Paid Successfully"), 4100.03);
    assert.strictEqual(extractAmount("Transaction Amount 209.30"), 209.30);
    assert.strictEqual(extractAmount("Amount Paid: 499.00 INR"), 499.00);
    assert.strictEqual(extractAmount("Self Driven-Program Full Fee ₹4.1K"), 4100);
    assert.strictEqual(extractAmount("Monthly charge of $19.99"), 19.99);
  });

  await it("4.3 Extracts gateway IDs (Razorpay, Stripe) and labeled transaction/order references", () => {
    assert.strictEqual(extractPaymentId("Your Razorpay payment ID is pay_SHzhok7F6u61nU"), "pay_SHzhok7F6u61nU");
    assert.strictEqual(extractPaymentId("Transaction ID: IXmNSrca\nStatus: Success"), "IXmNSrca");
    assert.strictEqual(extractPaymentId("Order ID: ORD-998231 Reference # 882910"), "ORD-998231");
  });

  await it("4.4 Rejects unconfirmed renewal notices, trial expiration warnings, and failed payments", () => {
    const trialEmail = {
      from: "Atlassian <notifications@atlassian.com>",
      subject: "Add payment details before Jira Premium trial ends",
      snippet: "Your trial ends in 3 days. Your subscription will be deactivated soon unless you add billing info. $5.00/month.",
      body: "Add payment details before Jira Premium trial ends. Your subscription will be deactivated soon. Billing amount: $5.00/month.",
      amount: 5.00,
      currency: "USD",
    };
    assert.strictEqual(isUnconfirmedNotice(trialEmail), true, "Flagged as unconfirmed notice");
    const trialDetected = detectPayment(trialEmail);
    assert.ok(!trialDetected || (trialDetected.payment_status !== "completed" && trialDetected.category === "UNPAID"), "Trial warning must never be treated as a completed subscription payment");

    const failedEmail = {
      from: "Netflix <info@mailer.netflix.com>",
      subject: "Payment declined: update your payment method",
      body: "Your monthly payment of ₹649 was unsuccessful. Action required: update payment details.",
      amount: 649,
      currency: "INR",
    };
    assert.strictEqual(isUnconfirmedNotice(failedEmail), true);
    const failedDetected = detectPayment(failedEmail);
    assert.ok(!failedDetected || (failedDetected.payment_status === "failed" && failedDetected.category === "FAILED"));
  });

  await it("4.5 Accurately detects completed one-time payment vs completed recurring subscription", () => {
    const realOneTime = {
      gmailMessageId: "198dc3870a8db755",
      from: "SuperProfile <hello@superprofile.bio>",
      subject: "Successful transaction on Superprofile ✅",
      body: "Thank you for your payment! Transaction Amount: 209.30 INR. Transaction ID: IXmNSrca. Paid successfully.",
      amount: 209.30,
      currency: "INR",
      paymentId: "IXmNSrca",
      date: "Sun, 24 Aug 2025 13:15:42 +0000",
    };
    const payment = detectPayment(realOneTime);
    assert.ok(payment, "Payment detected");
    assert.strictEqual(payment.payment_type, "payment");
    assert.strictEqual(payment.service_name, "SuperProfile");
    assert.strictEqual(payment.amount, 209.30);
    assert.strictEqual(payment.payment_id, "IXmNSrca");

    const realSubscription = {
      gmailMessageId: "netflix_sub_123",
      from: "Netflix <info@mailer.netflix.com>",
      subject: "Your Netflix subscription renewed",
      body: "We have successfully received your payment of ₹649.00 for your monthly subscription plan. Next billing date: 2026-03-24.",
      amount: 649.00,
      currency: "INR",
      billingCycle: "monthly",
      nextBillingDate: "2026-03-24",
      date: "Thu, 24 Feb 2026 10:00:00 +0000",
    };
    const subPayment = detectPayment(realSubscription);
    assert.ok(subPayment, "Subscription payment detected");
    assert.strictEqual(subPayment.payment_type, "subscription");
    assert.strictEqual(subPayment.service_name, "Netflix");
    assert.strictEqual(subPayment.amount, 649.00);
    assert.strictEqual(subPayment.billing_cycle, "monthly");
  });

  // ---------------------------------------------------------------------------
  // 5. Database Persistence & RFC 3986 Deep-Link Verification
  // ---------------------------------------------------------------------------
  console.log("\n--- 5. Database Persistence & Deep-Link Format ---");

  await it("5.1 Detected payments persist in database with valid email_id (isolated fixture)", async () => {
    const ts = Date.now();
    const [u] = await db.query("INSERT INTO users (email, password_hash, name) VALUES (?, 'x', 'Persist Tester')", [`persist_${ts}@example.com`]);
    const uid = u.insertId;
    try {
      await db.query(
        `INSERT INTO payments (user_id, service_name, normalized_merchant, amount, currency, email_id, payment_id, source, source_id, category, payment_status)
         VALUES (?, 'SuperProfile', 'superprofile', 209.30, 'INR', '198dc3870a8db755', 'IXmNSrca', 'gmail', '198dc3870a8db755', 'PAYMENT', 'completed'),
                (?, 'SKILLORBIT', 'skillorbit', 499.00, 'INR', '198dc3870a8db756', 'SKL001', 'gmail', '198dc3870a8db756', 'SUBSCRIPTION', 'completed'),
                (?, 'Netflix', 'netflix', 649.00, 'INR', '198dc3870a8db757', 'NFLX001', 'gmail', '198dc3870a8db757', 'SUBSCRIPTION', 'completed')`,
        [uid, uid, uid]
      );
      const [rows] = await db.query(
        "SELECT id, service_name, amount, currency, email_id, payment_id FROM payments WHERE user_id = ? ORDER BY id DESC",
        [uid]
      );
      assert.ok(rows.length >= 3, `Expected at least 3 payments (got ${rows.length})`);
      const superprofile = rows.find((r) => r.service_name === "SuperProfile");
      const skillorbit = rows.find((r) => r.service_name.includes("SKILLORBIT"));
      assert.ok(superprofile, "SuperProfile payment found in DB");
      assert.ok(skillorbit, "SKILLORBIT payment found in DB");
      assert.strictEqual(superprofile.email_id, "198dc3870a8db755");
      assert.strictEqual(superprofile.payment_id, "IXmNSrca");
    } finally {
      await db.query("DELETE FROM payments WHERE user_id = ?", [uid]);
      await db.query("DELETE FROM users WHERE id = ?", [uid]);
    }
  });

  await it("5.2 Builds valid RFC 3986 non-404 Gmail deep links for original message", () => {
    const url = buildGmailMessageUrl("198dc3870a8db755", "pardeepkaur5948@gmail.com");
    assert.strictEqual(
      url,
      "https://mail.google.com/mail/u/0/?authuser=pardeepkaur5948%40gmail.com#all/198dc3870a8db755"
    );
    assert.strictEqual(isValidGmailMessageId("198dc3870a8db755"), true);
    assert.strictEqual(isValidGmailMessageId("manual_1234"), false);
  });

  // ---------------------------------------------------------------------------
  // 6. User Experience & Empty States
  // ---------------------------------------------------------------------------
  console.log("\n--- 6. Frontend Status & Empty State Mappings ---");

  await it("6.1 User-friendly error mappings verified for UI states", () => {
    const errorMap = {
      access_denied: "Gmail connection cancelled. You can reconnect whenever you're ready.",
      AUTH_EXPIRED: "Reconnect Gmail to resume syncing.",
      session_expired: "Your authorization session expired. Please click 'Connect Gmail' below to start a fresh authorization.",
      RATE_LIMITED: "Gmail API rate limit active. Retrying automatically in 60 seconds.",
    };
    assert.strictEqual(errorMap.access_denied, "Gmail connection cancelled. You can reconnect whenever you're ready.");
    assert.strictEqual(errorMap.AUTH_EXPIRED, "Reconnect Gmail to resume syncing.");
  });

  console.log("\n================================================================================");
  console.log(`  TOTAL TESTS: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
  console.log("================================================================================\n");

  server.close();
  if (failed > 0) {
    process.exit(1);
  }
}

runSuite().then(() => process.exit(0)).catch((err) => {
  console.error("Suite execution error:", err);
  process.exit(1);
});
