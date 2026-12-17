require("dotenv").config({ path: "./backend/.env" });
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

async function runStaleDataVerification() {
  console.log("================================================================================");
  console.log("🧪 SUBSENSE AI: STALE/OLD DATA AUDIT & LOGIN->SKIP GMAIL VERIFICATION SUITE");
  console.log("================================================================================");

  // Probe running server or start one
  try {
    const probe = await new Promise((resolve) => {
      const ping = http.get({ port: 5000, path: "/health" }, (res) => resolve(res.statusCode));
      ping.on("error", () => resolve(null));
      ping.setTimeout(1000, () => { ping.destroy(); resolve(null); });
    });
    if (probe === 200 || probe === 503) {
      testPort = 5000;
      console.log("[Setup] Connected to running backend server on port 5000.");
    } else {
      throw new Error("Server not running");
    }
  } catch {
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        testPort = server.address().port;
        console.log(`[Setup] Started test server on port ${testPort}.`);
        resolve();
      });
    });
  }

  const timestamp = Date.now();
  const newEmail = `new_user_${timestamp}@example.com`;
  const existingEmail = `existing_user_${timestamp}@example.com`;
  const userAEmail = `user_a_${timestamp}@example.com`;
  const userBEmail = `user_b_${timestamp}@example.com`;
  const disconnectedEmail = `disconnected_user_${timestamp}@example.com`;

  let passed = 0;
  let failed = 0;

  function assert(condition, testName, details = "") {
    if (condition) {
      console.log(`  ✅ PASS: ${testName}`);
      passed++;
    } else {
      console.error(`  ❌ FAIL: ${testName} - ${details}`);
      failed++;
    }
  }

  try {
    // -------------------------------------------------------------------------
    // TEST 1: New user who skips Gmail (Must have 0 records, empty state, CTA)
    // -------------------------------------------------------------------------
    console.log("\n[Test 1] Testing New User who skips Gmail connection...");
    const [resNew] = await db.query(
      "INSERT INTO users (name, email, email_verified, base_currency) VALUES (?, ?, 1, 'INR')",
      ["New User", newEmail]
    );
    const newUserId = resNew.insertId;
    const newToken = makeToken({ id: newUserId, email: newEmail, name: "New User" });

    // 1a. Dashboard call (Gmail skipped -> account not provided or account=null)
    const dashResNew = await request({
      hostname: "localhost",
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${newToken}` },
    });

    assert(dashResNew.status === 200, "Dashboard returns 200 OK");
    assert(dashResNew.data.payment_history?.length === 0, "New user has 0 payments in payment_history");
    assert(dashResNew.data.subscription_groups?.length === 0, "New user has 0 subscription_groups");
    assert(dashResNew.data.summary?.total_payments === 0, "Total payments count is 0");
    assert(dashResNew.data.summary?.total_spending === 0, "Total spending amount is 0");
    assert(dashResNew.data.gmail_connected === false, "gmail_connected is false");
    assert(dashResNew.data.connected_email === null, "connected_email is null");
    assert(dashResNew.data.available_accounts?.length === 0, "available_accounts is empty array");

    // 1b. Subscriptions API call
    const subsResNew = await request({
      hostname: "localhost",
      path: "/api/subscriptions",
      method: "GET",
      headers: { Authorization: `Bearer ${newToken}` },
    });
    assert(subsResNew.status === 200, "Subscriptions API returns 200 OK");
    assert(subsResNew.data.subscriptions?.length === 0, "New user has 0 subscriptions");

    // 1c. Gmail status API call
    const gmailStatusNew = await request({
      hostname: "localhost",
      path: "/api/gmail/status",
      method: "GET",
      headers: { Authorization: `Bearer ${newToken}` },
    });
    assert(gmailStatusNew.data.connected === false, "Gmail status reports connected: false");
    assert(gmailStatusNew.data.status === "disconnected", "Gmail status reports disconnected");

    // -------------------------------------------------------------------------
    // TEST 2: Existing user with saved records who skips Gmail
    // (Must preserve and display only that user's genuine records)
    // -------------------------------------------------------------------------
    console.log("\n[Test 2] Testing Existing User with saved records who skips Gmail...");
    const [resExisting] = await db.query(
      "INSERT INTO users (name, email, email_verified, base_currency) VALUES (?, ?, 1, 'INR')",
      ["Existing User", existingEmail]
    );
    const existingUserId = resExisting.insertId;
    const existingToken = makeToken({ id: existingUserId, email: existingEmail, name: "Existing User" });

    // Insert genuine manual records
    await db.query(
      `INSERT INTO payments (
         user_id, payment_type, service_name, normalized_merchant, amount, currency,
         billing_cycle, next_billing_date, payment_date, source, category, subscription_status, created_at
       ) VALUES
       (?, 'subscription', 'Notion Plus', 'notion', 800.00, 'INR', 'monthly', '2026-11-01', '2026-10-01', 'manual', 'SUBSCRIPTION', 'active', NOW()),
       (?, 'subscription', 'Gym Membership', 'gym', 1500.00, 'INR', 'monthly', '2026-11-05', '2026-10-05', 'manual', 'SUBSCRIPTION', 'active', NOW())`,
      [existingUserId, existingUserId]
    );

    await db.query(
      `INSERT INTO subscriptions (
         user_id, service_name, normalized_merchant, amount, currency, billing_cycle,
         next_billing_date, status, source, category, created_at
       ) VALUES
       (?, 'Notion Plus', 'notion', 800.00, 'INR', 'monthly', '2026-11-01', 'active', 'manual', 'SUBSCRIPTION', NOW()),
       (?, 'Gym Membership', 'gym', 1500.00, 'INR', 'monthly', '2026-11-05', 'active', 'manual', 'SUBSCRIPTION', NOW())`,
      [existingUserId, existingUserId]
    );

    // Existing user logs in and skips Gmail
    const dashResExisting = await request({
      hostname: "localhost",
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${existingToken}` },
    });

    assert(dashResExisting.status === 200, "Dashboard returns 200 OK for existing user");
    assert(dashResExisting.data.payment_history?.length === 2, "Payment history preserves exactly 2 genuine saved payments");
    assert(dashResExisting.data.summary?.total_spending === 2300, "Total spending reflects saved records (800 + 1500 = 2300 INR)");
    assert(dashResExisting.data.summary?.subscription_count === 2, "Subscription count is exactly 2");
    assert(dashResExisting.data.gmail_connected === false, "gmail_connected is false (since Gmail was skipped)");

    // Subscriptions API returns existing manual subscriptions
    const subsResExisting = await request({
      hostname: "localhost",
      path: "/api/subscriptions",
      method: "GET",
      headers: { Authorization: `Bearer ${existingToken}` },
    });
    assert(subsResExisting.data.subscriptions?.length === 2, "User's 2 genuine subscriptions returned");

    // -------------------------------------------------------------------------
    // TEST 3: Disconnected Gmail connection does not leak or auto-reactivate
    // -------------------------------------------------------------------------
    console.log("\n[Test 3] Testing Disconnected Gmail account (must NOT auto-reactivate or leak)...");
    const [resDiscon] = await db.query(
      "INSERT INTO users (name, email, email_verified, base_currency) VALUES (?, ?, 1, 'INR')",
      ["Disconnected User", disconnectedEmail]
    );
    const disconUserId = resDiscon.insertId;
    const disconToken = makeToken({ id: disconUserId, email: disconnectedEmail, name: "Disconnected User" });

    // Insert a disconnected connection and old Gmail payments
    const [connDiscon] = await db.query(
      `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status, created_at, updated_at)
       VALUES (?, 'old_mailbox@gmail.com', 'dummy_encrypted_token', 0, 'disconnected', NOW(), NOW())`,
      [disconUserId]
    );
    const disconConnId = connDiscon.insertId;

    await db.query(
      `INSERT INTO payments (
         user_id, payment_type, service_name, amount, currency, source,
         gmail_account_email, gmail_connection_id, category, subscription_status, created_at
       ) VALUES
       (?, 'subscription', 'Old Gmail Service', 999.00, 'INR', 'gmail', 'old_mailbox@gmail.com', ?, 'SUBSCRIPTION', 'active', NOW())`,
      [disconUserId, disconConnId]
    );

    // Call dashboard for disconnected user
    const dashResDiscon = await request({
      hostname: "localhost",
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${disconToken}` },
    });

    assert(dashResDiscon.data.payment_history?.length === 0, "Disconnected Gmail payments do NOT leak into skipped/unconnected dashboard");
    assert(dashResDiscon.data.gmail_connected === false, "gmail_connected remains false");

    // Check DB: verify is_active remained 0 and was NOT auto-reactivated
    const [connCheck] = await db.query("SELECT is_active, sync_status FROM gmail_connections WHERE id = ?", [disconConnId]);
    assert(connCheck[0]?.is_active === 0, "DB is_active remains 0; disconnected connection was NOT reactivated");
    assert(connCheck[0]?.sync_status === "disconnected", "DB sync_status remains 'disconnected'");

    // -------------------------------------------------------------------------
    // TEST 4: Connected Gmail account displays its records and keeps separate identity
    // -------------------------------------------------------------------------
    console.log("\n[Test 4] Testing Connected Gmail User (Login identity separate from Gmail identity)...");
    const testSubSenseLogin = `subsense_login_${timestamp}@yahoo.com`;
    const testConnectedGmail = `gmail_mailbox_${timestamp}@gmail.com`;

    const [resConn] = await db.query(
      "INSERT INTO users (name, email, email_verified, base_currency) VALUES (?, ?, 1, 'INR')",
      ["Connected User", testSubSenseLogin]
    );
    const connUserId = resConn.insertId;
    const connToken = makeToken({ id: connUserId, email: testSubSenseLogin, name: "Connected User" });

    const [connActive] = await db.query(
      `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status, created_at, updated_at)
       VALUES (?, ?, 'dummy_token', 1, 'active', NOW(), NOW())`,
      [connUserId, testConnectedGmail]
    );
    const activeConnId = connActive.insertId;

    await db.query(
      `INSERT INTO payments (
         user_id, payment_type, service_name, amount, currency, source,
         gmail_account_email, gmail_connection_id, category, subscription_status, created_at
       ) VALUES
       (?, 'subscription', 'Connected Spotify', 179.00, 'INR', 'gmail', ?, ?, 'SUBSCRIPTION', 'active', NOW())`,
      [connUserId, testConnectedGmail, activeConnId]
    );

    const dashResConn = await request({
      hostname: "localhost",
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${connToken}` },
    });

    assert(dashResConn.data.gmail_connected === true, "gmail_connected is true");
    assert(dashResConn.data.user.email === testSubSenseLogin, "SubSense login identity is preserved");
    assert(dashResConn.data.connected_email === testConnectedGmail, "Connected Gmail identity is correctly separated");
    assert(dashResConn.data.payment_history?.length === 1, "Connected user's Gmail payment is returned");
    assert(dashResConn.data.payment_history[0]?.service_name === "Connected Spotify", "Service name matches Connected Spotify");

    // -------------------------------------------------------------------------
    // TEST 5: Two different SubSense accounts (Strict User Isolation)
    // -------------------------------------------------------------------------
    console.log("\n[Test 5] Testing Two Different SubSense Accounts (Zero Cross-Account Leakage)...");
    const [resUserA] = await db.query(
      "INSERT INTO users (name, email, email_verified, base_currency) VALUES (?, ?, 1, 'INR')",
      ["User A", userAEmail]
    );
    const userAId = resUserA.insertId;
    const tokenA = makeToken({ id: userAId, email: userAEmail, name: "User A" });

    const [resUserB] = await db.query(
      "INSERT INTO users (name, email, email_verified, base_currency) VALUES (?, ?, 1, 'INR')",
      ["User B", userBEmail]
    );
    const userBId = resUserB.insertId;
    const tokenB = makeToken({ id: userBId, email: userBEmail, name: "User B" });

    // User A payment
    await db.query(
      `INSERT INTO payments (user_id, payment_type, service_name, amount, currency, source, category, subscription_status, created_at)
       VALUES (?, 'subscription', 'AWS User A Cloud', 5000.00, 'INR', 'manual', 'SUBSCRIPTION', 'active', NOW())`,
      [userAId]
    );

    // User B payment
    await db.query(
      `INSERT INTO payments (user_id, payment_type, service_name, amount, currency, source, category, subscription_status, created_at)
       VALUES (?, 'subscription', 'DigitalOcean User B VPS', 800.00, 'INR', 'manual', 'SUBSCRIPTION', 'active', NOW())`,
      [userBId]
    );

    const dashA = await request({
      hostname: "localhost",
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenA}` },
    });

    const dashB = await request({
      hostname: "localhost",
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenB}` },
    });

    assert(dashA.data.payment_history?.length === 1, "User A sees exactly 1 payment");
    assert(dashA.data.payment_history[0]?.service_name === "AWS User A Cloud", "User A sees only User A's AWS payment");

    assert(dashB.data.payment_history?.length === 1, "User B sees exactly 1 payment");
    assert(dashB.data.payment_history[0]?.service_name === "DigitalOcean User B VPS", "User B sees only User B's DigitalOcean payment");

    // -------------------------------------------------------------------------
    // TEST 6: Frontend Stale LocalStorage Account Defense
    // User B maliciously or accidentally requests User A's account in query param
    // -------------------------------------------------------------------------
    console.log("\n[Test 6] Testing Stale/Foreign LocalStorage Account in Query Param...");
    const dashStaleAccount = await request({
      hostname: "localhost",
      path: `/api/payments/dashboard?account=${encodeURIComponent(userAEmail)}`,
      method: "GET",
      headers: { Authorization: `Bearer ${tokenB}` },
    });

    assert(dashStaleAccount.status === 200, "Dashboard handles unowned account safely");
    assert(
      !dashStaleAccount.data.payment_history.some((p) => p.service_name.includes("User A")),
      "User B NEVER receives User A's records, even when requesting User A's email in query"
    );
    assert(
      dashStaleAccount.data.payment_history[0]?.service_name === "DigitalOcean User B VPS",
      "User B receives only their own records"
    );

    console.log("\n================================================================================");
    console.log(`📊 TEST RESULTS: ${passed} PASSED, ${failed} FAILED`);
    console.log("================================================================================");

    if (server) server.close();
    process.exit(failed > 0 ? 1 : 0);
  } catch (err) {
    console.error("Test execution error:", err);
    if (server) server.close();
    process.exit(1);
  }
}

runStaleDataVerification();
