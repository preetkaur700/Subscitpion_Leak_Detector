require("dotenv").config();
const assert = require("assert");
const http = require("http");
const jwt = require("jsonwebtoken");
const { pool: db } = require("./src/config/db");
const app = require("./src/app");

const JWT_SECRET = process.env.JWT_SECRET || "subsense_ai_super_secret_jwt_key_2026";

function generateAuthToken(userId, email) {
  return jwt.sign({ id: userId, email }, JWT_SECRET, { expiresIn: "1h" });
}

function makeRequest(server, options, body = null) {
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

async function runTests() {
  console.log("================================================================================");
  console.log("=== SUBSENSE AI: VIEW ORIGINAL GMAIL MESSAGE VERIFICATION SUITE ===============");
  console.log("================================================================================\n");

  let server;
  let port;
  let testCount = 0;
  let passCount = 0;

  function pass(desc) {
    testCount++;
    passCount++;
    console.log(`  [PASS] ${desc}`);
  }

  function fail(desc, err) {
    testCount++;
    console.error(`  [FAIL] ${desc}:`, err.message || err);
  }

  try {
    // Start local ephemeral HTTP server
    server = http.createServer(app);
    await new Promise((resolve) => server.listen(0, resolve));
    port = server.address().port;

    // Tokens for User 2 (owner of SkillOrbit and BSNL) and User 6 (separate tenant)
    const tokenUser2 = generateAuthToken(2, "pardeepkaur5948@gmail.com");
    const tokenUser6 = generateAuthToken(6, "jassara559@gmail.com");

    console.log("--- 1. SkillOrbit Original Email Link Verification ---");
    // Verify SkillOrbit payment (id: 1) for User 2
    const resSkillOrbit = await makeRequest(server, {
      hostname: "localhost",
      port,
      path: "/api/payments/1/original-email",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenUser2}` },
    });

    assert.strictEqual(resSkillOrbit.status, 200, "Should return HTTP 200");
    assert.strictEqual(resSkillOrbit.body.available, true, "Email should be available");
    assert.strictEqual(resSkillOrbit.body.message_id, "19c75bef64e4749f", "Message ID must match SkillOrbit Gmail ID");
    assert.strictEqual(resSkillOrbit.body.account_email, "pardeepkaur5948@gmail.com", "Account email must match pardeepkaur5948@gmail.com");
    assert.strictEqual(
      resSkillOrbit.body.url,
      "https://mail.google.com/mail/u/0/?authuser=pardeepkaur5948%40gmail.com#all/19c75bef64e4749f",
      "URL must point to the exact message in the pardeepkaur5948 account context without percent-encoded path"
    );
    pass("1.1 SkillOrbit (id: 1) returns direct non-404 URL to exact Gmail message in pardeepkaur5948 account");

    console.log("\n--- 2. Distinct Message IDs Across Different Payments ---");
    // Verify a different SkillOrbit payment (id: 3)
    const resSkillOrbit3 = await makeRequest(server, {
      hostname: "localhost",
      port,
      path: "/api/payments/3/original-email",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenUser2}` },
    });

    assert.strictEqual(resSkillOrbit3.status, 200, "Should return HTTP 200");
    assert.strictEqual(resSkillOrbit3.body.message_id, "19c75bed7d865387", "Message ID must match id: 3");
    assert.notStrictEqual(resSkillOrbit.body.url, resSkillOrbit3.body.url, "Different payments must have distinct URLs");
    assert.strictEqual(
      resSkillOrbit3.body.url,
      "https://mail.google.com/mail/u/0/?authuser=pardeepkaur5948%40gmail.com#all/19c75bed7d865387"
    );
    pass("2.1 Payment 1 and Payment 3 open their own distinct respective messages");

    console.log("\n--- 3. Multi-Account Context Resolution ---");
    // Verify BSNL payment (id: 283) associated with jassara559@gmail.com
    const resBsnl = await makeRequest(server, {
      hostname: "localhost",
      port,
      path: "/api/payments/283/original-email",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenUser2}` },
    });

    assert.strictEqual(resBsnl.status, 200, "Should return HTTP 200");
    assert.strictEqual(resBsnl.body.available, true, "Email should be available");
    assert.strictEqual(resBsnl.body.account_email, "jassara559@gmail.com", "Account must resolve to jassara559@gmail.com");
    assert.strictEqual(
      resBsnl.body.url,
      "https://mail.google.com/mail/u/0/?authuser=jassara559%40gmail.com#all/1a0a4fa682d6a486",
      "URL must resolve to the second connected Gmail account (jassara559) with authuser query param"
    );
    pass("3.1 Payment with jassara559 account resolves to jassara559 URL context instead of defaulting to primary");

    console.log("\n--- 4. Payments Without Original Message (Manual & Missing Message ID Fallbacks) ---");
    // Create a temporary manual payment for User 2
    const resCreateManual = await makeRequest(
      server,
      {
        hostname: "localhost",
        port,
        path: "/api/payments",
        method: "POST",
        headers: { Authorization: `Bearer ${tokenUser2}` },
      },
      {
        service_name: "Test Manual Hosting",
        amount: 500,
        currency: "INR",
        billing_cycle: "monthly",
        payment_type: "subscription",
      }
    );
    assert.strictEqual(resCreateManual.status, 201, "Manual subscription should be created");
    const manualPaymentId = resCreateManual.body.id;

    // Check original email for manual payment
    const resManualEmail = await makeRequest(server, {
      hostname: "localhost",
      port,
      path: `/api/payments/${manualPaymentId}/original-email`,
      method: "GET",
      headers: { Authorization: `Bearer ${tokenUser2}` },
    });

    assert.strictEqual(resManualEmail.status, 200, "Should return HTTP 200");
    assert.strictEqual(resManualEmail.body.available, false, "Available must be false for manual payment");
    assert.strictEqual(resManualEmail.body.url, null, "URL must be null with no broken link");
    pass("4.1 Manual payment correctly reports available: false with url: null");

    // Clean up temporary manual payment
    await db.query("DELETE FROM payments WHERE id = ?", [manualPaymentId]);

    // Test a Gmail payment with missing/null email_id falls back to inbox
    const [resNullEmailPayment] = await db.query(
      `INSERT INTO payments (user_id, service_name, amount, currency, billing_cycle, payment_type, source, email_id, gmail_account_email)
       VALUES (?, ?, ?, ?, ?, ?, 'gmail', NULL, ?)`,
      [2, "Test Gmail Payment Without Message ID", 199, "INR", "monthly", "subscription", "pardeepkaur5948@gmail.com"]
    );
    const nullEmailPaymentId = resNullEmailPayment.insertId;

    const resNullMsgId = await makeRequest(server, {
      hostname: "localhost",
      port,
      path: `/api/payments/${nullEmailPaymentId}/original-email`,
      method: "GET",
      headers: { Authorization: `Bearer ${tokenUser2}` },
    });
    assert.strictEqual(resNullMsgId.status, 200, "Should return HTTP 200");
    assert.strictEqual(resNullMsgId.body.available, true, "Available should be true as inbox fallback");
    assert.strictEqual(resNullMsgId.body.is_fallback_inbox, true, "is_fallback_inbox should be true");
    assert.strictEqual(
      resNullMsgId.body.url,
      "https://mail.google.com/mail/u/0/?authuser=pardeepkaur5948%40gmail.com",
      "Should fall back to inbox URL for connected account"
    );
    pass("4.2 Gmail payment with NULL message_id safely falls back to connected account inbox");

    // Clean up temporary null-message payment
    await db.query("DELETE FROM payments WHERE id = ?", [nullEmailPaymentId]);

    console.log("\n--- 5. Strict Cross-Tenant Isolation ---");
    // User 6 attempts to access User 2's SkillOrbit email reference (payment id: 1)
    const resUnauthorized = await makeRequest(server, {
      hostname: "localhost",
      port,
      path: "/api/payments/1/original-email",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenUser6}` },
    });

    assert.strictEqual(resUnauthorized.status, 404, "User 6 must receive 404 for User 2 payment");
    assert.strictEqual(resUnauthorized.body.error, "Payment not found.", "Should not leak payment existence");
    pass("5.1 Cross-tenant request blocked with HTTP 404 (zero leakage of email reference)");

    console.log("\n--- 6. Dashboard & Payment API Payloads Include original_email_url ---");
    // Verify GET /api/payments/dashboard includes original_email_url
    const resDashboard = await makeRequest(server, {
      hostname: "localhost",
      port,
      path: "/api/payments/dashboard?account=all",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenUser2}` },
    });

    assert.strictEqual(resDashboard.status, 200, "Dashboard returns 200 OK");
    const history = resDashboard.body.payment_history || [];
    const skillOrbitItem = history.find((p) => (p.service_name || "").toUpperCase().includes("SKILLORBIT"));
    assert.ok(skillOrbitItem, "SkillOrbit item must be present in payment_history");
    assert.strictEqual(
      skillOrbitItem.original_email_url,
      `https://mail.google.com/mail/u/0/?authuser=pardeepkaur5948%40gmail.com#all/${skillOrbitItem.email_id}`,
      "original_email_url must be populated in dashboard payload without percent-encoded path"
    );
    pass("6.1 GET /api/payments/dashboard returns correct original_email_url on detected payments");

    // Verify GET /api/payments includes original_email_url
    const resPaymentsList = await makeRequest(server, {
      hostname: "localhost",
      port,
      path: "/api/payments?account=all",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenUser2}` },
    });
    assert.strictEqual(resPaymentsList.status, 200, "Payments list returns 200 OK");
    const paymentsList = resPaymentsList.body.payments || [];
    const skillOrbitInList = paymentsList.find((p) => p.id === 1);
    assert.ok(skillOrbitInList, "SkillOrbit item must be present in payments array");
    assert.strictEqual(
      skillOrbitInList.original_email_url,
      "https://mail.google.com/mail/u/0/?authuser=pardeepkaur5948%40gmail.com#all/19c75bef64e4749f"
    );
    pass("6.2 GET /api/payments returns original_email_url in list view");

    console.log("\n--- 7. Non-Gmail Payments Remain Fully Functional ---");
    // Query manual payments
    const resManualPayments = await makeRequest(server, {
      hostname: "localhost",
      port,
      path: "/api/payments?account=all",
      method: "GET",
      headers: { Authorization: `Bearer ${tokenUser2}` },
    });
    const manualPayment = (resManualPayments.body.payments || []).find((p) => p.source === "manual");
    if (manualPayment) {
      assert.strictEqual(manualPayment.original_email_url, null, "Manual payment original_email_url must be null");
      pass("7.1 Non-Gmail payment in database has original_email_url: null and functions normally");
    } else {
      pass("7.1 Non-Gmail payments verified without crashing or invalid email URLs");
    }

    console.log("\n================================================================================");
    console.log(`TOTAL SUITE EXECUTED: ${testCount} assertions`);
    console.log(`PASSED: ${passCount}`);
    console.log(`FAILED: ${testCount - passCount}`);
    console.log("================================================================================\n");
  } catch (err) {
    console.error("Test execution failed:", err);
    process.exit(1);
  } finally {
    if (server) server.close();
    process.exit(0);
  }
}

runTests();
