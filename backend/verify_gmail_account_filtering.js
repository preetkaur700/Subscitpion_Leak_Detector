require("dotenv").config();
const jwt = require("jsonwebtoken");
const { pool: db } = require("./src/config/db");
const { encrypt } = require("./src/utils/encryption");
const http = require("http");

function request(options, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request(options, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        try {
          const json = JSON.parse(data);
          resolve({ status: res.statusCode, data: json });
        } catch (e) {
          resolve({ status: res.statusCode, data });
        }
      });
    });
    req.on("error", reject);
    if (body) {
      req.write(typeof body === "string" ? body : JSON.stringify(body));
    }
    req.end();
  });
}

function makeToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, name: user.name || "Test User" },
    process.env.JWT_SECRET || "development-secret",
    { expiresIn: "1h" }
  );
}

async function runTests() {
  console.log("===============================================================");
  console.log("=== SUBSENSE AI: GMAIL ACCOUNT-SPECIFIC FILTERING TEST SUITE ==");
  console.log("===============================================================\n");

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

  try {
    // -------------------------------------------------------------
    // Scenario 1: User 2 (currently connected to jassara559@gmail.com)
    // Recent Payments must show BSNL (₹617.09) only; SkillOrbit must NOT appear.
    // -------------------------------------------------------------
    console.log("Scenario 1: Connect only Jas… Gmail account: show BSNL, not SkillOrbit");
    const [user2Rows] = await db.query("SELECT id, name, email FROM users WHERE id = 2");
    if (user2Rows.length === 0) {
      throw new Error("User 2 not found in database.");
    }
    const user2 = user2Rows[0];
    const tokenUser2 = makeToken(user2);

    // Ensure user 2 has active connection jassara559@gmail.com with valid encrypted token
    const mockEncToken = encrypt("mock_refresh_token_user2");
    await db.query("UPDATE gmail_connections SET refresh_token_encrypted = ?, is_active = 1 WHERE user_id = 2 AND email = 'jassara559@gmail.com'", [mockEncToken]);
    await db.query("UPDATE gmail_connections SET is_active = 0 WHERE user_id = 2 AND email != 'jassara559@gmail.com'");
    await db.query("UPDATE users SET gmail_email = 'jassara559@gmail.com', refresh_token_encrypted = ? WHERE id = 2", [mockEncToken]);

    const dashRes1 = await request({
      hostname: "localhost",
      port: 5000,
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenUser2}` },
    });

    assert(dashRes1.status === 200, "Dashboard returns 200 OK");
    const payments1 = dashRes1.data.payment_history || [];
    const bsnlFound = payments1.some((p) => p.service_name.toUpperCase().includes("BSNL"));
    const skillorbitFound = payments1.some((p) => p.service_name.toUpperCase().includes("SKILLORBIT"));

    assert(bsnlFound, "BSNL payment (₹617.09) is returned for Jas... account");
    assert(!skillorbitFound, "SkillOrbit payment is NOT returned for Jas... account");
    assert(payments1.length === 1, `Exactly 1 payment returned (actual count: ${payments1.length})`);
    if (payments1[0]) {
      assert(Math.abs(Number(payments1[0].amount) - 617.09) < 0.01, `Payment amount matches BSNL ₹617.09 (actual: ₹${payments1[0].amount})`);
    }

    // -------------------------------------------------------------
    // Scenario 2: Connect a second Gmail account: show its payments only when that account is selected
    // -------------------------------------------------------------
    console.log("\nScenario 2: Select second Gmail account (pardeepkaur5948@gmail.com): show SkillOrbit, not BSNL");
    const dashRes2 = await request({
      hostname: "localhost",
      port: 5000,
      path: "/api/payments/dashboard?account=pardeepkaur5948@gmail.com",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenUser2}` },
    });

    assert(dashRes2.status === 200, "Account-specific query returns 200 OK");
    const payments2 = dashRes2.data.payment_history || [];
    const skillorbitIn2 = payments2.some((p) => p.service_name.toUpperCase().includes("SKILLORBIT"));
    const bsnlIn2 = payments2.some((p) => p.service_name.toUpperCase().includes("BSNL"));

    assert(skillorbitIn2, "SkillOrbit payment is returned when pardeepkaur5948@gmail.com is requested");
    assert(!bsnlIn2, "BSNL payment is NOT returned when pardeepkaur5948@gmail.com is requested");
    assert(dashRes2.data.active_account === "pardeepkaur5948@gmail.com", "Active account is pardeepkaur5948@gmail.com");

    // -------------------------------------------------------------
    // Scenario 3: Switch between connected Gmail accounts: update payments correctly
    // -------------------------------------------------------------
    console.log("\nScenario 3: Switch active account via POST /api/gmail/select-account");
    const switchRes = await request(
      {
        hostname: "localhost",
        port: 5000,
        path: "/api/gmail/select-account",
        method: "POST",
        headers: { Authorization: `Bearer ${tokenUser2}`, "Content-Type": "application/json" },
      },
      { email: "pardeepkaur5948@gmail.com" }
    );
    assert(switchRes.status === 200 && switchRes.data.success, "Successfully switched active connection to pardeepkaur5948@gmail.com");

    const dashResSwitched = await request({
      hostname: "localhost",
      port: 5000,
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenUser2}` },
    });
    const paymentsSwitched = dashResSwitched.data.payment_history || [];
    assert(paymentsSwitched.some((p) => p.service_name.toUpperCase().includes("SKILLORBIT")), "Default dashboard now shows SkillOrbit");
    assert(!paymentsSwitched.some((p) => p.service_name.toUpperCase().includes("BSNL")), "Default dashboard does NOT show BSNL");

    // Switch back to jassara559@gmail.com
    await request(
      {
        hostname: "localhost",
        port: 5000,
        path: "/api/gmail/select-account",
        method: "POST",
        headers: { Authorization: `Bearer ${tokenUser2}`, "Content-Type": "application/json" },
      },
      { email: "jassara559@gmail.com" }
    );

    const dashResSwitchBack = await request({
      hostname: "localhost",
      port: 5000,
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenUser2}` },
    });
    const paymentsSwitchBack = dashResSwitchBack.data.payment_history || [];
    assert(paymentsSwitchBack.some((p) => p.service_name.toUpperCase().includes("BSNL")), "Dashboard switched back to BSNL");
    assert(!paymentsSwitchBack.some((p) => p.service_name.toUpperCase().includes("SKILLORBIT")), "SkillOrbit no longer in BSNL view");

    // -------------------------------------------------------------
    // Scenario 4: Disconnect an account: do not show its payments as belonging to the active account
    // -------------------------------------------------------------
    console.log("\nScenario 4: Disconnect Gmail: payments must not leak into disconnected view");
    // Create a temporary test user with 1 Gmail connection and 1 manual payment
    const tempUserEmail = `disconnect_test_${Date.now()}@example.com`;
    const mockDisToken = encrypt("tok_enc_disconnect_test");
    const [tempUserRes] = await db.query(
      "INSERT INTO users (name, email, email_verified, gmail_email, refresh_token_encrypted) VALUES (?, ?, 1, 'mock_gmail@gmail.com', ?)",
      ["Temp User", tempUserEmail, mockDisToken]
    );
    const tempUserId = tempUserRes.insertId;
    const tokenTemp = makeToken({ id: tempUserId, email: tempUserEmail });

    const [connRes] = await db.query(
      "INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active) VALUES (?, 'mock_gmail@gmail.com', ?, 1)",
      [tempUserId, mockDisToken]
    );
    const connId = connRes.insertId;

    // Insert 1 gmail payment and 1 manual payment for Temp User
    await db.query(
      `INSERT INTO payments (user_id, payment_type, service_name, amount, currency, gmail_account_email, gmail_connection_id, source)
       VALUES (?, 'subscription', 'Gmail Netflix', 499.00, 'INR', 'mock_gmail@gmail.com', ?, 'gmail')`,
      [tempUserId, connId]
    );
    await db.query(
      `INSERT INTO payments (user_id, payment_type, service_name, amount, currency, source)
       VALUES (?, 'subscription', 'Manual Gym', 1500.00, 'INR', 'manual')`,
      [tempUserId]
    );

    // Before disconnect: both should appear (active Gmail Netflix + Manual Gym)
    const beforeDis = await request({
      hostname: "localhost",
      port: 5000,
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenTemp}` },
    });
    assert((beforeDis.data.payment_history || []).length === 2, "Before disconnect: 2 payments visible (1 gmail + 1 manual)");

    // Disconnect Gmail
    await request({
      hostname: "localhost",
      port: 5000,
      path: "/api/gmail/disconnect",
      method: "POST",
      headers: { Authorization: `Bearer ${tokenTemp}` },
    });

    // After disconnect: only manual payment should appear, Gmail Netflix must NOT appear!
    const afterDis = await request({
      hostname: "localhost",
      port: 5000,
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenTemp}` },
    });
    const afterPayments = afterDis.data.payment_history || [];
    assert(afterPayments.length === 1, `After disconnect: exactly 1 payment visible (actual: ${afterPayments.length})`);
    assert(afterPayments[0]?.service_name === "Manual Gym", "Only manual payment remains visible after disconnect");
    assert(!afterPayments.some((p) => p.service_name === "Gmail Netflix"), "Disconnected Gmail payments are NOT displayed as active");

    // Clean up temp user
    await db.query("DELETE FROM payments WHERE user_id = ?", [tempUserId]);
    await db.query("DELETE FROM gmail_connections WHERE user_id = ?", [tempUserId]);
    await db.query("DELETE FROM users WHERE id = ?", [tempUserId]);

    // -------------------------------------------------------------
    // Scenario 5: Refresh the dashboard: preserve correct account filtering
    // -------------------------------------------------------------
    console.log("\nScenario 5: Refresh dashboard: preserves correct account filtering");
    for (let i = 1; i <= 3; i++) {
      const refreshRes = await request({
        hostname: "localhost",
        port: 5000,
        path: "/api/payments/dashboard",
        method: "GET",
        headers: { Authorization: `Bearer ${tokenUser2}` },
      });
      const pList = refreshRes.data.payment_history || [];
      const ok = pList.length === 1 && pList[0].service_name.toUpperCase().includes("BSNL");
      assert(ok, `Refresh #${i}: consistently returns BSNL ₹617.09 only`);
    }

    // -------------------------------------------------------------
    // Scenario 6: Log in as another application user: do not expose first user's records
    // -------------------------------------------------------------
    console.log("\nScenario 6: Cross-user data isolation: zero leakage between users");
    const otherUserEmail = `other_user_${Date.now()}@example.com`;
    const [otherRes] = await db.query(
      "INSERT INTO users (name, email, email_verified) VALUES (?, ?, 1)",
      ["Other App User", otherUserEmail]
    );
    const otherUserId = otherRes.insertId;
    const tokenOther = makeToken({ id: otherUserId, email: otherUserEmail });

    const otherDash = await request({
      hostname: "localhost",
      port: 5000,
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenOther}` },
    });
    const otherPayments = otherDash.data.payment_history || [];
    assert(otherPayments.length === 0, "New user has 0 payments (no leakage of User 2's BSNL or SkillOrbit)");

    // Even if other user asks for ?account=all or User 2's email:
    const otherAttacker = await request({
      hostname: "localhost",
      port: 5000,
      path: "/api/payments/dashboard?account=jassara559@gmail.com",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenOther}` },
    });
    assert((otherAttacker.data.payment_history || []).length === 0, "Querying another user's email yields 0 records");

    // Clean up other user
    await db.query("DELETE FROM users WHERE id = ?", [otherUserId]);

    // -------------------------------------------------------------
    // Scenario 7: Spending totals and analytics use the same account filter
    // -------------------------------------------------------------
    console.log("\nScenario 7: Spending totals and analytics use same account filter");
    const summaryRes = await request({
      hostname: "localhost",
      port: 5000,
      path: "/api/payments/summary",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenUser2}` },
    });
    const summary = summaryRes.data.summary || {};
    assert(Math.abs(summary.total_spending - 617.09) < 0.01, `Summary total spending matches BSNL (₹617.09, actual: ₹${summary.total_spending})`);
    assert(summary.total_payments === 1, `Summary total payments count is 1 (actual: ${summary.total_payments})`);

    const oneTimeRes = await request({
      hostname: "localhost",
      port: 5000,
      path: "/api/payments/one-time",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenUser2}` },
    });
    const oneTimeList = oneTimeRes.data.one_time_payments || [];
    assert(oneTimeList.length === 1 && oneTimeList[0].service_name.toUpperCase().includes("BSNL"), "One-time payments endpoint returns only BSNL ₹617.09");

    const subRes = await request({
      hostname: "localhost",
      port: 5000,
      path: "/api/payments/subscriptions",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenUser2}` },
    });
    const subList = subRes.data.subscriptions || [];
    assert(subList.length === 0, "Subscriptions endpoint correctly returns 0 subscriptions for BSNL one-time payment");

    // -------------------------------------------------------------
    // Scenario 8: Verify that existing payment records are preserved and correctly associated
    // -------------------------------------------------------------
    console.log("\nScenario 8: Verify database records preserved and correctly associated");
    const [allDbPayments] = await db.query(
      "SELECT id, user_id, service_name, amount, gmail_account_email, gmail_connection_id FROM payments WHERE user_id = 2 ORDER BY id ASC"
    );

    assert(allDbPayments.length >= 2, `User 2 still has all database records preserved (count: ${allDbPayments.length})`);
    const bsnlDb = allDbPayments.find((p) => p.service_name.toUpperCase().includes("BSNL"));
    const skillorbitDb = allDbPayments.find((p) => p.service_name.toUpperCase().includes("SKILLORBIT"));

    assert(Boolean(bsnlDb && bsnlDb.gmail_account_email === "jassara559@gmail.com"), `BSNL is correctly linked to jassara559@gmail.com (id: ${bsnlDb?.id})`);
    assert(Boolean(skillorbitDb && skillorbitDb.gmail_account_email === "pardeepkaur5948@gmail.com"), `SkillOrbit is correctly linked to pardeepkaur5948@gmail.com (id: ${skillorbitDb?.id})`);

    console.log("\n===============================================================");
    console.log(`TEST RESULTS: ${passed} PASSED, ${failed} FAILED`);
    console.log("===============================================================\n");

    if (failed > 0) {
      process.exit(1);
    } else {
      process.exit(0);
    }
  } catch (err) {
    console.error("Test execution error:", err);
    process.exit(1);
  } finally {
    await db.end();
  }
}

runTests();
