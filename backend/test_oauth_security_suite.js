// test_oauth_security_suite.js
require('dotenv').config();
const assert = require('assert');
const jwt = require('jsonwebtoken');
const crypto = require('crypto');
const {
  createOAuthState,
  validateOAuthState,
  consumedNonces,
  extractCookie,
  safeCompare,
} = require('./src/utils/oauthStateManager');

async function it(title, fn) {
  try {
    await fn();
    console.log(`  ✓ PASS: ${title}`);
  } catch (err) {
    console.error(`  ✗ FAIL: ${title}`);
    console.error(`         ${err.message}`);
    throw err;
  }
}

async function runTestSuite() {
  console.log("================================================================================");
  console.log("  SUBSENSE AI: OAUTH SECURITY & CSRF VERIFICATION SUITE                        ");
  console.log("================================================================================\n");

  const JWT_SECRET = (process.env.JWT_SECRET || "").trim();

  // Test 1: Valid state and matching nonce
  await it("1. Valid state and matching nonce validates successfully", async () => {
    let capturedCookies = {};
    const mockRes = {
      cookie: (name, val, opts) => {
        capturedCookies[name] = val;
      },
      clearCookie: (name) => {
        delete capturedCookies[name];
      },
    };

    const stateToken = createOAuthState(mockRes, {
      purpose: "gmail_connect",
      id: 10500,
    });

    const cookieHeader = Object.entries(capturedCookies)
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");

    const req = {
      query: { code: "mock_auth_code_valid", state: stateToken },
      headers: { cookie: cookieHeader },
    };

    const result = validateOAuthState(req, mockRes, "/connect-gmail");
    assert.strictEqual(result.valid, true, "Validation must succeed");
    assert.strictEqual(result.code, "mock_auth_code_valid");
    assert.strictEqual(result.state.id, 10500);
    assert.strictEqual(result.state.purpose, "gmail_connect");
  });

  // Test 2: Missing cookie (potential CSRF)
  await it("2. Missing cookie is safely rejected as potential CSRF", async () => {
    const mockRes = {
      cookie: () => {},
      clearCookie: () => {},
    };

    const stateToken = createOAuthState(mockRes, {
      purpose: "google_login",
      intent: "login",
    });

    const reqWithoutCookie = {
      query: { code: "mock_auth_code_missing_cookie", state: stateToken },
      headers: {}, // No cookies!
    };

    const result = validateOAuthState(reqWithoutCookie, mockRes, "/login");
    assert.strictEqual(result.valid, false, "Must reject when cookie is missing");
    assert.ok(
      result.errorRedirectUrl.includes("error=invalid_state"),
      "Must redirect with error=invalid_state"
    );
  });

  // Test 3: Mismatched nonce (tampered / forged cookie)
  await it("3. Mismatched nonce is safely rejected with constant-time comparison", async () => {
    let capturedCookies = {};
    const mockRes = {
      cookie: (name, val) => {
        capturedCookies[name] = val;
      },
      clearCookie: () => {},
    };

    const stateToken = createOAuthState(mockRes, {
      purpose: "google_login",
      intent: "login",
    });

    // Forged cookie with different nonce
    const fakeNonce = crypto.randomBytes(16).toString("hex");
    const cookieHeader = `subsense_oauth_nonce=${fakeNonce}`;

    const req = {
      query: { code: "mock_auth_code_mismatch", state: stateToken },
      headers: { cookie: cookieHeader },
    };

    const result = validateOAuthState(req, mockRes, "/login");
    assert.strictEqual(result.valid, false, "Must reject mismatched nonce");
    assert.ok(
      result.errorRedirectUrl.includes("error=invalid_state"),
      "Must redirect with error=invalid_state"
    );
  });

  // Test 4: Expired or invalid JWT
  await it("4. Expired or malformed JWT is safely rejected", async () => {
    const mockRes = { clearCookie: () => {} };

    // Malformed token
    const malformedResult = validateOAuthState(
      { query: { code: "code", state: "malformed.state.token" }, headers: {} },
      mockRes,
      "/login"
    );
    assert.strictEqual(malformedResult.valid, false);
    assert.ok(malformedResult.errorRedirectUrl.includes("error=invalid_state"));

    // Expired token
    const expiredToken = jwt.sign(
      { purpose: "google_login", nonce: "exp", ts: Date.now() - 700000 },
      JWT_SECRET,
      { expiresIn: "-1s" }
    );
    const expiredResult = validateOAuthState(
      { query: { code: "code", state: expiredToken }, headers: {} },
      mockRes,
      "/login"
    );
    assert.strictEqual(expiredResult.valid, false);
    assert.ok(expiredResult.errorRedirectUrl.includes("error=invalid_state"));

    // Forged secret
    const forgedToken = jwt.sign(
      { purpose: "google_login", nonce: "forged" },
      "completely_wrong_secret"
    );
    const forgedResult = validateOAuthState(
      { query: { code: "code", state: forgedToken }, headers: {} },
      mockRes,
      "/login"
    );
    assert.strictEqual(forgedResult.valid, false);
    assert.ok(forgedResult.errorRedirectUrl.includes("error=invalid_state"));
  });

  // Test 5: OAuth cancellation (access_denied)
  await it("5. OAuth cancellation returns to friendly URL without code exchange", async () => {
    const mockRes = { clearCookie: () => {} };
    const cancelState = jwt.sign({ purpose: "gmail_connect", id: 10224 }, JWT_SECRET);

    // 5a. Gmail cancellation hitting /api/gmail/callback
    const cancelResultGmail = validateOAuthState(
      { query: { error: "access_denied", state: cancelState }, baseUrl: "/api/gmail" },
      mockRes,
      "/connect-gmail"
    );
    assert.strictEqual(cancelResultGmail.valid, false);
    assert.ok(
      cancelResultGmail.errorRedirectUrl.includes("/connect-gmail?error=access_denied"),
      `Redirects to /connect-gmail?error=access_denied (got ${cancelResultGmail.errorRedirectUrl})`
    );

    // 5b. Gmail cancellation arriving at /api/auth/google/callback (where defaultRedirect is /login)
    const cancelResultAuthRoute = validateOAuthState(
      { query: { error: "access_denied", state: cancelState }, baseUrl: "/api/auth", originalUrl: "/api/auth/google/callback" },
      mockRes,
      "/login"
    );
    assert.strictEqual(cancelResultAuthRoute.valid, false);
    assert.ok(
      cancelResultAuthRoute.errorRedirectUrl.includes("/connect-gmail?error=access_denied"),
      `Decoded purpose ensures redirect to /connect-gmail?error=access_denied even on /login default (got ${cancelResultAuthRoute.errorRedirectUrl})`
    );

    // 5c. Google sign-in cancellation
    const loginCancelState = jwt.sign({ purpose: "google_login", intent: "login" }, JWT_SECRET);
    const cancelResultLogin = validateOAuthState(
      { query: { error: "access_denied", state: loginCancelState }, baseUrl: "/api/auth" },
      mockRes,
      "/login"
    );
    assert.strictEqual(cancelResultLogin.valid, false);
    assert.ok(
      cancelResultLogin.errorRedirectUrl.includes("/login?error=google_auth_failed"),
      `Google login cancellation redirects to /login?error=google_auth_failed (got ${cancelResultLogin.errorRedirectUrl})`
    );

    // 5d. Google register cancellation
    const regCancelState = jwt.sign({ purpose: "google_login", intent: "register" }, JWT_SECRET);
    const cancelResultReg = validateOAuthState(
      { query: { error: "access_denied", state: regCancelState }, baseUrl: "/api/auth" },
      mockRes,
      "/login"
    );
    assert.strictEqual(cancelResultReg.valid, false);
    assert.ok(
      cancelResultReg.errorRedirectUrl.includes("/register?error=google_auth_failed"),
      `Google register cancellation redirects to /register?error=google_auth_failed (got ${cancelResultReg.errorRedirectUrl})`
    );
  });

  // Test 6: Multiple tabs / concurrent flows (per-attempt state isolation)
  await it("6. Multiple tabs / concurrent flows do not overwrite one another", async () => {
    let browserCookies = {};
    const mockRes = {
      cookie: (name, val) => {
        browserCookies[name] = val;
      },
      clearCookie: (name) => {
        delete browserCookies[name];
      },
    };

    // Tab 1: Initiates Gmail connect
    const stateTab1 = createOAuthState(mockRes, {
      purpose: "gmail_connect",
      id: 101,
    });
    const sidTab1 = jwt.decode(stateTab1).sid;
    assert.ok(browserCookies[`subsense_oauth_${sidTab1}`], "Tab 1 cookie set");

    // Tab 2: Concurrently initiates Google Login
    const stateTab2 = createOAuthState(mockRes, {
      purpose: "google_login",
      intent: "login",
    });
    const sidTab2 = jwt.decode(stateTab2).sid;
    assert.ok(browserCookies[`subsense_oauth_${sidTab2}`], "Tab 2 cookie set");

    // Both attempt cookies exist simultaneously in the browser!
    assert.notStrictEqual(sidTab1, sidTab2, "Attempt IDs must be distinct");
    assert.ok(browserCookies[`subsense_oauth_${sidTab1}`], "Tab 1 cookie still exists!");
    assert.ok(browserCookies[`subsense_oauth_${sidTab2}`], "Tab 2 cookie exists!");

    const fullCookieHeader = Object.entries(browserCookies)
      .map(([k, v]) => `${k}=${v}`)
      .join("; ");

    // Callback Tab 1 completes
    const reqTab1 = {
      query: { code: "code_tab_1", state: stateTab1 },
      headers: { cookie: fullCookieHeader },
    };
    const valTab1 = validateOAuthState(reqTab1, mockRes, "/connect-gmail");
    assert.strictEqual(valTab1.valid, true, "Tab 1 validates successfully");
    assert.strictEqual(valTab1.state.sid, sidTab1);

    // Callback Tab 2 completes afterwards
    const reqTab2 = {
      query: { code: "code_tab_2", state: stateTab2 },
      headers: { cookie: fullCookieHeader },
    };
    const valTab2 = validateOAuthState(reqTab2, mockRes, "/login");
    assert.strictEqual(valTab2.valid, true, "Tab 2 validates successfully despite concurrent flows");
    assert.strictEqual(valTab2.state.sid, sidTab2);
  });

  // Test 7: Express URL-encoded cookie on localhost
  await it("7. Express URL-encoded cookies (%3A or quotes) decode safely", async () => {
    let captured = {};
    const mockRes = {
      cookie: (name, val) => {
        captured[name] = val;
      },
      clearCookie: () => {},
    };

    const stateToken = createOAuthState(mockRes, {
      purpose: "gmail_connect",
      id: 999,
    });
    const decoded = jwt.decode(stateToken);

    // Simulate Express encoding (e.g. colons or quotes)
    const encodedCookieHeader = `subsense_oauth_${decoded.sid}=${encodeURIComponent(decoded.nonce)}%3Agmail_connect%3A; subsense_oauth_nonce=${encodeURIComponent(decoded.nonce)}`;

    const req = {
      query: { code: "code_url_encoded", state: stateToken },
      headers: { cookie: encodedCookieHeader },
    };

    const result = validateOAuthState(req, mockRes, "/connect-gmail");
    assert.strictEqual(result.valid, true, "Must successfully decode and match URL-encoded cookies");
    assert.strictEqual(result.state.id, 999);
  });

  // Test 8: Replay attack prevention
  await it("8. Replay of an already-consumed state token is strictly rejected", async () => {
    let captured = {};
    const mockRes = {
      cookie: (name, val) => {
        captured[name] = val;
      },
      clearCookie: () => {},
    };

    const stateToken = createOAuthState(mockRes, {
      purpose: "google_login",
      intent: "login",
    });
    const decoded = jwt.decode(stateToken);
    const cookieHeader = `subsense_oauth_${decoded.sid}=${decoded.nonce}`;

    const req1 = {
      query: { code: "code_first_use", state: stateToken },
      headers: { cookie: cookieHeader },
    };

    const val1 = validateOAuthState(req1, mockRes, "/login");
    assert.strictEqual(val1.valid, true, "First consumption must succeed");

    // Second use with same state token
    const req2 = {
      query: { code: "code_replay_attempt", state: stateToken },
      headers: { cookie: cookieHeader },
    };

    const val2 = validateOAuthState(req2, mockRes, "/login");
    assert.strictEqual(val2.valid, false, "Replay attack must be rejected");
    assert.ok(val2.errorRedirectUrl.includes("error=invalid_state"));
  });

  // Test 9: HTTP Parameter Pollution (duplicate state / code rejection)
  await it("9. Duplicate state parameters (HPP attack) are strictly rejected", async () => {
    const mockRes = { clearCookie: () => {} };

    const reqHpp = {
      query: {
        code: "code123",
        state: ["valid.state.one", "valid.state.two"], // Array of states!
      },
      headers: {},
    };

    const result = validateOAuthState(reqHpp, mockRes, "/login");
    assert.strictEqual(result.valid, false, "Must reject duplicate state array");
    assert.ok(result.errorRedirectUrl.includes("error=invalid_state"));
  });

  // Test 10: Constant-time safeCompare helper
  await it("10. safeCompare performs constant-time equality check correctly", async () => {
    assert.strictEqual(safeCompare("abcdef", "abcdef"), true);
    assert.strictEqual(safeCompare("abcdef", "abcdeg"), false);
    assert.strictEqual(safeCompare("abcdef", "abcde"), false);
    assert.strictEqual(safeCompare("", ""), false);
    assert.strictEqual(safeCompare(null, "abc"), false);
    assert.strictEqual(safeCompare(undefined, undefined), false);
  });

  console.log("\n================================================================================");
  console.log("  ALL 10 OAUTH SECURITY TESTS PASSED!                                           ");
  console.log("================================================================================\n");
}

runTestSuite().catch((err) => {
  console.error("Test execution failed:", err);
  process.exit(1);
});
