const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });
const { pool: db, initializeDatabase } = require("./src/config/db");
const app = require("./src/app");
const jwt = require("jsonwebtoken");
const {
  detectPayment,
  isSubscriptionEmail,
  isStandardPurchaseEmail,
  isFailedOrPendingOrUnconfirmed,
} = require("./src/services/subscriptionDetector");

let server = null;
let API_BASE = "";

async function runPaymentFilteringTests() {
  console.log("==================================================================");
  console.log("  SUBSENSE AI: PAYMENT DETECTION & FILTERING TEST SUITE           ");
  console.log("==================================================================");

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

  try {
    await initializeDatabase();

    // -------------------------------------------------------------
    // PART 1: UNIT DETECTION OF ALL 9 TRANSACTION TYPES
    // -------------------------------------------------------------
    console.log("\n--- Part 1: Email Detection & Classification Unit Tests ---");

    // 1. Successful One-Time Payment
    const emailOneTime = {
      from: "orders@amazon.in",
      subject: "Order Confirmation: Your payment was successful",
      snippet: "Thank you for your purchase. We have received your payment of ₹1,499.00.",
      body: "Payment Successful! Amount debited: ₹1,499.00. Payment ID: pay_ot_001. Delivery address: Mumbai.",
      amount: 1499,
      currency: "INR",
      gmailMessageId: "msg_one_time_101",
    };
    const detOneTime = detectPayment(emailOneTime);
    assert(detOneTime !== null, "1.1 Successful one-time payment is detected");
    assert(detOneTime.payment_status === "completed", "1.2 One-time payment status is 'completed'");
    assert(detOneTime.payment_type === "payment", "1.3 Payment type is 'payment'");
    assert(detOneTime.category === "PAYMENT", "1.4 Category is 'PAYMENT'");
    assert(detOneTime.amount === 1499, "1.5 Amount correctly parsed as 1499");

    // 2. Successful Recurring Subscription Payment
    const emailSubscription = {
      from: "info@mailer.netflix.com",
      subject: "Your Netflix subscription payment was successful",
      snippet: "Your monthly plan has renewed. We have received your payment of ₹499.",
      body: "Subscription payment successful! Amount debited: ₹499.00. Renews monthly on Jan 20. Service: Netflix Standard Plan.",
      amount: 499,
      currency: "INR",
      gmailMessageId: "msg_sub_201",
    };
    const detSub = detectPayment(emailSubscription);
    assert(detSub !== null, "2.1 Successful recurring payment is detected");
    assert(detSub.payment_status === "completed", "2.2 Subscription payment status is 'completed'");
    assert(detSub.payment_type === "subscription", "2.3 Payment type is 'subscription'");
    assert(detSub.category === "SUBSCRIPTION", "2.4 Category is 'SUBSCRIPTION'");
    assert(detSub.billing_cycle === "monthly", "2.5 Billing cycle identified as 'monthly'");

    // 3. Failed Payment
    const emailFailed = {
      from: "billing@spotify.com",
      subject: "Payment failed: Update your payment method",
      snippet: "We were unable to charge your card for Spotify Premium.",
      body: "Payment failed. Your payment of ₹119 was declined by your bank. Please update your payment method to continue your subscription.",
      amount: 119,
      currency: "INR",
      gmailMessageId: "msg_failed_301",
    };
    const detFailed = detectPayment(emailFailed);
    assert(detFailed !== null, "3.1 Failed payment is detected for database preservation");
    assert(detFailed.payment_status === "failed", "3.2 Payment status is 'failed'");
    assert(detFailed.category === "FAILED", "3.3 Category is 'FAILED'");

    // 4. Pending Payment
    const emailPending = {
      from: "payments@gateway.com",
      subject: "Payment pending for Order #9876",
      snippet: "Your transaction of ₹2,500 is currently processing.",
      body: "Payment is processing. We have received your request and transaction is pending bank authorization.",
      amount: 2500,
      currency: "INR",
      gmailMessageId: "msg_pending_401",
    };
    const detPending = detectPayment(emailPending);
    assert(detPending !== null, "4.1 Pending payment is detected for database preservation");
    assert(detPending.payment_status === "pending", "4.2 Payment status is 'pending'");
    assert(detPending.category === "PENDING", "4.3 Category is 'PENDING'");

    // 5. Payment Initiated / Awaiting Confirmation
    const emailInitiated = {
      from: "alerts@upi.com",
      subject: "Payment initiated for Adobe Systems",
      snippet: "You have initiated a payment of ₹4,230. Awaiting confirmation.",
      body: "Payment initiated: ₹4,230. Status: Awaiting payment confirmation from the beneficiary bank.",
      amount: 4230,
      currency: "INR",
      gmailMessageId: "msg_initiated_501",
    };
    const detInitiated = detectPayment(emailInitiated);
    assert(detInitiated !== null, "5.1 Payment initiated is detected for database preservation");
    assert(detInitiated.payment_status === "pending", "5.2 Payment initiated status is 'pending'");

    // 6. Trial Activation Without Payment
    const emailTrial = {
      from: "welcome@adobe.com",
      subject: "Welcome to your free trial of Creative Cloud",
      snippet: "Your 14-day free trial has started. No charge today.",
      body: "Free trial started! Welcome to Adobe Creative Cloud. You won't be charged today. Enjoy 14 days free. Renews at ₹4,230/month after trial.",
      amount: 4230,
      currency: "INR",
      gmailMessageId: "msg_trial_601",
    };
    const detTrial = detectPayment(emailTrial);
    assert(detTrial !== null, "6.1 Trial activation is detected for database preservation");
    assert(detTrial.payment_status === "trial", "6.2 Trial status is 'trial'");
    assert(detTrial.category === "TRIAL", "6.3 Category is 'TRIAL'");

    // 7. Unpaid Invoice
    const emailUnpaid = {
      from: "ebill@airtel.in",
      subject: "Your Airtel Broadband e-bill is generated",
      snippet: "Invoice #INV-9023 generated. Amount due: ₹1,179. Please pay by Dec 5.",
      body: "Tax invoice generated. Total amount due: ₹1,179.00. Payment due on 05-Dec-2026. Please pay before due date to avoid late fees.",
      amount: 1179,
      currency: "INR",
      gmailMessageId: "msg_unpaid_701",
    };
    const detUnpaid = detectPayment(emailUnpaid);
    assert(detUnpaid !== null, "7.1 Unpaid invoice is detected for database preservation");
    assert(detUnpaid.payment_status === "unpaid", "7.2 Invoice status is 'unpaid'");
    assert(detUnpaid.category === "UNPAID", "7.3 Category is 'UNPAID'");

    // 8. Ambiguous Payment Email
    const emailAmbiguous = {
      from: "notifications@service.com",
      subject: "Regarding your account and ₹899 plan",
      snippet: "Here is the summary of your account plan.",
      body: "Reference #REF-9988: Your account details have been updated for plan of ₹899. Contact support for any queries.",
      amount: 899,
      currency: "INR",
      gmailMessageId: "msg_ambiguous_801",
    };
    const detAmbiguous = detectPayment(emailAmbiguous);
    assert(detAmbiguous !== null, "8.1 Ambiguous email is detected for database preservation");
    assert(detAmbiguous.payment_status === "needs_review", "8.2 Ambiguous email status is 'needs_review'");
    assert(detAmbiguous.category === "NEEDS_REVIEW", "8.3 Ambiguous category is 'NEEDS_REVIEW'");

    // 9. Duplicate Successful Payment
    const emailDup = { ...emailSubscription };
    const detDup = detectPayment(emailDup);
    assert(detDup.payment_status === "completed" && detDup.amount === emailSubscription.amount, "9.1 Duplicate email yields consistent completed status");

    // -------------------------------------------------------------
    // PART 2: DATABASE PERSISTENCE & API FILTERING TESTS
    // -------------------------------------------------------------
    console.log("\n--- Part 2: Database Persistence & Backend API Filtering ---");

    // Start ephemeral test server
    await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const port = server.address().port;
        API_BASE = `http://127.0.0.1:${port}/api/payments`;
        resolve();
      });
    });

    const timestamp = Date.now();
    const testEmail = `payments_filter_${timestamp}@example.com`;

    // Create test user
    const [userInsert] = await db.query(
      "INSERT INTO users (name, email, password_hash, email_verified) VALUES (?, ?, 'dummy_hash', 1)",
      ["Filter Tester", testEmail]
    );
    const userId = userInsert.insertId;

    // Create active gmail_connections record for user
    const [connInsert] = await db.query(
      "INSERT INTO gmail_connections (user_id, email, is_active, sync_status, last_synced_at) VALUES (?, ?, 1, 'active', NOW())",
      [userId, testEmail]
    );
    const connId = connInsert.insertId;

    const authToken = jwt.sign(
      { id: userId, email: testEmail },
      process.env.JWT_SECRET || "default_jwt_secret_key_subsense_2026",
      { expiresIn: "1h" }
    );
    const authHeaders = {
      Authorization: `Bearer ${authToken}`,
      "Content-Type": "application/json",
      "x-test-client": "auth-test-suite",
    };

    // Insert all detected transactions directly into `payments` table
    const recordsToInsert = [
      detOneTime,
      detSub,
      detFailed,
      detPending,
      detInitiated,
      detTrial,
      detUnpaid,
      detAmbiguous,
    ];

    for (const rec of recordsToInsert) {
      await db.query(
        `INSERT INTO payments (
           user_id, payment_type, service_name, normalized_merchant, amount, currency,
           billing_cycle, next_billing_date, payment_date, email_id, source, source_id,
           category, confidence, payment_status, subscription_status,
           gmail_account_email, gmail_connection_id, created_at
         )
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'gmail', ?, ?, ?, ?, ?, ?, ?, NOW())`,
        [
          userId,
          rec.payment_type,
          rec.service_name,
          rec.service_name.toLowerCase(),
          rec.amount,
          rec.currency,
          rec.billing_cycle,
          rec.next_billing_date,
          rec.payment_date,
          rec.source_email_id,
          rec.source_email_id,
          rec.category,
          rec.confidence,
          rec.payment_status,
          rec.subscription_status || "active",
          testEmail,
          connId,
        ]
      );
    }

    // Verify database contains ALL records (excluded records preserved for debugging)
    const [allDbRows] = await db.query("SELECT * FROM payments WHERE user_id = ?", [userId]);
    assert(allDbRows.length === 8, "2.1 Database preserves all 8 transaction records (including failed, pending, trial, unpaid, needs_review)");

    const statusesInDb = new Set(allDbRows.map((r) => r.payment_status));
    assert(statusesInDb.has("completed"), "2.2 DB contains 'completed' payments");
    assert(statusesInDb.has("failed"), "2.3 DB contains 'failed' payments");
    assert(statusesInDb.has("pending"), "2.4 DB contains 'pending' payments");
    assert(statusesInDb.has("trial"), "2.5 DB contains 'trial' records");
    assert(statusesInDb.has("unpaid"), "2.6 DB contains 'unpaid' records");
    assert(statusesInDb.has("needs_review"), "2.7 DB contains 'needs_review' records");

    // Verify fields in DB: payment_status, payment_type, service_name, amount, currency, payment_date, email_id, confidence
    const sampleCompleted = allDbRows.find((r) => r.payment_status === "completed" && r.category === "SUBSCRIPTION");
    assert(Boolean(sampleCompleted.payment_status), "2.8 payment_status field is maintained");
    assert(Boolean(sampleCompleted.payment_type), "2.9 payment_type field is maintained");
    assert(Boolean(sampleCompleted.service_name), "2.10 service_name (merchant) field is maintained");
    assert(Number(sampleCompleted.amount) === 499, "2.11 amount field is maintained");
    assert(sampleCompleted.currency === "INR", "2.12 currency field is maintained");
    assert(Boolean(sampleCompleted.payment_date), "2.13 payment_date field is maintained");
    assert(Boolean(sampleCompleted.email_id), "2.14 email_id field is maintained");
    assert(Number(sampleCompleted.confidence) > 0, "2.15 confidence field is maintained");

    // -------------------------------------------------------------
    // PART 3: TEST PAYMENTS API ENDPOINTS (GET /api/payments)
    // -------------------------------------------------------------
    console.log("\n--- Part 3: Payments API Filtering Endpoint Tests ---");

    // 1. GET /api/payments (All Payments)
    const apiResAll = await fetch(`${API_BASE}`, { headers: authHeaders });
    const apiDataAll = await apiResAll.json();
    assert(apiResAll.status === 200, "3.1 GET /api/payments returns status 200");
    assert(apiDataAll.payments.length === 2, `3.2 GET /api/payments returns ONLY completed payments (expected 2, got ${apiDataAll.payments.length})`);

    const returnedCategories = apiDataAll.payments.map((p) => p.category);
    assert(!returnedCategories.includes("FAILED"), "3.3 Failed payments are excluded from Payments page");
    assert(!returnedCategories.includes("PENDING"), "3.4 Pending payments are excluded from Payments page");
    assert(!returnedCategories.includes("TRIAL"), "3.5 Trial activations are excluded from Payments page");
    assert(!returnedCategories.includes("UNPAID"), "3.6 Unpaid invoices are excluded from Payments page");
    assert(!returnedCategories.includes("NEEDS_REVIEW"), "3.7 Needs Review transactions are excluded from Payments page");

    assert(apiDataAll.counts.total === 2, "3.8 Count total is 2");
    assert(apiDataAll.counts.one_time === undefined, "3.9 Count one_time removed");
    assert(apiDataAll.counts.subscription === 1, "3.10 Count subscription is 1");
    assert(apiDataAll.counts.needs_review === undefined || apiDataAll.counts.needs_review === 0, "3.11 Count needs_review is omitted or 0");

    // 2. GET /api/payments?type=subscription
    const apiResSub = await fetch(`${API_BASE}?type=subscription`, { headers: authHeaders });
    const apiDataSub = await apiResSub.json();
    assert(apiDataSub.payments.length === 1 && apiDataSub.payments[0].category === "SUBSCRIPTION", "3.12 GET /api/payments?type=subscription returns only recurring subscription payments");

    // 4. GET /api/payments/dashboard
    const apiResDash = await fetch(`${API_BASE}/dashboard`, { headers: authHeaders });
    const apiDataDash = await apiResDash.json();
    assert(apiResDash.status === 200, "3.14 GET /api/payments/dashboard returns status 200");
    assert(apiDataDash.payment_history.length === 2, `3.15 Dashboard payment_history has ONLY completed payments (expected 2, got ${apiDataDash.payment_history.length})`);
    assert(apiDataDash.summary.total_payments === 2, "3.16 Dashboard summary total_payments is 2");
    assert(apiDataDash.summary.total_spending === 1499 + 499, `3.17 Dashboard spending includes only completed payments (expected 1998, got ${apiDataDash.summary.total_spending})`);

    // 5. GET /api/payments/summary
    const apiResSummary = await fetch(`${API_BASE}/summary`, { headers: authHeaders });
    const apiDataSummary = await apiResSummary.json();
    assert(apiResSummary.status === 200, "3.18 GET /api/payments/summary returns status 200");
    assert(apiDataSummary.summary.total_payments === 2, "3.19 Summary endpoint total_payments is 2");

    // 6. GET /api/payments/subscriptions
    const apiResSubsOnly = await fetch(`${API_BASE}/subscriptions`, { headers: authHeaders });
    const apiDataSubsOnly = await apiResSubsOnly.json();
    assert(apiDataSubsOnly.subscriptions.length === 1 && apiDataSubsOnly.subscriptions[0].payment_type === "subscription", "3.20 GET /api/payments/subscriptions returns only completed subscription charges");

    // 7. GET /api/payments/one-time is removed (404)
    const apiResOtOnly = await fetch(`${API_BASE}/one-time`, { headers: authHeaders });
    assert(apiResOtOnly.status === 404, "3.21 Obsolete GET /api/payments/one-time route is removed (404)");

    // -------------------------------------------------------------
    // PART 4: CLEANUP
    // -------------------------------------------------------------
    await db.query("DELETE FROM payments WHERE user_id = ?", [userId]);
    await db.query("DELETE FROM gmail_connections WHERE user_id = ?", [userId]);
    await db.query("DELETE FROM users WHERE id = ?", [userId]);

    console.log("==================================================================");
    console.log(`  RESULTS: ${passed} PASSED / ${failed} FAILED`);
    console.log("==================================================================");

    if (failed > 0) {
      process.exit(1);
    }
  } catch (error) {
    console.error("Test execution failed with error:", error);
    process.exit(1);
  } finally {
    if (server) {
      server.close();
    }
    await db.end();
  }
}

runPaymentFilteringTests();
