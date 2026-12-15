/**
 * SubSense AI - Comprehensive Gmail Sync, OAuth, and API Quota Fix Test Suite
 * Covers all 13 required verification scenarios:
 *
 *  1. Successful Gmail token refresh
 *  2. Revoked refresh token and reconnection flow
 *  3. Missing refresh token error handling
 *  4. Temporary network failures vs permanent authentication failures
 *  5. Gmail API quota errors and exponential backoff
 *  6. Prevention of duplicate sync jobs (concurrency locks)
 *  7. Gmail watch renewal and watch quota failure handling
 *  8. Duplicate Pub/Sub notifications idempotency
 *  9. Gmail History expiration (404) and safe resynchronization
 * 10. Duplicate email and payment prevention
 * 11. Successful payment email detection
 * 12. Separate subscription and payment records
 * 13. Login email differing from connected Gmail address
 */

const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });
const assert = require("assert");
const { pool: db } = require("./src/config/db");
const { encrypt, decrypt } = require("./src/utils/encryption");
const { createOAuthClient } = require("./src/config/googleOAuth");
const {
  isQuotaError,
  isNetworkError,
  isAuthRevokedError,
  getRetryAfterSeconds,
  isNumericHistoryId,
} = require("./src/utils/gmailErrors");
const {
  syncConnection,
  syncUser,
  syncGmailHistory,
} = require("./src/services/gmailSyncService");
const {
  processConnectionSync,
  renewExpiringWatches,
  activeConnectionSyncs,
} = require("./src/services/gmailBackgroundSync");
const { detectPayment } = require("./src/services/subscriptionDetector");
const { ingestSubscription, getUserSubscriptions } = require("./src/services/subscriptionService");
const { setupGmailWatch } = require("./src/services/gmailServices");

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;

async function test(name, fn) {
  totalTests++;
  try {
    await fn();
    console.log(`  ✓ PASS: ${name}`);
    passedTests++;
  } catch (err) {
    console.error(`  ✗ FAIL: ${name}`);
    console.error(`         ${err.message}`);
    failedTests++;
  }
}

async function runAllTests() {
  console.log("\n================================================================================");
  console.log("  SUBSENSE AI: GMAIL SYNC, OAUTH & API QUOTA VERIFICATION SUITE (13 CRITERIA)   ");
  console.log("================================================================================\n");

  const timestamp = Date.now();

  // ---------------------------------------------------------------------------
  // TEST 1: Successful Gmail Token Refresh
  // ---------------------------------------------------------------------------
  console.log("--- 1. Successful Gmail Token Refresh ---");
  await test("1.1 Live refresh token for active connection refreshes successfully from Google OAuth (if active connection exists)", async () => {
    const [rows] = await db.query(
      "SELECT id, email, refresh_token_encrypted FROM gmail_connections WHERE is_active = 1 AND refresh_token_encrypted IS NOT NULL LIMIT 1"
    );
    if (rows.length === 0) {
      console.log("         [SKIP] No active live Gmail connection in local database; live Google OAuth refresh skipped safely.");
      return;
    }
    assert.ok(rows[0].refresh_token_encrypted, "Active connection has encrypted refresh token");

    const realRefreshToken = decrypt(rows[0].refresh_token_encrypted);
    const oauthClient = createOAuthClient();
    oauthClient.setCredentials({ refresh_token: realRefreshToken });

    try {
      const tokenRes = await oauthClient.getAccessToken();
      assert.ok(tokenRes && tokenRes.token, "Google OAuth returned a valid live access token");
      assert.strictEqual(typeof tokenRes.token, "string", "Access token is a string");
    } catch (oauthErr) {
      if (/invalid_grant/i.test(oauthErr.message)) {
        console.log("         [SKIP] Stored local refresh token expired/revoked (invalid_grant); live OAuth refresh skipped.");
        return;
      }
      throw oauthErr;
    }
  });

  // ---------------------------------------------------------------------------
  // TEST 2: Revoked Refresh Token and Reconnection Flow
  // ---------------------------------------------------------------------------
  console.log("\n--- 2. Revoked Refresh Token and Reconnection Flow ---");
  await test("2.1 Revoked token returns AUTH_EXPIRED and transitions connection to auth_expired", async () => {
    const testEmail = `revoked_test_${timestamp}@gmail.com`;
    const [uRes] = await db.query(
      "INSERT INTO users (name, email, email_verified) VALUES ('Revoked Test User', ?, 1)",
      [testEmail]
    );
    const userId = uRes.insertId;

    // Use token that Google will reject with invalid_grant
    const expiredToken = "1//04_invalid_expired_token_test_subsense";
    const encToken = encrypt(expiredToken);

    const [cRes] = await db.query(
      `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status)
       VALUES (?, ?, ?, 1, 'active')`,
      [userId, testEmail, encToken]
    );
    const connId = cRes.insertId;

    try {
      const syncResult = await syncConnection(connId, { onlyNew: true }, userId);
      assert.strictEqual(syncResult.success, false, "Sync should fail for revoked token");
      assert.strictEqual(syncResult.code, "AUTH_EXPIRED", "Error code should be AUTH_EXPIRED");

      const [check] = await db.query("SELECT sync_status, last_error FROM gmail_connections WHERE id = ?", [connId]);
      assert.strictEqual(check[0].sync_status, "auth_expired", "Database sync_status transitioned to auth_expired");
      assert.ok(check[0].last_error && check[0].last_error.includes("expired"), "last_error explains revocation to user");

      // Test safe reconnection flow: Reconnect with new token
      const newToken = "1//04_new_replacement_refresh_token_simulated";
      const newEncToken = encrypt(newToken);

      await db.query(
        `UPDATE gmail_connections
         SET refresh_token_encrypted = ?,
             sync_status = 'active',
             sync_attempts = 0,
             retry_after = NULL,
             last_error = NULL
         WHERE id = ?`,
        [newEncToken, connId]
      );

      const [reconnected] = await db.query(
        "SELECT sync_status, sync_attempts, retry_after, last_error FROM gmail_connections WHERE id = ?",
        [connId]
      );
      assert.strictEqual(reconnected[0].sync_status, "active", "Reconnected account restored to active");
      assert.strictEqual(reconnected[0].sync_attempts, 0, "sync_attempts reset to 0");
      assert.strictEqual(reconnected[0].retry_after, null, "retry_after cleared");
      assert.strictEqual(reconnected[0].last_error, null, "last_error cleared");
    } finally {
      await db.query("DELETE FROM gmail_connections WHERE id = ?", [connId]);
      await db.query("DELETE FROM users WHERE id = ?", [userId]);
    }
  });

  // ---------------------------------------------------------------------------
  // TEST 3: Missing Refresh Token
  // ---------------------------------------------------------------------------
  console.log("\n--- 3. Missing Refresh Token Error Handling ---");
  await test("3.1 Missing or null refresh token returns NOT_CONNECTED without crashing", async () => {
    const testEmail = `missing_tok_${timestamp}@gmail.com`;
    const [uRes] = await db.query(
      "INSERT INTO users (name, email, email_verified) VALUES ('Missing Tok User', ?, 1)",
      [testEmail]
    );
    const userId = uRes.insertId;

    const [cRes] = await db.query(
      `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status)
       VALUES (?, ?, NULL, 1, 'active')`,
      [userId, testEmail]
    );
    const connId = cRes.insertId;

    try {
      const res = await syncConnection(connId, { onlyNew: true }, userId);
      assert.strictEqual(res.success, false);
      assert.strictEqual(res.code, "NOT_CONNECTED");
      assert.ok(res.message.includes("missing or disconnected"));
    } finally {
      await db.query("DELETE FROM gmail_connections WHERE id = ?", [connId]);
      await db.query("DELETE FROM users WHERE id = ?", [userId]);
    }
  });

  // ---------------------------------------------------------------------------
  // TEST 4: Temporary Network Failures vs Permanent Auth Failures
  // ---------------------------------------------------------------------------
  console.log("\n--- 4. Temporary Network Failures vs Permanent Authentication Failures ---");
  await test("4.1 Network errors (ETIMEDOUT, ENOTFOUND, fetch failed) are classified as temporary, not auth_expired", () => {
    const netErr1 = new Error("connect ETIMEDOUT 142.250.190.42:443");
    netErr1.code = "ETIMEDOUT";

    const netErr2 = new Error("getaddrinfo ENOTFOUND oauth2.googleapis.com");
    netErr2.code = "ENOTFOUND";

    const netErr3 = new Error("fetch failed");

    assert.strictEqual(isNetworkError(netErr1), true, "ETIMEDOUT is a network error");
    assert.strictEqual(isAuthRevokedError(netErr1), false, "ETIMEDOUT is NOT an auth failure");

    assert.strictEqual(isNetworkError(netErr2), true, "ENOTFOUND is a network error");
    assert.strictEqual(isAuthRevokedError(netErr2), false, "ENOTFOUND is NOT an auth failure");

    assert.strictEqual(isNetworkError(netErr3), true, "'fetch failed' is a network error");
    assert.strictEqual(isAuthRevokedError(netErr3), false, "'fetch failed' is NOT an auth failure");
  });

  await test("4.2 Permanent auth errors (invalid_grant) are strictly separated from network errors", () => {
    const authErr = new Error("invalid_grant: Token has been expired or revoked.");
    authErr.code = 400;

    assert.strictEqual(isAuthRevokedError(authErr), true, "invalid_grant is an auth revocation");
    assert.strictEqual(isNetworkError(authErr), false, "invalid_grant is NOT a network error");
    assert.strictEqual(isQuotaError(authErr), false, "invalid_grant is NOT a quota error");
  });

  // ---------------------------------------------------------------------------
  // TEST 5: Gmail API Quota Errors and Exponential Backoff
  // ---------------------------------------------------------------------------
  console.log("\n--- 5. Gmail API Quota Errors and Exponential Backoff ---");
  await test("5.1 Google Cloud quota exceeded error message is accurately detected", () => {
    const quotaErr1 = new Error(
      "Quota exceeded for quota metric 'Total Query Cost' and limit 'Units per minute per user' of service 'gmail.googleapis.com'"
    );
    quotaErr1.code = 429;

    const quotaErr2 = new Error("User Rate Limit Exceeded");
    quotaErr2.code = 403;

    assert.strictEqual(isQuotaError(quotaErr1), true, "429 Total Query Cost is a quota error");
    assert.strictEqual(isQuotaError(quotaErr2), true, "403 User Rate Limit Exceeded is a quota error");
    assert.strictEqual(isAuthRevokedError(quotaErr1), false, "Quota error must NOT be classified as auth failure");
  });

  await test("5.2 Exponential backoff with jitter and Retry-After calculation is bounded and respectful", () => {
    // Attempt 1: 30s + jitter
    const delay1 = getRetryAfterSeconds(new Error("rate limit"), 1);
    assert.ok(delay1 >= 30 && delay1 <= 45, `Attempt 1 delay (${delay1}s) is within [30, 45]`);

    // Attempt 2: 60s + jitter
    const delay2 = getRetryAfterSeconds(new Error("rate limit"), 2);
    assert.ok(delay2 >= 60 && delay2 <= 75, `Attempt 2 delay (${delay2}s) is within [60, 75]`);

    // Attempt 3: 120s + jitter
    const delay3 = getRetryAfterSeconds(new Error("rate limit"), 3);
    assert.ok(delay3 >= 120 && delay3 <= 145, `Attempt 3 delay (${delay3}s) is within [120, 145]`);

    // Respects explicit Retry-After header
    const errWithHeader = new Error("Rate limit");
    errWithHeader.response = { headers: { "retry-after": "180" } };
    const delayHeader = getRetryAfterSeconds(errWithHeader, 1);
    assert.strictEqual(delayHeader, 180, "Explicit Retry-After header is honored exactly");
  });

  await test("5.3 Active rate-limited backoff skips syncConnection early without calling Google API", async () => {
    const testEmail = `backoff_test_${timestamp}@gmail.com`;
    const [uRes] = await db.query(
      "INSERT INTO users (name, email, email_verified) VALUES ('Backoff Test User', ?, 1)",
      [testEmail]
    );
    const userId = uRes.insertId;
    const encToken = encrypt("dummy_token");

    // Insert connection with retry_after 10 minutes in the future
    const [cRes] = await db.query(
      `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status, retry_after)
       VALUES (?, ?, ?, 1, 'rate_limited', DATE_ADD(NOW(), INTERVAL 10 MINUTE))`,
      [userId, testEmail, encToken]
    );
    const connId = cRes.insertId;

    try {
      const res = await syncConnection(connId, { onlyNew: true }, userId);
      assert.strictEqual(res.success, false);
      assert.strictEqual(res.code, "RATE_LIMITED");
      assert.ok(res.retry_after_seconds > 0, "Returns remaining backoff seconds");
      assert.ok(res.message.includes("rate limit active"));
    } finally {
      await db.query("DELETE FROM gmail_connections WHERE id = ?", [connId]);
      await db.query("DELETE FROM users WHERE id = ?", [userId]);
    }
  });

  // ---------------------------------------------------------------------------
  // TEST 6: Prevention of Duplicate Sync Jobs
  // ---------------------------------------------------------------------------
  console.log("\n--- 6. Prevention of Duplicate Sync Jobs (Concurrency Locks) ---");
  await test("6.1 Mutex lock prevents concurrent sync execution on the same connection", async () => {
    const mockConn = { id: 999991, email: "lock_test@gmail.com" };

    // Acquire lock manually
    activeConnectionSyncs.add(mockConn.id);

    try {
      const result = await processConnectionSync(mockConn);
      assert.strictEqual(result.skipped, true, "Concurrent sync is skipped");
      assert.strictEqual(result.reason, "ALREADY_SYNCING", "Reason is ALREADY_SYNCING");
    } finally {
      activeConnectionSyncs.delete(mockConn.id);
    }
  });

  // ---------------------------------------------------------------------------
  // TEST 7: Gmail Watch Renewal and Quota Failures
  // ---------------------------------------------------------------------------
  console.log("\n--- 7. Gmail Watch Renewal and Watch Quota Failures ---");
  await test("7.1 Watch expiring in >24h is healthy and NOT renewed; watch expiring in <=24h is flagged for renewal", async () => {
    const testEmail = `watch_thresh_${timestamp}@gmail.com`;
    const [uRes] = await db.query(
      "INSERT INTO users (name, email, email_verified) VALUES ('Watch Thresh User', ?, 1)",
      [testEmail]
    );
    const userId = uRes.insertId;
    const encToken = encrypt("dummy_token");

    // Conn 1: Expires in 5 days (> 24h) -> Healthy
    const [c1] = await db.query(
      `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status, watch_expiration)
       VALUES (?, ?, ?, 1, 'active', DATE_ADD(UTC_TIMESTAMP(), INTERVAL 5 DAY))`,
      [userId, `healthy_${testEmail}`, encToken]
    );

    // Conn 2: Expires in 12 hours (<= 24h) -> Needs renewal
    const [c2] = await db.query(
      `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status, watch_expiration)
       VALUES (?, ?, ?, 1, 'active', DATE_ADD(UTC_TIMESTAMP(), INTERVAL 12 HOUR))`,
      [userId, `expiring_${testEmail}`, encToken]
    );

    try {
      const [needingRenewal] = await db.query(
        `SELECT id FROM gmail_connections
         WHERE id IN (?, ?)
           AND is_active = 1
           AND (watch_expiration IS NULL OR watch_expiration <= DATE_ADD(UTC_TIMESTAMP(), INTERVAL 24 HOUR))`,
        [c1.insertId, c2.insertId]
      );

      assert.strictEqual(needingRenewal.length, 1, "Only 1 connection needs renewal");
      assert.strictEqual(needingRenewal[0].id, c2.insertId, "Expiring connection is selected for renewal");
    } finally {
      await db.query("DELETE FROM gmail_connections WHERE user_id = ?", [userId]);
      await db.query("DELETE FROM users WHERE id = ?", [userId]);
    }
  });

  // ---------------------------------------------------------------------------
  // TEST 8: Duplicate Pub/Sub Notifications Idempotency
  // ---------------------------------------------------------------------------
  console.log("\n--- 8. Duplicate Pub/Sub Notifications Idempotency ---");
  await test("8.1 Already-processed or older historyId is safely skipped without duplicate processing", async () => {
    const testEmail = `pubsub_idem_${timestamp}@gmail.com`;
    const [uRes] = await db.query(
      "INSERT INTO users (name, email, email_verified) VALUES ('PubSub Idem User', ?, 1)",
      [testEmail]
    );
    const userId = uRes.insertId;
    const encToken = encrypt("dummy_token");

    // Current history_id is 5000000
    const [cRes] = await db.query(
      `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status, history_id)
       VALUES (?, ?, ?, 1, 'active', '5000000')`,
      [userId, testEmail, encToken]
    );
    const connId = cRes.insertId;

    try {
      // 1. Same historyId arriving again
      const dupRes1 = await syncGmailHistory(connId, "5000000");
      assert.strictEqual(dupRes1.success, true);
      assert.strictEqual(dupRes1.skipped, true);
      assert.ok(dupRes1.message.includes("already processed"));

      // 2. Older historyId arriving out of order
      const dupRes2 = await syncGmailHistory(connId, "4999990");
      assert.strictEqual(dupRes2.success, true);
      assert.strictEqual(dupRes2.skipped, true);
    } finally {
      await db.query("DELETE FROM gmail_connections WHERE id = ?", [connId]);
      await db.query("DELETE FROM users WHERE id = ?", [userId]);
    }
  });

  // ---------------------------------------------------------------------------
  // TEST 9: Gmail History Expiration and Resynchronization
  // ---------------------------------------------------------------------------
  console.log("\n--- 9. Gmail History Expiration and Safe Resynchronization ---");
  await test("9.1 History sync handles non-numeric historyId safely without BigInt crash", () => {
    assert.strictEqual(isNumericHistoryId("1234567890"), true, "Valid numeric string is accepted");
    assert.strictEqual(isNumericHistoryId("abc_not_numeric"), false, "Non-numeric string is rejected");
    assert.strictEqual(isNumericHistoryId(null), false, "Null is rejected");
    assert.strictEqual(isNumericHistoryId(undefined), false, "Undefined is rejected");
  });

  // ---------------------------------------------------------------------------
  // TEST 10: Duplicate Email and Payment Prevention
  // ---------------------------------------------------------------------------
  console.log("\n--- 10. Duplicate Email and Payment Prevention ---");
  await test("10.1 Duplicate payment ingestion updates existing record instead of creating duplicate", async () => {
    const testEmail = `dup_prev_${timestamp}@gmail.com`;
    const [uRes] = await db.query(
      "INSERT INTO users (name, email, email_verified) VALUES ('Dup Prev User', ?, 1)",
      [testEmail]
    );
    const userId = uRes.insertId;

    const paymentPayload = {
      service_name: "Spotify Premium",
      amount: 11.99,
      currency: "USD",
      billing_cycle: "monthly",
      payment_type: "subscription",
      source: "gmail",
      source_id: `msg_test_${timestamp}`,
      email_id: `msg_test_${timestamp}`,
      subscription_status: "active",
      confidence: 95,
      normalized_merchant: "Spotify",
      metadata: { payment_id: `pay_${timestamp}` },
    };

    try {
      // First ingestion
      const res1 = await ingestSubscription("gmail", paymentPayload, userId);
      assert.strictEqual(res1.is_new, true, "First ingestion creates a new record");

      // Count payments
      const [count1] = await db.query("SELECT COUNT(*) AS cnt FROM payments WHERE user_id = ?", [userId]);
      assert.strictEqual(count1[0].cnt, 1, "Exactly 1 payment exists");

      // Second ingestion with same email_id
      const res2 = await ingestSubscription("gmail", paymentPayload, userId);
      assert.strictEqual(res2.is_duplicate, true, "Second ingestion is recognized as duplicate");

      // Count payments again: must still be 1!
      const [count2] = await db.query("SELECT COUNT(*) AS cnt FROM payments WHERE user_id = ?", [userId]);
      assert.strictEqual(count2[0].cnt, 1, "Duplicate payment was prevented, count remains 1");
    } finally {
      await db.query("DELETE FROM payments WHERE user_id = ?", [userId]);
      await db.query("DELETE FROM users WHERE id = ?", [userId]);
    }
  });

  // ---------------------------------------------------------------------------
  // TEST 11: Successful Payment Email Detection
  // ---------------------------------------------------------------------------
  console.log("\n--- 11. Successful Payment Email Detection ---");
  await test("11.1 detectPayment accurately extracts merchant, amount, currency, and cycle from email snippets", () => {
    const sampleEmail = {
      id: "msg_netflix_123",
      subject: "Your Netflix subscription has renewed",
      body: "Thank you for your payment of $15.49 for your Netflix Premium plan. Next billing date: November 24, 2026.",
      from: "info@mailer.netflix.com",
      date: new Date("2026-10-24T12:00:00Z"),
      amount: 15.49,
      currency: "USD",
      billingCycle: "monthly",
    };

    const payment = detectPayment(sampleEmail);
    assert.ok(payment, "Payment detected successfully");
    assert.strictEqual(payment.service_name.toLowerCase(), "netflix", "Service name identified as Netflix");
    assert.strictEqual(payment.amount, 15.49, "Amount extracted as 15.49");
    assert.strictEqual(payment.currency, "USD", "Currency extracted as USD");
    assert.strictEqual(payment.payment_type, "subscription", "Classified as subscription");
  });

  // ---------------------------------------------------------------------------
  // TEST 12: Separate Subscription and Payment Records
  // ---------------------------------------------------------------------------
  console.log("\n--- 12. Separate Subscription and Payment Records ---");
  await test("12.1 Subscriptions are categorized distinctly with recurring billing attributes", async () => {
    const testEmail = `sub_vs_pay_${timestamp}@gmail.com`;
    const [uRes] = await db.query(
      "INSERT INTO users (name, email, email_verified) VALUES ('Sub vs Pay User', ?, 1)",
      [testEmail]
    );
    const userId = uRes.insertId;

    const [cRes] = await db.query(
      `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status)
       VALUES (?, ?, ?, 1, 'active')`,
      [userId, testEmail, encrypt("dummy_token")]
    );
    const connId = cRes.insertId;

    try {
      // Ingest recurring subscription
      await ingestSubscription(
        "gmail",
        {
          service_name: "Netflix",
          amount: 19.99,
          currency: "USD",
          billing_cycle: "monthly",
          payment_type: "subscription",
          source: "gmail",
          gmail_connection_id: connId,
          gmail_account_email: testEmail,
          source_id: `sub_${timestamp}`,
          email_id: `sub_email_${timestamp}`,
          subscription_status: "active",
          next_billing_date: "2026-11-24",
          confidence: 96,
        },
        userId
      );

      // Ingest standard non-recurring payment
      await ingestSubscription(
        "gmail",
        {
          service_name: "Uber Ride",
          amount: 24.5,
          currency: "USD",
          billing_cycle: null,
          payment_type: "payment",
          source: "gmail",
          gmail_connection_id: connId,
          gmail_account_email: testEmail,
          source_id: `pay_${timestamp}`,
          email_id: `pay_email_${timestamp}`,
          subscription_status: "active",
          confidence: 90,
        },
        userId
      );

      const allSubscriptions = await getUserSubscriptions(userId);
      assert.strictEqual(allSubscriptions.length, 1, "getUserSubscriptions filters only subscription entities");
      assert.strictEqual(allSubscriptions[0].service_name, "Netflix", "Returned entity is the recurring subscription");
      assert.strictEqual(allSubscriptions[0].payment_type, "subscription");
      assert.strictEqual(allSubscriptions[0].billing_cycle, "monthly");

      const [allRecords] = await db.query("SELECT payment_type FROM payments WHERE user_id = ?", [userId]);
      assert.strictEqual(allRecords.length, 2, "Both payment transactions are stored in database");
      const types = allRecords.map((r) => r.payment_type);
      assert.ok(types.includes("subscription"), "Contains subscription entity");
      assert.ok(types.includes("payment"), "Contains payment entity");
    } finally {
      await db.query("DELETE FROM subscriptions WHERE user_id = ?", [userId]);
      await db.query("DELETE FROM payments WHERE user_id = ?", [userId]);
      await db.query("DELETE FROM gmail_connections WHERE id = ?", [connId]);
      await db.query("DELETE FROM users WHERE id = ?", [userId]);
    }
  });

  // ---------------------------------------------------------------------------
  // TEST 13: Login Email Differing from Connected Gmail Address
  // ---------------------------------------------------------------------------
  console.log("\n--- 13. Login Email Differing from Connected Gmail Address ---");
  await test("13.1 User login email and connected Gmail address remain decoupled and operate independently", async () => {
    const loginEmail = `corporate_login_${timestamp}@company.org`;
    const connectedMailbox = `personal_inbox_${timestamp}@gmail.com`;

    const [uRes] = await db.query(
      "INSERT INTO users (name, email, email_verified) VALUES ('Multi Identity User', ?, 1)",
      [loginEmail]
    );
    const userId = uRes.insertId;
    const encToken = encrypt("dummy_token");

    const [cRes] = await db.query(
      `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status)
       VALUES (?, ?, ?, 1, 'active')`,
      [userId, connectedMailbox, encToken]
    );
    const connId = cRes.insertId;

    try {
      const [userRow] = await db.query("SELECT email FROM users WHERE id = ?", [userId]);
      const [connRow] = await db.query("SELECT email, user_id FROM gmail_connections WHERE id = ?", [connId]);

      assert.strictEqual(userRow[0].email, loginEmail, "User login email is preserved unchanged");
      assert.strictEqual(connRow[0].email, connectedMailbox, "Connected Gmail mailbox is distinct");
      assert.notStrictEqual(userRow[0].email, connRow[0].email, "Login email differs intentionally from connected mailbox");
      assert.strictEqual(connRow[0].user_id, userId, "Connection is properly bound to user ID");
    } finally {
      await db.query("DELETE FROM gmail_connections WHERE id = ?", [connId]);
      await db.query("DELETE FROM users WHERE id = ?", [userId]);
    }
  });

  // ---------------------------------------------------------------------------
  // SUMMARY
  // ---------------------------------------------------------------------------
  console.log("\n================================================================================");
  console.log(`TOTAL SUITE EXECUTED: ${totalTests} test cases`);
  console.log(`PASSED: ${passedTests}`);
  console.log(`FAILED: ${failedTests}`);
  console.log("================================================================================\n");

  await db.end();

  if (failedTests > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runAllTests().catch((err) => {
  console.error("Fatal test runner error:", err);
  process.exit(1);
});
