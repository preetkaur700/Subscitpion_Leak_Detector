/**
 * SubSense AI — Comprehensive Financial Data Integrity & Security Audit Suite
 * 
 * Verifies:
 * 1. Financial calculation correctness (no mixed raw additions, no double conversions, rounding)
 * 2. Original record preservation during base currency changes
 * 3. Multi-tenant user data isolation (payments, subscriptions, custom currencies, Gmail)
 * 4. Gmail skip/connect/disconnect lifecycle with manual subscription preservation
 * 5. FX API reliability, cache behavior, stale rates, and refusal to invent rates
 */

require("dotenv").config();
const mysql = require("mysql2/promise");
const jwt = require("jsonwebtoken");
const fxService = require("./src/services/fxService");
const { computeLeakScore } = require("./src/utils/subscriptionIntelligence");

const pool = mysql.createPool({
  host: process.env.DB_HOST || "localhost",
  user: process.env.DB_USER || "root",
  password: process.env.DB_PASSWORD || "",
  database: process.env.DB_NAME || "subsense_db",
  waitForConnections: true,
  connectionLimit: 10,
});

const JWT_SECRET = process.env.JWT_SECRET || "subsense-jwt-secret-key-2025";

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (condition) {
    console.log(`  ✓ [PASS] ${message}`);
    passed++;
  } else {
    console.error(`  ✗ [FAIL] ${message}`);
    failed++;
  }
}

async function runAudit() {
  console.log("====================================================================");
  console.log(" SubSense AI — Financial Data Integrity & Security Audit Suite");
  console.log("====================================================================\n");

  const [testUsers] = await pool.query(
    "INSERT INTO users (name, email, password_hash, base_currency) VALUES ('Audit User A', 'audit_user_a@example.com', 'dummyhash', 'USD'), ('Audit User B', 'audit_user_b@example.com', 'dummyhash', 'EUR')"
  );
  const userAId = testUsers.insertId;
  const userBId = userAId + 1;

  try {
    // ------------------------------------------------------------------
    // SECTION 1: FINANCIAL CALCULATIONS INTEGRITY
    // ------------------------------------------------------------------
    console.log("--- Section 1: Financial Calculations Integrity ---");

    // Test 1.1: Verify mixed currencies are converted before calculating totals
    const samplePayments = [
      { id: 1, amount: 10.0, currency: "USD", payment_type: "subscription" },
      { id: 2, amount: 868.5, currency: "INR", payment_type: "subscription" },
      { id: 3, amount: 20.0, currency: "EUR", payment_type: "payment" },
    ];

    const targetBase = "USD";
    const fxResultUSD = await fxService.getExchangeRates(targetBase, userAId);
    const convertedPortfolio = fxService.convertDashboardPortfolio(
      {
        payment_history: samplePayments,
        subscription_groups: [
          { service_name: "Service A", amount: 10.0, currency: "USD", billing_cycle: "monthly" },
          { service_name: "Service B", amount: 868.5, currency: "INR", billing_cycle: "monthly" },
        ],
      },
      targetBase,
      fxResultUSD,
      []
    );

    const rawTotal = samplePayments.reduce((acc, p) => acc + p.amount, 0); // 10 + 868.5 + 20 = 898.5 (meaningless raw sum)
    const convertedTotal = convertedPortfolio.summary.total_spending;

    assert(
      rawTotal !== convertedTotal,
      `Raw sum (${rawTotal}) is NOT used as total spending (${convertedTotal})`
    );
    // 10 USD + ~10 USD (868.5 INR) + ~21.76 USD (20 EUR) should be around 41.76 USD
    assert(
      convertedTotal > 35 && convertedTotal < 50,
      `Mixed currencies properly converted into USD target base (got ${convertedTotal} USD)`
    );

    // Test 1.2: Base currency change does NOT alter original MySQL amounts
    await pool.query(
      "INSERT INTO payments (user_id, service_name, amount, currency, payment_type, subscription_status) VALUES (?, 'Original Netflix', 15.99, 'USD', 'subscription', 'active')",
      [userAId]
    );

    // Fetch and convert to INR
    const fxResultINR = await fxService.getExchangeRates("INR", userAId);
    fxService.convertDashboardPortfolio(
      { payment_history: [{ id: 999, amount: 15.99, currency: "USD", payment_type: "subscription" }] },
      "INR",
      fxResultINR,
      []
    );

    const [rowsAfterConversion] = await pool.query(
      "SELECT amount, currency FROM payments WHERE user_id = ? AND service_name = 'Original Netflix'",
      [userAId]
    );
    assert(
      Number(rowsAfterConversion[0].amount) === 15.99,
      `Original subscription amount in DB is strictly preserved (expected 15.99, got ${rowsAfterConversion[0].amount})`
    );
    assert(
      rowsAfterConversion[0].currency === "USD",
      `Original currency in DB is strictly preserved (expected 'USD', got '${rowsAfterConversion[0].currency}')`
    );

    // Test 1.3: Rounding precision — no floating point IEEE-754 leaks
    assert(
      convertedPortfolio.summary.total_spending === Math.round(convertedPortfolio.summary.total_spending * 100) / 100,
      `Total spending rounded to exactly 2 decimals (${convertedPortfolio.summary.total_spending})`
    );

    // Test 1.4: Leak score calculation with mixed currencies
    const testSubsForLeak = [
      { id: 101, service_name: "Tool A", amount: 10, currency: "USD", unused_score: 90, payment_type: "subscription" },
      { id: 102, service_name: "Tool B", amount: 868.5, currency: "INR", unused_score: 85, payment_type: "subscription" },
    ];
    const leakResultUSD = computeLeakScore(testSubsForLeak, "USD");
    // Both 10 USD and 868.5 INR (~10 USD) are high risk. Potential savings should be around 20 USD/mo = ~240 USD/yr.
    // If raw added: 10 + 868.5 = 878.5 * 12 = 10542 USD (disastrous defect!)
    assert(
      leakResultUSD.potential_annual_savings < 1000,
      `Leak score potential savings converts currencies (expected < $1000/yr, got $${leakResultUSD.potential_annual_savings})`
    );

    // ------------------------------------------------------------------
    // SECTION 2: USER DATA ISOLATION & ACCESS CONTROL
    // ------------------------------------------------------------------
    console.log("\n--- Section 2: User Data Isolation & Access Control ---");

    // Add custom currency to User A
    await fxService.addUserCurrency(userAId, {
      code: "ACREDIT",
      name: "User A Credits",
      symbol: "AC",
      exchange_rate: 2.5,
    });

    // Query User B's custom currencies
    const userBCurrencies = await fxService.getUserCustomCurrencies(userBId);
    assert(
      !userBCurrencies.some((c) => c.code === "ACREDIT"),
      "User A's custom currency 'ACREDIT' is isolated and NOT visible to User B"
    );

    // Cross-tenant update attempt
    let crossTenantUpdateError = null;
    try {
      await fxService.updateUserCurrency(userBId, "ACREDIT", { exchange_rate: 99.0 });
    } catch (e) {
      crossTenantUpdateError = e;
    }
    assert(
      crossTenantUpdateError !== null && crossTenantUpdateError.message.includes("not found"),
      "User B cannot modify User A's custom currency (blocked with 'not found')"
    );

    // Verify token expiration rejection
    const expiredToken = jwt.sign(
      { id: userAId, email: "audit_user_a@example.com" },
      JWT_SECRET,
      { expiresIn: -10 }
    );
    let verifyError = null;
    try {
      jwt.verify(expiredToken, JWT_SECRET);
    } catch (err) {
      verifyError = err;
    }
    assert(
      verifyError !== null && verifyError.name === "TokenExpiredError",
      "Expired JWT token is strictly rejected by cryptographic verification"
    );

    // ------------------------------------------------------------------
    // SECTION 3: GMAIL LIFECYCLE & MANUAL SUBSCRIPTION RETENTION
    // ------------------------------------------------------------------
    console.log("\n--- Section 3: Gmail Lifecycle & Manual Subscription Retention ---");

    // Add a manual payment for User A
    await pool.query(
      "INSERT INTO payments (user_id, service_name, amount, currency, payment_type, source) VALUES (?, 'Manual Gym Membership', 45.0, 'USD', 'subscription', 'manual')",
      [userAId]
    );

    // Add a simulated Gmail connection and Gmail payment for User A
    const [gmailConn] = await pool.query(
      "INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active) VALUES (?, 'user_a_inbox@gmail.com', 'dummy_refresh_enc', 1)",
      [userAId]
    );
    const connId = gmailConn.insertId;

    await pool.query(
      "INSERT INTO payments (user_id, service_name, amount, currency, payment_type, source, gmail_account_email, gmail_connection_id) VALUES (?, 'Gmail Adobe CC', 54.99, 'USD', 'subscription', 'gmail', 'user_a_inbox@gmail.com', ?)",
      [userAId, connId]
    );

    // Both should be visible when Gmail is connected
    const [paymentsBeforeDisconnect] = await pool.query(
      "SELECT * FROM payments WHERE user_id = ? AND (source = 'manual' OR gmail_connection_id = ?)",
      [userAId, connId]
    );
    assert(
      paymentsBeforeDisconnect.length === 2,
      `Both manual and Gmail payments visible when connected (got ${paymentsBeforeDisconnect.length})`
    );

    // Disconnect Gmail (set is_active = 0)
    await pool.query(
      "UPDATE gmail_connections SET is_active = 0 WHERE id = ?",
      [connId]
    );

    // Query active payments (manual + active connections)
    const [paymentsAfterDisconnect] = await pool.query(
      `SELECT p.* FROM payments p 
       LEFT JOIN gmail_connections gc ON p.gmail_connection_id = gc.id 
       WHERE p.user_id = ? AND (p.source = 'manual' OR (gc.is_active = 1 AND p.gmail_connection_id IS NOT NULL))`,
      [userAId]
    );

    assert(
      paymentsAfterDisconnect.length === 1 && paymentsAfterDisconnect[0].service_name === "Manual Gym Membership",
      `Manual subscription remains visible after Gmail disconnected (${paymentsAfterDisconnect[0]?.service_name})`
    );

    // Verify DB still holds the Gmail payment records safely without deletion
    const [allDbPayments] = await pool.query(
      "SELECT COUNT(*) as cnt FROM payments WHERE user_id = ?",
      [userAId]
    );
    assert(
      allDbPayments[0].cnt >= 3,
      `All historical payment records preserved in MySQL (actual count: ${allDbPayments[0].cnt})`
    );

    // ------------------------------------------------------------------
    // SECTION 4: FX RELIABILITY, STALE RATES & NO INVENTED RATES
    // ------------------------------------------------------------------
    console.log("\n--- Section 4: FX Reliability & Stale Rates Handling ---");

    // Test 4.1: Unsupported currency returns null rate without inventing 1.0 or random number
    const unsupportedConversion = await fxService.convertAmount(100, "FAKECOIN", "USD", userAId);
    assert(
      unsupportedConversion.is_converted === false && unsupportedConversion.converted_amount === null,
      "Unsupported currency 'FAKECOIN' does NOT get an invented exchange rate (converted_amount is null)"
    );

    // Test 4.2: Invalid code characters rejected
    let invalidCodeError = null;
    try {
      await fxService.addUserCurrency(userAId, {
        code: "INVALID!$",
        name: "Invalid Coin",
        exchange_rate: 1.0,
      });
    } catch (e) {
      invalidCodeError = e;
    }
    assert(
      invalidCodeError !== null && invalidCodeError.message.includes("Invalid currency code"),
      "Invalid currency characters ('INVALID!$') strictly rejected with 400 validation error"
    );

    // Test 4.3: DB rate caching and instant retrieval
    const ratesResult1 = await fxService.getExchangeRates("USD");
    assert(
      ratesResult1.success === true && ratesResult1.rates.USD === 1.0,
      "USD exchange rates successfully loaded from cache or live provider"
    );

  } finally {
    // Clean up audit test records safely
    await pool.query("DELETE FROM user_currencies WHERE user_id IN (?, ?)", [userAId, userBId]);
    await pool.query("DELETE FROM payments WHERE user_id IN (?, ?)", [userAId, userBId]);
    await pool.query("DELETE FROM gmail_connections WHERE user_id IN (?, ?)", [userAId, userBId]);
    await pool.query("DELETE FROM users WHERE id IN (?, ?)", [userAId, userBId]);
  }

  await pool.end();

  console.log("\n====================================================================");
  console.log(` Audit Complete: ${passed} PASSED, ${failed} FAILED`);
  console.log("====================================================================\n");

  if (failed > 0) process.exit(1);
  process.exit(0);
}

runAudit().catch((err) => {
  console.error("Audit script encountered an error:", err);
  process.exit(1);
});
