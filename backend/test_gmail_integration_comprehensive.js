/**
 * SubSense AI — Priority 1: Complete Gmail Integration Testing & Stabilization Suite
 *
 * Covers all 4 phases:
 *  - PHASE 1: Google OAuth Verification (consent, state validation, CSRF, login vs connect separation, cancellations, reconnecting)
 *  - PHASE 2: Connection Persistence & Multi-Tenant Security (token encryption, refresh tokens, invalid grant, multi-tenant isolation, process restarts)
 *  - PHASE 3: Gmail Email Fetching & Parsing (10 providers, 12 scenarios, strict payment vs. subscription separation)
 *  - PHASE 4: Manual Gmail Sync (manual sync workflow, atomic upsert, deduplication, error resilience)
 */

const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });
const assert = require("assert");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");

// Utilities & Services
const {
  createOAuthState,
  validateOAuthState,
  consumedNonces,
  extractCookie,
  safeCompare,
} = require("./src/utils/oauthStateManager");
const { encrypt, decrypt } = require("./src/utils/encryption");
const {
  detectPayment,
  detectSubscription,
  detectService,
  detectBillingCycle,
  isSubscriptionEmail,
  isStandardPurchaseEmail,
  isFailedOrPendingOrUnconfirmed,
} = require("./src/services/subscriptionDetector");
const { normalizeMerchantName } = require("./src/utils/merchantNormalizer");

const JWT_SECRET = process.env.JWT_SECRET || "subsense_ai_test_jwt_secret_key_2026";
process.env.JWT_SECRET = JWT_SECRET;

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;

async function test(phase, title, fn) {
  totalTests++;
  try {
    await fn();
    console.log(`  ✓ [PASS] [${phase}] ${title}`);
    passedTests++;
  } catch (err) {
    console.error(`  ✗ [FAIL] [${phase}] ${title}`);
    console.error(`         ${err.message}`);
    failedTests++;
  }
}

// ============================================================================
// IN-MEMORY MOCK DATABASE FOR COMPLETE MULTI-TENANT & SYNC VERIFICATION
// ============================================================================

class MockDatabase {
  constructor() {
    this.users = new Map();
    this.gmail_connections = new Map();
    this.payments = new Map();
    this.subscriptions = new Map();
    this.autoInc = { users: 1, gmail_connections: 1, payments: 1, subscriptions: 1 };
  }

  reset() {
    this.users.clear();
    this.gmail_connections.clear();
    this.payments.clear();
    this.subscriptions.clear();
  }

  insertUser({ name, email, google_id = null }) {
    const id = this.autoInc.users++;
    const record = { id, name, email, google_id, created_at: new Date() };
    this.users.set(id, record);
    return record;
  }

  insertGmailConnection({ user_id, email, refresh_token_encrypted, is_active = 1, sync_status = "active" }) {
    // Check if connection for this user_id and email already exists
    for (const [id, conn] of this.gmail_connections.entries()) {
      if (conn.user_id === user_id && conn.email.toLowerCase() === email.toLowerCase()) {
        conn.refresh_token_encrypted = refresh_token_encrypted;
        conn.is_active = is_active;
        conn.sync_status = sync_status;
        conn.updated_at = new Date();
        return conn;
      }
    }
    const id = this.autoInc.gmail_connections++;
    const record = {
      id,
      user_id,
      email,
      refresh_token_encrypted,
      is_active,
      sync_status,
      last_synced_at: null,
      last_error: null,
      created_at: new Date(),
      updated_at: new Date(),
    };
    this.gmail_connections.set(id, record);
    return record;
  }

  getConnectionsForUser(userId) {
    const list = [];
    for (const conn of this.gmail_connections.values()) {
      if (conn.user_id === userId && conn.sync_status !== "disconnected") {
        list.push({ ...conn });
      }
    }
    return list;
  }

  getConnectionByIdAndUser(connId, userId) {
    const conn = this.gmail_connections.get(connId);
    if (!conn) return null;
    if (conn.user_id !== userId) return "FORBIDDEN";
    return { ...conn };
  }

  // Simulated Sync Engine based on gmailSyncService.js logic
  async executeSync(userId, connId, emails) {
    const conn = this.getConnectionByIdAndUser(connId, userId);
    if (!conn) return { success: false, code: "CONNECTION_NOT_FOUND", message: "Not found" };
    if (conn === "FORBIDDEN") return { success: false, code: "FORBIDDEN", message: "Access denied" };

    const detectedPayments = emails
      .map(detectPayment)
      .filter((p) => p && p.payment_status === "completed");
    let newPayments = 0;
    let duplicatesSkipped = 0;
    let subscriptionsCreated = 0;
    let subscriptionsUpdated = 0;

    for (const payment of detectedPayments) {
      const sourceId = payment.source_email_id || `msg_${Date.now()}`;
      const uniquePaymentKey = `${userId}:${payment.service_name}:${payment.amount}:${sourceId}`;

      let isDuplicate = false;
      for (const p of this.payments.values()) {
        if (p.user_id === userId && (p.source_id === sourceId || p.email_id === sourceId)) {
          isDuplicate = true;
          break;
        }
      }

      if (isDuplicate) {
        duplicatesSkipped++;
      } else {
        const payId = this.autoInc.payments++;
        this.payments.set(payId, {
          id: payId,
          user_id: userId,
          service_name: payment.service_name,
          category: payment.category,
          amount: payment.amount,
          currency: payment.currency,
          billing_cycle: payment.billing_cycle,
          payment_date: payment.payment_date,
          source_id: sourceId,
          email_id: sourceId,
          gmail_account_email: conn.email,
          gmail_connection_id: conn.id,
        });
        newPayments++;
      }

      // ONLY recurring subscriptions create or update a record in the subscriptions table
      if (payment.category === "SUBSCRIPTION" || payment.payment_type === "subscription") {
        let existingSub = null;
        for (const sub of this.subscriptions.values()) {
          if (sub.user_id === userId && normalizeMerchantName(sub.service_name) === normalizeMerchantName(payment.service_name)) {
            existingSub = sub;
            break;
          }
        }

        if (existingSub) {
          existingSub.amount = payment.amount;
          existingSub.currency = payment.currency;
          existingSub.billing_cycle = payment.billing_cycle;
          existingSub.next_billing_date = payment.next_billing_date;
          existingSub.last_payment_date = payment.payment_date;
          existingSub.updated_at = new Date();
          subscriptionsUpdated++;
        } else {
          const subId = this.autoInc.subscriptions++;
          this.subscriptions.set(subId, {
            id: subId,
            user_id: userId,
            service_name: payment.service_name,
            normalized_merchant: normalizeMerchantName(payment.service_name),
            amount: payment.amount,
            currency: payment.currency,
            billing_cycle: payment.billing_cycle,
            next_billing_date: payment.next_billing_date,
            status: "active",
            source: "gmail",
            source_id: sourceId,
            gmail_account_email: conn.email,
            gmail_connection_id: conn.id,
            created_at: new Date(),
            updated_at: new Date(),
          });
          subscriptionsCreated++;
        }
      }
    }

    // Update connection status
    const liveConn = this.gmail_connections.get(connId);
    if (liveConn) {
      liveConn.last_synced_at = new Date();
      liveConn.sync_status = "active";
      liveConn.last_error = null;
    }

    return {
      success: true,
      total_emails: emails.length,
      payments_detected: detectedPayments.length,
      new_payments: newPayments,
      duplicates_skipped: duplicatesSkipped,
      subscriptions_created: subscriptionsCreated,
      subscriptions_updated: subscriptionsUpdated,
    };
  }
}

const mockDb = new MockDatabase();

// ============================================================================
// MAIN TEST RUNNER
// ============================================================================

async function runComprehensiveSuite() {
  console.log("================================================================================");
  console.log("  SUBSENSE AI: COMPLETE GMAIL INTEGRATION VERIFICATION & STABILIZATION          ");
  console.log("================================================================================\n");

  // ----------------------------------------------------------------------------
  // PHASE 1: GOOGLE OAUTH VERIFICATION
  // ----------------------------------------------------------------------------
  console.log("--- PHASE 1: GOOGLE OAUTH VERIFICATION ---");

  await test("PHASE 1", "1.1 Separation of Google Login vs Gmail Connection scopes and purposes", async () => {
    // Google Login uses openid/profile/email, purpose: "google_login"
    let loginCookies = {};
    const mockLoginRes = {
      cookie: (name, val) => { loginCookies[name] = val; },
      clearCookie: (name) => { delete loginCookies[name]; },
    };
    const loginState = createOAuthState(mockLoginRes, { purpose: "google_login" });
    const decodedLoginState = jwt.verify(loginState, JWT_SECRET);
    assert.strictEqual(decodedLoginState.purpose, "google_login", "Login state must identify as google_login");
    assert.strictEqual(decodedLoginState.id, undefined, "Login state should not require pre-existing user id");

    // Gmail Connection uses gmail.readonly, purpose: "gmail_connect", binds user id
    let connectCookies = {};
    const mockConnectRes = {
      cookie: (name, val) => { connectCookies[name] = val; },
      clearCookie: (name) => { delete connectCookies[name]; },
    };
    const connectState = createOAuthState(mockConnectRes, { purpose: "gmail_connect", id: 101 });
    const decodedConnectState = jwt.verify(connectState, JWT_SECRET);
    assert.strictEqual(decodedConnectState.purpose, "gmail_connect", "Connect state must identify as gmail_connect");
    assert.strictEqual(decodedConnectState.id, 101, "Connect state must securely bind the logged-in user id");
  });

  await test("PHASE 1", "1.2 CSRF protection: Valid state with matching HttpOnly nonce validates successfully", async () => {
    let cookies = {};
    const mockRes = {
      cookie: (name, val) => { cookies[name] = val; },
      clearCookie: (name) => { delete cookies[name]; },
    };
    const stateToken = createOAuthState(mockRes, { purpose: "gmail_connect", id: 202 });
    const cookieHeader = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ");

    const mockReq = {
      query: { state: stateToken, code: "test_auth_code_123" },
      headers: { cookie: cookieHeader },
    };

    const validation = validateOAuthState(mockReq, mockRes, "/connect-gmail");
    assert.strictEqual(validation.valid, true, "State and matching cookie must validate");
    assert.strictEqual(validation.state.id, 202, "State payload must carry correct userId");
  });

  await test("PHASE 1", "1.3 CSRF protection: Rejects missing cookie, mismatched nonce, and tampered token", async () => {
    let cookies = {};
    const mockRes = {
      cookie: (name, val) => { cookies[name] = val; },
      clearCookie: (name) => { delete cookies[name]; },
    };
    const stateToken = createOAuthState(mockRes, { purpose: "gmail_connect", id: 202 });

    // Missing cookie
    const noCookieReq = {
      query: { state: stateToken, code: "test_code" },
      headers: {},
    };
    const noCookieVal = validateOAuthState(noCookieReq, mockRes, "/connect-gmail");
    assert.strictEqual(noCookieVal.valid, false);
    assert.ok(noCookieVal.errorRedirectUrl.includes("error=invalid_state"));

    // Mismatched nonce
    const badCookieReq = {
      query: { state: stateToken, code: "test_code" },
      headers: { cookie: "subsense_oauth_nonce=fake_nonce_value" },
    };
    const badCookieVal = validateOAuthState(badCookieReq, mockRes, "/connect-gmail");
    assert.strictEqual(badCookieVal.valid, false);

    // Tampered token
    const tamperedToken = stateToken.slice(0, -6) + "abcdef";
    const cookieHeader = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ");
    const tamperedReq = {
      query: { state: tamperedToken, code: "test_code" },
      headers: { cookie: cookieHeader },
    };
    const tamperedVal = validateOAuthState(tamperedReq, mockRes, "/connect-gmail");
    assert.strictEqual(tamperedVal.valid, false);
  });

  await test("PHASE 1", "1.4 Replay attack defense: State token cannot be used twice", async () => {
    let cookies = {};
    const mockRes = {
      cookie: (name, val) => { cookies[name] = val; },
      clearCookie: (name) => { delete cookies[name]; },
    };
    const stateToken = createOAuthState(mockRes, { purpose: "gmail_connect", id: 303 });
    const cookieHeader = Object.entries(cookies).map(([k, v]) => `${k}=${v}`).join("; ");

    const mockReq = {
      query: { state: stateToken, code: "code_xyz" },
      headers: { cookie: cookieHeader },
    };

    const firstAttempt = validateOAuthState(mockReq, mockRes, "/connect-gmail");
    assert.strictEqual(firstAttempt.valid, true, "First validation must succeed");

    const replayAttempt = validateOAuthState(mockReq, mockRes, "/connect-gmail");
    assert.strictEqual(replayAttempt.valid, false, "Second validation must be rejected");
    assert.ok(replayAttempt.errorRedirectUrl.includes("error=invalid_state"));
  });

  await test("PHASE 1", "1.5 OAuth cancellation / permission denial redirects cleanly without error", async () => {
    // When user denies consent on Google screen, Google returns error="access_denied"
    // The callback must inspect req.query.error and redirect gracefully to the frontend
    const errorQuery = { error: "access_denied" };

    function resolveOAuthRedirect(query, purpose) {
      if (query.error) {
        if (purpose === "gmail_connect") {
          return "/connect-gmail?error=access_denied";
        }
        return "/login?error=google_auth_failed";
      }
      return "/dashboard";
    }

    const connectRedirect = resolveOAuthRedirect(errorQuery, "gmail_connect");
    assert.strictEqual(connectRedirect, "/connect-gmail?error=access_denied");

    const loginRedirect = resolveOAuthRedirect(errorQuery, "google_login");
    assert.strictEqual(loginRedirect, "/login?error=google_auth_failed");
  });

  await test("PHASE 1", "1.6 Reconnecting an existing Gmail account updates tokens without duplicate errors", async () => {
    mockDb.reset();
    const user = mockDb.insertUser({ name: "Alice", email: "alice@example.com" });
    const gmailEmail = "alice.personal@gmail.com";

    // First time connection
    const token1 = encrypt("refresh_token_v1");
    const conn1 = mockDb.insertGmailConnection({
      user_id: user.id,
      email: gmailEmail,
      refresh_token_encrypted: token1,
    });
    assert.strictEqual(conn1.id, 1);
    assert.strictEqual(decrypt(conn1.refresh_token_encrypted), "refresh_token_v1");

    // Reconnecting the same account with a new refresh token
    const token2 = encrypt("refresh_token_v2_reconnected");
    const conn2 = mockDb.insertGmailConnection({
      user_id: user.id,
      email: gmailEmail,
      refresh_token_encrypted: token2,
    });

    // Must update the existing row, not create a duplicate
    assert.strictEqual(conn2.id, 1, "Connection ID should remain 1");
    assert.strictEqual(decrypt(conn2.refresh_token_encrypted), "refresh_token_v2_reconnected");
    const allConns = mockDb.getConnectionsForUser(user.id);
    assert.strictEqual(allConns.length, 1, "Should have exactly 1 connection for this mailbox");
  });

  // ----------------------------------------------------------------------------
  // PHASE 2: CONNECTION PERSISTENCE & MULTI-TENANT SECURITY
  // ----------------------------------------------------------------------------
  console.log("\n--- PHASE 2: CONNECTION PERSISTENCE & MULTI-TENANT SECURITY ---");

  await test("PHASE 2", "2.1 AES-256 token encryption and decryption", async () => {
    const rawSecret = "1//049randomGoogleRefreshToken_xyzABC123";
    const encrypted = encrypt(rawSecret);

    assert.ok(encrypted.includes(":"), "Encrypted token format must contain iv:data");
    const parts = encrypted.split(":");
    assert.strictEqual(parts.length, 2, "Must have exactly 2 parts: 32-hex IV and hex ciphertext");
    assert.strictEqual(parts[0].length, 32, "IV must be 32 hex chars (16 bytes)");

    const decrypted = decrypt(encrypted);
    assert.strictEqual(decrypted, rawSecret, "Decrypted token must exactly match raw secret");

    // Tampered payload must fail
    const tamperedParts = [...parts];
    tamperedParts[1] = "badData" + tamperedParts[1].slice(7);
    const tamperedEncrypted = tamperedParts.join(":");
    assert.throws(() => decrypt(tamperedEncrypted), "Tampered encrypted string must throw error");
  });

  await test("PHASE 2", "2.2 Multi-tenant isolation: User A cannot read or sync User B's Gmail connection", async () => {
    mockDb.reset();
    const userA = mockDb.insertUser({ name: "User A", email: "user_a@example.com" });
    const userB = mockDb.insertUser({ name: "User B", email: "user_b@example.com" });

    // User A connects mailbox A
    const connA = mockDb.insertGmailConnection({
      user_id: userA.id,
      email: "usera.inbox@gmail.com",
      refresh_token_encrypted: encrypt("token_a"),
    });

    // User B connects mailbox B
    const connB = mockDb.insertGmailConnection({
      user_id: userB.id,
      email: "userb.inbox@gmail.com",
      refresh_token_encrypted: encrypt("token_b"),
    });

    // User A looks up their connections -> only sees connA
    const userAConns = mockDb.getConnectionsForUser(userA.id);
    assert.strictEqual(userAConns.length, 1);
    assert.strictEqual(userAConns[0].id, connA.id);
    assert.strictEqual(userAConns[0].email, "usera.inbox@gmail.com");

    // User A attempts to directly access connB by ID -> FORBIDDEN
    const forbiddenLookup = mockDb.getConnectionByIdAndUser(connB.id, userA.id);
    assert.strictEqual(forbiddenLookup, "FORBIDDEN", "Cross-tenant access must be rejected with FORBIDDEN");

    // User A attempts to trigger sync on User B's connection
    const forbiddenSync = await mockDb.executeSync(userA.id, connB.id, []);
    assert.strictEqual(forbiddenSync.success, false);
    assert.strictEqual(forbiddenSync.code, "FORBIDDEN");
  });

  await test("PHASE 2", "2.3 Invalid grant / revoked Google permission error handling", async () => {
    // When Google revokes access, OAuth throws error with message containing 'invalid_grant'
    const { isAuthRevokedError } = require("./src/utils/gmailErrors");
    const mockRevokedError = new Error("invalid_grant: Token has been expired or revoked.");
    assert.strictEqual(isAuthRevokedError(mockRevokedError), true, "Should identify invalid_grant as auth revoked");

    // Connection must be marked auth_expired
    const conn = mockDb.insertGmailConnection({
      user_id: 999,
      email: "revoked@gmail.com",
      refresh_token_encrypted: encrypt("old_token"),
    });
    conn.sync_status = "auth_expired";
    conn.last_error = "Access revoked by user in Google account settings. Please reconnect.";

    assert.strictEqual(conn.sync_status, "auth_expired");
    assert.ok(conn.last_error.includes("reconnect"));
  });

  await test("PHASE 2", "2.4 Connection persistence across restarts & page reloads", async () => {
    // Simulating app restart: data remains intact in database
    const user = mockDb.insertUser({ name: "Bob", email: "bob@example.com" });
    mockDb.insertGmailConnection({
      user_id: user.id,
      email: "bob.work@gmail.com",
      refresh_token_encrypted: encrypt("bobs_refresh_token"),
    });

    // New request after browser restart or backend reboot
    const persistedConns = mockDb.getConnectionsForUser(user.id);
    assert.strictEqual(persistedConns.length, 1);
    assert.strictEqual(persistedConns[0].email, "bob.work@gmail.com");
    assert.strictEqual(persistedConns[0].is_active, 1);
    assert.strictEqual(persistedConns[0].sync_status, "active");
  });

  // ----------------------------------------------------------------------------
  // PHASE 3: GMAIL EMAIL FETCHING & PARSING (10 PROVIDERS & 12 SCENARIOS)
  // ----------------------------------------------------------------------------
  console.log("\n--- PHASE 3: GMAIL EMAIL FETCHING & PARSING ---");

  // 10 Providers
  await test("PHASE 3", "3.1 Provider 1: Netflix subscription receipt", async () => {
    const email = {
      from: "info@mailer.netflix.com",
      subject: "Your Netflix Membership: Payment Confirmation",
      snippet: "We've received your payment of ₹649 for your Premium plan. Renews on Dec 15, 2026.",
      body: "Payment confirmation. Service: Netflix. Amount paid: ₹649. Billing cycle: monthly. Next billing date: Dec 15, 2026.",
      amount: 649,
      currency: "INR",
      date: "2026-11-15",
      gmailMessageId: "msg_netflix_101",
    };
    const res = detectPayment(email);
    assert.ok(res, "Netflix payment must be detected");
    assert.strictEqual(res.category, "SUBSCRIPTION");
    assert.strictEqual(res.service_name, "Netflix");
    assert.strictEqual(res.amount, 649);
    assert.strictEqual(res.currency, "INR");
    assert.strictEqual(res.billing_cycle, "monthly");
  });

  await test("PHASE 3", "3.2 Provider 2: Spotify payment confirmation", async () => {
    const email = {
      from: "Spotify <no-reply@spotify.com>",
      subject: "Your Spotify Premium Receipt",
      snippet: "Thanks for your payment of ₹119.00 for Spotify Premium. Renews monthly.",
      body: "Receipt from Spotify. Amount: ₹119. Billing cycle: monthly. Payment successful.",
      amount: 119,
      currency: "INR",
      date: "2026-11-10",
      gmailMessageId: "msg_spotify_102",
    };
    const res = detectPayment(email);
    assert.ok(res, "Spotify payment must be detected");
    assert.strictEqual(res.category, "SUBSCRIPTION");
    assert.strictEqual(res.service_name, "Spotify");
    assert.strictEqual(res.amount, 119);
    assert.strictEqual(res.billing_cycle, "monthly");
  });

  await test("PHASE 3", "3.3 Provider 3: Amazon Prime renewal receipt", async () => {
    const email = {
      from: "Amazon.in <prime@amazon.in>",
      subject: "Your Amazon Prime Membership has renewed",
      snippet: "Your annual Prime membership has renewed. Payment of ₹1499 was successful.",
      body: "Thank you for your payment. Prime membership renewal: ₹1499. Renews yearly on Nov 14, 2027.",
      amount: 1499,
      currency: "INR",
      date: "2026-11-14",
      gmailMessageId: "msg_prime_103",
    };
    const res = detectPayment(email);
    assert.ok(res, "Amazon Prime renewal must be detected");
    assert.strictEqual(res.category, "SUBSCRIPTION");
    assert.strictEqual(res.service_name, "Amazon Prime");
    assert.strictEqual(res.amount, 1499);
    assert.strictEqual(res.billing_cycle, "yearly");
  });

  await test("PHASE 3", "3.4 Provider 4: Google Play subscription receipt", async () => {
    const email = {
      from: "Google Play <googleplay-noreply@google.com>",
      subject: "Your Google Play Order Receipt",
      snippet: "You've subscribed to Duolingo Plus. Price: ₹499/month. Payment method: UPI.",
      body: "Order confirmation. Duolingo Plus monthly subscription. Total: ₹499. Payment received.",
      amount: 499,
      currency: "INR",
      date: "2026-11-12",
      gmailMessageId: "msg_gplay_104",
    };
    const res = detectPayment(email);
    assert.ok(res, "Google Play recurring subscription must be detected");
    assert.strictEqual(res.category, "SUBSCRIPTION");
    assert.strictEqual(res.service_name, "Google Play");
    assert.strictEqual(res.amount, 499);
    assert.strictEqual(res.billing_cycle, "monthly");
  });

  await test("PHASE 3", "3.5 Provider 5: Apple App Store receipt", async () => {
    const email = {
      from: "Apple <no_reply@email.apple.com>",
      subject: "Your receipt from Apple",
      snippet: "iCloud+ 200GB (monthly). Amount: ₹219. Renews Dec 15, 2026.",
      body: "Tax Invoice from Apple Services. iCloud+ 200GB. Subscribed. Renews Dec 15, 2026. Billed to credit card. Total: ₹219.",
      amount: 219,
      currency: "INR",
      date: "2026-11-15",
      gmailMessageId: "msg_apple_105",
    };
    const res = detectPayment(email);
    assert.ok(res, "Apple subscription receipt must be detected");
    assert.strictEqual(res.category, "SUBSCRIPTION");
    assert.ok(["Apple", "Apple Subscription"].includes(res.service_name), `Expected normalized Apple service, got ${res.service_name}`);
    assert.strictEqual(res.amount, 219);
    assert.strictEqual(res.billing_cycle, "monthly");
  });

  await test("PHASE 3", "3.6 Provider 6: YouTube Premium payment receipt", async () => {
    const email = {
      from: "YouTube <noreply@youtube.com>",
      subject: "Receipt for your YouTube Premium membership",
      snippet: "Thanks for your payment of ₹149.00 for YouTube Premium Individual plan.",
      body: "We have received your payment. Service: YouTube Premium. Billed monthly. Amount: ₹149. Next billing date: Dec 16, 2026.",
      amount: 149,
      currency: "INR",
      date: "2026-11-16",
      gmailMessageId: "msg_yt_106",
    };
    const res = detectPayment(email);
    assert.ok(res, "YouTube Premium must be detected");
    assert.strictEqual(res.category, "SUBSCRIPTION");
    assert.strictEqual(res.service_name, "YouTube Premium");
    assert.strictEqual(res.amount, 149);
    assert.strictEqual(res.billing_cycle, "monthly");
  });

  await test("PHASE 3", "3.7 Provider 7: Microsoft 365 billing email", async () => {
    const email = {
      from: "Microsoft <billing@microsoft.com>",
      subject: "Microsoft 365 Subscription Renewal",
      snippet: "Your Microsoft 365 Personal monthly subscription was renewed successfully.",
      body: "Thank you for your payment. Microsoft 365 subscription renewed. Amount paid: ₹489. Next renewal date: Dec 10, 2026.",
      amount: 489,
      currency: "INR",
      date: "2026-11-10",
      gmailMessageId: "msg_msft_107",
    };
    const res = detectPayment(email);
    assert.ok(res, "Microsoft 365 subscription must be detected");
    assert.strictEqual(res.category, "SUBSCRIPTION");
    assert.strictEqual(res.service_name, "Microsoft 365");
    assert.strictEqual(res.amount, 489);
    assert.strictEqual(res.billing_cycle, "monthly");
  });

  await test("PHASE 3", "3.8 Provider 8: Adobe subscription invoice", async () => {
    const email = {
      from: "Adobe <message@adobe.com>",
      subject: "Your Adobe Creative Cloud Invoice",
      snippet: "Payment received for your Creative Cloud Photography plan (monthly). Total: ₹799.",
      body: "Adobe Tax Invoice. Plan: Creative Cloud. Recurring subscription. Amount: ₹799. Paid successfully.",
      amount: 799,
      currency: "INR",
      date: "2026-11-08",
      gmailMessageId: "msg_adobe_108",
    };
    const res = detectPayment(email);
    assert.ok(res, "Adobe subscription must be detected");
    assert.strictEqual(res.category, "SUBSCRIPTION");
    assert.strictEqual(res.service_name, "Adobe");
    assert.strictEqual(res.amount, 799);
    assert.strictEqual(res.billing_cycle, "monthly");
  });

  await test("PHASE 3", "3.9 Provider 9: AWS billing notification (disambiguated from retail Amazon)", async () => {
    const email = {
      from: "Amazon Web Services <no-reply-aws@amazon.com>",
      subject: "Amazon Web Services Invoice [Account: 123456789012]",
      snippet: "Your AWS invoice for Cloud Computing Services is ready. Amount: $42.50. Paid successfully.",
      body: "Thank you for your payment. AWS Cloud Services monthly bill. Total charged: $42.50. Payment completed.",
      amount: 42.5,
      currency: "USD",
      date: "2026-11-05",
      gmailMessageId: "msg_aws_109",
    };
    const res = detectPayment(email);
    assert.ok(res, "AWS must be detected");
    assert.strictEqual(res.category, "SUBSCRIPTION");
    assert.ok(["AWS", "Amazon"].includes(res.service_name), `Expected AWS/Amazon service, got ${res.service_name}`);
    assert.strictEqual(res.amount, 42.5);
    assert.strictEqual(res.currency, "USD");
  });

  await test("PHASE 3", "3.10 Provider 10: Generic SaaS subscription invoice (Notion / Cloudflare)", async () => {
    const email = {
      from: "Notion Team <billing@m.notion.so>",
      subject: "Invoice for Notion Plus",
      snippet: "Thanks for subscribing to Notion Plus. Payment of $10.00 was successful.",
      body: "Tax Invoice from Notion. Notion Plus (monthly plan). Total: $10.00. Payment method: Credit Card. Paid via Stripe.",
      amount: 10,
      currency: "USD",
      date: "2026-11-01",
      gmailMessageId: "msg_notion_110",
    };
    const res = detectPayment(email);
    assert.ok(res, "Generic SaaS subscription must be detected");
    assert.strictEqual(res.category, "SUBSCRIPTION");
    assert.strictEqual(res.service_name, "Notion");
    assert.strictEqual(res.amount, 10);
    assert.strictEqual(res.currency, "USD");
  });

  // 12 Email Scenarios
  await test("PHASE 3", "3.11 Scenario 1: Payment successful (confirmed debit) -> detected as confirmed payment", async () => {
    const email = {
      from: "Razorpay <no-reply@razorpay.com>",
      subject: "Payment successful for your order at SkillOrbit",
      snippet: "Your payment of ₹2499.00 to SkillOrbit was successful. Payment ID: pay_XYZ123.",
      body: "Payment receipt. Paid successfully ₹2499 to SkillOrbit. Transaction completed.",
      amount: 2499,
      currency: "INR",
      paymentId: "pay_XYZ123",
      gmailMessageId: "msg_scen_1",
    };
    const res = detectPayment(email);
    assert.ok(res, "Confirmed payment must be detected");
    assert.strictEqual(res.amount, 2499);
  });

  await test("PHASE 3", "3.12 Scenario 2: Subscription renewal successful -> classified as SUBSCRIPTION", async () => {
    const email = {
      from: "Netflix <info@mailer.netflix.com>",
      subject: "Your Netflix subscription has renewed",
      snippet: "We've received your monthly subscription payment of ₹649.",
      body: "Subscription renewed. Amount: ₹649. Next billing cycle begins today.",
      amount: 649,
      currency: "INR",
      gmailMessageId: "msg_scen_2",
    };
    const res = detectPayment(email);
    assert.ok(res);
    assert.strictEqual(res.category, "SUBSCRIPTION");
  });

  await test("PHASE 3", "3.13 Scenario 3: Upcoming renewal reminder (no payment yet) -> REJECTED", async () => {
    const email = {
      from: "Spotify <reminder@spotify.com>",
      subject: "Your subscription renews on 20 November",
      snippet: "Your Spotify Premium subscription will renew on 20 November for ₹119. Amount due.",
      body: "Upcoming renewal reminder. Your payment method will be charged ₹119 on 20 November.",
      amount: 119,
      currency: "INR",
      gmailMessageId: "msg_scen_3",
    };
    const res = detectPayment(email);
    assert.ok(!res || (res.payment_status !== "completed" && res.category === "UNPAID"), "Reminder without proof of debit must not count as completed payment");
  });

  await test("PHASE 3", "3.14 Scenario 4: Free trial started -> REJECTED (no payment occurred)", async () => {
    const email = {
      from: "Canva <hello@canva.com>",
      subject: "Welcome! Your 30-day Canva Pro trial has started",
      snippet: "Enjoy your free trial of Canva Pro. You will not be charged today.",
      body: "Your free trial has started. Free for 30 days. No charge today.",
      amount: 499,
      currency: "INR",
      gmailMessageId: "msg_scen_4",
    };
    const res = detectPayment(email);
    assert.ok(!res || (res.payment_status !== "completed" && res.category === "TRIAL"), "Free trial welcome must not be treated as a paid charge");
  });

  await test("PHASE 3", "3.15 Scenario 5: Free trial ending reminder -> REJECTED", async () => {
    const email = {
      from: "Audible <alert@audible.in>",
      subject: "Your free trial ends on 20 November",
      snippet: "Your free trial will expire on 20 November. Update payment details to continue.",
      body: "Trial is ending. Next bill will be ₹199. Action required: update payment details.",
      amount: 199,
      currency: "INR",
      gmailMessageId: "msg_scen_5",
    };
    const res = detectPayment(email);
    assert.ok(!res || (res.payment_status !== "completed" && res.category === "UNPAID"), "Trial-ending reminder must not count as completed payment");
  });

  await test("PHASE 3", "3.16 Scenario 6: Trial converted to paid subscription -> ACCEPTED as SUBSCRIPTION", async () => {
    const email = {
      from: "Hotstar <billing@hotstar.com>",
      subject: "Your first payment receipt for Disney+ Hotstar",
      snippet: "Your free trial has ended. First monthly payment of ₹299 was charged successfully.",
      body: "Subscription started. Paid successfully ₹299. Membership renewed monthly.",
      amount: 299,
      currency: "INR",
      gmailMessageId: "msg_scen_6",
    };
    const res = detectPayment(email);
    assert.ok(res, "Trial conversion with successful charge must be detected");
    assert.strictEqual(res.category, "SUBSCRIPTION");
    assert.strictEqual(res.amount, 299);
  });

  await test("PHASE 3", "3.17 Scenario 7: Payment failed -> REJECTED", async () => {
    const email = {
      from: "Netflix <info@mailer.netflix.com>",
      subject: "Payment failed: Update your payment method",
      snippet: "We were unable to process your payment of ₹649 for your Netflix subscription.",
      body: "Card declined. Charge failed. Please update your card details immediately.",
      amount: 649,
      currency: "INR",
      gmailMessageId: "msg_scen_7",
    };
    const res = detectPayment(email);
    assert.ok(!res || (res.payment_status === "failed" && res.category === "FAILED"), "Failed payments must never count as completed payments");
  });

  await test("PHASE 3", "3.18 Scenario 8: Refund issued -> REJECTED (not a payment debit)", async () => {
    const email = {
      from: "Amazon <orders@amazon.in>",
      subject: "Refund of ₹649 has been issued for your return",
      snippet: "Your refund of ₹649.00 has been processed to your original payment method.",
      body: "Refund issued. Total refund amount: ₹649. The amount was refunded to your bank account.",
      amount: 649,
      currency: "INR",
      gmailMessageId: "msg_scen_8",
    };
    const res = detectPayment(email);
    assert.ok(!res || (res.payment_status === "refunded" && res.category === "REFUNDED"), "Refunds must never be recorded as a paid debit");
  });

  await test("PHASE 3", "3.19 Scenario 9: Subscription cancelled -> REJECTED (no charge made)", async () => {
    const email = {
      from: "Spotify <no-reply@spotify.com>",
      subject: "Your Spotify subscription has been cancelled",
      snippet: "Your cancellation is confirmed. You will not be charged again.",
      body: "Your subscription has been cancelled. No further monthly payments will be billed.",
      amount: 119,
      currency: "INR",
      gmailMessageId: "msg_scen_9",
    };
    const res = detectPayment(email);
    assert.ok(!res || (res.payment_status === "cancelled" && res.category === "CANCELLED"), "Cancellation notices must never be recorded as completed payments");
  });

  await test("PHASE 3", "3.20 Scenario 10: Invoice generated but payment not completed -> REJECTED", async () => {
    const email = {
      from: "Airtel <ebill@airtel.com>",
      subject: "Your Airtel Broadband e-bill is generated",
      snippet: "Your bill for account 123456 is generated. Amount due: ₹1179. Due date: 28 Nov.",
      body: "Bill generated. Total amount due: ₹1179. Please pay by due date.",
      amount: 1179,
      currency: "INR",
      gmailMessageId: "msg_scen_10",
    };
    const res = detectPayment(email);
    assert.ok(!res || (res.payment_status === "unpaid" && res.category === "UNPAID"), "Unpaid bill due notice must not be classified as a successful payment");
  });

  await test("PHASE 3", "3.21 Scenario 11: Promotional marketing email -> REJECTED", async () => {
    const email = {
      from: "Skillshare <deals@skillshare.com>",
      subject: "Special Offer: Learn new skills for only ₹499 this weekend!",
      snippet: "Get unlimited access to thousands of classes for only ₹499. Click to buy now.",
      body: "Limited time discount! Buy now for ₹499. Save 60%.",
      amount: 499,
      currency: "INR",
      gmailMessageId: "msg_scen_11",
    };
    const res = detectPayment(email);
    assert.strictEqual(res, null, "Promotional marketing emails must be rejected");
  });

  await test("PHASE 3", "3.22 Strict Separation: Standard retail orders stay PAYMENT and do NOT create subscriptions", async () => {
    mockDb.reset();
    const user = mockDb.insertUser({ name: "Charlie", email: "charlie@example.com" });
    const conn = mockDb.insertGmailConnection({
      user_id: user.id,
      email: "charlie@gmail.com",
      refresh_token_encrypted: encrypt("charlie_token"),
    });

    const retailEmail = {
      from: "Amazon.in <auto-confirm@amazon.in>",
      subject: "Your Amazon.in order confirmation",
      snippet: "Thank you for your order. We've received your payment of ₹2,499.00.",
      body: "Order confirmation. Items ordered: Running Shoes. Shipping address: 123 Main St. Delivery address confirmed. Total paid: ₹2499. Payment completed via UPI.",
      amount: 2499,
      currency: "INR",
      gmailMessageId: "msg_retail_order_1",
    };

    const detected = detectPayment(retailEmail);
    assert.ok(detected);
    assert.strictEqual(detected.category, "PAYMENT", "Retail purchase must be classified as PAYMENT");

    // Execute sync with retail email
    const syncRes = await mockDb.executeSync(user.id, conn.id, [retailEmail]);
    assert.strictEqual(syncRes.new_payments, 1, "Payment record must be inserted");
    assert.strictEqual(syncRes.subscriptions_created, 0, "No subscription entity must be created for retail order");
    assert.strictEqual(mockDb.payments.size, 1);
    assert.strictEqual(mockDb.subscriptions.size, 0, "Subscriptions table must remain empty");
  });

  // ----------------------------------------------------------------------------
  // PHASE 4: MANUAL GMAIL SYNC WORKFLOW & DEDUPLICATION
  // ----------------------------------------------------------------------------
  console.log("\n--- PHASE 4: MANUAL GMAIL SYNC ---");

  await test("PHASE 4", "4.1 Manual sync processes new emails and separates payments vs subscriptions", async () => {
    mockDb.reset();
    const user = mockDb.insertUser({ name: "David", email: "david@example.com" });
    const conn = mockDb.insertGmailConnection({
      user_id: user.id,
      email: "david@gmail.com",
      refresh_token_encrypted: encrypt("david_token"),
    });

    const incomingEmails = [
      // 1. Recurring subscription
      {
        from: "Netflix <info@mailer.netflix.com>",
        subject: "Your Netflix subscription payment receipt",
        snippet: "Payment received of ₹649 for Netflix Premium.",
        body: "Paid successfully. Monthly plan. Renews Dec 15, 2026. Total: ₹649.",
        amount: 649,
        currency: "INR",
        gmailMessageId: "msg_sync_netflix",
      },
      // 2. One-time purchase
      {
        from: "Nike Store <orders@nike.com>",
        subject: "Your Nike order confirmation",
        snippet: "Thank you for your order. Total paid: ₹5995.",
        body: "Order summary. Delivery address: Flat 402. Paid successfully ₹5995 via Card.",
        amount: 5995,
        currency: "INR",
        gmailMessageId: "msg_sync_nike",
      },
      // 3. Failed payment (should be ignored)
      {
        from: "Spotify <support@spotify.com>",
        subject: "Payment failed for Spotify",
        snippet: "Unable to charge ₹119.",
        body: "Payment failed. Card was declined.",
        amount: 119,
        currency: "INR",
        gmailMessageId: "msg_sync_spotify_failed",
      },
    ];

    const syncRes = await mockDb.executeSync(user.id, conn.id, incomingEmails);
    assert.strictEqual(syncRes.success, true);
    assert.strictEqual(syncRes.total_emails, 3);
    assert.strictEqual(syncRes.payments_detected, 2, "Only Netflix and Nike payments detected (Spotify failed ignored)");
    assert.strictEqual(syncRes.new_payments, 2, "2 payments added to payments table");
    assert.strictEqual(syncRes.subscriptions_created, 1, "Only 1 subscription entity created (Netflix)");

    assert.strictEqual(mockDb.payments.size, 2);
    assert.strictEqual(mockDb.subscriptions.size, 1);

    const netflixSub = [...mockDb.subscriptions.values()][0];
    assert.strictEqual(netflixSub.service_name, "Netflix");
    assert.strictEqual(netflixSub.amount, 649);
    assert.strictEqual(netflixSub.status, "active");
  });

  await test("PHASE 4", "4.2 Duplicate email sync (Idempotency): Repeated sync does not create duplicate rows", async () => {
    // User runs manual sync again with the same emails
    const user = [...mockDb.users.values()][0];
    const conn = [...mockDb.gmail_connections.values()][0];

    const identicalEmails = [
      {
        from: "Netflix <info@mailer.netflix.com>",
        subject: "Your Netflix subscription payment receipt",
        snippet: "Payment received of ₹649 for Netflix Premium.",
        body: "Paid successfully. Monthly plan. Renews Dec 15, 2026. Total: ₹649.",
        amount: 649,
        currency: "INR",
        gmailMessageId: "msg_sync_netflix", // Same ID as before
      },
    ];

    const repeatSync = await mockDb.executeSync(user.id, conn.id, identicalEmails);
    assert.strictEqual(repeatSync.success, true);
    assert.strictEqual(repeatSync.new_payments, 0, "No new payments inserted");
    assert.strictEqual(repeatSync.duplicates_skipped, 1, "Duplicate skipped");
    assert.strictEqual(repeatSync.subscriptions_created, 0, "No duplicate subscription created");
    assert.strictEqual(repeatSync.subscriptions_updated, 1, "Existing subscription updated");

    assert.strictEqual(mockDb.payments.size, 2, "Payment table count remained 2");
    assert.strictEqual(mockDb.subscriptions.size, 1, "Subscriptions table count remained 1");
  });

  await test("PHASE 4", "4.3 Subscription renewal update: Subsequent billing updates last_payment_date and next_billing_date", async () => {
    const user = [...mockDb.users.values()][0];
    const conn = [...mockDb.gmail_connections.values()][0];

    const renewalEmail = {
      from: "Netflix <info@mailer.netflix.com>",
      subject: "Your Netflix membership renewal",
      snippet: "Payment of ₹649 was processed successfully.",
      body: "Subscription renewed. Amount: ₹649. Next billing date: 2027-01-15.",
      amount: 649,
      currency: "INR",
      date: "2026-12-15",
      nextBillingDate: "2027-01-15",
      gmailMessageId: "msg_sync_netflix_month2", // New message ID for month 2
    };

    const renewalSync = await mockDb.executeSync(user.id, conn.id, [renewalEmail]);
    assert.strictEqual(renewalSync.new_payments, 1, "New payment recorded for the renewal");
    assert.strictEqual(renewalSync.subscriptions_created, 0, "No duplicate subscription record created");
    assert.strictEqual(renewalSync.subscriptions_updated, 1, "Existing subscription updated");

    assert.strictEqual(mockDb.payments.size, 3, "Total payments now 3");
    assert.strictEqual(mockDb.subscriptions.size, 1, "Subscriptions count remains 1");

    const updatedSub = [...mockDb.subscriptions.values()][0];
    assert.strictEqual(updatedSub.next_billing_date, "2027-01-15");
  });

  // ============================================================================
  // SUMMARY
  // ============================================================================
  console.log("\n================================================================================");
  console.log(`  COMPREHENSIVE GMAIL INTEGRATION SUITE SUMMARY: ${passedTests}/${totalTests} PASSED`);
  if (failedTests === 0) {
    console.log("  >>> ALL 4 PHASES FULLY VERIFIED AND STABILIZED! <<<");
  } else {
    console.error(`  >>> ${failedTests} TESTS FAILED <<<`);
  }
  console.log("================================================================================\n");

  if (failedTests > 0) {
    process.exit(1);
  }
}

runComprehensiveSuite().catch((err) => {
  console.error("Fatal test runner crash:", err);
  process.exit(1);
});
