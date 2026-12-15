require("dotenv").config();
const jwt = require("jsonwebtoken");
const { pool: db } = require("./src/config/db");
const http = require("http");
const app = require("./src/app");

let testPort = 5000;
let server = null;

function request(options, body = null) {
  options.port = testPort;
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
    { id: user.id, email: user.email, name: user.name },
    process.env.JWT_SECRET || "development-secret",
    { expiresIn: "1h" }
  );
}

async function runTests() {
  console.log("=== SUBSENSE AI: 7-SCENARIO VERIFICATION SUITE ===");

  // Ensure test server is listening
  try {
    const probe = await fetch(`http://localhost:${testPort}/health`, { signal: AbortSignal.timeout(800) });
    if (!probe.ok && probe.status !== 503) throw new Error("Unhealthy");
  } catch {
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        testPort = server.address().port;
        resolve();
      });
    });
  }

  const testEmailEmpty = `test_empty_${Date.now()}@example.com`;
  const testEmailWithData = `test_data_${Date.now()}@example.com`;

  try {
    // -------------------------------------------------------------
    // Setup test users in MySQL
    // -------------------------------------------------------------
    const [resEmpty] = await db.query(
      "INSERT INTO users (name, email, email_verified) VALUES (?, ?, 1)",
      ["Empty User", testEmailEmpty]
    );
    const emptyUserId = resEmpty.insertId;

    const [resData] = await db.query(
      "INSERT INTO users (name, email, email_verified) VALUES (?, ?, 1)",
      ["Data User", testEmailWithData]
    );
    const dataUserId = resData.insertId;

    // Insert actual subscription and payment rows for Data User in MySQL
    await db.query(
      `INSERT INTO payments (user_id, payment_type, service_name, amount, currency, billing_cycle, next_billing_date, payment_date, category, subscription_status, source, gmail_account_email, gmail_connection_id)
       VALUES
       (?, 'subscription', 'Netflix Premium', 649.00, 'INR', 'monthly', '2026-10-15', '2026-09-15', 'Entertainment', 'active', 'manual', NULL, NULL),
       (?, 'subscription', 'Spotify Duo', 179.00, 'INR', 'monthly', '2026-10-10', '2026-09-10', 'Entertainment', 'active', 'manual', NULL, NULL),
       (?, 'one_time_payment', 'Amazon Order', 1299.00, 'INR', 'one-time', NULL, '2026-09-20', 'Shopping', 'completed', 'manual', NULL, NULL)`,
      [dataUserId, dataUserId, dataUserId]
    );

    const tokenEmpty = makeToken({ id: emptyUserId, email: testEmailEmpty, name: "Empty User" });
    const tokenData = makeToken({ id: dataUserId, email: testEmailWithData, name: "Data User" });

    // -------------------------------------------------------------
    // SCENARIO 1: User skips Gmail and already has subscriptions — amounts must display.
    // -------------------------------------------------------------
    console.log("\n[Test 1] User skips Gmail and already has subscriptions:");
    const dash1 = await request({
      hostname: "localhost",
      port: 5000,
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenData}` },
    });

    console.log(`- HTTP Status: ${dash1.status}`);
    console.log(`- Gmail Connected: ${dash1.data.gmail_connected}`);
    console.log(`- Subscriptions Count: ${dash1.data.subscription_groups.length}`);
    console.log(`- Total Spending: ₹${dash1.data.summary.total_spending}`);
    console.log(`- Total Subscriptions Spending: ₹${dash1.data.summary.total_subscriptions}`);

    if (dash1.data.gmail_connected !== false) throw new Error("Expected gmail_connected = false");
    if (dash1.data.subscription_groups.length !== 2) throw new Error("Expected 2 subscriptions");
    if (dash1.data.summary.total_subscriptions !== 828) throw new Error("Expected 828 subscriptions total");
    if (dash1.data.summary.total_spending !== 2127) throw new Error("Expected 2127 total spending");
    console.log("✓ PASS: Scenario 1 verified! Subscriptions and amounts display even when Gmail is skipped.");

    // -------------------------------------------------------------
    // SCENARIO 2: User skips Gmail and has no subscriptions — empty state response
    // -------------------------------------------------------------
    console.log("\n[Test 2] User skips Gmail and has no subscriptions:");
    const dash2 = await request({
      hostname: "localhost",
      port: 5000,
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenEmpty}` },
    });

    console.log(`- HTTP Status: ${dash2.status}`);
    console.log(`- Gmail Connected: ${dash2.data.gmail_connected}`);
    console.log(`- Total Payments: ${dash2.data.payment_history.length}`);
    console.log(`- Subscriptions: ${dash2.data.subscription_groups.length}`);
    console.log(`- Total Spending: ${dash2.data.summary.total_spending}`);

    if (dash2.data.payment_history.length !== 0) throw new Error("Expected 0 payments");
    if (dash2.data.subscription_groups.length !== 0) throw new Error("Expected 0 subscriptions");
    if (dash2.data.summary.total_spending !== 0) throw new Error("Expected 0 spending");
    console.log("✓ PASS: Scenario 2 verified! Empty state data returned safely without fake amounts.");

    // -------------------------------------------------------------
    // SCENARIO 3: User connects Gmail — detected subscription amounts display
    // -------------------------------------------------------------
    console.log("\n[Test 3] User connects Gmail:");
    // Simulate user connecting Gmail by updating refresh_token_encrypted in DB
    await db.query(
      "UPDATE users SET refresh_token_encrypted = 'mock_encrypted_token', gmail_email = 'user@gmail.com', gmail_last_synced_at = NOW() WHERE id = ?",
      [dataUserId]
    );

    const dash3 = await request({
      hostname: "localhost",
      port: 5000,
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenData}` },
    });

    console.log(`- Gmail Connected: ${dash3.data.gmail_connected}`);
    console.log(`- Subscriptions Count: ${dash3.data.subscription_groups.length}`);
    console.log(`- Total Spending: ₹${dash3.data.summary.total_spending}`);
    if (dash3.data.gmail_connected !== true) throw new Error("Expected gmail_connected = true");
    if (dash3.data.subscription_groups.length !== 2) throw new Error("Expected 2 subscriptions");
    console.log("✓ PASS: Scenario 3 verified! Amounts display when Gmail is connected.");

    // -------------------------------------------------------------
    // SCENARIO 4: User disconnects Gmail — previously saved subscription amounts remain visible
    // -------------------------------------------------------------
    console.log("\n[Test 4] User disconnects Gmail:");
    await db.query(
      "UPDATE users SET refresh_token_encrypted = NULL, gmail_last_synced_at = NULL WHERE id = ?",
      [dataUserId]
    );

    const dash4 = await request({
      hostname: "localhost",
      port: 5000,
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenData}` },
    });

    console.log(`- Gmail Connected: ${dash4.data.gmail_connected}`);
    console.log(`- Subscriptions Count: ${dash4.data.subscription_groups.length}`);
    console.log(`- Total Subscriptions Spending: ₹${dash4.data.summary.total_subscriptions}`);
    if (dash4.data.gmail_connected !== false) throw new Error("Expected gmail_connected = false");
    if (dash4.data.subscription_groups.length !== 2) throw new Error("Expected 2 subscriptions still visible");
    if (dash4.data.summary.total_subscriptions !== 828) throw new Error("Expected 828 still visible");
    console.log("✓ PASS: Scenario 4 verified! Saved amounts remain intact after disconnecting Gmail.");

    // -------------------------------------------------------------
    // SCENARIO 5: User refreshes the dashboard after skipping — amounts remain correct
    // -------------------------------------------------------------
    console.log("\n[Test 5] User refreshes dashboard after skipping:");
    const dash5 = await request({
      hostname: "localhost",
      port: 5000,
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenData}` },
    });

    if (dash5.data.summary.total_spending !== 2127) throw new Error("Amounts mismatch on refresh");
    console.log(`- Refreshed Total Spending: ₹${dash5.data.summary.total_spending}`);
    console.log("✓ PASS: Scenario 5 verified! Dashboard refresh yields identical exact amounts.");

    // -------------------------------------------------------------
    // SCENARIO 6: User logs out and logs back in — their saved amounts are still displayed
    // -------------------------------------------------------------
    console.log("\n[Test 6] User logs out and logs back in (fresh JWT session):");
    const newToken = makeToken({ id: dataUserId, email: testEmailWithData, name: "Data User" });
    const dash6 = await request({
      hostname: "localhost",
      port: 5000,
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${newToken}` },
    });

    if (dash6.data.subscription_groups.length !== 2) throw new Error("Subscriptions missing upon re-login");
    console.log(`- Logged-in Subscriptions Count: ${dash6.data.subscription_groups.length}`);
    console.log("✓ PASS: Scenario 6 verified! Re-login retains all saved subscription data and amounts.");

    // -------------------------------------------------------------
    // SCENARIO 7: Dashboard totals match the actual subscription and payment records in MySQL
    // -------------------------------------------------------------
    console.log("\n[Test 7] Dashboard totals match actual MySQL database records:");
    const [dbRows] = await db.query(
      "SELECT SUM(amount) AS total, SUM(CASE WHEN payment_type = 'subscription' THEN amount ELSE 0 END) AS sub_total FROM payments WHERE user_id = ? AND ignored_at IS NULL",
      [dataUserId]
    );

    const actualDbTotal = Number(dbRows[0].total);
    const actualDbSubTotal = Number(dbRows[0].sub_total);

    console.log(`- MySQL DB Total Spending: ₹${actualDbTotal}`);
    console.log(`- API Dashboard Total Spending: ₹${dash6.data.summary.total_spending}`);
    console.log(`- MySQL DB Subscriptions Spending: ₹${actualDbSubTotal}`);
    console.log(`- API Dashboard Subscriptions Spending: ₹${dash6.data.summary.total_subscriptions}`);

    if (dash6.data.summary.total_spending !== actualDbTotal) {
      throw new Error(`Total spending mismatch: API=${dash6.data.summary.total_spending}, DB=${actualDbTotal}`);
    }
    if (dash6.data.summary.total_subscriptions !== actualDbSubTotal) {
      throw new Error(`Subscription spending mismatch: API=${dash6.data.summary.total_subscriptions}, DB=${actualDbSubTotal}`);
    }
    console.log("✓ PASS: Scenario 7 verified! Totals match MySQL 100% exactly.");

    // -------------------------------------------------------------
    // BONUS: Manual Subscription Creation via POST /api/payments
    // -------------------------------------------------------------
    console.log("\n[Test Bonus] Manual subscription addition via POST /api/payments:");
    const addRes = await request(
      {
        hostname: "localhost",
        port: 5000,
        path: "/api/payments",
        method: "POST",
        headers: {
          Authorization: `Bearer ${tokenEmpty}`,
          "Content-Type": "application/json",
        },
      },
      {
        service_name: "GitHub Copilot",
        amount: 820.00,
        currency: "INR",
        billing_cycle: "monthly",
        next_billing_date: "2026-10-25",
        category: "Software",
      }
    );

    console.log(`- Add Status: ${addRes.status}`);
    console.log(`- Added Payment Service: ${addRes.data.payment?.service_name}`);

    // Verify it now appears on Empty User's dashboard!
    const dashAfterAdd = await request({
      hostname: "localhost",
      port: 5000,
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenEmpty}` },
    });

    console.log(`- User has data now: ${dashAfterAdd.data.subscription_groups.length} subscription`);
    console.log(`- Total: ₹${dashAfterAdd.data.summary.total_spending}`);
    if (dashAfterAdd.data.subscription_groups.length !== 1) throw new Error("Expected 1 subscription after manual add");
    if (dashAfterAdd.data.summary.total_spending !== 820) throw new Error("Expected 820 total spending");
    console.log("✓ PASS: Manual subscription addition verified!");

    // -------------------------------------------------------------
    // SCENARIO 8: Unconnected/Skipped Gmail isolation (source = 'gmail' does not leak)
    // -------------------------------------------------------------
    console.log("\n[Test 8] Gmail records do NOT leak when user skips Gmail:");
    const [legacyRes] = await db.query(
      `INSERT INTO payments (user_id, payment_type, service_name, amount, currency, billing_cycle, source, gmail_account_email, gmail_connection_id)
       VALUES (?, 'subscription', 'Legacy Adobe Creative Cloud', 4230.00, 'INR', 'monthly', 'gmail', NULL, NULL)`,
      [emptyUserId]
    );

    const dash8 = await request({
      hostname: "localhost",
      port: 5000,
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenEmpty}` },
    });

    const adobeFound = (dash8.data.subscription_groups || []).some(
      (s) => s.service_name === "Legacy Adobe Creative Cloud"
    );
    if (adobeFound) throw new Error("Expected source='gmail' record NOT to leak to skipped-Gmail user");
    console.log(`- Subscriptions Count: ${dash8.data.subscription_groups.length}`);
    console.log(`- Correctly Excluded Gmail Record: ${!adobeFound}`);
    console.log("✓ PASS: Scenario 8 verified! source='gmail' records never leak when Gmail connection is skipped.");

    // -------------------------------------------------------------
    // SCENARIO 9: Cross-User Isolation (Tenant Protection)
    // -------------------------------------------------------------
    console.log("\n[Test 9] Cross-User Isolation: User A cannot see User B's records:");
    const dash9Empty = await request({
      hostname: "localhost",
      port: 5000,
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenEmpty}` },
    });
    const dash9Data = await request({
      hostname: "localhost",
      port: 5000,
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenData}` },
    });

    const emptyPayments = dash9Empty.data.payment_history || [];
    const dataPayments = dash9Data.data.payment_history || [];

    const leakedToEmpty = emptyPayments.some((p) => p.service_name === "Netflix Premium" || p.service_name === "Spotify Duo");
    const leakedToData = dataPayments.some((p) => p.service_name === "Legacy Adobe Creative Cloud" || p.service_name === "GitHub Copilot");

    if (leakedToEmpty) throw new Error("Data User's payments leaked to Empty User!");
    if (leakedToData) throw new Error("Empty User's payments leaked to Data User!");
    console.log(`- Empty User records count: ${emptyPayments.length}`);
    console.log(`- Data User records count: ${dataPayments.length}`);
    console.log("✓ PASS: Scenario 9 verified! Zero cross-user data leakage.");

    // -------------------------------------------------------------
    // SCENARIO 10: Records belonging to an unrelated Gmail connection remain HIDDEN
    // -------------------------------------------------------------
    console.log("\n[Test 10] Records belonging to an unrelated Gmail connection remain hidden:");
    await db.query(
      `INSERT INTO payments (user_id, payment_type, service_name, amount, currency, billing_cycle, source, gmail_account_email, gmail_connection_id)
       VALUES (?, 'subscription', 'Foreign Stranger Service', 9999.00, 'INR', 'monthly', 'gmail', 'stranger@gmail.com', 999999)`,
      [emptyUserId]
    );

    const dash10 = await request({
      hostname: "localhost",
      port: 5000,
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenEmpty}` },
    });

    const strangerFound = (dash10.data.payment_history || []).some(
      (p) => p.service_name === "Foreign Stranger Service"
    );
    if (strangerFound) throw new Error("Foreign stranger service from unrelated Gmail connection was incorrectly displayed!");
    console.log(`- Stranger Service Present: ${strangerFound}`);
    console.log("✓ PASS: Scenario 10 verified! Unrelated Gmail connection records are strictly hidden.");

    // -------------------------------------------------------------
    // SCENARIO 11: Connected-Gmail scenario with account-specific filtering
    // -------------------------------------------------------------
    console.log("\n[Test 11] Connected-Gmail scenario: account-specific filtering with totals matching database:");
    const testGmailEmail = `work_${Date.now()}@gmail.com`;
    const [conn11] = await db.query(
      "INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active) VALUES (?, ?, 'enc_tok_11', 1)",
      [emptyUserId, testGmailEmail]
    );
    const conn11Id = conn11.insertId;

    await db.query(
      `INSERT INTO payments (user_id, payment_type, service_name, amount, currency, billing_cycle, source, gmail_account_email, gmail_connection_id)
       VALUES (?, 'subscription', 'Google Workspace Business', 1360.00, 'INR', 'monthly', 'gmail', ?, ?)`,
      [emptyUserId, testGmailEmail, conn11Id]
    );

    const dash11 = await request({
      hostname: "localhost",
      port: 5000,
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenEmpty}` },
    });

    const workspaceFound = (dash11.data.subscription_groups || []).some(
      (s) => s.service_name === "Google Workspace Business"
    );
    if (!workspaceFound) throw new Error("Expected Google Workspace to appear for connected Gmail account");

    // Eligible payments for emptyUserId are: GitHub Copilot (820, manual) + Google Workspace (1360, connected Gmail) = 2180.00
    // Unassociated Gmail records (4230) and foreign connection records (9999) must NOT be included!
    const expectedEligibleTotal = 820 + 1360;
    if (dash11.data.summary.total_spending !== expectedEligibleTotal) {
      throw new Error(`Total spending mismatch: got ${dash11.data.summary.total_spending}, expected ${expectedEligibleTotal}`);
    }
    console.log(`- Connected Gmail: ${dash11.data.gmail_connected}`);
    console.log(`- Google Workspace Found: ${workspaceFound}`);
    console.log(`- Total Eligible Spending: ₹${dash11.data.summary.total_spending} (Expected: ₹${expectedEligibleTotal})`);
    console.log("✓ PASS: Scenario 11 verified! Account-specific filtering and database total alignment confirmed.");

    // Clean up test rows
    await db.query("DELETE FROM payments WHERE user_id IN (?, ?)", [emptyUserId, dataUserId]);
    await db.query("DELETE FROM gmail_connections WHERE user_id IN (?, ?)", [emptyUserId, dataUserId]);
    await db.query("DELETE FROM users WHERE id IN (?, ?)", [emptyUserId, dataUserId]);

    console.log("\n=======================================================");
    console.log("🎉 ALL 11 SCENARIOS PASSED WITH 100% VERIFICATION SUCCESS!");
    console.log("=======================================================\n");
  } catch (err) {
    console.error("\n❌ TEST FAILED:", err);
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    process.exit(1);
  } finally {
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    process.exit(0);
  }
}

runTests();
