const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });
const { pool: db } = require("./src/config/db");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const { detectPayment } = require("./src/services/subscriptionDetector");
const app = require("./src/app");

let API_BASE = `http://localhost:${process.env.PORT || 5000}`;
let server = null;

async function runTests() {
  console.log("==================================================");
  console.log("  SUBSENSE AI COMPREHENSIVE SECURITY AUDIT SUITE  ");
  console.log("==================================================");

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

  // Always spawn isolated server instance testing current local code
  await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      API_BASE = `http://127.0.0.1:${port}`;
      resolve();
    });
  });

  try {
    // -------------------------------------------------------------
    // TEST SUITE 1: SEC-08 - Payment & Amount Extraction Defense
    // -------------------------------------------------------------
    console.log("\n--- Suite 1: SEC-08 Amount & NaN Injection Defense ---");
    const nanPayment = detectPayment({
      from: "netflix@mailer.netflix.com",
      subject: "Your Netflix subscription invoice",
      amount: NaN,
      currency: "INR"
    });
    assert(nanPayment === null, "detectPayment rejects amount: NaN");

    const negativePayment = detectPayment({
      from: "netflix@mailer.netflix.com",
      subject: "Your Netflix subscription invoice",
      amount: -499,
      currency: "INR"
    });
    assert(negativePayment === null, "detectPayment rejects negative amounts");

    const infinityPayment = detectPayment({
      from: "netflix@mailer.netflix.com",
      subject: "Your Netflix subscription invoice",
      amount: Infinity,
      currency: "INR"
    });
    assert(infinityPayment === null, "detectPayment rejects amount: Infinity");

    const validPayment = detectPayment({
      from: "netflix@mailer.netflix.com",
      subject: "Your Netflix subscription invoice",
      body: "Paid successfully ₹649 for Netflix premium plan. Renews on next billing date.",
      amount: 649,
      currency: "INR",
      gmailMessageId: "msg_test_123"
    });
    assert(validPayment !== null && validPayment.amount === 649 && validPayment.payment_type === "subscription", "detectPayment extracts valid finite subscription");

    // -------------------------------------------------------------
    // Setup test users for API tests
    // -------------------------------------------------------------
    console.log("\n--- Setting up test tenants in MySQL ---");
    const testEmailA = "audit_tenant_a@example.com";
    const testEmailB = "audit_tenant_b@example.com";
    const pwdHash = await bcrypt.hash("Password123!", 10);

    // Clean prior test fixtures
    await db.query("DELETE FROM users WHERE email IN (?, ?)", [testEmailA, testEmailB]);

    const [resA] = await db.query(
      "INSERT INTO users (name, email, password_hash, email_verified) VALUES (?, ?, ?, 1)",
      ["Tenant A", testEmailA, pwdHash]
    );
    const userIdA = resA.insertId;

    const [resB] = await db.query(
      "INSERT INTO users (name, email, password_hash, email_verified) VALUES (?, ?, ?, 1)",
      ["Tenant B", testEmailB, pwdHash]
    );
    const userIdB = resB.insertId;

    // Create a session for User A
    const sessionIdA = crypto.randomUUID();
    const tokenHashA = crypto.createHash("sha256").update("refresh_token_test").digest("hex");
    await db.query(
      "INSERT INTO sessions (id, user_id, refresh_token_hash, device_name, ip_address, last_used_at, expires_at) VALUES (?, ?, ?, 'TestDevice', '127.0.0.1', UTC_TIMESTAMP(), DATE_ADD(NOW(), INTERVAL 1 DAY))",
      [sessionIdA, userIdA, tokenHashA]
    );

    const tokenA = jwt.sign(
      { id: userIdA, email: testEmailA, sid: sessionIdA },
      process.env.JWT_SECRET,
      { expiresIn: "15m" }
    );

    const tokenB = jwt.sign(
      { id: userIdB, email: testEmailB },
      process.env.JWT_SECRET,
      { expiresIn: "15m" }
    );

    // Insert payments for User A and User B
    const [pA1] = await db.query(
      "INSERT INTO payments (user_id, service_name, amount, payment_type, category, payment_status, subscription_status, source) VALUES (?, 'Netflix', 649.00, 'subscription', 'SUBSCRIPTION', 'completed', 'active', 'manual')",
      [userIdA]
    );
    const [pA2] = await db.query(
      "INSERT INTO payments (user_id, service_name, amount, payment_type, category, payment_status, subscription_status, source) VALUES (?, 'Netflix', 649.00, 'subscription', 'SUBSCRIPTION', 'completed', 'active', 'manual')",
      [userIdA]
    );
    const [pB1] = await db.query(
      "INSERT INTO payments (user_id, service_name, amount, payment_type, category, payment_status, subscription_status, source) VALUES (?, 'Spotify', 199.00, 'subscription', 'SUBSCRIPTION', 'completed', 'active', 'manual')",
      [userIdB]
    );

    const paymentA1Id = pA1.insertId;
    const paymentB1Id = pB1.insertId;

    // -------------------------------------------------------------
    // TEST SUITE 2: SEC-01 - Account Takeover on Registration
    // -------------------------------------------------------------
    console.log("\n--- Suite 2: SEC-01 Account Takeover Protection ---");
    const regAttempt = await fetch(`${API_BASE}/api/auth/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "Attacker",
        email: testEmailA,
        password: "AttackerPassword123!"
      })
    });
    assert(regAttempt.status === 409, `Registration on existing user returns 409 Conflict (got ${regAttempt.status})`);
    
    // Verify password was NOT modified in database
    const [[userACheck]] = await db.query("SELECT password_hash FROM users WHERE id = ?", [userIdA]);
    const unchanged = await bcrypt.compare("Password123!", userACheck.password_hash);
    assert(unchanged, "User A password remains unchanged after registration attempt");

    // -------------------------------------------------------------
    // TEST SUITE 3: SEC-04 - Timing Attack Mitigation on Login
    // -------------------------------------------------------------
    console.log("\n--- Suite 3: SEC-04 Login Timing & Error Handling ---");
    const t0 = Date.now();
    const badLogin = await fetch(`${API_BASE}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        email: "non_existent_account_xyz@example.com",
        password: "Password123!"
      })
    });
    const duration = Date.now() - t0;
    assert(badLogin.status === 401, `Non-existent user returns 401 (got ${badLogin.status})`);
    assert(duration >= 40, `Non-existent user triggers dummy bcrypt computation (elapsed ${duration}ms)`);

    // -------------------------------------------------------------
    // TEST SUITE 4: SEC-03 - Session Revocation & Password Invalidation
    // -------------------------------------------------------------
    console.log("\n--- Suite 4: SEC-03 Session Revocation Verification ---");
    // Verify valid session works
    const check1 = await fetch(`${API_BASE}/api/payments`, {
      headers: { Authorization: `Bearer ${tokenA}` }
    });
    assert(check1.status === 200, `Active session token succeeds (got ${check1.status})`);

    // Revoke session in database
    await db.query("UPDATE sessions SET revoked_at = UTC_TIMESTAMP() WHERE id = ?", [sessionIdA]);
    const checkRevoked = await fetch(`${API_BASE}/api/payments`, {
      headers: { Authorization: `Bearer ${tokenA}` }
    });
    assert(checkRevoked.status === 401, `Revoked session token fails with 401 (got ${checkRevoked.status})`);

    // Test password change invalidation
    console.log("\n--- Suite 4b: Password Change Token Invalidation ---");
    const freshTokenA = jwt.sign(
      { id: userIdA, email: testEmailA, iat: Math.floor(Date.now() / 1000) - 60 },
      process.env.JWT_SECRET,
      { expiresIn: "15m" }
    );
    // Set password_changed_at to now
    await db.query("UPDATE users SET password_changed_at = UTC_TIMESTAMP() WHERE id = ?", [userIdA]);
    const checkPwdChanged = await fetch(`${API_BASE}/api/payments`, {
      headers: { Authorization: `Bearer ${freshTokenA}` }
    });
    assert(checkPwdChanged.status === 401, `Pre-password-change token fails with 401 (got ${checkPwdChanged.status})`);

    // -------------------------------------------------------------
    // TEST SUITE 5: Tenant Authorization & Multi-Tenant Data Isolation
    // -------------------------------------------------------------
    console.log("\n--- Suite 5: Multi-Tenant Authorization Isolation ---");
    // User B querying payments should only see User B's payments
    const paymentsB = await fetch(`${API_BASE}/api/payments`, {
      headers: { Authorization: `Bearer ${tokenB}` }
    }).then(r => r.json());
    const onlyUserB = (paymentsB.payments || []).every(p => p.user_id === userIdB);
    assert(onlyUserB && paymentsB.payments.length === 1, "User B payments list only contains User B's records");

    // User B trying to update User A's payment status
    const crossStatusUpdate = await fetch(`${API_BASE}/api/payments/${paymentA1Id}/subscription-status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${tokenB}`
      },
      body: JSON.stringify({ status: "cancelled" })
    });
    assert(crossStatusUpdate.status === 404, `Cross-tenant subscription status update blocked with 404 (got ${crossStatusUpdate.status})`);

    // User B trying to ignore User A's payment
    const crossIgnore = await fetch(`${API_BASE}/api/payments/${paymentA1Id}/ignore`, {
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokenB}` }
    });
    assert(crossIgnore.status === 404, `Cross-tenant payment ignore blocked with 404 (got ${crossIgnore.status})`);

    // -------------------------------------------------------------
    // TEST SUITE 6: SEC-06 - Grouped Subscription Status Sync
    // -------------------------------------------------------------
    console.log("\n--- Suite 6: SEC-06 Grouped Subscription Status Sync ---");
    // Issue valid token for User A
    const validSessionA = crypto.randomUUID();
    await db.query(
      "INSERT INTO sessions (id, user_id, refresh_token_hash, device_name, ip_address, last_used_at, expires_at) VALUES (?, ?, 'dummy', 'Test', '127.0.0.1', UTC_TIMESTAMP(), DATE_ADD(NOW(), INTERVAL 1 DAY))",
      [validSessionA, userIdA]
    );
    // Reset password_changed_at so fresh token is valid
    await db.query("UPDATE users SET password_changed_at = NULL WHERE id = ?", [userIdA]);
    const activeTokenA = jwt.sign(
      { id: userIdA, email: testEmailA, sid: validSessionA },
      process.env.JWT_SECRET,
      { expiresIn: "15m" }
    );

    const syncStatusRes = await fetch(`${API_BASE}/api/payments/${paymentA1Id}/subscription-status`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${activeTokenA}`
      },
      body: JSON.stringify({ status: "cancelled" })
    });
    assert(syncStatusRes.status === 200, `Subscription status updated with 200 (got ${syncStatusRes.status})`);

    // Verify in database that targeted paymentA1 is now cancelled without mutating other records unexpectedly
    const [netflixRows] = await db.query(
      "SELECT id, subscription_status FROM payments WHERE user_id = ? AND service_name = 'Netflix' ORDER BY id ASC",
      [userIdA]
    );
    const rowA1 = netflixRows.find((r) => r.id === paymentA1Id);
    assert(rowA1 && rowA1.subscription_status === "cancelled" && netflixRows.length === 2, "Targeted subscription payment status under User A updated to cancelled");

    // -------------------------------------------------------------
    // TEST SUITE 7: SEC-02 - OAuth State Protection
    // -------------------------------------------------------------
    console.log("\n--- Suite 7: SEC-02 Google OAuth State Protection ---");
    const noStateRes = await fetch(`${API_BASE}/api/auth/google/callback?code=testcode`, {
      redirect: "manual"
    });
    const noStateRedirect = noStateRes.headers.get("location") || "";
    assert(noStateRedirect.includes("error=missing_state"), `OAuth callback without state redirects with error=missing_state`);

    const badStateRes = await fetch(`${API_BASE}/api/auth/google/callback?code=testcode&state=forged_state_value`, {
      redirect: "manual"
    });
    const badStateRedirect = badStateRes.headers.get("location") || "";
    assert(badStateRedirect.includes("error=invalid_state"), `OAuth callback with forged state redirects with error=invalid_state`);

    // -------------------------------------------------------------
    // TEST SUITE 8: SEC-05 - Rate Limiter Integration
    // -------------------------------------------------------------
    console.log("\n--- Suite 8: SEC-05 Rate Limiting Headers ---");
    const refreshRes = await fetch(`${API_BASE}/api/auth/refresh`, { method: "POST" });
    assert(refreshRes.headers.has("ratelimit-limit"), "POST /api/auth/refresh includes RateLimit headers");

    const aiRes = await fetch(`${API_BASE}/api/ai/ask`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${activeTokenA}` },
      body: JSON.stringify({ question: "" })
    });
    assert(aiRes.headers.has("ratelimit-limit"), "POST /api/ai/ask includes RateLimit headers");

    // -------------------------------------------------------------
    // Cleanup Test Data
    // -------------------------------------------------------------
    console.log("\n--- Cleaning up test fixtures ---");
    await db.query("DELETE FROM users WHERE id IN (?, ?)", [userIdA, userIdB]);
    console.log("  [DONE] Test fixtures cleaned up.");

    console.log("\n==================================================");
    console.log(`AUDIT RESULTS: ${passed} PASSED, ${failed} FAILED`);
    console.log("==================================================");

    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }

    process.exit(failed > 0 ? 1 : 0);
  } catch (err) {
    console.error("Test execution failed:", err);
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    process.exit(1);
  }
}

runTests();
