require("dotenv").config();
const assert = require("assert");
const express = require("express");
const http = require("http");
const jwt = require("jsonwebtoken");
const { pool: db, initializeDatabase } = require("./src/config/db");
const paymentRoutes = require("./src/routes/paymentRoutes");
const {
  SPENDING_CATEGORIES,
  TRANSACTION_TYPES,
  resolveSpendingCategory,
  resolveTransactionType,
} = require("./src/services/categoryService");

function makeToken(user) {
  return jwt.sign(
    { id: user.id, email: user.email, name: user.name },
    process.env.JWT_SECRET || "subsense_secret",
    { expiresIn: "1h" }
  );
}

function daysFromTodayIso(offsetDays) {
  const d = new Date(Date.now() + offsetDays * 86400000);
  return new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(d);
}

async function runTests() {
  console.log("=================================================================");
  console.log("   SUBSENSE AI — UNIFIED CATEGORY TAXONOMY & DASHBOARD SUITE     ");
  console.log("=================================================================");

  await initializeDatabase();

  // Unit assertions for transaction_type vs spending_category separation
  console.log("--- 0. Centralized Taxonomy & Type Separation Checks ---");
  assert.strictEqual(
    resolveSpendingCategory({ service_name: "Flipkart", category: "PAYMENT", payment_type: "payment" }),
    SPENDING_CATEGORIES.SHOPPING
  );
  assert.strictEqual(
    resolveTransactionType({ service_name: "Flipkart", category: "PAYMENT", payment_type: "payment" }),
    TRANSACTION_TYPES.PAYMENT
  );
  assert.strictEqual(
    resolveSpendingCategory({ service_name: "Netflix", category: "SUBSCRIPTION", payment_type: "subscription", billing_cycle: "monthly" }),
    SPENDING_CATEGORIES.ENTERTAINMENT
  );
  assert.strictEqual(
    resolveTransactionType({ service_name: "Netflix", category: "SUBSCRIPTION", payment_type: "subscription", billing_cycle: "monthly" }),
    TRANSACTION_TYPES.SUBSCRIPTION
  );
  assert.strictEqual(
    resolveSpendingCategory({ service_name: "ICICI Home Loan EMI", category: "SUBSCRIPTION", payment_type: "subscription", billing_cycle: "monthly", metadata: { bank_category: "Loan/EMI" } }),
    SPENDING_CATEGORIES.LOAN_EMI
  );
  assert.strictEqual(
    resolveTransactionType({ service_name: "ICICI Home Loan EMI", category: "SUBSCRIPTION", payment_type: "subscription", billing_cycle: "monthly", metadata: { bank_category: "Loan/EMI" } }),
    TRANSACTION_TYPES.RECURRING_PAYMENT
  );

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

  let emptyUserId = null;
  let richUserId = null;

  try {
    const uniq = Date.now();
    const [uEmpty] = await db.query(
      "INSERT INTO users (name, email, password_hash, base_currency) VALUES (?, ?, 'hash', 'INR')",
      ["Empty User", `cat_empty_${uniq}@example.com`]
    );
    emptyUserId = uEmpty.insertId;
    const emptyToken = makeToken({ id: emptyUserId, email: `cat_empty_${uniq}@example.com`, name: "Empty User" });

    // 1. Empty user check
    console.log("--- 1. Empty State & Existing Fields Preservation ---");
    const emptyRes = await api("/api/payments/dashboard", emptyToken);
    assert.strictEqual(emptyRes.status, 200);
    assert.strictEqual(emptyRes.data.summary.total_spending, 0);
    assert.strictEqual(emptyRes.data.top_spending_categories.categories.length, 0);
    assert.strictEqual(emptyRes.data.primary_ai_insight.available, false);
    assert.strictEqual(emptyRes.data.primary_ai_insight.empty_message, "Not enough data to generate insights.");

    // 2. Multi-category payments + duplicates + failed + unpaid + refund
    console.log("--- 2. Top 4 Categories Cap, Unified Taxonomy & Analytics Parity ---");
    const [uRich] = await db.query(
      "INSERT INTO users (name, email, password_hash, base_currency) VALUES (?, ?, 'hash', 'INR')",
      ["Rich Cat User", `cat_rich_${uniq}@example.com`]
    );
    richUserId = uRich.insertId;
    const richToken = makeToken({ id: richUserId, email: `cat_rich_${uniq}@example.com`, name: "Rich Cat User" });

    const todayStr = daysFromTodayIso(0);
    const twoDaysAgo = daysFromTodayIso(-2);
    const twentyDaysAgo = daysFromTodayIso(-20);

    await db.query(
      `INSERT INTO payments (
         user_id, payment_type, service_name, normalized_merchant, amount, currency, billing_cycle,
         payment_date, created_at, source, payment_id, category, confidence,
         payment_status, transaction_direction, subscription_status, metadata
       ) VALUES
         (?, 'subscription', 'Adobe', 'adobe', 1500.00, 'INR', 'monthly', ?, NOW(), 'manual', 'p1', 'SUBSCRIPTION', 100, 'completed', 'DEBIT', 'active', '{"merchant_category":"Design"}'),
         (?, 'subscription', 'Adobe', 'adobe', 1500.00, 'INR', 'monthly', ?, NOW(), 'manual', 'p1', 'SUBSCRIPTION', 100, 'completed', 'DEBIT', 'active', '{"merchant_category":"Design"}'),
         (?, 'payment', 'Flipkart', 'flipkart', 1200.00, 'INR', NULL, ?, NOW(), 'manual', 'p2', 'PAYMENT', 100, 'completed', 'DEBIT', 'active', '{"merchant_category":"Other"}'),
         (?, 'subscription', 'Netflix', 'netflix', 649.00, 'INR', 'monthly', ?, NOW(), 'manual', 'p3', 'SUBSCRIPTION', 100, 'completed', 'DEBIT', 'active', '{"merchant_category":"Entertainment"}'),
         (?, 'subscription', 'Notion', 'notion', 400.00, 'INR', 'monthly', ?, NOW(), 'manual', 'p4', 'SUBSCRIPTION', 100, 'completed', 'DEBIT', 'active', '{"merchant_category":"Productivity"}'),
         (?, 'payment', 'Corner Store', 'corner store', 250.00, 'INR', NULL, ?, NOW(), 'manual', 'p5', 'PAYMENT', 100, 'completed', 'DEBIT', 'active', '{"merchant_category":"Other"}'),
         (?, 'subscription', 'Failed Test', 'failed test', 5000.00, 'INR', 'monthly', ?, NOW(), 'manual', 'p6', 'FAILED', 90, 'failed', 'DEBIT', 'active', '{"merchant_category":"Software"}'),
         (?, 'subscription', 'Unpaid Test', 'unpaid test', 4000.00, 'INR', 'monthly', ?, NOW(), 'manual', 'p7', 'UNPAID', 90, 'unpaid', 'DEBIT', 'active', '{"merchant_category":"Software"}'),
         (?, 'payment', 'Refund Test', 'refund test', 2000.00, 'INR', NULL, ?, NOW(), 'manual', 'p8', 'REFUND', 100, 'refunded', 'CREDIT', 'active', '{"merchant_category":"Shopping"}')`,
      [
        richUserId, todayStr,
        richUserId, todayStr,
        richUserId, twoDaysAgo,
        richUserId, twoDaysAgo,
        richUserId, twentyDaysAgo,
        richUserId, twentyDaysAgo,
        richUserId, todayStr,
        richUserId, todayStr,
        richUserId, todayStr,
      ]
    );

    const res = await api("/api/payments/dashboard?base_currency=INR", richToken);
    assert.strictEqual(res.status, 200);
    const data = res.data;

    // Preserved existing summary = 1500 + 1200 + 649 + 400 + 250 = 3999
    assert.strictEqual(data.summary.total_spending, 3999);
    assert.strictEqual(data.top_spending_categories.total_amount, 3999);
    assert.strictEqual(data.top_spending_categories.total_categories_count, 5);
    assert.strictEqual(data.top_spending_categories.categories.length, 4, "Should display TOP 4 categories only");

    const top4 = data.top_spending_categories.categories;
    assert.strictEqual(top4[0].category, "Software & Cloud");
    assert.strictEqual(top4[0].amount, 1500);
    assert.strictEqual(top4[1].category, "Shopping");
    assert.strictEqual(top4[1].amount, 1200);
    assert.strictEqual(top4[2].category, "Entertainment");
    assert.strictEqual(top4[2].amount, 649);
    assert.strictEqual(top4[3].category, "Productivity");
    assert.strictEqual(top4[3].amount, 400);

    // Ensure Analytics aggregation via payment_history[i].spending_category produces exact same taxonomy (no PAYMENT / SUBSCRIPTION)
    const analyticsCategoryMap = {};
    for (const p of data.payment_history) {
      assert(!["PAYMENT", "ONE_TIME", "SUBSCRIPTION", "RECURRING_PAYMENT", "Uncategorized"].includes(p.spending_category));
      analyticsCategoryMap[p.spending_category] = (analyticsCategoryMap[p.spending_category] || 0) + Number(p.amount);
    }
    assert.strictEqual(analyticsCategoryMap["Software & Cloud"], 1500);
    assert.strictEqual(analyticsCategoryMap["Shopping"], 1200);
    assert.strictEqual(analyticsCategoryMap["Entertainment"], 649);
    assert.strictEqual(analyticsCategoryMap["Productivity"], 400);
    assert.strictEqual(analyticsCategoryMap["Other"], 250);

    assert.strictEqual(data.primary_ai_insight.available, true);
    assert(data.primary_ai_insight.insight.title);

    // 3. Currency conversion & 1w period filter
    console.log("--- 3. Currency Conversion & Period Respect ---");
    const resUsd = await api("/api/payments/dashboard?base_currency=USD", richToken);
    assert.strictEqual(resUsd.data.top_spending_categories.base_currency, "USD");
    assert(resUsd.data.top_spending_categories.categories[0].amount < 1500 && resUsd.data.top_spending_categories.categories[0].amount > 0);

    const res1w = await api("/api/payments/dashboard?period=1w&base_currency=INR", richToken);
    assert.strictEqual(res1w.data.top_spending_categories.total_amount, 3349);
    assert.strictEqual(res1w.data.top_spending_categories.categories.length, 3);

    console.log("=================================================================");
    console.log("   ALL UNIFIED CATEGORY & DASHBOARD TESTS PASSED!                ");
    console.log("=================================================================");
  } finally {
    if (emptyUserId) await db.query("DELETE FROM users WHERE id = ?", [emptyUserId]).catch(() => {});
    if (richUserId) await db.query("DELETE FROM users WHERE id = ?", [richUserId]).catch(() => {});
    server.close();
  }
}

runTests()
  .then(() => process.exit(0))
  .catch((err) => {
    console.error("TEST SUITE FAILED:", err);
    process.exit(1);
  });
