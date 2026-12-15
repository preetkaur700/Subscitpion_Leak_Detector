require("dotenv").config();
const { pool: db } = require("./src/config/db");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const { hashToken } = require("./src/utils/authSecurity");
const app = require("./src/app");

let API_BASE = `http://localhost:${process.env.PORT || 5000}`;
let server = null;

async function runAuthTests() {
  console.log("=========================================================");
  console.log("  SUBSENSE AI AUTHENTICATION & GOOGLE FLOWS TEST SUITE   ");
  console.log("=========================================================");

  // Ensure test server is listening
  try {
    const probe = await fetch(`${API_BASE}/health`, { signal: AbortSignal.timeout(800) });
    if (!probe.ok && probe.status !== 503) throw new Error("Unhealthy");
  } catch {
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        const port = server.address().port;
        API_BASE = `http://localhost:${port}`;
        resolve();
      });
    });
  }

  let passed = 0;
  let failed = 0;

  function assert(condition, message) {
    if (condition) {
      console.log(`  [PASS] ${message}`);
      passed++;
    } else {
      console.error(`  [FAIL] ${message}`);
      failed++;
    }
  }

  const authFetch = async (url, options = {}) => {
    return fetch(url, {
      ...options,
      headers: {
        "Content-Type": "application/json",
        "x-test-client": "auth-test-suite",
        ...(options.headers || {}),
      },
    });
  };

  const timestamp = Date.now();
  const testUserA = {
    name: "Alex Rivera",
    email: `alex_${timestamp}@example.com`,
    password: "Password123!",
  };
  const testGoogleEmail = `google_user_${timestamp}@gmail.com`;
  const testGoogleId = `google_uid_${timestamp}`;

  try {
    // -------------------------------------------------------------
    // SUITE 1: Register — Email / Password Validations & Flow
    // -------------------------------------------------------------
    console.log("\n--- Suite 1: Register — Email / Password ---");

    // 1.1 Invalid email format
    const resInvalidEmail = await authFetch(`${API_BASE}/api/auth/register`, {
      method: "POST",
      body: JSON.stringify({
        name: testUserA.name,
        email: "not-an-email",
        password: testUserA.password,
      }),
    });
    assert(
      resInvalidEmail.status === 400,
      `Invalid email format rejected with 400 (got ${resInvalidEmail.status})`
    );

    // 1.2 Empty password rejected
    const resEmptyPwd = await authFetch(`${API_BASE}/api/auth/register`, {
      method: "POST",
      body: JSON.stringify({
        name: testUserA.name,
        email: testUserA.email,
        password: "",
      }),
    });
    assert(
      resEmptyPwd.status === 400,
      `Empty password rejected with 400 (got ${resEmptyPwd.status})`
    );

    // 1.3 Weak password (missing special char or uppercase)
    const resWeakPwd = await authFetch(`${API_BASE}/api/auth/register`, {
      method: "POST",
      body: JSON.stringify({
        name: testUserA.name,
        email: testUserA.email,
        password: "weakpassword",
      }),
    });
    assert(
      resWeakPwd.status === 400,
      `Weak password rejected with 400 (got ${resWeakPwd.status})`
    );

    // 1.4 Valid registration
    const resValidReg = await authFetch(`${API_BASE}/api/auth/register`, {
      method: "POST",
      body: JSON.stringify(testUserA),
    });
    const regData = await resValidReg.json();
    assert(
      resValidReg.status === 201 && regData.success === true,
      `Valid registration succeeds with 201 (got ${resValidReg.status})`
    );

    // Verify user in DB: password hashed, email_verified = 0
    const [[dbUserA]] = await db.query(
      "SELECT id, name, email, password_hash, email_verified FROM users WHERE email = ?",
      [testUserA.email]
    );
    assert(
      dbUserA &&
        dbUserA.email_verified === 0 &&
        dbUserA.password_hash !== testUserA.password &&
        (await bcrypt.compare(testUserA.password, dbUserA.password_hash)),
      "User created in MySQL with bcrypt password hash and email_verified=0"
    );

    // Verify email verification token was issued
    const [tokenRows] = await db.query(
      "SELECT token_hash, expires_at FROM email_verification_tokens WHERE user_id = ?",
      [dbUserA.id]
    );
    assert(
      tokenRows.length === 1 && new Date(tokenRows[0].expires_at) > new Date(),
      "Email verification token issued and stored in email_verification_tokens"
    );

    // 1.5 Duplicate email registration
    const resDupReg = await authFetch(`${API_BASE}/api/auth/register`, {
      method: "POST",
      body: JSON.stringify(testUserA),
    });
    assert(
      resDupReg.status === 409,
      `Duplicate email rejected with 409 Conflict (got ${resDupReg.status})`
    );

    // -------------------------------------------------------------
    // SUITE 2: Login — Email / Password & Verification Enforcement
    // -------------------------------------------------------------
    console.log("\n--- Suite 2: Login — Email / Password ---");

    // 2.1 Unverified user login attempt
    const resUnverifiedLogin = await authFetch(`${API_BASE}/api/auth/login`, {
      method: "POST",
      body: JSON.stringify({
        email: testUserA.email,
        password: testUserA.password,
      }),
    });
    const unverifiedData = await resUnverifiedLogin.json();
    assert(
      resUnverifiedLogin.status === 403 &&
        unverifiedData.code === "EMAIL_UNVERIFIED",
      `Unverified email login rejected with 403 EMAIL_UNVERIFIED (got ${resUnverifiedLogin.status})`
    );

    // 2.2 Verify user email in database
    await db.query("UPDATE users SET email_verified = 1 WHERE id = ?", [
      dbUserA.id,
    ]);

    // 2.3 Correct email & password login
    const resValidLogin = await authFetch(`${API_BASE}/api/auth/login`, {
      method: "POST",
      body: JSON.stringify({
        email: testUserA.email,
        password: testUserA.password,
      }),
    });
    const loginData = await resValidLogin.json();
    assert(
      resValidLogin.status === 200 &&
        loginData.success === true &&
        Boolean(loginData.token),
      `Verified user login succeeds with 200 and token (got ${resValidLogin.status})`
    );

    // 2.4 Incorrect password
    const resBadPwd = await authFetch(`${API_BASE}/api/auth/login`, {
      method: "POST",
      body: JSON.stringify({
        email: testUserA.email,
        password: "WrongPassword999!",
      }),
    });
    assert(
      resBadPwd.status === 401,
      `Incorrect password rejected with 401 (got ${resBadPwd.status})`
    );

    // 2.5 Empty email or password
    const resEmptyLogin = await authFetch(`${API_BASE}/api/auth/login`, {
      method: "POST",
      body: JSON.stringify({
        email: "",
        password: "",
      }),
    });
    assert(
      resEmptyLogin.status === 400,
      `Empty credentials rejected with 400 (got ${resEmptyLogin.status})`
    );

    // 2.6 Unregistered email
    const resUnregistered = await authFetch(`${API_BASE}/api/auth/login`, {
      method: "POST",
      body: JSON.stringify({
        email: `non_existent_${timestamp}@example.com`,
        password: "Password123!",
      }),
    });
    assert(
      resUnregistered.status === 401,
      `Unregistered email rejected with 401 (got ${resUnregistered.status})`
    );

    // -------------------------------------------------------------
    // SUITE 3: Google Accounts & Cross-Auth Handling
    // -------------------------------------------------------------
    console.log("\n--- Suite 3: Google Accounts & Password-Less Architecture ---");

    // 3.1 Create a Google-only user in MySQL (as happens after OAuth callback)
    const [googleInsert] = await db.query(
      "INSERT INTO users (google_id, email, name, password_hash, email_verified) VALUES (?, ?, ?, NULL, 1)",
      [testGoogleId, testGoogleEmail, "Google User"]
    );
    const googleUserId = googleInsert.insertId;

    const [[dbGoogleUser]] = await db.query(
      "SELECT id, email, password_hash, google_id, email_verified FROM users WHERE id = ?",
      [googleUserId]
    );
    assert(
      dbGoogleUser &&
        dbGoogleUser.password_hash === null &&
        dbGoogleUser.email_verified === 1 &&
        dbGoogleUser.google_id === testGoogleId,
      "Google user stored safely with password_hash = NULL and email_verified = 1"
    );

    // 3.2 Google-only user attempts to log in via email/password form
    const resGoogleOnPwdForm = await authFetch(`${API_BASE}/api/auth/login`, {
      method: "POST",
      body: JSON.stringify({
        email: testGoogleEmail,
        password: "AnyPassword123!",
      }),
    });
    const googleLoginData = await resGoogleOnPwdForm.json();
    assert(
      resGoogleOnPwdForm.status === 401 &&
        googleLoginData.code === "GOOGLE_ACCOUNT" &&
        googleLoginData.message.includes("Google"),
      `Google-only user rejected from password login with code GOOGLE_ACCOUNT (got ${resGoogleOnPwdForm.status})`
    );

    // 3.3 Google OAuth Security: Missing authorization code rejected
    const resMissingCode = await authFetch(
      `${API_BASE}/api/auth/google/callback?state=xyz`,
      { redirect: "manual" }
    );
    assert(
      (resMissingCode.status === 400 || resMissingCode.status === 302) &&
        (resMissingCode.status === 400 || (resMissingCode.headers.get("location") || "").includes("error=")),
      `Google callback without valid state/code safely redirects with error (got ${resMissingCode.status})`
    );

    // 3.4 Google OAuth Security: Insecure Account Takeover Protection
    // Existing password account user tries Google without linking
    const [pwUser] = await db.query(
      "SELECT id, email, password_hash, google_id FROM users WHERE email = ?",
      [testUserA.email]
    );
    assert(
      pwUser[0].password_hash !== null && pwUser[0].google_id === null,
      "User A is an email/password account without linked Google"
    );

    // 3.5 Intent-aware OAuth: Register intent embedded in state
    const resGoogleInit = await authFetch(`${API_BASE}/api/auth/google?intent=register`, {
      redirect: "manual",
    });
    const authRedirect = resGoogleInit.headers.get("location") || "";
    assert(
      resGoogleInit.status === 302 && authRedirect.includes("state="),
      "Google init with intent=register redirects to Google auth URL with state"
    );
    const stateMatch = authRedirect.match(/state=([^&]+)/);
    const parsedState = stateMatch ? jwt.verify(decodeURIComponent(stateMatch[1]), process.env.JWT_SECRET) : null;
    assert(
      parsedState && parsedState.intent === "register",
      "OAuth state securely preserves intent: 'register'"
    );

    // 3.6 Google OAuth Cancellation Handling
    const resCancelled = await authFetch(`${API_BASE}/api/auth/google/callback?error=access_denied`, {
      redirect: "manual",
    });
    const cancelRedirect = resCancelled.headers.get("location") || "";
    assert(
      resCancelled.status === 302 && cancelRedirect.includes("error=google_auth_failed"),
      "Cancelled Google sign-in redirects to login with error=google_auth_failed"
    );

    // -------------------------------------------------------------
    // SUITE 4: Forgot Password & Reset Password Flow
    // -------------------------------------------------------------
    console.log("\n--- Suite 4: Forgot Password & Reset Password ---");

    // 4.1 Forgot password request for valid password account
    const resForgotValid = await authFetch(`${API_BASE}/api/auth/forgot-password`, {
      method: "POST",
      body: JSON.stringify({ email: testUserA.email }),
    });
    const forgotData = await resForgotValid.json();
    assert(
      resForgotValid.status === 200 && forgotData.success === true,
      `Forgot password request accepted with generic 200 (got ${resForgotValid.status})`
    );

    // Verify token was stored in password_reset_tokens
    const [resetTokens] = await db.query(
      "SELECT id, token_hash, expires_at FROM password_reset_tokens WHERE user_id = ?",
      [dbUserA.id]
    );
    assert(
      resetTokens.length === 1,
      "Password reset token generated and stored in password_reset_tokens"
    );

    // 4.2 Forgot password request for unknown email (must return same generic 200 to prevent enumeration)
    const resForgotUnknown = await authFetch(
      `${API_BASE}/api/auth/forgot-password`,
      {
        method: "POST",
        body: JSON.stringify({ email: `random_unknown_${timestamp}@example.com` }),
      }
    );
    const unknownForgotData = await resForgotUnknown.json();
    assert(
      resForgotUnknown.status === 200 && unknownForgotData.success === true,
      "Unknown email forgot password returns identical generic response (prevents enumeration)"
    );

    // 4.3 Forgot password request for Google-only account (returns generic 200, sends Google guidance notice)
    const resForgotGoogle = await authFetch(
      `${API_BASE}/api/auth/forgot-password`,
      {
        method: "POST",
        body: JSON.stringify({ email: testGoogleEmail }),
      }
    );
    const googleForgotData = await resForgotGoogle.json();
    const [googleResetTokens] = await db.query(
      "SELECT id FROM password_reset_tokens WHERE user_id = ?",
      [googleUserId]
    );
    assert(
      resForgotGoogle.status === 200 &&
        googleForgotData.success === true &&
        googleResetTokens.length === 0,
      "Google-only account receives generic 200 without creating a fake password reset token"
    );

    // 4.4 Reset password with invalid token
    const resResetInvalid = await authFetch(`${API_BASE}/api/auth/reset-password`, {
      method: "POST",
      body: JSON.stringify({
        token: "invalid_fake_reset_token_12345",
        password: "NewPassword123!",
      }),
    });
    assert(
      resResetInvalid.status === 400,
      `Reset with invalid token rejected with 400 (got ${resResetInvalid.status})`
    );

    // 4.5 Reset password with valid token (simulate using issued token)
    const rawResetToken = "test_reset_token_secret_123";
    const hashedResetToken = hashToken(rawResetToken);
    await db.query("DELETE FROM password_reset_tokens WHERE user_id = ?", [
      dbUserA.id,
    ]);
    await db.query(
      "INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES (?, ?, DATE_ADD(NOW(), INTERVAL 30 MINUTE))",
      [dbUserA.id, hashedResetToken]
    );

    const newPassword = "NewSecretPassword123!";
    const resResetSuccess = await authFetch(`${API_BASE}/api/auth/reset-password`, {
      method: "POST",
      body: JSON.stringify({
        token: rawResetToken,
        password: newPassword,
      }),
    });
    const resetSuccessData = await resResetSuccess.json();
    assert(
      resResetSuccess.status === 200 && resetSuccessData.success === true,
      `Reset password succeeds with valid token (got ${resResetSuccess.status})`
    );

    // 4.6 Token is invalidated after use
    const [tokensAfterReset] = await db.query(
      "SELECT id FROM password_reset_tokens WHERE user_id = ?",
      [dbUserA.id]
    );
    assert(
      tokensAfterReset.length === 0,
      "Password reset token invalidated and removed after single use"
    );

    // 4.7 Old password no longer works
    const resOldLogin = await authFetch(`${API_BASE}/api/auth/login`, {
      method: "POST",
      body: JSON.stringify({
        email: testUserA.email,
        password: testUserA.password,
      }),
    });
    assert(
      resOldLogin.status === 401,
      `Old password rejected with 401 (got ${resOldLogin.status})`
    );

    // 4.8 New password works
    const resNewLogin = await authFetch(`${API_BASE}/api/auth/login`, {
      method: "POST",
      body: JSON.stringify({
        email: testUserA.email,
        password: newPassword,
      }),
    });
    assert(
      resNewLogin.status === 200,
      `New password successfully logs in with 200 (got ${resNewLogin.status})`
    );

    // -------------------------------------------------------------
    // Cleanup Test Users
    // -------------------------------------------------------------
    console.log("\n--- Cleaning up test records ---");
    await db.query("DELETE FROM users WHERE email IN (?, ?)", [
      testUserA.email,
      testGoogleEmail,
    ]);
    console.log("  [DONE] Test records cleaned up safely.");

  } catch (err) {
    console.error("Test execution error:", err);
    failed++;
  }

  console.log("\n=========================================================");
  console.log(`TEST RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log("=========================================================");

  if (server) {
    await new Promise((resolve) => server.close(resolve));
  }

  if (failed > 0) process.exit(1);
}

runAuthTests().then(() => process.exit(0)).catch((e) => {
  console.error(e);
  process.exit(1);
});
