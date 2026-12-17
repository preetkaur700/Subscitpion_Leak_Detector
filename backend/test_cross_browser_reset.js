const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });
const { pool: db, initializeDatabase } = require("./src/config/db");
const app = require("./src/app");
const { hashToken } = require("./src/utils/authSecurity");
const { setTestTransport, resetTransport } = require("./src/services/emailService");

let API_BASE = "";
let server = null;

async function runCrossBrowserResetTests() {
  console.log("==================================================================");
  console.log("  SUBSENSE AI: CROSS-BROWSER PASSWORD RESET SYNCHRONIZATION TEST  ");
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

  // Intercept emails to capture raw password reset tokens
  const capturedEmails = [];
  setTestTransport({
    verify: async () => true,
    sendMail: async (mailOptions) => {
      capturedEmails.push(mailOptions);
      return { messageId: `mock-reset-${Date.now()}` };
    },
  });

  try {
    await initializeDatabase();

    // Start ephemeral test server
    await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const port = server.address().port;
        API_BASE = `http://127.0.0.1:${port}/api/auth`;
        resolve();
      });
    });

    const timestamp = Date.now();
    const testEmail = `reset_sync_${timestamp}@example.com`;
    const initialPassword = "OldPassword123!";
    const newPassword = "NewPassword456$!";
    const testName = "Reset Sync Tester";

    // 1. Setup: Register user and verify email
    const regRes = await fetch(`${API_BASE}/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-test-client": "auth-test-suite",
      },
      body: JSON.stringify({
        name: testName,
        email: testEmail,
        password: initialPassword,
      }),
    });
    const regData = await regRes.json();
    assert(regRes.status === 201, "1.1 User registration succeeded");

    // Manually mark email verified
    await db.query("UPDATE users SET email_verified = 1 WHERE email = ?", [testEmail]);

    // 2. Browser A: User requests password reset
    const forgotRes = await fetch(`${API_BASE}/forgot-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-test-client": "auth-test-suite",
      },
      body: JSON.stringify({ email: testEmail }),
    });
    const forgotData = await forgotRes.json();
    assert(forgotRes.status === 200, "2.1 Forgot password returned status 200");
    assert(Boolean(forgotData.resetRef), "2.2 Forgot password returned resetRef");
    assert(forgotData.email === testEmail, "2.3 Forgot password returned user email");
    const resetRef = forgotData.resetRef;

    // 3. Browser A: Poll status before reset is completed
    // 3.1 Polling by resetRef
    const pollBeforeRef = await fetch(`${API_BASE}/password-reset-status?ref=${resetRef}`, {
      headers: { "x-test-client": "auth-test-suite" },
    });
    const dataBeforeRef = await pollBeforeRef.json();
    assert(pollBeforeRef.status === 200 && dataBeforeRef.completed === false, "3.1 Browser A polling by resetRef returns completed: false");

    // 3.2 Polling by email
    const pollBeforeEmail = await fetch(`${API_BASE}/password-reset-status?email=${encodeURIComponent(testEmail)}`, {
      headers: { "x-test-client": "auth-test-suite" },
    });
    const dataBeforeEmail = await pollBeforeEmail.json();
    assert(pollBeforeEmail.status === 200 && dataBeforeEmail.completed === false, "3.2 Browser A polling by email returns completed: false");

    // 3.3 Security check: reset status must not leak tokens
    assert(!dataBeforeRef.token && !dataBeforeRef.token_hash && !dataBeforeRef.reference_hash, "3.3 Status endpoint never leaks tokens or hashes");

    // 4. Browser B: User opens reset link from email
    assert(capturedEmails.length > 0, "4.1 Password reset email was sent");
    const resetEmailHtml = capturedEmails[capturedEmails.length - 1].html;
    const tokenMatch = resetEmailHtml.match(/token=([a-f0-9]{64})/i);
    assert(Boolean(tokenMatch), "4.2 Token extracted from reset email");
    const resetToken = tokenMatch ? tokenMatch[1] : null;

    // 4.3 Browser B validates reset token
    const validateRes = await fetch(`${API_BASE}/validate-reset-token?token=${resetToken}`);
    const validateData = await validateRes.json();
    assert(validateRes.status === 200 && validateData.valid === true, "4.3 Token validation in Browser B is valid");

    // 5. Browser B: User submits new password
    const resetSubmitRes = await fetch(`${API_BASE}/reset-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-test-client": "auth-test-suite",
      },
      body: JSON.stringify({
        token: resetToken,
        password: newPassword,
      }),
    });
    const resetSubmitData = await resetSubmitRes.json();
    assert(resetSubmitRes.status === 200 && resetSubmitData.success === true, "5.1 Browser B password reset submitted successfully");

    // 6. Browser A: Detects completed password reset automatically
    // 6.1 Polling by resetRef
    const pollAfterRef = await fetch(`${API_BASE}/password-reset-status?ref=${resetRef}`, {
      headers: { "x-test-client": "auth-test-suite" },
    });
    const dataAfterRef = await pollAfterRef.json();
    assert(pollAfterRef.status === 200 && dataAfterRef.completed === true, "6.1 Browser A polling with resetRef returns completed: true");
    assert(dataAfterRef.email === testEmail, "6.2 Browser A receives confirmed email");

    // 6.2 Polling by email
    const pollAfterEmail = await fetch(`${API_BASE}/password-reset-status?email=${encodeURIComponent(testEmail)}`, {
      headers: { "x-test-client": "auth-test-suite" },
    });
    const dataAfterEmail = await pollAfterEmail.json();
    assert(pollAfterEmail.status === 200 && dataAfterEmail.completed === true, "6.3 Browser A polling with email returns completed: true");

    // 7. Security & Credential verification
    // 7.1 Old password must fail login
    const oldLoginRes = await fetch(`${API_BASE}/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-test-client": "auth-test-suite",
      },
      body: JSON.stringify({
        email: testEmail,
        password: initialPassword,
      }),
    });
    assert(oldLoginRes.status === 401, "7.1 Old password rejected (HTTP 401)");

    // 7.2 New password must successfully login
    const newLoginRes = await fetch(`${API_BASE}/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-test-client": "auth-test-suite",
      },
      body: JSON.stringify({
        email: testEmail,
        password: newPassword,
      }),
    });
    const newLoginData = await newLoginRes.json();
    assert(newLoginRes.status === 200 && Boolean(newLoginData.token), "7.2 New password accepted (HTTP 200 & JWT received)");

    // 7.3 Token replay prevention: reset token cannot be used a second time
    const replayRes = await fetch(`${API_BASE}/reset-password`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-test-client": "auth-test-suite",
      },
      body: JSON.stringify({
        token: resetToken,
        password: "AnotherPassword789!",
      }),
    });
    assert(replayRes.status === 400, "7.3 Reset token cannot be reused (single-use enforcement)");

    // 8. Session expiration and invalid reference handling
    const invalidRefRes = await fetch(`${API_BASE}/password-reset-status?ref=0000000000000000000000000000000000000000000000000000000000000000`, {
      headers: { "x-test-client": "auth-test-suite" },
    });
    assert(invalidRefRes.status === 404, "8.1 Unknown reset reference returns 404");

    const noParamRes = await fetch(`${API_BASE}/password-reset-status`, {
      headers: { "x-test-client": "auth-test-suite" },
    });
    assert(noParamRes.status === 400, "8.2 Missing ref and email returns 400");

    console.log("==================================================================");
    console.log(`  RESULTS: ${passed} PASSED / ${failed} FAILED`);
    console.log("==================================================================");

    if (failed > 0) {
      process.exit(1);
    }
  } catch (error) {
    console.error("Test execution failed with error:", error);
    process.exit(1);
  } finally {
    resetTransport();
    if (server) {
      server.close();
    }
    await db.end();
  }
}

runCrossBrowserResetTests();
