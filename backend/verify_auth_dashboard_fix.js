require("dotenv").config({ path: "./.env" });
const { pool: db } = require("./src/config/db");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const bcrypt = require("bcryptjs");
const app = require("./src/app");

let API_BASE = "http://localhost:5000/api";
let server = null;

async function runTestSuite() {
  console.log("=================================================================");
  console.log("  SUBSENSE AI: COMPREHENSIVE 401 AUTH & DASHBOARD VERIFICATION  ");
  console.log("=================================================================");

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
    const probe = await fetch(`http://localhost:5000/health`, { signal: AbortSignal.timeout(800) });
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

  try {
    // -------------------------------------------------------------
    // Setup test user and clean fixtures
    // -------------------------------------------------------------
    console.log("\n--- Step A: Setup Clean Test User & Fixtures ---");
    const testEmail = "auth_test_user_401@example.com";
    const testPassword = "Password123!";
    const passwordHash = await bcrypt.hash(testPassword, 12);

    await db.query("DELETE FROM users WHERE email = ?", [testEmail]);

    const [userRes] = await db.query(
      "INSERT INTO users (name, email, password_hash, email_verified) VALUES (?, ?, ?, 1)",
      ["Auth Test User", testEmail, passwordHash]
    );
    const userId = userRes.insertId;

    // Seed test payments for this user
    await db.query(
      "INSERT INTO payments (user_id, service_name, amount, payment_type, subscription_status, source, gmail_account_email) VALUES (?, 'Figma Pro', 1200.00, 'subscription', 'active', 'manual', NULL)",
      [userId]
    );
    await db.query(
      "INSERT INTO payments (user_id, service_name, amount, payment_type, subscription_status, source, gmail_account_email) VALUES (?, 'GitHub Copilot', 800.00, 'subscription', 'active', 'manual', NULL)",
      [userId]
    );

    assert(userId > 0, `Test user created with ID ${userId}`);

    // -------------------------------------------------------------
    // TEST 1: Initial Login Flow
    // -------------------------------------------------------------
    console.log("\n--- TEST 1: Initial Login Flow & Cookie Verification ---");
    const loginRes = await fetch(`${API_BASE}/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: testEmail, password: testPassword }),
    });

    assert(loginRes.status === 200, `Login returns HTTP 200 (got ${loginRes.status})`);
    const loginData = await loginRes.json();
    assert(loginData.success && !!loginData.token, "Login response contains access token");

    // Check Set-Cookie header
    const setCookieHeader = loginRes.headers.get("set-cookie") || "";
    assert(
      setCookieHeader.includes("subsense_refresh"),
      "Response sets HttpOnly subsense_refresh cookie"
    );
    assert(
      setCookieHeader.toLowerCase().includes("httponly"),
      "subsense_refresh cookie has HttpOnly flag"
    );

    // Extract cookie value
    const match = setCookieHeader.match(/subsense_refresh=([^;]+)/);
    let refreshCookie = match ? match[1] : "";
    assert(refreshCookie.length > 20, "Valid subsense_refresh cookie extracted");

    // -------------------------------------------------------------
    // TEST 2: Normal Dashboard Loading (Valid Token)
    // -------------------------------------------------------------
    console.log("\n--- TEST 2: Normal Dashboard Loading ---");
    const dashRes1 = await fetch(`${API_BASE}/payments/dashboard`, {
      headers: { Authorization: `Bearer ${loginData.token}` },
    });
    assert(dashRes1.status === 200, `Dashboard returns HTTP 200 (got ${dashRes1.status})`);
    const dashData1 = await dashRes1.json();
    assert(dashData1.summary.total_spending === 2000, `Dashboard spending totals match (expected 2000, got ${dashData1.summary.total_spending})`);
    assert(dashData1.payment_history.length === 2, `Dashboard returns 2 payment records`);

    // -------------------------------------------------------------
    // TEST 3: Repeated Hard Reloads
    // -------------------------------------------------------------
    console.log("\n--- TEST 3: Repeated Hard Reloads ---");
    let reloadsSucceeded = true;
    for (let i = 1; i <= 3; i++) {
      const res = await fetch(`${API_BASE}/payments/dashboard`, {
        headers: { Authorization: `Bearer ${loginData.token}` },
      });
      if (res.status !== 200) reloadsSucceeded = false;
    }
    assert(reloadsSucceeded, "3 repeated hard reloads return HTTP 200 consistently");

    // -------------------------------------------------------------
    // TEST 4: Access-Token Expiry & Direct 401 Detection
    // -------------------------------------------------------------
    console.log("\n--- TEST 4: Access-Token Expiry & Direct 401 Detection ---");
    // Decode session ID from loginData.token
    const decodedLogin = jwt.decode(loginData.token);
    const expiredToken = jwt.sign(
      { id: userId, email: testEmail, sid: decodedLogin.sid },
      process.env.JWT_SECRET,
      { expiresIn: -10 } // Expired 10 seconds ago
    );

    const expiredRes = await fetch(`${API_BASE}/payments/dashboard`, {
      headers: { Authorization: `Bearer ${expiredToken}` },
    });
    assert(expiredRes.status === 401, `Expired token directly returns HTTP 401 (got ${expiredRes.status})`);
    const expiredBody = await expiredRes.json();
    assert(expiredBody.error === "Invalid or expired token", "Response confirms 'Invalid or expired token'");

    // -------------------------------------------------------------
    // TEST 5: Automatic Refresh on 401 & Request Retry
    // -------------------------------------------------------------
    console.log("\n--- TEST 5: Automatic Refresh on 401 & Single Request Retry ---");
    // Simulate the apiClient.authFetch logic in JavaScript:
    let clientToken = expiredToken;
    let refreshCallsMade = 0;

    async function simulatedAuthFetch(url, options = {}, retryCount = 0) {
      const headers = { ...(options.headers || {}), Authorization: `Bearer ${clientToken}` };
      const response = await fetch(url, { ...options, headers });

      if (response.status === 401 && retryCount === 0) {
        // Trigger refresh using cookie
        refreshCallsMade++;
        const refreshResponse = await fetch(`${API_BASE}/auth/refresh`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: `subsense_refresh=${refreshCookie}`,
          },
        });

        if (refreshResponse.ok) {
          const cookieHeader = refreshResponse.headers.get("set-cookie");
          if (cookieHeader) {
            const match = cookieHeader.match(/subsense_refresh=([^;]+)/);
            if (match) refreshCookie = match[1];
          }
          const refreshData = await refreshResponse.json();
          clientToken = refreshData.token;
          // Retry original request once
          return simulatedAuthFetch(url, options, retryCount + 1);
        }
      }
      return response;
    }

    const recoveredDashRes = await simulatedAuthFetch(`${API_BASE}/payments/dashboard`);
    assert(recoveredDashRes.status === 200, `Dashboard recovered with HTTP 200 after 401 (got ${recoveredDashRes.status})`);
    assert(refreshCallsMade === 1, `Exactly one refresh call was dispatched`);
    const recoveredDashData = await recoveredDashRes.json();
    assert(recoveredDashData.summary.total_spending === 2000, `Recovered dashboard data is complete and accurate`);

    // -------------------------------------------------------------
    // TEST 6: Concurrent Duplicate Requests During Expiry (React StrictMode)
    // -------------------------------------------------------------
    console.log("\n--- TEST 6: Concurrent Duplicate Requests (React StrictMode Simulation) ---");
    // Reset client token to an expired token to test concurrent refresh deduplication
    clientToken = expiredToken;
    let sharedRefreshPromise = null;
    let deduplicatedRefreshCount = 0;

    async function deduplicatedRefresh() {
      if (sharedRefreshPromise) return sharedRefreshPromise;
      sharedRefreshPromise = (async () => {
        deduplicatedRefreshCount++;
        const res = await fetch(`${API_BASE}/auth/refresh`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Cookie: `subsense_refresh=${refreshCookie}`,
          },
        });
        const cookieHeader = res.headers.get("set-cookie");
        if (cookieHeader) {
          const match = cookieHeader.match(/subsense_refresh=([^;]+)/);
          if (match) refreshCookie = match[1];
        }
        const data = await res.json();
        sharedRefreshPromise = null;
        return data.token;
      })();
      return sharedRefreshPromise;
    }

    async function simulatedConcurrentFetch(url) {
      let res = await fetch(url, { headers: { Authorization: `Bearer ${clientToken}` } });
      if (res.status === 401) {
        const newToken = await deduplicatedRefresh();
        clientToken = newToken;
        res = await fetch(url, { headers: { Authorization: `Bearer ${newToken}` } });
      }
      return res;
    }

    // Fire 2 concurrent requests at the same millisecond (like StrictMode double invoke)
    const [concurrent1, concurrent2] = await Promise.all([
      simulatedConcurrentFetch(`${API_BASE}/payments/dashboard`),
      simulatedConcurrentFetch(`${API_BASE}/payments/dashboard`),
    ]);

    assert(concurrent1.status === 200, `Concurrent request 1 succeeded with HTTP 200`);
    assert(concurrent2.status === 200, `Concurrent request 2 succeeded with HTTP 200`);
    assert(deduplicatedRefreshCount === 1, `Refresh request was deduplicated: exactly 1 POST /api/auth/refresh made for both`);

    // -------------------------------------------------------------
    // TEST 7: Invalid / Revoked Refresh Token Behavior
    // -------------------------------------------------------------
    console.log("\n--- TEST 7: Invalid / Revoked Refresh Token Handling ---");
    // Create an invalid/revoked session cookie
    const badCookie = crypto.randomUUID() + "." + crypto.randomBytes(32).toString("hex");
    const badRefreshRes = await fetch(`${API_BASE}/auth/refresh`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `subsense_refresh=${badCookie}`,
      },
    });

    assert(badRefreshRes.status === 401, `Invalid refresh cookie returns HTTP 401 (got ${badRefreshRes.status})`);
    const badRefreshData = await badRefreshRes.json();
    assert(badRefreshData.success === false, "Invalid refresh response indicates success: false");

    // -------------------------------------------------------------
    // TEST 8: Account Switching with Authenticated Identity
    // -------------------------------------------------------------
    console.log("\n--- TEST 8: Account Switching & Query Parameter Protection ---");
    const acctSwitchRes = await fetch(`${API_BASE}/payments/dashboard?account=${encodeURIComponent(testEmail)}`, {
      headers: { Authorization: `Bearer ${clientToken}` },
    });
    assert(acctSwitchRes.status === 200, `Account-specific query returns HTTP 200`);
    const acctSwitchData = await acctSwitchRes.json();
    assert(acctSwitchData.user.email === testEmail, `User identity belongs to authenticated tenant (${testEmail})`);

    // Verify requesting an arbitrary unowned email does NOT leak someone else's data or return 401
    const unownedAcctRes = await fetch(`${API_BASE}/payments/dashboard?account=stranger_user@example.com`, {
      headers: { Authorization: `Bearer ${clientToken}` },
    });
    assert(unownedAcctRes.status === 200, `Unowned account request handled gracefully with HTTP 200 (falls back safely)`);
    const unownedData = await unownedAcctRes.json();
    assert(unownedData.user.id === userId, "Tenant identity is strictly preserved from verified JWT");

    // -------------------------------------------------------------
    // TEST 9: Other Protected API Routes Function With Refreshed Token
    // -------------------------------------------------------------
    console.log("\n--- TEST 9: Other Protected Routes Still Function ---");
    const paymentsRes = await fetch(`${API_BASE}/payments`, {
      headers: { Authorization: `Bearer ${clientToken}` },
    });
    assert(paymentsRes.status === 200, `GET /api/payments returns HTTP 200`);

    const notifRes = await fetch(`${API_BASE}/notifications`, {
      headers: { Authorization: `Bearer ${clientToken}` },
    });
    assert(notifRes.status === 200, `GET /api/notifications returns HTTP 200`);

    const gmailStatusRes = await fetch(`${API_BASE}/gmail/status`, {
      headers: { Authorization: `Bearer ${clientToken}` },
    });
    assert(gmailStatusRes.status === 200, `GET /api/gmail/status returns HTTP 200`);

    // -------------------------------------------------------------
    // TEST 10: Resilient Logout Flow (Even With Expired Token)
    // -------------------------------------------------------------
    console.log("\n--- TEST 10: Resilient Logout Flow ---");
    const logoutRes = await fetch(`${API_BASE}/auth/logout`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${expiredToken}`, // Expired token!
        Cookie: `subsense_refresh=${refreshCookie}`,
      },
    });
    assert(logoutRes.status === 200, `Logout succeeds with HTTP 200 even when access token is expired`);
    const logoutData = await logoutRes.json();
    assert(logoutData.success === true, "Logout response returns success: true");

    // Verify session is now revoked in database
    const [[revokedSession]] = await db.query(
      "SELECT revoked_at FROM sessions WHERE user_id = ? ORDER BY created_at DESC LIMIT 1",
      [userId]
    );
    assert(revokedSession && revokedSession.revoked_at !== null, "Session is revoked in MySQL database");

    // Verify refresh endpoint now fails after logout
    const afterLogoutRefresh = await fetch(`${API_BASE}/auth/refresh`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `subsense_refresh=${refreshCookie}`,
      },
    });
    assert(afterLogoutRefresh.status === 401, `Refresh fails with HTTP 401 after session revocation`);

    // -------------------------------------------------------------
    // Clean up test fixtures
    // -------------------------------------------------------------
    console.log("\n--- Cleanup Test Fixtures ---");
    await db.query("DELETE FROM users WHERE id = ?", [userId]);
    console.log("  [DONE] Test fixtures cleaned up.");

    console.log("\n=================================================================");
    console.log(`TEST SUITE RESULTS: ${passed} PASSED, ${failed} FAILED`);
    console.log("=================================================================");

    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }

    process.exit(failed > 0 ? 1 : 0);
  } catch (err) {
    console.error("Test execution encountered an error:", err);
    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    process.exit(1);
  }
}

runTestSuite();
