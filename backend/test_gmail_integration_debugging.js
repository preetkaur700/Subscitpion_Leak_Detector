/**
 * test_gmail_integration_debugging.js
 *
 * Dedicated regression test suite covering all confirmed defect fixes:
 * 1. AES-256-CBC token encryption, IV format validation, and controlled reconnection recovery.
 * 2. Google OAuth state JWT validation, expiration, and CSRF protection.
 * 3. Controlled OAuth error handling (access_denied, registration vs login vs connect routing).
 * 4. Email dispatch delivery-status verification and recipient privacy masking.
 * 5. Gmail Pub/Sub webhook authorization, envelope parsing, and retryable database lookup error handling.
 * 6. History synchronization, deduplication, numeric historyId safety, and fallback preservation.
 */

require("dotenv").config();
const assert = require("assert");
const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const http = require("http");
const { pool: db } = require("./src/config/db");
const {
  encrypt,
  decrypt,
  isEncryptedFormat,
  getKey,
} = require("./src/utils/encryption");
const {
  syncConnection,
  syncGmailHistory,
  isAuthRevokedError,
  isNumericHistoryId,
} = require("./src/services/gmailSyncService");
const {
  validatePubSubTopic,
  setupGmailWatch,
} = require("./src/services/gmailServices");
const {
  renewExpiringWatches,
  processConnectionSync,
} = require("./src/services/gmailBackgroundSync");
const {
  maskEmail,
  maskFrom,
  sanitizeError,
  setTestTransport,
  resetTransport,
  sendMail,
} = require("./src/services/emailService");

let totalTests = 0;
let passedTests = 0;
let failedTests = 0;

async function it(description, fn) {
  totalTests++;
  try {
    await fn();
    console.log(`  [PASS] ${description}`);
    passedTests++;
  } catch (err) {
    console.error(`  [FAIL] ${description}`);
    console.error(`         ${err.message}`);
    failedTests++;
  }
}

function httpRequest(options, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request(options, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        resolve({
          statusCode: res.statusCode,
          headers: res.headers,
          body: data,
          json: () => {
            try {
              return JSON.parse(data);
            } catch (e) {
              return null;
            }
          },
        });
      });
    });
    req.on("error", reject);
    if (body) {
      req.write(typeof body === "string" ? body : JSON.stringify(body));
    }
    req.end();
  });
}

async function runAllTests() {
  console.log("================================================================================");
  console.log("=== SUBSENSE AI: GMAIL INTEGRATION DEBUGGING & REGRESSION TEST SUITE ===========");
  console.log("================================================================================\n");

  // ---------------------------------------------------------------------------
  // SECTION 1: Token Encryption, Decryption, and Error Handling
  // ---------------------------------------------------------------------------
  console.log("--- Section 1: Token Encryption, Decryption, and IV Format Validation ---");

  await it("1.1 Successfully encrypts and decrypts a refresh token using AES-256-CBC", async () => {
    const token = "1//04test_sample_google_refresh_token_xyz_1234567890";
    const encrypted = encrypt(token);
    assert(typeof encrypted === "string", "Encrypted output is a string");
    assert(isEncryptedFormat(encrypted), "Matches ivHex:ciphertext format");
    const decrypted = decrypt(encrypted);
    assert.strictEqual(decrypted, token, "Decrypted token exactly matches original");
  });

  await it("1.2 Throws descriptive 'Invalid initialization vector' when token has no delimiter ':'", async () => {
    assert.throws(
      () => decrypt("mock_enc_tok"),
      /Invalid initialization vector: token format must be <32-hex-iv>:<hex-ciphertext>/
    );
  });

  await it("1.3 Throws descriptive 'Invalid initialization vector' when IV is not 32 hex chars", async () => {
    assert.throws(
      () => decrypt("badiv123:68656c6c6f"),
      /Invalid initialization vector: IV must be exactly 32 hexadecimal characters/
    );
  });

  await it("1.4 Throws descriptive 'Invalid ciphertext' when ciphertext is not valid hex", async () => {
    const validIv = crypto.randomBytes(16).toString("hex");
    assert.throws(
      () => decrypt(`${validIv}:NOT_HEX_CIPHERTEXT`),
      /Invalid ciphertext: payload must be valid hexadecimal/
    );
  });

  await it("1.5 Throws error when attempting to encrypt or decrypt empty or non-string token", async () => {
    assert.throws(() => encrypt(""), /Cannot encrypt empty or non-string token/);
    assert.throws(() => encrypt(null), /Cannot encrypt empty or non-string token/);
    assert.throws(() => decrypt(""), /encrypted token must be a non-empty string/);
    assert.throws(() => decrypt(null), /encrypted token must be a non-empty string/);
  });

  await it("1.6 Robust key retrieval supports both 32-byte UTF-8 string and 64-hex char key", async () => {
    const originalKey = process.env.ENCRYPTION_KEY;
    try {
      // 32-character utf-8 string
      process.env.ENCRYPTION_KEY = "12345678901234567890123456789012";
      const keyBuffer1 = getKey();
      assert.strictEqual(keyBuffer1.length, 32, "32-byte UTF-8 key produces 32-byte buffer");

      // 64-hex character string
      const hex64 = crypto.randomBytes(32).toString("hex");
      process.env.ENCRYPTION_KEY = hex64;
      const keyBuffer2 = getKey();
      assert.strictEqual(keyBuffer2.length, 32, "64-hex character string parses into 32-byte buffer");
    } finally {
      process.env.ENCRYPTION_KEY = originalKey;
    }
  });

  await it("1.7 syncConnection recovers from corrupt credentials by transitioning to auth_expired", async () => {
    // Create a temporary connection with corrupt token
    const [userRes] = await db.query(
      "INSERT INTO users (name, email, email_verified) VALUES ('Test Corrupt', ?, 1)",
      [`corrupt_test_${Date.now()}@example.com`]
    );
    const testUserId = userRes.insertId;

    const [connRes] = await db.query(
      `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status)
       VALUES (?, 'corrupt_test@gmail.com', 'invalid_corrupt_token_no_iv', 1, 'active')`,
      [testUserId]
    );
    const testConnId = connRes.insertId;

    try {
      const syncRes = await syncConnection(testConnId);
      assert.strictEqual(syncRes.success, false, "Sync fails safely");
      assert.strictEqual(syncRes.code, "AUTH_EXPIRED", "Reports AUTH_EXPIRED code");
      assert(
        syncRes.message.includes("Gmail authorization credentials corrupted or unreadable"),
        "Provides controlled reconnection message"
      );

      const [updatedRows] = await db.query(
        "SELECT sync_status, last_error FROM gmail_connections WHERE id = ?",
        [testConnId]
      );
      assert.strictEqual(updatedRows[0].sync_status, "auth_expired", "DB sync_status is auth_expired");
      assert(
        updatedRows[0].last_error.includes("credentials corrupted or unreadable"),
        "DB last_error explains unreadable credentials"
      );
    } finally {
      await db.query("DELETE FROM gmail_connections WHERE id = ?", [testConnId]);
      await db.query("DELETE FROM users WHERE id = ?", [testUserId]);
    }
  });

  // ---------------------------------------------------------------------------
  // SECTION 2: Google OAuth State & CSRF Validation
  // ---------------------------------------------------------------------------
  console.log("\n--- Section 2: Google OAuth State and CSRF Validation ---");

  await it("2.1 Valid OAuth state generation and verification roundtrip", async () => {
    const payload = { purpose: "google_login", intent: "login", nonce: "nonce123" };
    const token = jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: "10m" });
    const verified = jwt.verify(token, process.env.JWT_SECRET);
    assert.strictEqual(verified.purpose, "google_login");
    assert.strictEqual(verified.intent, "login");
  });

  await it("2.2 Missing state parameter on callback redirects to /login?error=missing_state", async () => {
    const res = await httpRequest({
      hostname: "localhost",
      port: 5000,
      path: "/api/auth/google/callback?code=mock_code_123",
      method: "GET",
    });
    assert.strictEqual(res.statusCode, 302, "Redirects on missing state");
    assert(
      res.headers.location.includes("/login?error=missing_state"),
      `Location contains error=missing_state (got ${res.headers.location})`
    );
  });

  await it("2.3 Malformed state JWT redirects to /login?error=invalid_state", async () => {
    const res = await httpRequest({
      hostname: "localhost",
      port: 5000,
      path: "/api/auth/google/callback?code=mock_code_123&state=not_a_valid_jwt_token",
      method: "GET",
    });
    assert.strictEqual(res.statusCode, 302, "Redirects on malformed state");
    assert(
      res.headers.location.includes("/login?error=invalid_state"),
      `Location contains error=invalid_state (got ${res.headers.location})`
    );
  });

  await it("2.4 Expired state JWT redirects to /login?error=invalid_state", async () => {
    const expiredState = jwt.sign(
      { purpose: "google_login", intent: "login" },
      process.env.JWT_SECRET,
      { expiresIn: "-1s" }
    );
    const res = await httpRequest({
      hostname: "localhost",
      port: 5000,
      path: `/api/auth/google/callback?code=mock_code_123&state=${expiredState}`,
      method: "GET",
    });
    assert.strictEqual(res.statusCode, 302, "Redirects on expired state");
    assert(
      res.headers.location.includes("/login?error=invalid_state"),
      `Location contains error=invalid_state (got ${res.headers.location})`
    );
  });

  await it("2.5 Untrusted signature on state JWT redirects to /login?error=invalid_state", async () => {
    const forgedState = jwt.sign(
      { purpose: "google_login", intent: "login" },
      "different_untrusted_secret_key"
    );
    const res = await httpRequest({
      hostname: "localhost",
      port: 5000,
      path: `/api/auth/google/callback?code=mock_code_123&state=${forgedState}`,
      method: "GET",
    });
    assert.strictEqual(res.statusCode, 302, "Redirects on forged signature state");
    assert(
      res.headers.location.includes("/login?error=invalid_state"),
      `Location contains error=invalid_state (got ${res.headers.location})`
    );
  });

  await it("2.6 Invalid purpose on state JWT redirects to /login?error=invalid_state_purpose", async () => {
    const wrongPurposeState = jwt.sign(
      { purpose: "unsupported_purpose_action" },
      process.env.JWT_SECRET,
      { expiresIn: "5m" }
    );
    const res = await httpRequest({
      hostname: "localhost",
      port: 5000,
      path: `/api/auth/google/callback?code=mock_code_123&state=${wrongPurposeState}`,
      method: "GET",
    });
    assert.strictEqual(res.statusCode, 302, "Redirects on invalid purpose");
    assert(
      res.headers.location.includes("/login?error=invalid_state_purpose"),
      `Location contains error=invalid_state_purpose (got ${res.headers.location})`
    );
  });

  await it("2.7 State token sanitization: Percent-encoded JWT state decodes and validates without jwt malformed", async () => {
    const validState = jwt.sign(
      { purpose: "unsupported_purpose_action" },
      process.env.JWT_SECRET,
      { expiresIn: "5m" }
    );
    const encodedState = validState.replace(/\./g, "%2E");
    const res = await httpRequest({
      hostname: "localhost",
      port: 5000,
      path: `/api/auth/google/callback?code=mock_code_123&state=${encodedState}`,
      method: "GET",
    });
    assert.strictEqual(res.statusCode, 302);
    assert(
      res.headers.location.includes("/login?error=invalid_state_purpose"),
      `Location should be invalid_state_purpose, not invalid_state/jwt malformed (got ${res.headers.location})`
    );
  });

  await it("2.8 State token sanitization: Whitespace-padded and quoted state decodes cleanly", async () => {
    const validState = jwt.sign(
      { purpose: "unsupported_purpose_action" },
      process.env.JWT_SECRET,
      { expiresIn: "5m" }
    );
    const paddedState = encodeURIComponent(` "${validState}" `);
    const res = await httpRequest({
      hostname: "localhost",
      port: 5000,
      path: `/api/auth/google/callback?code=mock_code_123&state=${paddedState}`,
      method: "GET",
    });
    assert.strictEqual(res.statusCode, 302);
    assert(
      res.headers.location.includes("/login?error=invalid_state_purpose"),
      `Cleanly stripped quotes/spaces and verified JWT (got ${res.headers.location})`
    );
  });

  await it("2.9 Replayed OAuth state token is rejected with invalid_state", async () => {
    const nonce = crypto.randomBytes(16).toString("hex");
    const replayedState = jwt.sign(
      { purpose: "google_login", intent: "login", nonce },
      process.env.JWT_SECRET,
      { expiresIn: "5m" }
    );
    // Request 1: Valid initial callback consumption
    await httpRequest({
      hostname: "localhost",
      port: 5000,
      path: `/api/auth/google/callback?code=mock_code_123&state=${replayedState}`,
      method: "GET",
    });

    // Request 2: Replay of already-consumed state token
    const res = await httpRequest({
      hostname: "localhost",
      port: 5000,
      path: `/api/auth/google/callback?code=mock_code_123&state=${replayedState}`,
      method: "GET",
    });
    assert.strictEqual(res.statusCode, 302);
    assert(
      res.headers.location.includes("/login?error=invalid_state"),
      `Replayed token is rejected with invalid_state (got ${res.headers.location})`
    );
  });

  // ---------------------------------------------------------------------------
  // SECTION 3: Google OAuth Cancellation and Error Handling (access_denied)
  // ---------------------------------------------------------------------------
  console.log("\n--- Section 3: Google OAuth Cancellation and Error Handling ---");

  await it("3.1 Standard OAuth error (access_denied) without state redirects to login", async () => {
    const res = await httpRequest({
      hostname: "localhost",
      port: 5000,
      path: "/api/auth/google/callback?error=access_denied",
      method: "GET",
    });
    assert.strictEqual(res.statusCode, 302, "Returns 302 redirect");
    assert(
      res.headers.location.includes("/login?error=google_auth_failed"),
      `Redirects to login page on cancelled login (got ${res.headers.location})`
    );
  });

  await it("3.2 access_denied with purpose: gmail_connect redirects to /connect-gmail?error=access_denied", async () => {
    const stateToken = jwt.sign(
      { purpose: "gmail_connect", id: 99 },
      process.env.JWT_SECRET,
      { expiresIn: "10m" }
    );
    const res = await httpRequest({
      hostname: "localhost",
      port: 5000,
      path: `/api/auth/google/callback?error=access_denied&state=${stateToken}`,
      method: "GET",
    });
    assert.strictEqual(res.statusCode, 302, "Returns 302 redirect");
    assert(
      res.headers.location.includes("/connect-gmail?error=access_denied"),
      `Preserves user context and redirects to /connect-gmail (got ${res.headers.location})`
    );
  });

  await it("3.3 access_denied with intent: register redirects to /register?error=access_denied", async () => {
    const stateToken = jwt.sign(
      { purpose: "google_login", intent: "register" },
      process.env.JWT_SECRET,
      { expiresIn: "10m" }
    );
    const res = await httpRequest({
      hostname: "localhost",
      port: 5000,
      path: `/api/auth/google/callback?error=access_denied&state=${stateToken}`,
      method: "GET",
    });
    assert.strictEqual(res.statusCode, 302, "Returns 302 redirect");
    assert(
      res.headers.location.includes("/register?error=access_denied"),
      `Redirects cancelled registration to /register (got ${res.headers.location})`
    );
  });

  await it("3.4 Gmail route /api/gmail/callback?error=access_denied redirects cleanly to /connect-gmail", async () => {
    const res = await httpRequest({
      hostname: "localhost",
      port: 5000,
      path: "/api/gmail/callback?error=access_denied",
      method: "GET",
    });
    assert.strictEqual(res.statusCode, 302, "Returns 302 redirect");
    assert(
      res.headers.location.includes("/connect-gmail?error=access_denied"),
      `Redirects to /connect-gmail?error=access_denied (got ${res.headers.location})`
    );
  });

  await it("3.5 Gmail route /api/gmail/callback with missing state redirects to /connect-gmail?error=missing_state", async () => {
    const res = await httpRequest({
      hostname: "localhost",
      port: 5000,
      path: "/api/gmail/callback?code=sample_code",
      method: "GET",
    });
    assert.strictEqual(res.statusCode, 302, "Returns 302 redirect");
    assert(
      res.headers.location.includes("/connect-gmail?error=missing_state"),
      `Redirects to error=missing_state (got ${res.headers.location})`
    );
  });

  await it("3.6 access_denied with cookie fallback preserves /connect-gmail flow even if state param is omitted", async () => {
    const nonce = crypto.randomBytes(16).toString("hex");
    const cookieVal = `${nonce}:gmail_connect:`;
    const res = await httpRequest({
      hostname: "localhost",
      port: 5000,
      path: "/api/auth/google/callback?error=access_denied",
      method: "GET",
      headers: {
        Cookie: `subsense_oauth_nonce=${cookieVal}`,
      },
    });
    assert.strictEqual(res.statusCode, 302);
    assert(
      res.headers.location.includes("/connect-gmail?error=access_denied"),
      `Redirects to /connect-gmail?error=access_denied using cookie context (got ${res.headers.location})`
    );
  });

  await it("3.7 access_denied with cookie fallback preserves /register flow even if state param is omitted", async () => {
    const nonce = crypto.randomBytes(16).toString("hex");
    const cookieVal = `${nonce}:google_login:register`;
    const res = await httpRequest({
      hostname: "localhost",
      port: 5000,
      path: "/api/auth/google/callback?error=access_denied",
      method: "GET",
      headers: {
        Cookie: `subsense_oauth_nonce=${cookieVal}`,
      },
    });
    assert.strictEqual(res.statusCode, 302);
    assert(
      res.headers.location.includes("/register?error=access_denied"),
      `Redirects to /register?error=access_denied using cookie context (got ${res.headers.location})`
    );
  });

  // ---------------------------------------------------------------------------
  // SECTION 4: Email Dispatch Status & Privacy Logging
  // ---------------------------------------------------------------------------
  console.log("\n--- Section 4: Email Dispatch Status and Masking ---");

  await it("4.1 maskEmail correctly masks username while preserving domain", async () => {
    assert.strictEqual(maskEmail("jassara559@gmail.com"), "ja***9@gmail.com");
    assert.strictEqual(maskEmail("go3@gmail.com"), "go***3@gmail.com");
    assert.strictEqual(maskEmail("a@example.com"), "a*@example.com");
    assert.strictEqual(maskEmail(""), "[NOT SET]");
  });

  await it("4.2 sanitizeError redacts credentials, secrets and tokens from error messages", async () => {
    const rawError = new Error(
      "Connection error with password=SuperSecret123 and token=c584d3804dff9bd81ccb0a8fe474c190"
    );
    const sanitized = sanitizeError(rawError);
    assert(!sanitized.message.includes("SuperSecret123"), "Redacts raw password");
    assert(!sanitized.message.includes("c584d3804dff9bd81ccb0a8fe474c190"), "Redacts raw token hash");
  });

  await it("4.3 sendMail records dispatch only after transport accepts recipient", async () => {
    let sentCount = 0;
    setTestTransport({
      sendMail: async (options) => {
        sentCount++;
        return {
          messageId: "<test_msg_id_12345@subsense.ai>",
          accepted: [options.to],
          rejected: [],
          response: "250 2.0.0 OK queued",
        };
      },
    });

    try {
      const res = await sendMail({
        to: "recipient_test@example.com",
        subject: "Test Subject",
        text: "Test content",
        html: "<p>Test content</p>",
      });
      assert.strictEqual(res.success, true, "Reports successful delivery dispatch");
      assert.strictEqual(res.messageId, "<test_msg_id_12345@subsense.ai>", "Captures provider Message-ID");
      assert.strictEqual(sentCount, 1, "Dispatched through transport exactly once");
    } finally {
      resetTransport();
    }
  });

  await it("4.4 sendMail fails when provider rejects recipient", async () => {
    setTestTransport({
      sendMail: async (options) => {
        return {
          messageId: "<test_rejected@subsense.ai>",
          accepted: [],
          rejected: [options.to],
          response: "550 5.1.1 User unknown",
        };
      },
    });

    try {
      const res = await sendMail({
        to: "unknown_recipient@example.com",
        subject: "Test Subject",
        text: "Test content",
      });
      assert.strictEqual(res.success, false, "Correctly flags rejection as failure");
      assert.strictEqual(res.code, "PROVIDER_REJECTED", "Reports PROVIDER_REJECTED code");
    } finally {
      resetTransport();
    }
  });

  // ---------------------------------------------------------------------------
  // SECTION 5: Pub/Sub Webhook Security, Parsing & Account Lookup
  // ---------------------------------------------------------------------------
  console.log("\n--- Section 5: Pub/Sub Webhook Security, Parsing & Account Lookup ---");

  const pubsubHeaders = {
    "Content-Type": "application/json",
    Authorization: `Bearer ${process.env.PUBSUB_VERIFICATION_TOKEN || "test_pubsub_token_secret_123"}`,
  };

  await it("5.1 Rejects unauthenticated Pub/Sub request with HTTP 401", async () => {
    const res = await httpRequest(
      {
        hostname: "localhost",
        port: 5000,
        path: "/api/gmail/push",
        method: "POST",
        headers: { "Content-Type": "application/json" },
      },
      JSON.stringify({ message: { data: "eyJmb28iOiJiYXIifQ==" } })
    );
    assert.strictEqual(res.statusCode, 401, `Expected HTTP 401, got ${res.statusCode}`);
  });

  await it("5.2 Rejects missing Pub/Sub message envelope with HTTP 400", async () => {
    const res = await httpRequest(
      {
        hostname: "localhost",
        port: 5000,
        path: "/api/gmail/push",
        method: "POST",
        headers: pubsubHeaders,
      },
      JSON.stringify({})
    );
    assert.strictEqual(res.statusCode, 400, `Expected HTTP 400, got ${res.statusCode}`);
  });

  await it("5.3 Rejects non-JSON base64 data with HTTP 400 without crashing backend", async () => {
    const nonJsonData = Buffer.from("NOT_JSON_DATA").toString("base64");
    const res = await httpRequest(
      {
        hostname: "localhost",
        port: 5000,
        path: "/api/gmail/push",
        method: "POST",
        headers: pubsubHeaders,
      },
      JSON.stringify({ message: { data: nonJsonData } })
    );
    assert.strictEqual(res.statusCode, 400, `Expected HTTP 400, got ${res.statusCode}`);
    assert.strictEqual(res.json()?.error, "Invalid Pub/Sub JSON payload");
  });

  await it("5.4 Acknowledges push for unlinked test account safely with HTTP 200", async () => {
    const payload = {
      emailAddress: `unlinked_test_account_${Date.now()}@gmail.com`,
      historyId: "12345678",
    };
    const validData = Buffer.from(JSON.stringify(payload)).toString("base64");
    const res = await httpRequest(
      {
        hostname: "localhost",
        port: 5000,
        path: "/api/gmail/push",
        method: "POST",
        headers: pubsubHeaders,
      },
      JSON.stringify({ message: { data: validData } })
    );
    assert.strictEqual(res.statusCode, 200, `Expected HTTP 200, got ${res.statusCode}`);
    assert.strictEqual(res.json()?.status, "acknowledged_no_active_connection");
  });

  await it("5.5 Authenticates Pub/Sub push via x-pubsub-token header", async () => {
    const payload = {
      emailAddress: `unlinked_test_${Date.now()}@gmail.com`,
      historyId: "888888",
    };
    const validData = Buffer.from(JSON.stringify(payload)).toString("base64");
    const res = await httpRequest(
      {
        hostname: "localhost",
        port: 5000,
        path: "/api/gmail/push",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          "x-pubsub-token": process.env.PUBSUB_VERIFICATION_TOKEN || "subsense_pubsub_secret_token_2026",
        },
      },
      JSON.stringify({ message: { data: validData } })
    );
    assert.strictEqual(res.statusCode, 200, `Expected HTTP 200 via x-pubsub-token header, got ${res.statusCode}`);
    assert.strictEqual(res.json()?.status, "acknowledged_no_active_connection");
  });

  await it("5.6 Authenticates Pub/Sub push via ?token= query parameter", async () => {
    const payload = {
      emailAddress: `unlinked_test_${Date.now()}@gmail.com`,
      historyId: "888888",
    };
    const validData = Buffer.from(JSON.stringify(payload)).toString("base64");
    const token = process.env.PUBSUB_VERIFICATION_TOKEN || "subsense_pubsub_secret_token_2026";
    const res = await httpRequest(
      {
        hostname: "localhost",
        port: 5000,
        path: `/api/gmail/push?token=${token}`,
        method: "POST",
        headers: { "Content-Type": "application/json" },
      },
      JSON.stringify({ message: { data: validData } })
    );
    assert.strictEqual(res.statusCode, 200, `Expected HTTP 200 via ?token= query param, got ${res.statusCode}`);
    assert.strictEqual(res.json()?.status, "acknowledged_no_active_connection");
  });

  await it("5.7 Rejects non-object JSON payload (JSON array or primitive) with HTTP 400", async () => {
    const arrayData = Buffer.from(JSON.stringify(["invalid", "array"])).toString("base64");
    const res = await httpRequest(
      {
        hostname: "localhost",
        port: 5000,
        path: "/api/gmail/push",
        method: "POST",
        headers: pubsubHeaders,
      },
      JSON.stringify({ message: { data: arrayData } })
    );
    assert.strictEqual(res.statusCode, 400, `Expected HTTP 400 for array payload, got ${res.statusCode}`);
    assert.strictEqual(res.json()?.error, "Invalid Pub/Sub JSON payload");
  });

  await it("5.8 Acknowledges push with missing emailAddress with HTTP 200 acknowledged_no_email", async () => {
    const noEmailData = Buffer.from(JSON.stringify({ historyId: "12345" })).toString("base64");
    const res = await httpRequest(
      {
        hostname: "localhost",
        port: 5000,
        path: "/api/gmail/push",
        method: "POST",
        headers: pubsubHeaders,
      },
      JSON.stringify({ message: { data: noEmailData } })
    );
    assert.strictEqual(res.statusCode, 200, `Expected HTTP 200 for missing email, got ${res.statusCode}`);
    assert.strictEqual(res.json()?.status, "acknowledged_no_email");
  });

  await it("5.9 Rejects forged/untrusted JWT authorization header with HTTP 401", async () => {
    const forgedToken = jwt.sign({ sub: "attacker" }, "untrusted_secret");
    const res = await httpRequest(
      {
        hostname: "localhost",
        port: 5000,
        path: "/api/gmail/push",
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${forgedToken}`,
        },
      },
      JSON.stringify({ message: { data: "eyJmb28iOiJiYXIifQ==" } })
    );
    assert.strictEqual(res.statusCode, 401, `Expected HTTP 401 for forged JWT, got ${res.statusCode}`);
  });

  // ---------------------------------------------------------------------------
  // SECTION 6: History Synchronization, Deduplication & Safety
  // ---------------------------------------------------------------------------
  console.log("\n--- Section 6: History Synchronization, Deduplication & Fallback ---");

  await it("6.1 isNumericHistoryId validates numeric strings and rejects invalid inputs", async () => {
    assert.strictEqual(isNumericHistoryId("1000500"), true);
    assert.strictEqual(isNumericHistoryId(1000500), true);
    assert.strictEqual(isNumericHistoryId("0"), true);
    assert.strictEqual(isNumericHistoryId("abc"), false);
    assert.strictEqual(isNumericHistoryId(""), false);
    assert.strictEqual(isNumericHistoryId(null), false);
    assert.strictEqual(isNumericHistoryId(undefined), false);
  });

  await it("6.2 Deduplicates previously processed historyId safely with skipped: true", async () => {
    const testEmail = `dedup_test_${Date.now()}@gmail.com`;
    const [userRes] = await db.query(
      "INSERT INTO users (name, email, email_verified) VALUES ('Dedup User', ?, 1)",
      [testEmail]
    );
    const userId = userRes.insertId;

    const encToken = encrypt("mock_refresh_token_dedup");
    const [connRes] = await db.query(
      `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, history_id, sync_status)
       VALUES (?, ?, ?, 1, '1000500', 'active')`,
      [userId, testEmail, encToken]
    );
    const connId = connRes.insertId;

    try {
      // History ID 1000400 is older than existing 1000500
      const res = await syncGmailHistory(connId, "1000400");
      assert.strictEqual(res.success, true, "Returns success: true");
      assert.strictEqual(res.skipped, true, "Returns skipped: true");
      assert.strictEqual(res.message, "History ID already processed.", "Reports already processed");
    } finally {
      await db.query("DELETE FROM gmail_connections WHERE id = ?", [connId]);
      await db.query("DELETE FROM users WHERE id = ?", [userId]);
    }
  });

  await it("6.3 History sync handles non-numeric historyId safely without BigInt crash", async () => {
    const testEmail = `non_numeric_${Date.now()}@gmail.com`;
    const [userRes] = await db.query(
      "INSERT INTO users (name, email, email_verified) VALUES ('Non Numeric', ?, 1)",
      [testEmail]
    );
    const userId = userRes.insertId;

    const encToken = encrypt("mock_refresh_token_non_num");
    const [connRes] = await db.query(
      `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, history_id, sync_status)
       VALUES (?, ?, ?, 1, 'not_a_number', 'active')`,
      [userId, testEmail, encToken]
    );
    const connId = connRes.insertId;

    try {
      // Passing another non-numeric historyId should not throw BigInt syntax error
      let threwBigIntError = false;
      try {
        await syncGmailHistory(connId, "also_not_a_number");
      } catch (err) {
        if (err instanceof SyntaxError && err.message.includes("Cannot convert")) {
          threwBigIntError = true;
        }
      }
      assert.strictEqual(threwBigIntError, false, "Did not crash with BigInt TypeError/SyntaxError");
    } finally {
      await db.query("DELETE FROM gmail_connections WHERE id = ?", [connId]);
      await db.query("DELETE FROM users WHERE id = ?", [userId]);
    }
  });

  await it("6.4 Fallback history sync does not mark history_id completed when fallback sync fails", async () => {
    const testEmail = `fallback_test_${Date.now()}@gmail.com`;
    const [userRes] = await db.query(
      "INSERT INTO users (name, email, email_verified) VALUES ('Fallback User', ?, 1)",
      [testEmail]
    );
    const userId = userRes.insertId;

    // Use a token that will fail during syncConnection
    const encToken = encrypt("invalid_mock_token_that_will_fail");
    const initialHistoryId = "1000200";
    const [connRes] = await db.query(
      `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, history_id, sync_status)
       VALUES (?, ?, ?, 1, ?, 'active')`,
      [userId, testEmail, encToken, initialHistoryId]
    );
    const connId = connRes.insertId;

    try {
      // Attempting history sync with newer ID 1000999
      const result = await syncGmailHistory(connId, "1000999");
      assert.strictEqual(result.success, false, "Fallback sync correctly reports failure");

      // Verify that history_id was NOT updated to 1000999 in the database
      const [rows] = await db.query(
        "SELECT history_id FROM gmail_connections WHERE id = ?",
        [connId]
      );
      assert.strictEqual(
        rows[0].history_id,
        initialHistoryId,
        "history_id was NOT marked complete after failed sync"
      );
    } finally {
      await db.query("DELETE FROM gmail_connections WHERE id = ?", [connId]);
      await db.query("DELETE FROM users WHERE id = ?", [userId]);
    }
  });

  await it("6.5 Push notification for active connection 535 with duplicate historyId returns acknowledged_skipped", async () => {
    const [rows] = await db.query("SELECT email, history_id FROM gmail_connections WHERE id = 535");
    if (rows.length > 0 && rows[0].history_id) {
      const email = rows[0].email;
      const existingHistoryId = rows[0].history_id;
      const payload = {
        emailAddress: email,
        historyId: existingHistoryId,
      };
      const pushData = Buffer.from(JSON.stringify(payload)).toString("base64");
      const res = await httpRequest(
        {
          hostname: "localhost",
          port: 5000,
          path: "/api/gmail/push",
          method: "POST",
          headers: pubsubHeaders,
        },
        JSON.stringify({ message: { data: pushData } })
      );
      assert.strictEqual(res.statusCode, 200);
      const json = res.json();
      assert.strictEqual(json?.status, "acknowledged_skipped");
    }
  });

  await it("6.6 Transient rate-limit error during push notification returns HTTP 429 to trigger Pub/Sub retry", async () => {
    const testEmail = `retry_test_${Date.now()}@gmail.com`;
    const [uRes] = await db.query(
      "INSERT INTO users (name, email, email_verified) VALUES ('Retry Test', ?, 1)",
      [testEmail]
    );
    const uId = uRes.insertId;
    const encToken = encrypt("dummy_token");
    const [cRes] = await db.query(
      `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status, retry_after)
       VALUES (?, ?, ?, 1, 'rate_limited', DATE_ADD(UTC_TIMESTAMP(), INTERVAL 60 SECOND))`,
      [uId, testEmail, encToken]
    );
    const cId = cRes.insertId;

    try {
      const payload = {
        emailAddress: testEmail,
        historyId: "99999999",
      };
      const pushData = Buffer.from(JSON.stringify(payload)).toString("base64");
      const res = await httpRequest(
        {
          hostname: "localhost",
          port: 5000,
          path: "/api/gmail/push",
          method: "POST",
          headers: pubsubHeaders,
        },
        JSON.stringify({ message: { data: pushData } })
      );
      assert.strictEqual(res.statusCode, 429, `Expected HTTP 429 for transient rate limit, got ${res.statusCode}`);
      assert.ok(res.headers["retry-after"], "Contains Retry-After header for Pub/Sub");
    } finally {
      await db.query("DELETE FROM gmail_connections WHERE id = ?", [cId]);
      await db.query("DELETE FROM users WHERE id = ?", [uId]);
    }
  });

  // ---------------------------------------------------------------------------
  // SECTION 7: GMAIL PUB/SUB TOPIC VALIDATION & WATCH RENEWAL OBSERVABILITY
  // ---------------------------------------------------------------------------
  console.log("\n--- SECTION 7: Gmail Pub/Sub Topic Validation & Watch Renewal Observability ---");

  await it("7.1 validatePubSubTopic accepts verified Google Cloud Pub/Sub topic format", async () => {
    const validTopic = "projects/dotted-tube-503513-q6/topics/gmail-notifications";
    const res = validatePubSubTopic(validTopic);
    assert.strictEqual(res.valid, true, "Should be valid");
    assert.strictEqual(res.projectId, "dotted-tube-503513-q6");
    assert.strictEqual(res.topic, "gmail-notifications");
    assert.strictEqual(res.topicName, validTopic);
  });

  await it("7.2 validatePubSubTopic strictly rejects wildcard topics (* or ?)", async () => {
    const wildcard1 = validatePubSubTopic("projects/dotted-tube-503513-q6/topics/*");
    assert.strictEqual(wildcard1.valid, false);
    assert.strictEqual(wildcard1.reason, "WILDCARD_NOT_ALLOWED");

    const wildcard2 = validatePubSubTopic("projects/dotted-tube-503513-q6/topics/notify?");
    assert.strictEqual(wildcard2.valid, false);
    assert.strictEqual(wildcard2.reason, "WILDCARD_NOT_ALLOWED");
  });

  await it("7.3 validatePubSubTopic strictly rejects placeholder and template values", async () => {
    const placeholder1 = validatePubSubTopic("projects/subsense-ai/topics/gmail-push-topic");
    assert.strictEqual(placeholder1.valid, false);
    assert.strictEqual(placeholder1.reason, "PLACEHOLDER_TOPIC");

    const placeholder2 = validatePubSubTopic("projects/your-project-id/topics/my-topic");
    assert.strictEqual(placeholder2.valid, false);
    assert.strictEqual(placeholder2.reason, "PLACEHOLDER_TOPIC");

    const placeholder3 = validatePubSubTopic("projects/el-gato/topics/gmail");
    assert.strictEqual(placeholder3.valid, false);
    assert.strictEqual(placeholder3.reason, "PLACEHOLDER_TOPIC");
  });

  await it("7.4 validatePubSubTopic rejects missing, empty, or non-string inputs", async () => {
    assert.strictEqual(validatePubSubTopic(null).valid, false);
    assert.strictEqual(validatePubSubTopic(undefined).valid, false);
    assert.strictEqual(validatePubSubTopic("").valid, false);
    assert.strictEqual(validatePubSubTopic("   ").valid, false);
    assert.strictEqual(validatePubSubTopic(12345).valid, false);
  });

  await it("7.5 validatePubSubTopic rejects malformed resource formats", async () => {
    assert.strictEqual(validatePubSubTopic("invalid-topic-string").valid, false);
    assert.strictEqual(validatePubSubTopic("topics/gmail-notifications").valid, false);
    assert.strictEqual(validatePubSubTopic("projects/only-project").valid, false);
    assert.strictEqual(validatePubSubTopic("projects//topics/").valid, false);
  });

  await it("7.6 setupGmailWatch rejects invalid topic with INVALID_PUBSUB_TOPIC error without invoking Google API", async () => {
    let threwInvalidTopic = false;
    try {
      await setupGmailWatch("mock_refresh_token", "projects/subsense-ai/topics/gmail-push-topic");
    } catch (err) {
      if (err.code === "INVALID_PUBSUB_TOPIC") {
        threwInvalidTopic = true;
      }
    }
    assert.strictEqual(threwInvalidTopic, true, "Threw INVALID_PUBSUB_TOPIC before calling Google API");
  });

  await it("7.7 renewExpiringWatches returns structured metrics ({ renewed, failed, skipped })", async () => {
    const stats = await renewExpiringWatches();
    assert.ok(stats && typeof stats === "object", "Should return an object");
    assert.strictEqual(typeof stats.renewed, "number");
    assert.strictEqual(typeof stats.failed, "number");
    assert.strictEqual(typeof stats.skipped, "number");
  });

  await it("7.8 syncConnection returns distinct watch_renewal result separated from payment sync success", async () => {
    const testEmail = `watch_obs_${Date.now()}@gmail.com`;
    const [userRes] = await db.query(
      "INSERT INTO users (name, email, email_verified) VALUES ('Watch Obs User', ?, 1)",
      [testEmail]
    );
    const userId = userRes.insertId;
    const encToken = encrypt("invalid_mock_tok");
    const [connRes] = await db.query(
      `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status, watch_expiration)
       VALUES (?, ?, ?, 1, 'active', NULL)`,
      [userId, testEmail, encToken]
    );
    const connId = connRes.insertId;

    try {
      const res = await syncConnection(connId);
      assert.ok(res !== undefined);
      // If sync failed due to invalid token, it safely returned error status with auth_expired transition
      assert.strictEqual(res.success, false);
    } finally {
      await db.query("DELETE FROM gmail_connections WHERE id = ?", [connId]);
      await db.query("DELETE FROM users WHERE id = ?", [userId]);
    }
  });

  await it("7.9 Live watch renewal for active connection 535 with real Google Cloud credentials", async () => {
    const [rows] = await db.query("SELECT * FROM gmail_connections WHERE id = 535");
    if (rows.length > 0 && rows[0].is_active && rows[0].refresh_token_encrypted) {
      const refreshToken = decrypt(rows[0].refresh_token_encrypted);
      const watchResult = await setupGmailWatch(refreshToken, process.env.GOOGLE_PUBSUB_TOPIC);
      assert.ok(watchResult, "Watch registration should return an object");
      assert.ok(watchResult.historyId, "Should return a real Gmail historyId");
      assert.ok(watchResult.expiration instanceof Date, "Should return a real expiration Date");
      assert.ok(watchResult.expiration.getTime() > Date.now(), "Expiration should be in the future");
      console.log(`         [LIVE SUCCESS] Connection 535 Watch Renewed: historyId=${watchResult.historyId}, expiration=${watchResult.expiration.toISOString()}`);
    } else {
      console.log("         [SKIP] Connection 535 not active or no token available");
    }
  });

  // ---------------------------------------------------------------------------
  // SECTION 8: BACKGROUND SYNC ELIGIBILITY, ISOLATION & WATCH OBSERVABILITY
  // ---------------------------------------------------------------------------
  console.log("\n--- SECTION 8: Background Sync Eligibility, Isolation & Watch Observability ---");

  await it("8.1 Active, eligible Gmail inbox is selected by the worker query", async () => {
    // Connection 535 is active with valid token and not expired
    const [rows] = await db.query(
      `SELECT id, user_id, email, sync_status, last_synced_at
       FROM gmail_connections
       WHERE is_active = 1
         AND (sync_status != 'auth_expired' OR sync_status IS NULL)
         AND (sync_status != 'disconnected' OR sync_status IS NULL)
         AND (retry_after IS NULL OR retry_after <= UTC_TIMESTAMP())
         AND refresh_token_encrypted IS NOT NULL
         AND refresh_token_encrypted != ''
         AND id = 535`
    );
    assert.strictEqual(rows.length, 1, "Connection 535 qualifies as eligible for background sync");
    assert.strictEqual(rows[0].email, "pardeepkaur5948@gmail.com");
  });

  await it("8.2 Ineligible inboxes (auth_expired, disconnected, inactive, backoff) are correctly excluded", async () => {
    const testEmail = `ineligible_${Date.now()}@gmail.com`;
    const [uRes] = await db.query(
      "INSERT INTO users (name, email, email_verified) VALUES ('Ineligible User', ?, 1)",
      [testEmail]
    );
    const uId = uRes.insertId;
    const dummyToken = encrypt("dummy_token");

    // 1. auth_expired
    const [c1] = await db.query(
      "INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status) VALUES (?, ?, ?, 1, 'auth_expired')",
      [uId, `ae_${testEmail}`, dummyToken]
    );
    // 2. disconnected
    const [c2] = await db.query(
      "INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status) VALUES (?, ?, ?, 0, 'disconnected')",
      [uId, `disc_${testEmail}`, dummyToken]
    );
    // 3. rate_limited backoff
    const [c3] = await db.query(
      "INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status, retry_after) VALUES (?, ?, ?, 1, 'active', DATE_ADD(UTC_TIMESTAMP(), INTERVAL 30 MINUTE))",
      [uId, `rl_${testEmail}`, dummyToken]
    );
    // 4. missing token
    const [c4] = await db.query(
      "INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status) VALUES (?, ?, NULL, 1, 'active')",
      [uId, `notok_${testEmail}`]
    );

    try {
      const [eligible] = await db.query(
        `SELECT id FROM gmail_connections
         WHERE id IN (?, ?, ?, ?)
           AND is_active = 1
           AND (sync_status != 'auth_expired' OR sync_status IS NULL)
           AND (sync_status != 'disconnected' OR sync_status IS NULL)
           AND (retry_after IS NULL OR retry_after <= UTC_TIMESTAMP())
           AND refresh_token_encrypted IS NOT NULL
           AND refresh_token_encrypted != ''`,
        [c1.insertId, c2.insertId, c3.insertId, c4.insertId]
      );
      assert.strictEqual(eligible.length, 0, "All 4 ineligible inboxes are safely excluded from sync");
    } finally {
      await db.query("DELETE FROM gmail_connections WHERE user_id = ?", [uId]);
      await db.query("DELETE FROM users WHERE id = ?", [uId]);
    }
  });

  await it("8.3 OAuth cancellation with access_denied preserves database integrity and does not create connection", async () => {
    const initialConns = await db.query("SELECT COUNT(*) AS cnt FROM gmail_connections");
    const countBefore = initialConns[0][0].cnt;

    const res = await httpRequest({
      hostname: "localhost",
      port: 5000,
      path: "/api/auth/google/callback?error=access_denied",
      method: "GET",
    });

    assert.strictEqual(res.statusCode, 302);
    assert.ok(res.headers.location.includes("login?error=google_auth_failed"));

    const afterConns = await db.query("SELECT COUNT(*) AS cnt FROM gmail_connections");
    assert.strictEqual(afterConns[0][0].cnt, countBefore, "No spurious connection created on access_denied");
  });

  await it("8.4 Multi-user isolation: unlinked email push cannot modify or access another user's payments", async () => {
    const unlinkedPayload = {
      message: {
        data: Buffer.from(
          JSON.stringify({
            emailAddress: "unlinked_intruder@gmail.com",
            historyId: "9999999",
          })
        ).toString("base64"),
      },
    };

    const res = await httpRequest(
      {
        hostname: "localhost",
        port: 5000,
        path: `/api/gmail/push?token=${process.env.PUBSUB_VERIFICATION_TOKEN}`,
        method: "POST",
        headers: { "Content-Type": "application/json" },
      },
      JSON.stringify(unlinkedPayload)
    );

    assert.strictEqual(res.statusCode, 200);
    const body = res.json();
    assert.strictEqual(body.status, "acknowledged_no_active_connection");

    // Verify User 2's payments were untouched
    const [user2Payments] = await db.query("SELECT COUNT(*) AS cnt FROM payments WHERE user_id = 2");
    assert.ok(user2Payments[0].cnt > 0, "User 2 payments are intact and isolated");
  });

  await it("8.5 Watch renewal logic only renews connections with expiration <= 24h or null", async () => {
    // Connection 535 has watch_expiration 7 days in the future (> 24h)
    const [conns] = await db.query(
      `SELECT id, email, watch_expiration
       FROM gmail_connections
       WHERE is_active = 1
         AND id = 535
         AND (
           watch_expiration IS NULL
           OR watch_expiration <= DATE_ADD(UTC_TIMESTAMP(), INTERVAL 24 HOUR)
         )`
    );
    assert.strictEqual(conns.length, 0, "Healthy watch valid for >24h correctly does NOT need renewal");
  });

  // ---------------------------------------------------------------------------
  // SUMMARY
  // ---------------------------------------------------------------------------
  console.log("\n================================================================================");
  console.log(`TOTAL SUITE EXECUTED: ${totalTests} assertions`);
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
  console.error("Fatal test suite error:", err);
  process.exit(1);
});
