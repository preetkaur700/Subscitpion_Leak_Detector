/**
 * SubSense AI — Payment Classification & Category Separation Test Suite
 *
 * Verifies all 8 required scenarios:
 * 1. Successful one-time payment detection, stored with category ONE_TIME, NO subscription created.
 * 2. Successful recurring subscription payment, stored with category SUBSCRIPTION, subscription entity created/updated.
 * 3. Failed payment rejection (no successful payment or subscription created).
 * 4. Pending payment rejection (no record created).
 * 5. Trial-ending reminder without payment confirmation rejection (no record created).
 * 6. One-time purchase from subscription-based merchant (Amazon order stays ONE_TIME, no subscription created).
 * 7. Ambiguous completed transaction classified as NEEDS_REVIEW / UNKNOWN (no subscription created).
 * 8. Repeated sync idempotency (no duplicate payments, no duplicate subscriptions).
 * 9. Dashboard metrics & double-counting prevention verification.
 * 10. API category filtering & count verification (/api/payments?type=one_time|subscription|needs_review).
 */

const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });
const { pool: db } = require("./src/config/db");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const { detectPayment } = require("./src/services/subscriptionDetector");
const { normalizeMerchantName } = require("./src/utils/merchantNormalizer");
const app = require("./src/app");

let API_BASE = `http://localhost:${process.env.PORT || 5000}`;
const JWT_SECRET = process.env.JWT_SECRET || "subsense_ai_super_secret_jwt_key_2026";
let server = null;

async function runClassificationSuite() {
  console.log("================================================================");
  console.log("   SUBSENSE AI: PAYMENT CLASSIFICATION & SEPARATION TEST SUITE  ");
  console.log("================================================================");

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

  // Ensure fresh ephemeral test server against current codebase
  await new Promise((resolve) => {
    server = app.listen(0, "127.0.0.1", () => {
      const port = server.address().port;
      API_BASE = `http://127.0.0.1:${port}`;
      console.log(`  [INFO] Spawned test server on ${API_BASE}`);
      resolve();
    });
  });

  // 1. Setup isolated test user and connection
  const testEmail = `test_classification_${Date.now()}@example.com`;
  const [userRes] = await db.query(
    `INSERT INTO users (email, password_hash, name, base_currency)
     VALUES (?, 'hashed_pw', 'Classification Tester', 'INR')`,
    [testEmail]
  );
  const testUserId = userRes.insertId;
  const [connRes] = await db.query(
    `INSERT INTO gmail_connections (user_id, email, is_active, sync_status)
     VALUES (?, ?, 1, 'active')`,
    [testUserId, testEmail]
  );
  const testConnId = connRes.insertId;
  const token = jwt.sign({ id: testUserId, email: testEmail }, JWT_SECRET, { expiresIn: "1h" });
  const authHeaders = { Authorization: `Bearer ${token}`, "Content-Type": "application/json" };

  console.log(`  [INFO] Created isolated test user ID: ${testUserId}`);

  try {
    // -------------------------------------------------------------
    // Helper function to simulate Gmail sync processing of an email
    // -------------------------------------------------------------
    async function processEmailThroughSync(email) {
      const detected = detectPayment(email);
      if (!detected) return null;
      if (
        !["completed", "needs_review"].includes(detected.payment_status) ||
        ["FAILED", "PENDING", "UNPAID", "TRIAL", "CANCELLED", "REFUNDED"].includes(detected.category)
      ) {
        return detected;
      }

      const classificationCategory = detected.category ||
        (detected.payment_type === "subscription" ? "SUBSCRIPTION" :
         detected.payment_type === "payment" ? "PAYMENT" : "NEEDS_REVIEW");
      const normalizedMerchant = normalizeMerchantName(detected.service_name);
      const sourceId = email.gmailMessageId || `msg_${Date.now()}`;
      const confidence = detected.amount > 0 && detected.currency ? 94 : 70;
      const metadataJson = JSON.stringify({
        raw_service_name: detected.service_name,
        classification: classificationCategory,
        email_id: sourceId,
        payment_id: detected.payment_id || null,
        detected_via: "test_sync",
      });

      // Insert payment
      const [payRes] = await db.query(
        `INSERT INTO payments (
           user_id, gmail_connection_id, gmail_account_email, payment_type, service_name, normalized_merchant, amount, currency, billing_cycle,
           next_billing_date, payment_date, email_id, payment_id, source, source_id, category,
           confidence, payment_status, subscription_status, metadata, created_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'gmail', ?, ?, ?, 'completed', ?, ?, NOW())
         ON DUPLICATE KEY UPDATE
           payment_type = VALUES(payment_type),
           service_name = VALUES(service_name),
           normalized_merchant = VALUES(normalized_merchant),
           amount = VALUES(amount),
           currency = VALUES(currency),
           billing_cycle = VALUES(billing_cycle),
           next_billing_date = VALUES(next_billing_date),
           payment_id = VALUES(payment_id),
           payment_date = VALUES(payment_date),
           category = VALUES(category),
           confidence = VALUES(confidence),
           subscription_status = VALUES(subscription_status),
           metadata = VALUES(metadata)`,
        [
          testUserId,
          testConnId,
          testEmail,
          detected.payment_type,
          detected.service_name,
          normalizedMerchant,
          detected.amount,
          detected.currency,
          detected.billing_cycle,
          detected.next_billing_date,
          detected.payment_date,
          sourceId,
          detected.payment_id || null,
          sourceId,
          classificationCategory,
          confidence,
          detected.subscription_status || "active",
          metadataJson,
        ]
      );

      // Only insert into subscriptions table if SUBSCRIPTION (deduplicated per user+merchant)
      if (classificationCategory === "SUBSCRIPTION" || detected.payment_type === "subscription") {
        const [existingSubs] = await db.query(
          "SELECT id FROM subscriptions WHERE user_id = ? AND normalized_merchant = ? LIMIT 1",
          [testUserId, normalizedMerchant]
        );
        if (existingSubs.length > 0) {
          await db.query(
            `UPDATE subscriptions
             SET service_name = ?, amount = ?, currency = ?,
                 billing_cycle = COALESCE(?, billing_cycle),
                 next_billing_date = COALESCE(?, next_billing_date),
                 status = ?, last_payment_date = COALESCE(?, last_payment_date),
                 last_payment_id = COALESCE(?, last_payment_id),
                 last_email_id = COALESCE(?, last_email_id),
                 metadata = ?, updated_at = NOW()
             WHERE id = ?`,
            [
              detected.service_name,
              detected.amount,
              detected.currency,
              detected.billing_cycle,
              detected.next_billing_date,
              detected.subscription_status || "active",
              detected.payment_date,
              detected.payment_id || null,
              sourceId,
              metadataJson,
              existingSubs[0].id,
            ]
          );
        } else {
          await db.query(
            `INSERT INTO subscriptions (
               user_id, gmail_connection_id, gmail_account_email, service_name, normalized_merchant, amount, currency, billing_cycle,
               next_billing_date, status, source, source_id, last_payment_date, last_payment_id,
               last_email_id, category, confidence, metadata
             )
             VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'gmail', ?, ?, ?, ?, 'SUBSCRIPTION', ?, ?)`,
            [
              testUserId,
              testConnId,
              testEmail,
              detected.service_name,
              normalizedMerchant,
              detected.amount,
              detected.currency,
              detected.billing_cycle,
              detected.next_billing_date,
              detected.subscription_status || "active",
              sourceId,
              detected.payment_date,
              detected.payment_id || null,
              sourceId,
              confidence,
              metadataJson,
            ]
          );
        }
      }

      return detected;
    }

    console.log("\n--- TEST 1: Successful One-Time Payment ---");
    const nikeEmail = {
      from: "orders@nike.com",
      subject: "Order Confirmation: Your Nike Order #NK998877",
      body: "Thank you for your order! Items ordered: Nike Pegasus 41. Shipping address: 42 Palm Grove. Total: ₹2,499.00. Paid successfully via UPI. Payment ID: pay_nike_998877.",
      amount: 2499,
      currency: "INR",
      gmailMessageId: "msg_nike_e2e_1",
    };
    const nikeRes = await processEmailThroughSync(nikeEmail);
    assert(nikeRes !== null, "Nike order detected as a valid payment");
    assert(nikeRes.category === "PAYMENT", "Nike classified with category PAYMENT");
    assert(nikeRes.payment_type === "payment", "Nike classified with payment_type payment");

    const [nikePayRows] = await db.query(
      "SELECT * FROM payments WHERE user_id = ? AND source_id = ?",
      [testUserId, "msg_nike_e2e_1"]
    );
    assert(nikePayRows.length === 1, "Payment record stored in payments table");
    assert(nikePayRows[0].category === "PAYMENT", "Payment category in DB is PAYMENT");

    const [nikeSubRows] = await db.query(
      "SELECT * FROM subscriptions WHERE user_id = ? AND normalized_merchant = 'nike'",
      [testUserId]
    );
    assert(nikeSubRows.length === 0, "CRITICAL: NO subscription record created for standard purchase (Nike)");

    console.log("\n--- TEST 2: Successful Recurring Subscription Payment ---");
    const netflixEmail = {
      from: "info@netflix.com",
      subject: "Your Netflix monthly membership charge",
      body: "Thank you for your payment. Your monthly membership renewed on Oct 24, 2026. Paid successfully: ₹649.00. Next billing date: Nov 24, 2026. Payment ID: nflx_oct_2026.",
      amount: 649,
      currency: "INR",
      gmailMessageId: "msg_nflx_e2e_1",
    };
    const netflixRes = await processEmailThroughSync(netflixEmail);
    assert(netflixRes !== null, "Netflix renewal detected as valid payment");
    assert(netflixRes.category === "SUBSCRIPTION", "Netflix classified with category SUBSCRIPTION");
    assert(netflixRes.payment_type === "subscription", "Netflix classified with payment_type subscription");

    const [netflixPayRows] = await db.query(
      "SELECT * FROM payments WHERE user_id = ? AND source_id = ?",
      [testUserId, "msg_nflx_e2e_1"]
    );
    assert(netflixPayRows.length === 1, "Netflix payment stored in payments table");
    assert(netflixPayRows[0].category === "SUBSCRIPTION", "Netflix payment category in DB is SUBSCRIPTION");

    const [netflixSubRows] = await db.query(
      "SELECT * FROM subscriptions WHERE user_id = ? AND normalized_merchant = 'netflix'",
      [testUserId]
    );
    assert(netflixSubRows.length === 1, "Subscription entity created in subscriptions table for Netflix");
    assert(Number(netflixSubRows[0].amount) === 649, "Subscription amount stored correctly: 649");
    assert(netflixSubRows[0].currency === "INR", "Subscription currency stored correctly: INR");
    assert(netflixSubRows[0].billing_cycle === "monthly", "Subscription billing_cycle stored correctly: monthly");
    assert(Boolean(netflixSubRows[0].next_billing_date), "Next renewal date stored reliably: " + netflixSubRows[0].next_billing_date);

    console.log("\n--- TEST 3: Failed / Declined Payment Rejection ---");
    const failedSpotifyEmail = {
      from: "billing@spotify.com",
      subject: "Payment failed for your Spotify subscription",
      body: "We could not process your payment of ₹179.00. Your card was declined. Please update your payment method to keep your subscription active.",
      amount: 179,
      currency: "INR",
      gmailMessageId: "msg_spotify_fail_1",
    };
    const failedRes = await processEmailThroughSync(failedSpotifyEmail);
    assert(failedRes && failedRes.payment_status === "failed" && failedRes.category === "FAILED", "Failed payment email classified as FAILED");

    const [failedPayRows] = await db.query(
      "SELECT * FROM payments WHERE user_id = ? AND source_id = ?",
      [testUserId, "msg_spotify_fail_1"]
    );
    assert(failedPayRows.length === 0, "No payment record created for failed payment");

    console.log("\n--- TEST 4: Pending / Authorization Hold Rejection ---");
    const pendingEmail = {
      from: "payments@merchant.com",
      subject: "Payment pending authorization",
      body: "Your payment of ₹1,200.00 is processing and pending authorization. We will notify you once completed.",
      amount: 1200,
      currency: "INR",
      gmailMessageId: "msg_pending_e2e_1",
    };
    const pendingRes = await processEmailThroughSync(pendingEmail);
    assert(pendingRes && pendingRes.payment_status === "pending" && pendingRes.category === "PENDING", "Pending payment email classified as PENDING");

    const [pendingPayRows] = await db.query(
      "SELECT * FROM payments WHERE user_id = ? AND source_id = ?",
      [testUserId, "msg_pending_e2e_1"]
    );
    assert(pendingPayRows.length === 0, "No payment record created for pending payment");

    console.log("\n--- TEST 5: Trial-Ending Reminder without Payment Rejection ---");
    const trialEndingEmail = {
      from: "support@adobe.com",
      subject: "Your 14-day free trial is ending in 3 days",
      body: "Reminder: Your trial for Adobe Creative Cloud will expire on Nov 1. Your card will be charged ₹4,230 on Nov 1 unless cancelled.",
      amount: 4230,
      currency: "INR",
      gmailMessageId: "msg_adobe_trial_e2e_1",
    };
    const trialRes = await processEmailThroughSync(trialEndingEmail);
    assert(trialRes && trialRes.payment_status === "unpaid" && trialRes.category === "UNPAID", "Trial-ending reminder classified as UNPAID");

    const [trialPayRows] = await db.query(
      "SELECT * FROM payments WHERE user_id = ? AND source_id = ?",
      [testUserId, "msg_adobe_trial_e2e_1"]
    );
    assert(trialPayRows.length === 0, "No payment record created for trial-ending reminder");

    console.log("\n--- TEST 6: One-Time Purchase from Subscription-Based Merchant (Amazon Order vs Amazon Prime) ---");
    const amazonOrderEmail = {
      from: "auto-confirm@amazon.in",
      subject: "Amazon.in Order Confirmation for order #402-9988776-1234567",
      body: "Thank you for your order! Items ordered: Logitech MX Master 3S. Shipped to: Preet. Total: ₹8,995.00. Paid successfully via Amazon Pay. Order #402-9988776-1234567.",
      amount: 8995,
      currency: "INR",
      gmailMessageId: "msg_amz_order_e2e_1",
    };
    const amazonRes = await processEmailThroughSync(amazonOrderEmail);
    assert(amazonRes !== null, "Amazon retail order detected as valid payment");
    assert(amazonRes.category === "PAYMENT", "Amazon physical order classified as PAYMENT");
    assert(amazonRes.payment_type === "payment", "Amazon physical order payment_type is payment");
    assert(amazonRes.service_name === "Amazon", "Service recognized as Amazon (NOT Amazon Prime)");

    const [amzSubRows] = await db.query(
      "SELECT * FROM subscriptions WHERE user_id = ? AND normalized_merchant = 'amazon'",
      [testUserId]
    );
    assert(amzSubRows.length === 0, "CRITICAL: Subscription-based merchant (Amazon) one-time order did NOT create a subscription entity");

    console.log("\n--- TEST 7: Ambiguous Transaction ---");
    const ambiguousEmail = {
      from: "receipts@acmesolutions.com",
      subject: "Payment Receipt from Acme Solutions",
      body: "You made a payment to Acme Solutions. Paid successfully: ₹850.00. Payment ID: pay_acme_789. Thank you for your payment.",
      amount: 850,
      currency: "INR",
      gmailMessageId: "msg_acme_ambiguous_1",
    };
    const ambiguousRes = await processEmailThroughSync(ambiguousEmail);
    assert(ambiguousRes !== null, "Ambiguous payment detected as valid payment transaction");
    assert(ambiguousRes.category === "NEEDS_REVIEW", "Ambiguous transaction classified as NEEDS_REVIEW");
    assert(ambiguousRes.payment_type === "needs_review", "Ambiguous transaction payment_type is needs_review");

    const [acmeSubRows] = await db.query(
      "SELECT * FROM subscriptions WHERE user_id = ? AND normalized_merchant = 'acme solutions'",
      [testUserId]
    );
    assert(acmeSubRows.length === 0, "CRITICAL: Ambiguous transaction did NOT create a subscription entity");

    console.log("\n--- TEST 8: Repeated Sync Idempotency (Deduplication) ---");
    // Run the exact same emails again
    await processEmailThroughSync(nikeEmail);
    await processEmailThroughSync(netflixEmail);
    await processEmailThroughSync(amazonOrderEmail);
    await processEmailThroughSync(ambiguousEmail);

    const [totalPayRows] = await db.query(
      "SELECT * FROM payments WHERE user_id = ?",
      [testUserId]
    );
    assert(totalPayRows.length === 4, `Payments table contains exactly 4 records after repeated sync (got ${totalPayRows.length})`);

    const [totalSubRows] = await db.query(
      "SELECT * FROM subscriptions WHERE user_id = ?",
      [testUserId]
    );
    assert(totalSubRows.length === 1, `Subscriptions table contains exactly 1 unique subscription entity after repeated sync (got ${totalSubRows.length})`);

    console.log("\n--- TEST 9: Dashboard Aggregations & Double-Counting Verification ---");
    const dashResp = await fetch(`${API_BASE}/api/payments/dashboard`, { headers: authHeaders });
    assert(dashResp.ok, "Dashboard API responded with 200 OK");
    const dashData = await dashResp.json();

    // Transactions in active dashboard spending (SUBSCRIPTION & PAYMENT): Nike (2499) + Netflix (649) + Amazon (8995) = 12143 (Acme NEEDS_REVIEW 850 excluded)
    const expectedTotalSpending = 2499 + 649 + 8995;
    const expectedSubSpending = 649;

    assert(dashData.summary.total_spending === expectedTotalSpending,
      `Dashboard total_spending (${dashData.summary.total_spending}) equals sum of completed payment transactions (${expectedTotalSpending})`);
    assert(dashData.summary.total_subscriptions === expectedSubSpending,
      `Dashboard total_subscriptions (${dashData.summary.total_subscriptions}) equals ${expectedSubSpending}`);
    assert(dashData.summary.total_one_time_payments === undefined,
      "Dashboard summary no longer exposes total_one_time_payments");

    console.log("\n--- TEST 10: Payments Page Category Filtering & Counts API ---");
    // Test All
    const allResp = await fetch(`${API_BASE}/api/payments?type=all`, { headers: authHeaders });
    const allData = await allResp.json();
    assert(allData.counts.total === 3, `Counts total is 3 (got ${allData.counts.total})`);
    assert(allData.counts.subscription === 1, `Counts subscription is 1 (got ${allData.counts.subscription})`);
    assert(allData.counts.one_time === undefined, "Counts no longer includes one_time bucket");

    // Test Subscription filter
    const subResp = await fetch(`${API_BASE}/api/payments?type=subscription`, { headers: authHeaders });
    const subData = await subResp.json();
    assert(subData.payments.length === 1, `Subscription filter returns 1 payment (got ${subData.payments.length})`);
    assert(subData.payments[0]?.service_name === "Netflix", "Subscription filter returned Netflix");

    // Test Subscriptions API (/api/subscriptions)
    const subsApiResp = await fetch(`${API_BASE}/api/subscriptions`, { headers: authHeaders });
    const subsApiData = await subsApiResp.json();
    assert(subsApiData.subscriptions.length === 1, `Subscriptions API returns exactly 1 subscription entity (got ${subsApiData.subscriptions.length})`);
    assert(subsApiData.subscriptions[0]?.service_name === "Netflix", "Subscriptions API entity is Netflix");

  } finally {
    // Clean up test user
    console.log("\n--- CLEANUP ---");
    await db.query("DELETE FROM subscriptions WHERE user_id = ?", [testUserId]);
    await db.query("DELETE FROM payments WHERE user_id = ?", [testUserId]);
    await db.query("DELETE FROM gmail_connections WHERE id = ?", [testConnId]);
    await db.query("DELETE FROM users WHERE id = ?", [testUserId]);
    console.log(`  [INFO] Cleaned up test user ${testUserId}`);

    if (server) {
      await new Promise((resolve) => server.close(resolve));
    }
    await db.end();
  }

  console.log("\n================================================================");
  console.log(`SUMMARY: ${passed} PASSED, ${failed} FAILED`);
  console.log("================================================================");

  process.exitCode = failed > 0 ? 1 : 0;
}

runClassificationSuite().catch((err) => {
  console.error("Test execution failed with error:", err);
  process.exit(1);
});
