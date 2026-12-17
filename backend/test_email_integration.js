/**
 * SubSense AI - Email Verification & Password Reset Integration Suite
 * End-to-end integration tests using a controlled in-memory mail transport.
 */

require("dotenv").config();
const { pool: db } = require("./src/config/db");
const bcrypt = require("bcryptjs");
const app = require("./src/app");
const { setTestTransport, resetTransport } = require("./src/services/emailService");
const { hashToken } = require("./src/utils/authSecurity");

let API_BASE = `http://localhost:${process.env.PORT || 5000}`;
let server = null;

async function runIntegrationSuite() {
  console.log("==================================================================");
  console.log("  SUBSENSE AI: END-TO-END EMAIL & AUTH INTEGRATION TEST SUITE     ");
  console.log("==================================================================");

  let passed = 0;
  let failed = 0;

  function assert(condition, testName) {
    if (condition) {
      console.log(`  [PASS] ${testName}`);
      passed++;
    } else {
      console.error(`  [FAIL] ${testName}`);
      failed++;
    }
  }

  // Always spawn an isolated test server instance with ephemeral port to ensure mock transport isolation
  await new Promise((resolve) => {
    server = app.listen(0, () => {
      const port = server.address().port;
      API_BASE = `http://localhost:${port}`;
      resolve();
    });
  });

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

  // Controlled in-memory mail transport for deterministic automated testing
  const mailInbox = [];
  const testTransport = {
    verify: async () => true,
    sendMail: async (options) => {
      mailInbox.push(options);
      return {
        messageId: `<int-test-${Date.now()}-${Math.random().toString(36).slice(2)}@test.subsense.ai>`,
        accepted: [options.to],
        rejected: [],
        response: "250 2.0.0 OK: queued in memory",
      };
    },
  };

  setTestTransport(testTransport);

  const timestamp = Date.now();
  const testUser = {
    name: "Elena Rostova",
    email: `elena_${timestamp}@example.com`,
    password: "Password123!",
  };
  const testGoogleEmail = `google_${timestamp}@gmail.com`;

  try {
    // -------------------------------------------------------------
    // SUITE 1: Registration & Email Verification Flow
    // -------------------------------------------------------------
    console.log("\n--- Suite 1: Registration & Email Verification ---");
    mailInbox.length = 0;

    // 1.1 Register user
    const resReg = await authFetch(`${API_BASE}/api/auth/register`, {
      method: "POST",
      body: JSON.stringify(testUser),
    });
    const regData = await resReg.json();

    assert(
      resReg.status === 201 && regData.success === true,
      `Registration succeeds with 201 (got ${resReg.status})`
    );

    // 1.2 Inspect dispatched verification email
    const regMail = mailInbox.find((m) => m.to === testUser.email);
    assert(
      Boolean(regMail),
      "Verification email was dispatched to user's registered address"
    );
    assert(
      regMail && regMail.subject.includes("Verify your SubSense AI account"),
      "Verification email contains proper subject line"
    );

    // 1.3 Extract verification token from the email URL
    const tokenMatch = regMail.text.match(/token=([a-f0-9]+)/i);
    const verificationToken = tokenMatch ? tokenMatch[1] : null;
    assert(
      Boolean(verificationToken) && verificationToken.length === 64,
      "Verification token extracted from email is a 64-char cryptographically secure hex token"
    );

    // 1.4 Verify token in database: only token_hash stored, not raw token
    const [[userRecord]] = await db.query("SELECT id, email_verified FROM users WHERE email = ?", [testUser.email]);
    const [tokenDbRows] = await db.query(
      "SELECT token_hash, expires_at FROM email_verification_tokens WHERE user_id = ?",
      [userRecord.id]
    );

    assert(
      tokenDbRows.length === 1 && tokenDbRows[0].token_hash === hashToken(verificationToken),
      "Only SHA-256 hash of token is stored in MySQL database"
    );
    assert(
      new Date(tokenDbRows[0].expires_at) > new Date(Date.now() + 23 * 3600 * 1000),
      "Token has a 24-hour expiration window"
    );

    // 1.5 Unverified user cannot log in
    const resPreVerifyLogin = await authFetch(`${API_BASE}/api/auth/login`, {
      method: "POST",
      body: JSON.stringify({ email: testUser.email, password: testUser.password }),
    });
    const preVerifyData = await resPreVerifyLogin.json();
    assert(
      resPreVerifyLogin.status === 403 && preVerifyData.code === "EMAIL_UNVERIFIED",
      "Unverified user blocked from signing in with 403 EMAIL_UNVERIFIED"
    );

    // 1.6 Verify email using the token
    const resVerify = await authFetch(`${API_BASE}/api/auth/verify-email`, {
      method: "POST",
      body: JSON.stringify({ token: verificationToken }),
    });
    const verifyData = await resVerify.json();

    assert(
      resVerify.status === 200 && verifyData.success === true,
      `Email verified successfully with 200 (got ${resVerify.status})`
    );

    // 1.7 Check database state: email_verified = 1 and token deleted (single-use)
    const [[verifiedUser]] = await db.query("SELECT email_verified FROM users WHERE id = ?", [userRecord.id]);
    const [remainingTokens] = await db.query("SELECT id FROM email_verification_tokens WHERE user_id = ?", [userRecord.id]);

    assert(
      verifiedUser.email_verified === 1,
      "User record in MySQL updated to email_verified = 1"
    );
    assert(
      remainingTokens.length === 0,
      "Verification token deleted from database (guarantees single-use)"
    );

    // 1.8 Reusing the same token fails
    const resReused = await authFetch(`${API_BASE}/api/auth/verify-email`, {
      method: "POST",
      body: JSON.stringify({ token: verificationToken }),
    });
    assert(
      resReused.status === 400,
      `Reused verification token rejected with 400 (got ${resReused.status})`
    );

    // 1.9 Invalid or tampered token fails
    const resTampered = await authFetch(`${API_BASE}/api/auth/verify-email`, {
      method: "POST",
      body: JSON.stringify({ token: "tampered_fake_token_00000000000000000000000000000000" }),
    });
    assert(
      resTampered.status === 400,
      `Tampered verification token rejected with 400 (got ${resTampered.status})`
    );

    // 1.10 Expired token rejected
    const expiredToken = "expired_token_test_1234567890abcdef1234567890abcdef";
    await db.query(
      "INSERT INTO email_verification_tokens (user_id, token_hash, expires_at) VALUES (?, ?, ?)",
      [userRecord.id, hashToken(expiredToken), new Date(Date.now() - 3600000)]
    );
    const resExpired = await authFetch(`${API_BASE}/api/auth/verify-email`, {
      method: "POST",
      body: JSON.stringify({ token: expiredToken }),
    });
    const expiredData = await resExpired.json();
    assert(
      resExpired.status === 400 && expiredData.message.includes("expired"),
      `Expired verification token rejected with 400 (got ${resExpired.status})`
    );

    // 1.11 Verified user can now log in
    const resVerifiedLogin = await authFetch(`${API_BASE}/api/auth/login`, {
      method: "POST",
      body: JSON.stringify({ email: testUser.email, password: testUser.password }),
    });
    assert(
      resVerifiedLogin.status === 200,
      `Verified user can log in with HTTP 200 (got ${resVerifiedLogin.status})`
    );

    // -------------------------------------------------------------
    // SUITE 2: Resend Verification Handling
    // -------------------------------------------------------------
    console.log("\n--- Suite 2: Resend Verification Handling ---");
    mailInbox.length = 0;

    const unverifiedEmail = `unverified_${timestamp}@example.com`;
    const resUnverifiedReg = await authFetch(`${API_BASE}/api/auth/register`, {
      method: "POST",
      body: JSON.stringify({ name: "Unverified User", email: unverifiedEmail, password: "Password123!" }),
    });
    assert(resUnverifiedReg.status === 201, "Second unverified test user registered");

    // Resend verification
    mailInbox.length = 0;
    const resResend = await authFetch(`${API_BASE}/api/auth/resend-verification`, {
      method: "POST",
      body: JSON.stringify({ email: unverifiedEmail }),
    });
    const resendData = await resResend.json();

    assert(
      resResend.status === 200 && resendData.success === true,
      `Resend verification returns generic 200 (got ${resResend.status})`
    );
    assert(
      mailInbox.some((m) => m.to === unverifiedEmail),
      "New verification email dispatched to unverified user on resend request"
    );

    // Resend to already verified user returns generic 200 without sending an email
    mailInbox.length = 0;
    const resResendVerified = await authFetch(`${API_BASE}/api/auth/resend-verification`, {
      method: "POST",
      body: JSON.stringify({ email: testUser.email }),
    });
    assert(
      resResendVerified.status === 200 && mailInbox.length === 0,
      "Resend to already-verified user returns generic 200 without sending superfluous email"
    );

    // -------------------------------------------------------------
    // SUITE 3: Forgot Password & Password Reset Flow
    // -------------------------------------------------------------
    console.log("\n--- Suite 3: Forgot Password & Password Reset Flow ---");
    mailInbox.length = 0;

    // 3.1 Forgot password for registered password user
    const resForgot = await authFetch(`${API_BASE}/api/auth/forgot-password`, {
      method: "POST",
      body: JSON.stringify({ email: testUser.email }),
    });
    const forgotData = await resForgot.json();

    assert(
      resForgot.status === 200 && forgotData.success === true,
      `Forgot password returns generic 200 (got ${resForgot.status})`
    );

    const resetMail = mailInbox.find((m) => m.to === testUser.email);
    assert(
      Boolean(resetMail) && resetMail.subject.includes("Reset your SubSense AI password"),
      "Password reset email dispatched with correct subject"
    );

    // Extract reset token
    const resetTokenMatch = resetMail.text.match(/token=([a-f0-9]+)/i);
    const resetToken = resetTokenMatch ? resetTokenMatch[1] : null;
    assert(
      Boolean(resetToken) && resetToken.length === 64,
      "Reset token is a 64-char secure random token"
    );

    // Verify token hash in password_reset_tokens
    const [resetDbRows] = await db.query(
      "SELECT token_hash, expires_at FROM password_reset_tokens WHERE user_id = ?",
      [userRecord.id]
    );
    assert(
      resetDbRows.length === 1 && resetDbRows[0].token_hash === hashToken(resetToken),
      "Password reset token stored as SHA-256 hash in database"
    );

    // 3.2 Forgot password for unknown email (must return same generic response to prevent user enumeration)
    mailInbox.length = 0;
    const resForgotUnknown = await authFetch(`${API_BASE}/api/auth/forgot-password`, {
      method: "POST",
      body: JSON.stringify({ email: `ghost_${timestamp}@example.com` }),
    });
    const unknownForgotData = await resForgotUnknown.json();
    assert(
      resForgotUnknown.status === 200 && mailInbox.length === 0 &&
        Object.keys(unknownForgotData).sort().join(",") === Object.keys(forgotData).sort().join(","),
      "Unknown email returns the same generic response shape and sends no email (prevents enumeration)"
    );

    // 3.3 Google-only users receive the same secure reset flow so they can set up a local password.
    await db.query(
      "INSERT INTO users (name, email, google_id, password_hash, email_verified) VALUES (?, ?, ?, NULL, 1)",
      ["Google User", testGoogleEmail, `gid_${timestamp}`]
    );
    const [[googleUser]] = await db.query("SELECT id FROM users WHERE email = ?", [testGoogleEmail]);
    const googleUserId = googleUser.id;

    mailInbox.length = 0;
    const resForgotGoogle = await authFetch(`${API_BASE}/api/auth/forgot-password`, {
      method: "POST",
      body: JSON.stringify({ email: testGoogleEmail }),
    });
    const googleForgotData = await resForgotGoogle.json();

    const googleMail = mailInbox.find((m) => m.to === testGoogleEmail);
    const googleResetTokenMatch = googleMail?.text.match(/token=([a-f0-9]+)/i);
    const googleResetToken = googleResetTokenMatch?.[1] || null;
    const [googleResetTokens] = await db.query(
      "SELECT token_hash, expires_at FROM password_reset_tokens WHERE user_id = ?",
      [googleUserId]
    );
    assert(
      resForgotGoogle.status === 200 &&
        Object.keys(googleForgotData).sort().join(",") === Object.keys(forgotData).sort().join(",") &&
        Boolean(googleMail) &&
        googleMail.subject.includes("Reset your SubSense AI password") &&
        Boolean(googleResetToken) &&
        googleResetTokens.length === 1 &&
        googleResetTokens[0].token_hash === hashToken(googleResetToken),
      "Google-only account gets a reset email with only a hash of its expiring setup token stored"
    );

    const googlePassword = "GoogleAccountLocalPassword123!";
    const resGooglePasswordSetup = await authFetch(`${API_BASE}/api/auth/reset-password`, {
      method: "POST",
      body: JSON.stringify({ token: googleResetToken, password: googlePassword }),
    });
    const googlePasswordSetupData = await resGooglePasswordSetup.json();
    const [[googleUserAfterSetup]] = await db.query(
      "SELECT google_id, password_hash FROM users WHERE email = ?",
      [testGoogleEmail]
    );
    const [googleTokensAfterSetup] = await db.query(
      "SELECT id FROM password_reset_tokens WHERE user_id = ?",
      [googleUserId]
    );
    assert(
      resGooglePasswordSetup.status === 200 &&
        googlePasswordSetupData.success === true &&
        googleUserAfterSetup.google_id === `gid_${timestamp}` &&
        await bcrypt.compare(googlePassword, googleUserAfterSetup.password_hash) &&
        googleTokensAfterSetup.length === 0,
      "Google OAuth remains enabled while the reset token securely creates a local password and is consumed"
    );

    // 3.4 Invalid reset token rejected
    const resBadReset = await authFetch(`${API_BASE}/api/auth/reset-password`, {
      method: "POST",
      body: JSON.stringify({ token: "invalid_fake_reset_token", password: "NewPassword123!" }),
    });
    assert(
      resBadReset.status === 400,
      `Invalid reset token rejected with 400 (got ${resBadReset.status})`
    );

    // 3.5 Weak new password rejected
    const resWeakNewPwd = await authFetch(`${API_BASE}/api/auth/reset-password`, {
      method: "POST",
      body: JSON.stringify({ token: resetToken, password: "weak" }),
    });
    assert(
      resWeakNewPwd.status === 400,
      `Weak new password rejected with 400 (got ${resWeakNewPwd.status})`
    );

    // 3.6 Reset password with valid token
    const newPassword = "BrandNewSecurePassword123!";
    const resGoodReset = await authFetch(`${API_BASE}/api/auth/reset-password`, {
      method: "POST",
      body: JSON.stringify({ token: resetToken, password: newPassword }),
    });
    const goodResetData = await resGoodReset.json();

    assert(
      resGoodReset.status === 200 && goodResetData.success === true,
      `Valid password reset succeeds with 200 (got ${resGoodReset.status})`
    );

    // 3.7 Token deleted after single use
    const [resetTokensAfter] = await db.query(
      "SELECT id FROM password_reset_tokens WHERE user_id = ?",
      [userRecord.id]
    );
    assert(
      resetTokensAfter.length === 0,
      "Password reset token consumed and deleted after single use"
    );

    // 3.8 Old password rejected, new password accepted
    const resOldLogin = await authFetch(`${API_BASE}/api/auth/login`, {
      method: "POST",
      body: JSON.stringify({ email: testUser.email, password: testUser.password }),
    });
    assert(
      resOldLogin.status === 401,
      `Old password rejected with 401 (got ${resOldLogin.status})`
    );

    const resNewLogin = await authFetch(`${API_BASE}/api/auth/login`, {
      method: "POST",
      body: JSON.stringify({ email: testUser.email, password: newPassword }),
    });
    assert(
      resNewLogin.status === 200,
      `New password successfully signs in with 200 (got ${resNewLogin.status})`
    );

    // -------------------------------------------------------------
    // Cleanup Test Data
    // -------------------------------------------------------------
    console.log("\n--- Cleaning up test fixtures ---");
    await db.query("DELETE FROM users WHERE email IN (?, ?, ?)", [
      testUser.email,
      unverifiedEmail,
      testGoogleEmail,
    ]);
    console.log("  [DONE] Test database fixtures cleaned up.");

    resetTransport();

  } catch (err) {
    console.error("Integration test exception:", err);
    failed++;
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
  }

  console.log("\n==================================================================");
  console.log(`INTEGRATION TEST RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log("==================================================================");

  if (failed > 0) process.exit(1);
}

runIntegrationSuite().then(() => process.exit(0)).catch((err) => {
  console.error(err);
  process.exit(1);
});
