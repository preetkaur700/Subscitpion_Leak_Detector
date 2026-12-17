const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });
const { pool: db, initializeDatabase } = require("./src/config/db");
const app = require("./src/app");
const { hashToken } = require("./src/utils/authSecurity");
const { setTestTransport, resetTransport } = require("./src/services/emailService");

let API_BASE = "";
let server = null;

async function runCrossBrowserVerificationTests() {
  console.log("==================================================================");
  console.log("  SUBSENSE AI: DUAL-FACTOR CROSS-BROWSER VERIFICATION TEST SUITE  ");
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

  // Intercept emails to capture raw verification tokens
  const capturedEmails = [];
  setTestTransport({
    verify: async () => true,
    sendMail: async (mailOptions) => {
      capturedEmails.push(mailOptions);
      return { messageId: `mock-${Date.now()}` };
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
    const testEmail = `dual_return_${timestamp}@example.com`;
    const testPassword = "Password123!";
    const testName = "Dual Factor Tester";

    // 1. Register user in Browser A
    const regRes = await fetch(`${API_BASE}/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-test-client": "auth-test-suite",
      },
      body: JSON.stringify({
        name: testName,
        email: testEmail,
        password: testPassword,
      }),
    });

    const regData = await regRes.json();
    assert(regRes.status === 201, "1.1 Registration HTTP status is 201");
    assert(Boolean(regData.regRef), "1.2 Registration returns regRef");
    const regRef = regData.regRef;

    // 2. Poll status before verification
    // 2.1 By ref alone
    const resRefOnly = await fetch(`${API_BASE}/registration-status?ref=${regRef}`, {
      headers: { "x-test-client": "auth-test-suite" },
    });
    const dataRefOnly = await resRefOnly.json();
    assert(resRefOnly.status === 200 && dataRefOnly.verified === false, "2.1 Polling by ref alone returns verified: false");

    // 2.2 By email alone
    const resEmailOnly = await fetch(`${API_BASE}/registration-status?email=${encodeURIComponent(testEmail)}`, {
      headers: { "x-test-client": "auth-test-suite" },
    });
    const dataEmailOnly = await resEmailOnly.json();
    assert(resEmailOnly.status === 200 && dataEmailOnly.verified === false, "2.2 Polling by email alone returns verified: false");

    // 2.3 By ref and email combined
    const resBoth = await fetch(`${API_BASE}/registration-status?ref=${regRef}&email=${encodeURIComponent(testEmail)}`, {
      headers: { "x-test-client": "auth-test-suite" },
    });
    const dataBoth = await resBoth.json();
    assert(resBoth.status === 200 && dataBoth.verified === false, "2.3 Polling by ref & email combined returns verified: false");
    assert(!dataBoth.token, "2.4 Polling never exposes credentials or tokens");

    // 3. User clicks Resend Verification in Browser A
    const resendRes = await fetch(`${API_BASE}/resend-verification`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-test-client": "auth-test-suite",
      },
      body: JSON.stringify({ email: testEmail }),
    });
    const resendData = await resendRes.json();
    assert(resendRes.status === 200, "3.1 Resend verification returns 200");
    assert(Boolean(resendData.regRef), "3.2 Resend verification returns updated regRef");
    const newRegRef = resendData.regRef;

    // Even if Browser A still used the OLD regRef with email:
    const oldRefCheck = await fetch(`${API_BASE}/registration-status?ref=${regRef}&email=${encodeURIComponent(testEmail)}`, {
      headers: { "x-test-client": "auth-test-suite" },
    });
    const oldRefData = await oldRefCheck.json();
    assert(oldRefCheck.status === 200 && oldRefData.verified === false, "3.3 Polling with rotated ref + email falls back gracefully (no 404 block)");

    // 4. Simulate Browser B verifying the email
    assert(capturedEmails.length > 0, "4.1 Verification email was dispatched");
    const latestEmail = capturedEmails[capturedEmails.length - 1];
    const tokenMatch = latestEmail.html.match(/token=([a-f0-9]{64})/i) || latestEmail.text.match(/token=([a-f0-9]{64})/i);
    assert(Boolean(tokenMatch && tokenMatch[1]), "4.2 Verification token parsed from email link");
    const verificationToken = tokenMatch[1];

    const verifyRes = await fetch(`${API_BASE}/verify-email`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-test-client": "auth-test-suite",
      },
      body: JSON.stringify({ token: verificationToken }),
    });
    const verifyData = await verifyRes.json();
    assert(verifyRes.status === 200 && verifyData.success === true, "4.3 Browser B verification completes with HTTP 200");

    // 5. Browser A automatically detects verification
    // 5.1 When polling with newRegRef
    const pollNewRef = await fetch(`${API_BASE}/registration-status?ref=${newRegRef}&email=${encodeURIComponent(testEmail)}`, {
      headers: { "x-test-client": "auth-test-suite" },
    });
    const pollNewData = await pollNewRef.json();
    assert(pollNewRef.status === 200 && pollNewData.verified === true, "5.1 Browser A detects verified: true with newRef");
    assert(pollNewData.email === testEmail, "5.2 Returns correct verified email");
    assert(!pollNewData.token, "5.3 Does NOT automatically log in the user (no token)");

    // 5.2 When polling with email alone (e.g. page refresh where ref query was dropped)
    const pollEmailOnly = await fetch(`${API_BASE}/registration-status?email=${encodeURIComponent(testEmail)}`, {
      headers: { "x-test-client": "auth-test-suite" },
    });
    const pollEmailData = await pollEmailOnly.json();
    assert(pollEmailOnly.status === 200 && pollEmailData.verified === true, "5.4 Browser A detects verified: true even with email alone");

    // 5.3 Repeated polling remains reliable (no premature deletion race conditions)
    const pollRepeat = await fetch(`${API_BASE}/registration-status?ref=${newRegRef}&email=${encodeURIComponent(testEmail)}`, {
      headers: { "x-test-client": "auth-test-suite" },
    });
    const pollRepeatData = await pollRepeat.json();
    assert(pollRepeat.status === 200 && pollRepeatData.verified === true, "5.5 Subsequent polls remain verified: true (idempotent)");

    // 6. User clicks 'Back to Login' and logs in with credentials
    const loginRes = await fetch(`${API_BASE}/login`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-test-client": "auth-test-suite",
      },
      body: JSON.stringify({
        email: testEmail,
        password: testPassword,
      }),
    });
    const loginData = await loginRes.json();
    assert(loginRes.status === 200 && Boolean(loginData.token), "6.1 User logs in successfully with password on login page");

    // Cleanup
    await db.query("DELETE FROM users WHERE email = ?", [testEmail]);
    assert(true, "7.0 Test cleanup finished");
  } catch (err) {
    console.error("Test execution failed:", err);
    failed++;
  } finally {
    resetTransport();
    if (server) server.close();
    await db.end();
  }

  console.log("\n==================================================================");
  console.log(`TEST SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  console.log("==================================================================");

  if (failed > 0) process.exit(1);
  process.exit(0);
}

runCrossBrowserVerificationTests();
