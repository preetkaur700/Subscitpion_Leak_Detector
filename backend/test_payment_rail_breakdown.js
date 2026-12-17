require("dotenv").config();
const assert = require("assert");
const express = require("express");
const http = require("http");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const { pool: db, initializeDatabase } = require("./src/config/db");
const paymentRoutes = require("./src/routes/paymentRoutes");
const { detectPaymentRail, normalizeBankTransaction, maskUpiReference, hashReference } = require("./src/modules/bankIntegration/bank.normalizer");

function makeToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, name: user.name },
    process.env.JWT_SECRET || "subsense_secret",
    { expiresIn: "1h" }
  );
}

async function runTests() {
  console.log("=================================================================");
  console.log("   SUBSENSE AI — DYNAMIC PAYMENT RAIL BREAKDOWN TEST SUITE       ");
  console.log("=================================================================");

  await initializeDatabase();

  // 1. Unit test rail detection & status normalization
  console.log("--- 1. Rail Detection & Failed/Pending/Refund Normalization ---");
  assert.strictEqual(detectPaymentRail({ narration: "UPI/NETFLIX.COM/Monthly" }), "UPI");
  assert.strictEqual(detectPaymentRail({ narration: "NACH/ICICI HOME LOAN EMI/AutoDebit" }), "NACH");
  assert.strictEqual(detectPaymentRail({ narration: "BBPS/TATA POWER ELECTRICITY" }), "BBPS");
  assert.strictEqual(detectPaymentRail({ narration: "CARD/AMAZON PRIME ANNUAL" }), "CARD");
  assert.strictEqual(detectPaymentRail({ narration: "NEFT/ACME TECH SALARY CREDIT" }), "NEFT");
  assert.strictEqual(detectPaymentRail({ narration: "IMPS/123456789/FRIEND" }), "IMPS");
  assert.strictEqual(detectPaymentRail({ narration: "ACH/HDFC ERGO INSURANCE" }), "ACH");

  const failedNorm = normalizeBankTransaction(
    {
      accountId: 1,
      externalTransactionId: "TXN-FAIL-1",
      merchant: "Netflix",
      narration: "UPI/DR/987654321/NETFLIX FAILED INSUFFICIENT FUNDS",
      amount: 649,
      currency: "INR",
      transactionDate: "2026-12-01",
      direction: "Debit",
      status: "failed",
    },
    { userId: 1, environment: "sandbox", sourceOverride: "BANK_SANDBOX" }
  );
  assert.strictEqual(failedNorm.paymentRail, "UPI");
  assert.strictEqual(failedNorm.paymentStatus, "failed");
  assert.strictEqual(failedNorm.upiReference, maskUpiReference("987654321"));
  assert.strictEqual(failedNorm.upiReferenceHash, hashReference("987654321"));

  const app = express();
  app.use(express.json());
  app.use("/api/payments", paymentRoutes);

  const server = http.createServer(app);
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const baseUrl = `http://127.0.0.1:${server.address().port}`;

  async function api(path, token) {
    const res = await fetch(`${baseUrl}${path}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, data };
  }

  let userAId = null;
  let userBId = null;

  try {
    const uniq = Date.now();
    const [uA] = await db.query(
      "INSERT INTO users (name, email, password_hash, base_currency) VALUES (?, ?, 'hash', 'INR')",
      ["Rail Test A", `rail_a_${uniq}@example.com`]
    );
    userAId = uA.insertId;
    const tokenA = makeToken({ id: userAId, email: `rail_a_${uniq}@example.com`, name: "Rail Test A" });

    const [uB] = await db.query(
      "INSERT INTO users (name, email, password_hash, base_currency) VALUES (?, ?, 'hash', 'INR')",
      ["Rail Test B", `rail_b_${uniq}@example.com`]
    );
    userBId = uB.insertId;
    const tokenB = makeToken({ id: userBId, email: `rail_b_${uniq}@example.com`, name: "Rail Test B" });

    // Empty user -> 0 transactions, empty rails
    console.log("--- 2. Empty State & Dynamic DB Insert / Delete Reactivity ---");
    const emptyBreak = await api("/api/payments/rail-breakdown", tokenA);
    assert.strictEqual(emptyBreak.status, 200);
    assert.strictEqual(emptyBreak.data.total_transactions, 0);
    assert.strictEqual(emptyBreak.data.rails.length, 0);

    // Setup bank connection & account for User A
    const [connRes] = await db.query(
      `INSERT INTO bank_connections (user_id, provider, mode, external_reference, status, last_synced_at)
       VALUES (?, 'aa_sandbox', 'sandbox', ?, 'Active', NOW())`,
      [userAId, `conn_rail_${uniq}`]
    );
    const [acctRes] = await db.query(
      `INSERT INTO bank_accounts (connection_id, user_id, external_account_id, masked_account_number, account_type, bank_name, is_selected, status)
       VALUES (?, ?, ?, 'XXXX1111', 'Savings', 'HDFC Bank', 1, 'Active')`,
      [connRes.insertId, userAId, `acct_rail_${uniq}`]
    );
    const acctId = acctRes.insertId;

    const insertBt = async ({ extId, merchant, amount, date, direction, category, rail, status, env = "sandbox", source = "BANK_SANDBOX" }) => {
      const hash = crypto
        .createHash("sha256")
        .update(`${userAId}|${acctId}|${extId}|${date}|${amount.toFixed(2)}|INR|${direction}`)
        .digest("hex");
      const [r] = await db.query(
        `INSERT INTO bank_transactions
           (user_id, account_id, external_transaction_id, merchant, amount, currency, transaction_date, direction, category, payment_rail, payment_status, transaction_hash, source, environment)
         VALUES (?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?, ?, ?)`,
        [userAId, acctId, extId, merchant, amount, date, direction, category, rail, status, hash, source, env]
      );
      return r.insertId;
    };

    // Insert 4 txns across UPI (2: 1 completed, 1 failed), CARD (1 completed), NACH (1 refunded -> or NEFT 1 completed)
    await insertBt({ extId: `U1_${uniq}`, merchant: "Netflix", amount: 649, date: "2026-12-01", direction: "Debit", category: "Subscription", rail: "UPI", status: "completed" });
    await insertBt({ extId: `U2_${uniq}`, merchant: "Swiggy", amount: 250, date: "2026-12-02", direction: "Debit", category: "Other", rail: "UPI", status: "failed" });
    await insertBt({ extId: `U3_${uniq}`, merchant: "Amazon", amount: 500, date: "2026-12-03", direction: "Credit", category: "Refund/Reversal", rail: "UPI", status: "refunded" });
    const cardId = await insertBt({ extId: `C1_${uniq}`, merchant: "Amazon Prime", amount: 1499, date: "2026-12-04", direction: "Debit", category: "Subscription", rail: "CARD", status: "completed" });
    await insertBt({ extId: `I1_${uniq}`, merchant: "Rent IMPS", amount: 12000, date: "2026-12-05", direction: "Debit", category: "Other", rail: "IMPS", status: "pending" });

    // Check breakdown: total = 5 (3 UPI, 1 CARD, 1 IMPS), completed_spending excludes failed/pending/refunded
    const b1 = await api("/api/payments/rail-breakdown", tokenA);
    assert.strictEqual(b1.status, 200);
    assert.strictEqual(b1.data.total_transactions, 5);
    assert.strictEqual(b1.data.status_counts.completed, 2);
    assert.strictEqual(b1.data.status_counts.failed, 1);
    assert.strictEqual(b1.data.status_counts.refunded, 1);
    assert.strictEqual(b1.data.status_counts.pending, 1);
    assert.strictEqual(b1.data.source_mode.has_sandbox, true);

    const upiRow = b1.data.rails.find((r) => r.rail === "UPI");
    assert(upiRow && upiRow.transaction_count === 3 && upiRow.percentage === 60);
    assert.strictEqual(upiRow.completed_count, 1);
    assert.strictEqual(upiRow.failed_count, 1);
    assert.strictEqual(upiRow.refunded_count, 1);
    assert.strictEqual(upiRow.completed_spending_amount, 649, "Failed & refunded UPI txns must NOT count in completed spending");

    // Status-scoped breakdown: ?status=failed -> only UPI (100%)
    const bFailed = await api("/api/payments/rail-breakdown?status=failed", tokenA);
    assert.strictEqual(bFailed.data.total_transactions, 1);
    assert.strictEqual(bFailed.data.rails[0].rail, "UPI");
    assert.strictEqual(bFailed.data.rails[0].percentage, 100);

    // Filter GET /api/payments?rail=UPI&status=completed -> returns only completed UPI txn!
    const payUpiComp = await api("/api/payments?rail=UPI&status=completed", tokenA);
    assert.strictEqual(payUpiComp.data.payments.length, 1);
    assert.strictEqual(payUpiComp.data.payments[0].service_name, "Netflix");
    assert.strictEqual(payUpiComp.data.payments[0].payment_rail, "UPI");

    // Dashboard spending total excludes failed, pending, and refunded txns! (649 + 1499 = 2148)
    const dashA = await api("/api/payments/dashboard", tokenA);
    assert.strictEqual(dashA.data.summary.total_spending, 2148, "Pending, failed & refunded excluded from dashboard total_spending");

    // Delete CARD txn and verify dynamic breakdown updates immediately (4 total: UPI 3 = 75%, IMPS 1 = 25%)
    await db.query("DELETE FROM bank_transactions WHERE id = ?", [cardId]);
    const bAfterDelete = await api("/api/payments/rail-breakdown", tokenA);
    assert.strictEqual(bAfterDelete.data.total_transactions, 4);
    assert(!bAfterDelete.data.rails.some((r) => r.rail === "CARD"), "Deleted CARD rail should disappear");
    assert.strictEqual(bAfterDelete.data.rails.find((r) => r.rail === "UPI").percentage, 75);

    // 3. Cross-User Isolation & Production Sandbox Exclusion
    console.log("--- 3. User Isolation & Production Mode Guard ---");
    const bUserB = await api("/api/payments/rail-breakdown", tokenB);
    assert.strictEqual(bUserB.data.total_transactions, 0, "User B must see zero of User A's transactions");

    const prevEnv = process.env.NODE_ENV;
    process.env.NODE_ENV = "production";
    try {
      const bProd = await api("/api/payments/rail-breakdown", tokenA);
      assert.strictEqual(bProd.data.total_transactions, 0, "Sandbox transactions must never appear in production rail breakdown");
      assert.strictEqual(bProd.data.source_mode.has_sandbox, false);
    } finally {
      process.env.NODE_ENV = prevEnv;
    }

    console.log("=================================================================");
    console.log("   ALL DYNAMIC PAYMENT RAIL BREAKDOWN TESTS PASSED!              ");
    console.log("=================================================================");
  } finally {
    if (userAId) await db.query("DELETE FROM users WHERE id = ?", [userAId]).catch(() => {});
    if (userBId) await db.query("DELETE FROM users WHERE id = ?", [userBId]).catch(() => {});
    server.close();
  }
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("RAIL BREAKDOWN TEST FAILED:", err);
    process.exit(1);
  });
