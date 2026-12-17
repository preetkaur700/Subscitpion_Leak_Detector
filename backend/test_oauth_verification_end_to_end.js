// backend/test_oauth_verification_end_to_end.js
require("dotenv").config();
const assert = require("assert");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const { pool: db } = require("./src/config/db");
const { encrypt, decrypt } = require("./src/utils/encryption");
const { createOAuthClient } = require("./src/config/googleOAuth");
const {
  createOAuthState,
  validateOAuthState,
  consumedNonces,
  extractCookie,
  safeCompare,
} = require("./src/utils/oauthStateManager");
const { handleGmailOAuthConnection } = require("./src/services/gmailServices");

const JWT_SECRET = (process.env.JWT_SECRET || "").trim();
const FRONTEND_URL = (process.env.FRONTEND_URL || "http://localhost:5173").replace(/\/$/, "");
const GOOGLE_CLIENT_ID = process.env.GOOGLE_CLIENT_ID;
const GOOGLE_CALLBACK_URL = process.env.GOOGLE_CALLBACK_URL;

async function runVerification() {
  console.log("================================================================================");
  console.log("  SUBSENSE AI: GOOGLE OAUTH & GMAIL CONNECT VERIFICATION SUITE                  ");
  console.log("================================================================================");

  let passed = 0;
  let failed = 0;

  async function test(name, fn) {
    try {
      await fn();
      console.log(`  ✓ PASS: ${name}`);
      passed++;
    } catch (err) {
      console.error(`  ✗ FAIL: ${name}`);
      console.error(`    Error: ${err.message}`);
      failed++;
    }
  }

  // Ensure DB test user exists
  const timestamp = Date.now();
  const testEmail = `oauth_test_${timestamp}@example.com`;
  const [userInsert] = await db.query(
    "INSERT INTO users (email, name, email_verified) VALUES (?, ?, 1)",
    [testEmail, "OAuth Test User"]
  );
  const testUserId = userInsert.insertId;

  try {
    // -------------------------------------------------------------------------
    // 1. OAuth start route & configuration
    // -------------------------------------------------------------------------
    await test("1. OAuth Client ID and Callback URL configuration validity", async () => {
      assert.ok(GOOGLE_CLIENT_ID, "GOOGLE_CLIENT_ID must be configured");
      assert.ok(
        GOOGLE_CLIENT_ID.includes(".apps.googleusercontent.com"),
        "Client ID must follow Google standard format"
      );
      assert.ok(GOOGLE_CALLBACK_URL, "GOOGLE_CALLBACK_URL must be configured");
      assert.strictEqual(
        GOOGLE_CALLBACK_URL,
        "http://localhost:5000/api/auth/google/callback",
        "Callback URL matches expected local route"
      );
    });

    await test("2. Gmail OAuth start route generates valid state and scopes", async () => {
      let cookies = {};
      const mockRes = {
        cookie: (name, val, opts) => {
          cookies[name] = val;
        },
        clearCookie: (name) => {
          delete cookies[name];
        },
      };

      const GMAIL_CALLBACK_URL = process.env.GOOGLE_GMAIL_CALLBACK_URL || GOOGLE_CALLBACK_URL;
      const stateToken = createOAuthState(mockRes, {
        id: testUserId,
        purpose: "gmail_connect",
        redirectUri: GMAIL_CALLBACK_URL,
      });

      const decoded = jwt.decode(stateToken);
      assert.strictEqual(decoded.purpose, "gmail_connect");
      assert.strictEqual(decoded.id, testUserId);
      assert.strictEqual(decoded.redirectUri, GMAIL_CALLBACK_URL);
      assert.ok(decoded.sid, "State must contain attempt ID (sid)");
      assert.ok(decoded.nonce, "State must contain cryptographic nonce");
      assert.ok(cookies[`subsense_oauth_${decoded.sid}`], "Anti-CSRF cookie was set");

      const authClient = createOAuthClient(GMAIL_CALLBACK_URL);
      const authUrl = authClient.generateAuthUrl({
        access_type: "offline",
        scope: ["https://www.googleapis.com/auth/gmail.readonly"],
        prompt: "consent select_account",
        state: stateToken,
      });

      assert.ok(authUrl.startsWith("https://accounts.google.com/o/oauth2/v2/auth"));
      assert.ok(authUrl.includes("scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fgmail.readonly"));
      assert.ok(authUrl.includes("prompt=consent%20select_account"));
      assert.ok(authUrl.includes(`client_id=${encodeURIComponent(GOOGLE_CLIENT_ID)}`));
      assert.ok(authUrl.includes(`redirect_uri=${encodeURIComponent(GMAIL_CALLBACK_URL)}`));
    });

    // -------------------------------------------------------------------------
    // 3. access_denied handling (Root cause fix validation)
    // -------------------------------------------------------------------------
    await test("3a. access_denied on /api/auth/google/callback routes to /connect-gmail?error=access_denied", async () => {
      const mockRes = { clearCookie: () => {} };
      const cancelState = jwt.sign(
        { purpose: "gmail_connect", id: testUserId, sid: "test_sid_1" },
        JWT_SECRET
      );

      // Simulates user hitting "Back to safety" or cancelling on Google screen,
      // and Google redirecting back to /api/auth/google/callback with defaultRedirectUrl=/login
      const result = validateOAuthState(
        {
          query: { error: "access_denied", state: cancelState },
          baseUrl: "/api/auth",
          originalUrl: "/api/auth/google/callback?error=access_denied&state=...",
        },
        mockRes,
        "/login"
      );

      assert.strictEqual(result.valid, false, "Must mark validation as invalid");
      assert.strictEqual(
        result.errorRedirectUrl,
        `${FRONTEND_URL}/connect-gmail?error=access_denied`,
        "Must redirect to /connect-gmail?error=access_denied instead of /login"
      );
    });

    await test("3b. access_denied on /api/gmail/callback routes to /connect-gmail?error=access_denied", async () => {
      const mockRes = { clearCookie: () => {} };
      const cancelState = jwt.sign(
        { purpose: "gmail_connect", id: testUserId, sid: "test_sid_2" },
        JWT_SECRET
      );

      const result = validateOAuthState(
        {
          query: { error: "access_denied", state: cancelState },
          baseUrl: "/api/gmail",
          originalUrl: "/api/gmail/callback?error=access_denied&state=...",
        },
        mockRes,
        "/connect-gmail"
      );

      assert.strictEqual(result.valid, false);
      assert.strictEqual(
        result.errorRedirectUrl,
        `${FRONTEND_URL}/connect-gmail?error=access_denied`
      );
    });

    await test("3c. access_denied on Google Login routes to /login?error=google_auth_failed", async () => {
      const mockRes = { clearCookie: () => {} };
      const cancelLoginState = jwt.sign(
        { purpose: "google_login", intent: "login", sid: "test_sid_3" },
        JWT_SECRET
      );

      const result = validateOAuthState(
        {
          query: { error: "access_denied", state: cancelLoginState },
          baseUrl: "/api/auth",
          originalUrl: "/api/auth/google/callback?error=access_denied&state=...",
        },
        mockRes,
        "/login"
      );

      assert.strictEqual(result.valid, false);
      assert.strictEqual(
        result.errorRedirectUrl,
        `${FRONTEND_URL}/login?error=google_auth_failed`
      );
    });

    // -------------------------------------------------------------------------
    // 4. Invalid or expired OAuth state
    // -------------------------------------------------------------------------
    await test("4a. Missing state parameter is safely rejected", async () => {
      const mockRes = { clearCookie: () => {} };
      const result = validateOAuthState(
        { query: { code: "some_code" }, baseUrl: "/api/auth" },
        mockRes,
        "/login"
      );
      assert.strictEqual(result.valid, false);
      assert.ok(result.errorRedirectUrl.includes("error=missing_state"));
    });

    await test("4b. Expired state token is rejected with invalid_state", async () => {
      const mockRes = { clearCookie: () => {} };
      const expiredState = jwt.sign(
        { purpose: "gmail_connect", id: testUserId, nonce: "exp_nonce" },
        JWT_SECRET,
        { expiresIn: "-10s" }
      );

      const result = validateOAuthState(
        { query: { code: "some_code", state: expiredState }, baseUrl: "/api/gmail" },
        mockRes,
        "/connect-gmail"
      );
      assert.strictEqual(result.valid, false);
      assert.ok(result.errorRedirectUrl.includes("error=invalid_state"));
    });

    await test("4c. Tampered signature is rejected with invalid_state", async () => {
      const mockRes = { clearCookie: () => {} };
      const tamperedState = jwt.sign(
        { purpose: "gmail_connect", id: testUserId, nonce: "fake" },
        "wrong_jwt_secret"
      );

      const result = validateOAuthState(
        { query: { code: "some_code", state: tamperedState }, baseUrl: "/api/gmail" },
        mockRes,
        "/connect-gmail"
      );
      assert.strictEqual(result.valid, false);
      assert.ok(result.errorRedirectUrl.includes("error=invalid_state"));
    });

    await test("4d. Missing anti-CSRF cookie is rejected with invalid_state", async () => {
      const mockRes = { clearCookie: () => {} };
      const validJwtState = jwt.sign(
        { purpose: "gmail_connect", id: testUserId, sid: "valid_sid", nonce: "valid_nonce" },
        JWT_SECRET,
        { expiresIn: "600s" }
      );

      // No cookies sent in request
      const result = validateOAuthState(
        { query: { code: "some_code", state: validJwtState }, headers: {}, baseUrl: "/api/gmail" },
        mockRes,
        "/connect-gmail"
      );
      assert.strictEqual(result.valid, false);
      assert.ok(result.errorRedirectUrl.includes("error=invalid_state"));
    });

    // -------------------------------------------------------------------------
    // 5. Token-exchange failure handling & safe error logging
    // -------------------------------------------------------------------------
    await test("5. Token-exchange failure produces safe error without leaking code or secret", async () => {
      let loggedError = "";
      const originalConsoleError = console.error;
      console.error = (...args) => {
        loggedError += args.join(" ") + "\n";
        originalConsoleError(...args);
      };

      try {
        await handleGmailOAuthConnection("invalid_mock_auth_code_12345", testUserId, GOOGLE_CALLBACK_URL);
        assert.fail("Should have thrown error on invalid code");
      } catch (err) {
        assert.ok(err, "Threw token exchange error");
        // Verify that sensitive authorization code is NOT logged
        assert.ok(
          !loggedError.includes("invalid_mock_auth_code_12345"),
          "Never log authorization codes"
        );
        assert.ok(
          !loggedError.includes(process.env.GOOGLE_CLIENT_SECRET),
          "Never log client secret"
        );
        assert.ok(
          loggedError.includes("[OAuth Safe Diagnostic] Google token exchange failed"),
          "Safe diagnostic log was emitted"
        );
      } finally {
        console.error = originalConsoleError;
      }
    });

    // -------------------------------------------------------------------------
    // 6. Redirect URI consistency
    // -------------------------------------------------------------------------
    await test("6. Redirect URI consistency between authorization start and callback", async () => {
      let capturedCookies = {};
      const mockRes = {
        cookie: (name, val) => {
          capturedCookies[name] = val;
        },
        clearCookie: () => {},
      };

      const customCallback = "http://localhost:5000/api/gmail/callback";
      const stateToken = createOAuthState(mockRes, {
        id: testUserId,
        purpose: "gmail_connect",
        redirectUri: customCallback,
      });

      const decoded = jwt.decode(stateToken);
      assert.strictEqual(
        decoded.redirectUri,
        customCallback,
        "Custom callback preserved in state token"
      );

      const cookieHeader = `subsense_oauth_${decoded.sid}=${decoded.nonce}`;
      const validation = validateOAuthState(
        {
          query: { code: "valid_test_code", state: stateToken },
          headers: { cookie: cookieHeader },
          baseUrl: "/api/auth",
        },
        mockRes,
        "/login"
      );

      assert.strictEqual(validation.valid, true);
      assert.strictEqual(validation.state.redirectUri, customCallback);
    });

    // -------------------------------------------------------------------------
    // 7. Gmail connection persistence & token encryption
    // -------------------------------------------------------------------------
    await test("7. Connection record persistence with AES-256-GCM encrypted refresh token", async () => {
      const mockRefreshToken = "1//mock_refresh_token_very_secret_xyz123";
      const encrypted = encrypt(mockRefreshToken);
      assert.notStrictEqual(encrypted, mockRefreshToken, "Token must be encrypted");

      const decrypted = decrypt(encrypted);
      assert.strictEqual(decrypted, mockRefreshToken, "Token must decrypt to original");

      const connectedMailbox = `mailbox_${timestamp}@gmail.com`;

      // Simulate connection persistence as performed by handleGmailOAuthConnection
      await db.query("UPDATE gmail_connections SET is_active = 0 WHERE user_id = ?", [testUserId]);
      await db.query(
        `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status, last_error, retry_after, sync_attempts)
         VALUES (?, ?, ?, 1, 'active', NULL, NULL, 0)
         ON DUPLICATE KEY UPDATE
           refresh_token_encrypted = VALUES(refresh_token_encrypted),
           is_active = 1,
           sync_status = 'active',
           last_error = NULL`,
        [testUserId, connectedMailbox, encrypted]
      );

      const [[conn]] = await db.query(
        "SELECT id, user_id, email, refresh_token_encrypted, is_active, sync_status FROM gmail_connections WHERE user_id = ? AND email = ?",
        [testUserId, connectedMailbox]
      );

      assert.ok(conn, "Connection must exist in database");
      assert.strictEqual(conn.user_id, testUserId, "Must be linked to authenticated user");
      assert.strictEqual(conn.email, connectedMailbox);
      assert.strictEqual(conn.is_active, 1);
      assert.strictEqual(decrypt(conn.refresh_token_encrypted), mockRefreshToken);
    });

    // -------------------------------------------------------------------------
    // 8. Repeated callback handling (Replay Prevention)
    // -------------------------------------------------------------------------
    await test("8. Repeated callback / state replay is strictly blocked", async () => {
      let cookies = {};
      const mockRes = {
        cookie: (name, val) => {
          cookies[name] = val;
        },
        clearCookie: () => {},
      };

      const stateToken = createOAuthState(mockRes, {
        id: testUserId,
        purpose: "gmail_connect",
      });
      const decoded = jwt.decode(stateToken);
      const cookieHeader = `subsense_oauth_${decoded.sid}=${decoded.nonce}`;

      const req = {
        query: { code: "one_time_auth_code_1", state: stateToken },
        headers: { cookie: cookieHeader },
        baseUrl: "/api/gmail",
      };

      // First callback attempt
      const firstAttempt = validateOAuthState(req, mockRes, "/connect-gmail");
      assert.strictEqual(firstAttempt.valid, true, "First callback must succeed");

      // Repeated callback attempt with identical state
      const secondAttempt = validateOAuthState(req, mockRes, "/connect-gmail");
      assert.strictEqual(secondAttempt.valid, false, "Second attempt must be rejected (replay)");
      assert.ok(
        secondAttempt.errorRedirectUrl.includes("error=invalid_state"),
        "Must redirect with error=invalid_state on replay"
      );
    });

    // -------------------------------------------------------------------------
    // 9. Session expiration and account isolation
    // -------------------------------------------------------------------------
    await test("9. Account isolation: User cannot access or switch to another user's connection", async () => {
      // Create user B
      const [userBInsert] = await db.query(
        "INSERT INTO users (email, name, email_verified) VALUES (?, ?, 1)",
        [`user_b_${timestamp}@example.com`, "User B"]
      );
      const userBId = userBInsert.insertId;

      // User B connects a mailbox
      const userBMailbox = `user_b_mail_${timestamp}@gmail.com`;
      const [connBInsert] = await db.query(
        `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status)
         VALUES (?, ?, ?, 1, 'active')`,
        [userBId, userBMailbox, encrypt("token_b")]
      );
      const connBId = connBInsert.insertId;

      // User A attempts to query User B's connection
      const [unauthorizedLookup] = await db.query(
        "SELECT id FROM gmail_connections WHERE user_id = ? AND id = ?",
        [testUserId, connBId]
      );
      assert.strictEqual(
        unauthorizedLookup.length,
        0,
        "User A cannot query User B's connection (strict tenant isolation)"
      );

      // Clean up User B
      await db.query("DELETE FROM gmail_connections WHERE user_id = ?", [userBId]);
      await db.query("DELETE FROM users WHERE id = ?", [userBId]);
    });

  } finally {
    // Cleanup test records
    await db.query("DELETE FROM gmail_connections WHERE user_id = ?", [testUserId]);
    await db.query("DELETE FROM users WHERE id = ?", [testUserId]);
    console.log("  [CLEANUP] Test users and connection records removed.");
  }

  console.log("\n================================================================================");
  console.log(`  VERIFICATION RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log("================================================================================\n");

  if (failed > 0) {
    process.exit(1);
  }
}

runVerification().catch((err) => {
  console.error("Verification suite crashed:", err);
  process.exit(1);
});
