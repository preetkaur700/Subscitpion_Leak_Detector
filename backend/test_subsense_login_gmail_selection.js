require("dotenv").config({ path: "./.env" });
const { pool: db } = require("./src/config/db");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const app = require("./src/app");
const { encrypt } = require("./src/utils/encryption");
const { getAccountPaymentFilter } = require("./src/utils/accountFilter");
const { syncConnection, syncUser } = require("./src/services/gmailSyncService");

let API_BASE = "http://localhost:5000/api";
let server = null;

async function runTests() {
  console.log("=========================================================================");
  console.log("  SUBSENSE AI: LOGIN FAILURE & GMAIL CONNECTION SELECTION TEST SUITE   ");
  console.log("=========================================================================");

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

  // Ensure test server is listening
  try {
    const probe = await fetch("http://localhost:5000/health", { signal: AbortSignal.timeout(800) });
    if (!probe.ok && probe.status !== 503) throw new Error("Unhealthy");
  } catch {
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        const port = server.address().port;
        API_BASE = `http://localhost:${port}/api`;
        resolve();
      });
    });
  }

  const timestamp = Date.now();
  const testUserAEmail = `test_login_a_${timestamp}@example.com`;
  const testPassword = "Password123!";
  const passwordHash = await bcrypt.hash(testPassword, 12);
  let userAId = null;
  let userBId = null;

  try {
    // -------------------------------------------------------------------------
    // TEST 1: Valid Website Login
    // -------------------------------------------------------------------------
    console.log("\n--- Criterion 1: Valid Website Login ---");
    const [userARes] = await db.query(
      "INSERT INTO users (name, email, password_hash, email_verified) VALUES (?, ?, ?, 1)",
      ["User A Test", testUserAEmail, passwordHash]
    );
    userAId = userARes.insertId;

    const loginRes = await fetch(`${API_BASE}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-test-client": "auth-test-suite" },
      body: JSON.stringify({ email: testUserAEmail, password: testPassword }),
    });

    assert(loginRes.status === 200, `Login returns HTTP 200 (got ${loginRes.status})`);
    const loginData = await loginRes.json();
    assert(Boolean(loginData.token), "Login response returns valid JWT access token");
    assert(loginData.user?.email === testUserAEmail, `User email in response matches login email (${loginData.user?.email})`);
    assert(loginData.user?.id === userAId, `User ID in response matches database user (${loginData.user?.id})`);

    const setCookie = loginRes.headers.get("set-cookie") || "";
    assert(setCookie.includes("subsense_refresh"), "Login response sets HttpOnly subsense_refresh session cookie");

    // -------------------------------------------------------------------------
    // TEST 2: Invalid Password and Unknown User Rejection
    // -------------------------------------------------------------------------
    console.log("\n--- Criterion 2: Invalid Password and Unknown User ---");
    const wrongPassRes = await fetch(`${API_BASE}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-test-client": "auth-test-suite" },
      body: JSON.stringify({ email: testUserAEmail, password: "WrongPassword999!" }),
    });
    assert(wrongPassRes.status === 401, `Invalid password rejected with HTTP 401 (got ${wrongPassRes.status})`);
    const wrongPassData = await wrongPassRes.json();
    assert(wrongPassData.message === "Invalid email or password.", `Safe error message returned without credential enumeration`);

    const unknownUserRes = await fetch(`${API_BASE}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-test-client": "auth-test-suite" },
      body: JSON.stringify({ email: `nonexistent_${timestamp}@example.com`, password: testPassword }),
    });
    assert(unknownUserRes.status === 401, `Unknown user rejected with HTTP 401 (got ${unknownUserRes.status})`);
    const unknownUserData = await unknownUserRes.json();
    assert(unknownUserData.message === "Invalid email or password.", `Identical error message returned for unknown user`);

    const emptyCredsRes = await fetch(`${API_BASE}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-test-client": "auth-test-suite" },
      body: JSON.stringify({ email: "", password: "" }),
    });
    assert(emptyCredsRes.status === 400, `Empty credentials rejected with HTTP 400 (got ${emptyCredsRes.status})`);

    // -------------------------------------------------------------------------
    // TEST 3: Expired or Invalid Application Session
    // -------------------------------------------------------------------------
    console.log("\n--- Criterion 3: Expired or Invalid Application Session ---");
    const fakeToken = jwt.sign(
      { id: userAId, email: testUserAEmail, exp: Math.floor(Date.now() / 1000) - 3600 },
      process.env.JWT_SECRET
    );
    const expiredRes = await fetch(`${API_BASE}/payments/dashboard`, {
      headers: { Authorization: `Bearer ${fakeToken}` },
    });
    assert(expiredRes.status === 401, `Expired JWT rejected on protected route with HTTP 401 (got ${expiredRes.status})`);

    const invalidTokenRes = await fetch(`${API_BASE}/payments/dashboard`, {
      headers: { Authorization: "Bearer definitely-invalid-jwt-token" },
    });
    assert(invalidTokenRes.status === 401, `Malformed JWT rejected with HTTP 401 (got ${invalidTokenRes.status})`);

    const missingAuthRes = await fetch(`${API_BASE}/payments/dashboard`);
    assert(missingAuthRes.status === 401, `Missing Authorization header rejected with HTTP 401 (got ${missingAuthRes.status})`);

    // -------------------------------------------------------------------------
    // TEST 4: Login Followed by Page Refresh (Session Restoration)
    // -------------------------------------------------------------------------
    console.log("\n--- Criterion 4: Login Followed by Page Refresh ---");
    // Extract subsense_refresh cookie value from login response
    const cookieMatch = setCookie.match(/subsense_refresh=([^;]+)/);
    const refreshCookieVal = cookieMatch ? cookieMatch[1] : null;
    assert(Boolean(refreshCookieVal), "Extracted subsense_refresh cookie from login");

    const refreshRes = await fetch(`${API_BASE}/auth/refresh`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-test-client": "auth-test-suite",
        Cookie: `subsense_refresh=${refreshCookieVal}`,
      },
    });
    assert(refreshRes.status === 200, `Session refresh succeeds on simulated page reload with HTTP 200 (got ${refreshRes.status})`);
    const refreshData = await refreshRes.json();
    assert(Boolean(refreshData.token), "Restored session issues new access token");
    assert(refreshData.user?.email === testUserAEmail, `Restored session user matches login identity (${refreshData.user?.email})`);

    // Access dashboard using restored token
    const restoredDashboardRes = await fetch(`${API_BASE}/payments/dashboard`, {
      headers: { Authorization: `Bearer ${refreshData.token}` },
    });
    assert(restoredDashboardRes.status === 200, `Dashboard accessed seamlessly after session restoration with HTTP 200 (got ${restoredDashboardRes.status})`);

    // -------------------------------------------------------------------------
    // TEST 5: Login with Gmail A and Connect Gmail B
    // -------------------------------------------------------------------------
    console.log("\n--- Criterion 5: Login Gmail vs Connected Gmail Separation ---");
    const loginEmailA = testUserAEmail;
    const connectedMailboxB = `mailbox_b_${timestamp}@gmail.com`;
    const encryptedTokenB = encrypt(`mock_refresh_token_b_${timestamp}`);

    // Connect Mailbox B to User A in gmail_connections
    const [connBRes] = await db.query(
      `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status)
       VALUES (?, ?, ?, 1, 'active')`,
      [userAId, connectedMailboxB, encryptedTokenB]
    );
    const connBId = connBRes.insertId;

    // Cache connected Gmail in users table (as handleGmailOAuthConnection does)
    await db.query(
      "UPDATE users SET gmail_email = ?, refresh_token_encrypted = ?, gmail_sync_status = 'active' WHERE id = ?",
      [connectedMailboxB, encryptedTokenB, userAId]
    );

    // Verify user record: email is still Login Email A, while gmail_email is Mailbox B
    const [[userACheck]] = await db.query("SELECT email, gmail_email FROM users WHERE id = ?", [userAId]);
    assert(userACheck.email === loginEmailA, `User login email remains strictly Gmail A (${userACheck.email})`);
    assert(userACheck.gmail_email === connectedMailboxB, `User connected mailbox is Gmail B (${userACheck.gmail_email})`);

    // Insert payment for Mailbox B
    await db.query(
      `INSERT INTO payments (
         user_id, service_name, amount, currency, billing_cycle, payment_date,
         source, email_id, gmail_account_email, gmail_connection_id
       )
       VALUES (?, 'Adobe CC', 2399.00, 'INR', 'monthly', NOW(), 'gmail', ?, ?, ?)`,
      [userAId, `msg_b_${timestamp}`, connectedMailboxB, connBId]
    );

    // Verify dashboard returns Mailbox B payment
    const filter = await getAccountPaymentFilter(userAId, connectedMailboxB);
    assert(filter.activeGmailEmail === connectedMailboxB, `Account filter resolves active connected mailbox to Gmail B (${filter.activeGmailEmail})`);

    const [dashPayments] = await db.query(`SELECT * FROM payments WHERE ${filter.whereClause}`, filter.params);
    assert(dashPayments.length === 1, `Dashboard query returns 1 payment for connected mailbox`);
    assert(dashPayments[0].gmail_account_email === connectedMailboxB, `Payment is attributed to Gmail B (${dashPayments[0].gmail_account_email})`);
    assert(dashPayments[0].service_name === "Adobe CC", `Payment service is Adobe CC`);

    // -------------------------------------------------------------------------
    // TEST 6: Background Sync Selection of Eligible Connections
    // -------------------------------------------------------------------------
    console.log("\n--- Criterion 6: Background Sync Connection Selection ---");
    // Background sync selection query from gmailBackgroundSync.js
    const [eligibleConns] = await db.query(
      `SELECT id, user_id, email, sync_status, is_active
       FROM gmail_connections
       WHERE is_active = 1
         AND (sync_status != 'auth_expired' OR sync_status IS NULL)
         AND (sync_status != 'disconnected' OR sync_status IS NULL)
         AND (retry_after IS NULL OR retry_after <= UTC_TIMESTAMP())
         AND refresh_token_encrypted IS NOT NULL
         AND refresh_token_encrypted != ''
       ORDER BY last_synced_at ASC`
    );

    // Verify user A's connected mailbox B was selected
    const userAEligible = eligibleConns.find((c) => c.user_id === userAId);
    assert(Boolean(userAEligible), `Background worker selected eligible connection for User A`);
    assert(userAEligible.email === connectedMailboxB, `Background worker selected Mailbox B (${userAEligible.email}), NOT login email A`);

    // Verify database state of live existing connections (Connection ID 1, 2, 3, 4)
    const [liveConns] = await db.query(
      "SELECT id, user_id, email, is_active, sync_status FROM gmail_connections WHERE id IN (1, 2, 3, 4) ORDER BY id ASC"
    );

    const c1 = liveConns.find((c) => c.id === 1);
    const c2 = liveConns.find((c) => c.id === 2);
    const c3 = liveConns.find((c) => c.id === 3);
    const c4 = liveConns.find((c) => c.id === 4);

    assert(c1 && c1.user_id === 2 && c1.email === "jassara559@gmail.com", `Connection 1 belongs to user ID 2 with email jassara559@gmail.com`);
    assert(c1.is_active === 0 || c1.sync_status === "auth_expired", `Connection 1 is inactive or auth_expired (is_active=${c1.is_active}, sync_status='${c1.sync_status}')`);
    assert(c2 && c2.sync_status === "auth_expired", `Connection 2 is auth_expired (user 6)`);
    assert(c3 && c3.sync_status === "auth_expired", `Connection 3 is auth_expired (user 12)`);
    assert(c4 && c4.sync_status === "auth_expired", `Connection 4 is auth_expired (user 2)`);

    // Verify all 4 legacy connections with revoked tokens are excluded from sync
    const eligibleCountOfOriginal = liveConns.filter((c) => c.is_active === 1 && c.sync_status === "active").length;
    assert(eligibleCountOfOriginal === 0, `0 original expired connections are eligible for background sync`);

    // -------------------------------------------------------------------------
    // TEST 7: Account Ownership and Cross-Tenant Data Isolation
    // -------------------------------------------------------------------------
    console.log("\n--- Criterion 7: Account Ownership and Data Isolation ---");
    // Create User B
    const testUserBEmail = `test_tenant_b_${timestamp}@example.com`;
    const [userBRes] = await db.query(
      "INSERT INTO users (name, email, password_hash, email_verified) VALUES (?, ?, ?, 1)",
      ["User B Test", testUserBEmail, passwordHash]
    );
    userBId = userBRes.insertId;

    const tokenB = jwt.sign({ id: userBId, email: testUserBEmail }, process.env.JWT_SECRET, { expiresIn: "1h" });

    // User B attempts to access User A's dashboard
    const userBDashRes = await fetch(`${API_BASE}/payments/dashboard?account=${encodeURIComponent(connectedMailboxB)}`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    assert(userBDashRes.status === 200, `User B dashboard request returns HTTP 200 without exposing data`);
    const userBDashData = await userBDashRes.json();
    assert(userBDashData.payment_history?.length === 0, `User B cannot see User A's payments (got 0 payments)`);

    // User B attempts to switch to User A's Gmail connection
    const switchRes = await fetch(`${API_BASE}/gmail/select-account`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tokenB}` },
      body: JSON.stringify({ connectionId: connBId }),
    });
    assert(switchRes.status === 404, `User B attempting to select User A's connection rejected with HTTP 404 (got ${switchRes.status})`);

    // Direct syncUser for User B targeting User A's connection
    const crossSyncResult = await syncUser(userBId, { connectionId: connBId });
    assert(crossSyncResult.success === false && crossSyncResult.code === "FORBIDDEN", `Cross-tenant sync attempt rejected with FORBIDDEN (got ${crossSyncResult.code})`);

    // Direct syncConnection for User B calling User A's connection
    const crossConnResult = await syncConnection(connBId, { onlyNew: true }, userBId);
    assert(crossConnResult.success === false && crossConnResult.code === "FORBIDDEN", `Direct cross-tenant syncConnection rejected with FORBIDDEN (got ${crossConnResult.code})`);

    // -------------------------------------------------------------------------
    // TEST 8: Frontend Post-Login Route and Session Contract Verification
    // -------------------------------------------------------------------------
    console.log("\n--- Criterion 8: Frontend Post-Login Route Verification ---");
    const fs = require("fs");
    const loginJsx = fs.readFileSync("c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/frontend/src/pages/Login.jsx", "utf8");
    const googleSuccessJsx = fs.readFileSync("c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/frontend/src/pages/GoogleSuccess.jsx", "utf8");
    const connectGmailJsx = fs.readFileSync("c:/Users/Preet/OneDrive/Desktop/webdev/full-stack/Subscription-Leak-Detector/frontend/src/pages/ConnectGmail.jsx", "utf8");

    assert(
      loginJsx.includes('navigate("/dashboard"') && !loginJsx.includes('navigate("/connect-gmail")'),
      "Login.jsx navigates directly to /dashboard on successful login"
    );
    assert(
      loginJsx.includes('localStorage.setItem("email"') && loginJsx.includes('localStorage.setItem("token"'),
      "Login.jsx stores both token and email in localStorage"
    );
    assert(
      googleSuccessJsx.includes('navigate("/dashboard"') && !googleSuccessJsx.includes('navigate("/connect-gmail")'),
      "GoogleSuccess.jsx navigates directly to /dashboard"
    );
    assert(
      googleSuccessJsx.includes('localStorage.setItem("email"'),
      "GoogleSuccess.jsx stores user email in localStorage"
    );
    assert(
      connectGmailJsx.includes("getGmailStatus") && connectGmailJsx.includes('navigate("/dashboard"'),
      "ConnectGmail.jsx checks getGmailStatus and redirects to /dashboard if already connected"
    );

  } finally {
    // Clean up temporary test records
    if (userAId) {
      await db.query("DELETE FROM payments WHERE user_id = ?", [userAId]);
      await db.query("DELETE FROM gmail_connections WHERE user_id = ?", [userAId]);
      await db.query("DELETE FROM sessions WHERE user_id = ?", [userAId]);
      await db.query("DELETE FROM users WHERE id = ?", [userAId]);
    }
    if (userBId) {
      await db.query("DELETE FROM payments WHERE user_id = ?", [userBId]);
      await db.query("DELETE FROM gmail_connections WHERE user_id = ?", [userBId]);
      await db.query("DELETE FROM sessions WHERE user_id = ?", [userBId]);
      await db.query("DELETE FROM users WHERE id = ?", [userBId]);
    }

    if (server) {
      server.close();
    }
  }

  console.log("\n=========================================================================");
  console.log(`  TEST RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log("=========================================================================\n");

  if (failed > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runTests().catch((err) => {
  console.error("Unhandled test suite error:", err);
  process.exit(1);
});
