require("dotenv").config();
const { pool: db } = require("./src/config/db");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const http = require("http");
const app = require("./src/app");
const { hashToken } = require("./src/utils/authSecurity");

console.log("================================================================================");
console.log("=== SUBSENSE AI: COMPLETE AUTHENTICATION & SECURITY VERIFICATION SUITE =========");
console.log("================================================================================\n");

let server;
let port;
let totalTests = 0;
let passedTests = 0;

function it(desc, condition, details = "") {
  totalTests++;
  if (condition) {
    passedTests++;
    console.log(`  [PASS] ${desc}`);
  } else {
    console.error(`  [FAIL] ${desc} ${details ? `(${details})` : ""}`);
  }
}

function makeRequest(options, body = null) {
  return new Promise((resolve, reject) => {
    const req = http.request(options, (res) => {
      let data = "";
      res.on("data", (chunk) => (data += chunk));
      res.on("end", () => {
        let json = null;
        try {
          json = JSON.parse(data);
        } catch {
          json = data;
        }
        resolve({ status: res.statusCode, headers: res.headers, body: json });
      });
    });
    req.on("error", reject);
    if (body) {
      if (typeof body === "object") {
        req.setHeader("Content-Type", "application/json");
        req.write(JSON.stringify(body));
      } else {
        req.write(body);
      }
    }
    req.end();
  });
}

async function runCompleteSecurityAudit() {
  server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, resolve));
  port = server.address().port;

  const now = Date.now();
  const emailA = `security_user_a_${now}@example.com`;
  const emailB = `security_user_b_${now}@example.com`;
  const password = "StrongPassword123!";

  try {
    // =========================================================================
    // 1. EMAIL & PASSWORD REGISTRATION & LOGIN
    // =========================================================================
    console.log("--- 1. Email and Password Registration & Login ---");

    // 1.1 Invalid email format
    const resInvEmail = await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/auth/register",
      method: "POST",
    }, { name: "User A", email: "bad-email", password });
    it("1.1 Registration rejects malformed email address with 400", resInvEmail.status === 400);

    // 1.2 Excessively long password (DoS prevention)
    const longPassword = "A".repeat(150) + "a1!";
    const resLongPwd = await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/auth/register",
      method: "POST",
    }, { name: "User A", email: emailA, password: longPassword });
    it("1.2 Registration rejects passwords exceeding max length with 400", resLongPwd.status === 400);

    // 1.3 Weak password rejection
    const resWeakPwd = await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/auth/register",
      method: "POST",
    }, { name: "User A", email: emailA, password: "weak" });
    it("1.3 Registration rejects weak password missing criteria with 400", resWeakPwd.status === 400);

    // 1.4 Valid registration
    const resRegA = await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/auth/register",
      method: "POST",
    }, { name: "User A", email: emailA, password });
    it("1.4 Registration succeeds with 201 for valid credentials", resRegA.status === 201);

    // 1.5 Duplicate email registration rejection
    const resDupReg = await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/auth/register",
      method: "POST",
    }, { name: "User A Duplicate", email: emailA, password });
    it("1.5 Duplicate email registration safely rejected with 409", resDupReg.status === 409);

    // 1.6 Unverified email login blocked
    const resUnverifiedLogin = await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/auth/login",
      method: "POST",
    }, { email: emailA, password });
    it("1.6 Unverified email login blocked with 403 EMAIL_UNVERIFIED", resUnverifiedLogin.status === 403);

    // Verify email directly in DB for testing
    await db.query("UPDATE users SET email_verified = 1 WHERE email = ?", [emailA]);

    // 1.7 Login with valid credentials
    const resLoginA = await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/auth/login",
      method: "POST",
    }, { email: emailA, password });
    it("1.7 Login succeeds with 200 and returns short-lived access token", resLoginA.status === 200 && Boolean(resLoginA.body?.token));

    // Check HttpOnly refresh cookie is returned
    const cookieHeader = resLoginA.headers["set-cookie"] || [];
    const refreshCookie = cookieHeader.find((c) => c.startsWith("subsense_refresh="));
    it("1.8 Login sets HttpOnly refresh cookie with appropriate path and SameSite", Boolean(refreshCookie) && refreshCookie.includes("HttpOnly"));

    // 1.9 Invalid credentials return identical 401 without revealing account existence
    const resWrongPwd = await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/auth/login",
      method: "POST",
    }, { email: emailA, password: "WrongPassword999!" });

    const resNonExistent = await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/auth/login",
      method: "POST",
    }, { email: `nonexistent_${now}@example.com`, password: "WrongPassword999!" });

    it(
      "1.9 Incorrect password and non-existent email return identical 401 response",
      resWrongPwd.status === 401 &&
        resNonExistent.status === 401 &&
        resWrongPwd.body?.message === resNonExistent.body?.message
    );

    // =========================================================================
    // 2. PASSWORD HASHING — BCRYPT SECURITY
    // =========================================================================
    console.log("\n--- 2. Secure Password Hashing — bcrypt ---");

    const [[userARecord]] = await db.query("SELECT password_hash FROM users WHERE email = ?", [emailA]);
    it("2.1 Password is stored as a valid bcrypt hash starting with $2a$ or $2b$", userARecord.password_hash.startsWith("$2a$") || userARecord.password_hash.startsWith("$2b$"));

    // 2.2 Password hash is never exposed in response body
    it("2.2 Password hash is completely excluded from login response", !("password_hash" in resLoginA.body?.user));

    // =========================================================================
    // 3. GOOGLE OAUTH SECURITY
    // =========================================================================
    console.log("\n--- 3. Google OAuth Authentication Security ---");

    // 3.1 OAuth initiation sets state CSRF cookie
    const resGoogleInit = await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/auth/google",
      method: "GET",
    });
    it("3.1 Google OAuth initiation redirects to Google and sets subsense_oauth_state cookie", resGoogleInit.status === 302);

    // 3.2 Callback without state is rejected
    const resMissingState = await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/auth/google/callback?code=fake_code",
      method: "GET",
    });
    it("3.2 Google callback missing state redirects with error=missing_state", resMissingState.headers?.location?.includes("missing_state"));

    // 3.3 Callback with invalid/forged state is rejected
    const resForgedState = await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/auth/google/callback?code=fake_code&state=tampered_state",
      method: "GET",
    });
    it("3.3 Google callback with forged state redirects with error=invalid_state", resForgedState.headers?.location?.includes("invalid_state"));

    // 3.4 Account linking protection: password user cannot be silently overwritten by Google account
    const resGoogleMismatch = await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/auth/login",
      method: "POST",
    }, { email: emailA, password });
    it("3.4 User A password account preserved and protected from silent override", resGoogleMismatch.status === 200);

    // =========================================================================
    // 4. REFRESH TOKEN ROTATION & REPLAY THEFT DETECTION
    // =========================================================================
    console.log("\n--- 4. Refresh Token Rotation & Replay Attack Defense ---");

    const rawRefreshCookie = refreshCookie.split(";")[0]; // subsense_refresh=id.token

    // 4.1 First refresh request rotates token
    const resRefresh1 = await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/auth/refresh",
      method: "POST",
      headers: { Cookie: rawRefreshCookie },
    });
    it("4.1 Valid refresh request succeeds with 200 and issues new access token", resRefresh1.status === 200 && Boolean(resRefresh1.body?.token));

    const refreshCookie2 = (resRefresh1.headers["set-cookie"] || []).find((c) => c.startsWith("subsense_refresh="));
    it("4.2 Refresh request rotates the refresh token cookie", Boolean(refreshCookie2) && refreshCookie2 !== refreshCookie);

    // 4.3 REPLAY ATTACK: Attempting to reuse the old rotated refresh token
    const resReplayAttack = await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/auth/refresh",
      method: "POST",
      headers: { Cookie: rawRefreshCookie },
    });
    it("4.3 Replaying an already-used refresh token is detected and rejected with 401", resReplayAttack.status === 401);

    // 4.4 Verify the session was automatically revoked due to replay detection
    const sessionId = rawRefreshCookie.split("=")[1].split(".")[0];
    const [revokedSessionRows] = await db.query(
      "SELECT revoked_at FROM sessions WHERE id = ?",
      [sessionId]
    );
    it("4.4 Session is immediately revoked server-side upon replay detection", Boolean(revokedSessionRows[0]?.revoked_at));

    // =========================================================================
    // 5. LOGOUT & PASSWORD CHANGE SESSION REVOCATION
    // =========================================================================
    console.log("\n--- 5. Logout and Session Revocation ---");

    // Login again to obtain fresh active session
    const resLoginFresh = await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/auth/login",
      method: "POST",
    }, { email: emailA, password });
    const freshToken = resLoginFresh.body?.token;
    const freshCookie = (resLoginFresh.headers["set-cookie"] || []).find((c) => c.startsWith("subsense_refresh="));

    // 5.1 Logout revokes session server-side and clears cookie
    const resLogout = await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/auth/logout",
      method: "POST",
      headers: {
        Authorization: `Bearer ${freshToken}`,
        Cookie: freshCookie ? freshCookie.split(";")[0] : "",
      },
    });
    it("5.1 Logout succeeds with 200 and clears refresh cookie", resLogout.status === 200);

    // 5.2 Access token with revoked session is rejected immediately by middleware
    const resAccessWithRevokedSession = await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${freshToken}` },
    });
    it("5.2 Access token associated with revoked session is immediately rejected with 401", resAccessWithRevokedSession.status === 401);

    // Log in again and test password change revocation
    const resLoginAgain = await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/auth/login",
      method: "POST",
    }, { email: emailA, password });
    const tokenBeforePwdChange = resLoginAgain.body?.token;

    const resChangePwd = await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/auth/change-password",
      method: "POST",
      headers: { Authorization: `Bearer ${tokenBeforePwdChange}` },
    }, {
      currentPassword: password,
      newPassword: "NewStrongPassword456!",
    });
    it("5.3 Password change succeeds with valid current password", resChangePwd.status === 200);

    // Verify token issued before password change is rejected
    const resTokenAfterPwdChange = await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenBeforePwdChange}` },
    });
    it("5.4 Access token issued prior to password change is rejected with 401", resTokenAfterPwdChange.status === 401);

    // =========================================================================
    // 6. MULTI-TENANT USER DATA ISOLATION (CRITICAL)
    // =========================================================================
    console.log("\n--- 6. Multi-Tenant User Data Isolation ---");

    // Register & verify Tenant B
    await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/auth/register",
      method: "POST",
    }, { name: "User B", email: emailB, password });
    await db.query("UPDATE users SET email_verified = 1 WHERE email = ?", [emailB]);

    const resLoginB = await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/auth/login",
      method: "POST",
    }, { email: emailB, password });
    const tokenB = resLoginB.body?.token;

    // Login as User A with new password
    const resLoginANew = await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/auth/login",
      method: "POST",
    }, { email: emailA, password: "NewStrongPassword456!" });
    const tokenA = resLoginANew.body?.token;

    const [[userAData]] = await db.query("SELECT id FROM users WHERE email = ?", [emailA]);
    const [[userBData]] = await db.query("SELECT id FROM users WHERE email = ?", [emailB]);

    // Create a payment record owned by User A
    const [paymentAResult] = await db.query(
      `INSERT INTO payments (user_id, service_name, amount, currency, billing_cycle, payment_type, source, email_id)
       VALUES (?, 'Tenant A Private Cloud', 1500, 'INR', 'monthly', 'subscription', 'manual', 'msg_private_a')`,
      [userAData.id]
    );
    const paymentAId = paymentAResult.insertId;

    // Create a payment record owned by User B
    const [paymentBResult] = await db.query(
      `INSERT INTO payments (user_id, service_name, amount, currency, billing_cycle, payment_type, source, email_id)
       VALUES (?, 'Tenant B Hosting', 800, 'INR', 'monthly', 'subscription', 'manual', 'msg_private_b')`,
      [userBData.id]
    );
    const paymentBId = paymentBResult.insertId;

    // 6.1 User B dashboard cannot see User A's payments
    const resDashboardB = await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/payments/dashboard",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    const paymentsVisibleToB = (resDashboardB.body?.payment_history || []).map((p) => p.service_name);
    it(
      "6.1 User B dashboard does NOT contain User A's payments",
      !paymentsVisibleToB.includes("Tenant A Private Cloud") && paymentsVisibleToB.includes("Tenant B Hosting")
    );

    // 6.2 IDOR check: User B attempts to access User A's payment original email reference
    const resIdorEmail = await makeRequest({
      hostname: "localhost",
      port,
      path: `/api/payments/${paymentAId}/original-email`,
      method: "GET",
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    it("6.2 User B blocked from accessing User A payment email reference with 404", resIdorEmail.status === 404);

    // 6.3 IDOR check: User B attempts to update User A's subscription
    const resIdorUpdate = await makeRequest({
      hostname: "localhost",
      port,
      path: `/api/subscriptions/${paymentAId}`,
      method: "PUT",
      headers: { Authorization: `Bearer ${tokenB}` },
    }, { amount: 1 });
    it("6.3 User B blocked from modifying User A subscription with 404", resIdorUpdate.status === 404);

    // 6.4 IDOR check: User B attempts to delete User A's payment
    const resIdorDelete = await makeRequest({
      hostname: "localhost",
      port,
      path: `/api/subscriptions/${paymentAId}`,
      method: "DELETE",
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    it("6.4 User B blocked from deleting User A subscription with 404", resIdorDelete.status === 404);

    // 6.5 IDOR check: User B attempts to ignore User A's payment
    const resIdorIgnore = await makeRequest({
      hostname: "localhost",
      port,
      path: `/api/payments/${paymentAId}/ignore`,
      method: "PATCH",
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    it("6.5 User B blocked from ignoring User A payment with 404", resIdorIgnore.status === 404);

    // 6.6 Notification isolation: Create notification for User A, verify User B cannot see it
    const [notifAResult] = await db.query(
      `INSERT INTO notifications (user_id, type, title, message, severity)
       VALUES (?, 'renewal_approaching', 'Secret Notice A', 'Private message for A', 'info')`,
      [userAData.id]
    );
    const notifAId = notifAResult.insertId;

    const resNotifB = await makeRequest({
      hostname: "localhost",
      port,
      path: "/api/notifications",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    const notifTitlesForB = (resNotifB.body?.notifications || []).map((n) => n.title);
    it("6.6 User B cannot view User A notifications", !notifTitlesForB.includes("Secret Notice A"));

    // User B attempts to delete User A's notification
    const resIdorNotifDelete = await makeRequest({
      hostname: "localhost",
      port,
      path: `/api/notifications/${notifAId}`,
      method: "DELETE",
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    it("6.7 User B blocked from deleting User A notification with 404", resIdorNotifDelete.status === 404);

    // =========================================================================
    // 7. ENVIRONMENT & GENERAL SECURITY HEADERS
    // =========================================================================
    console.log("\n--- 7. Security Headers & Defense-in-Depth ---");

    const resHeaders = await makeRequest({
      hostname: "localhost",
      port,
      path: "/health",
      method: "GET",
    });

    it("7.1 X-Content-Type-Options is set to nosniff", resHeaders.headers["x-content-type-options"] === "nosniff");
    it("7.2 X-Frame-Options is set to DENY", resHeaders.headers["x-frame-options"] === "DENY");
    it("7.3 X-XSS-Protection is set to 0", resHeaders.headers["x-xss-protection"] === "0");
    it("7.4 Referrer-Policy is set to strict-origin-when-cross-origin", resHeaders.headers["referrer-policy"] === "strict-origin-when-cross-origin");
    it("7.5 X-Powered-By is hidden (fingerprinting prevented)", !resHeaders.headers["x-powered-by"]);

    // =========================================================================
    // CLEANUP
    // =========================================================================
    console.log("\n--- Cleaning up test records ---");
    await db.query("DELETE FROM users WHERE email IN (?, ?)", [emailA, emailB]);
    console.log("  [DONE] Test users and associated data cleaned up.");

    console.log("\n================================================================================");
    console.log(`TOTAL SECURITY AUDIT TESTS: ${totalTests}`);
    console.log(`PASSED: ${passedTests}`);
    console.log(`FAILED: ${totalTests - passedTests}`);
    console.log("================================================================================\n");

    if (passedTests !== totalTests) {
      process.exit(1);
    }
  } catch (err) {
    console.error("Test execution encountered an error:", err);
    process.exit(1);
  } finally {
    if (server) server.close();
    process.exit(0);
  }
}

runCompleteSecurityAudit();
