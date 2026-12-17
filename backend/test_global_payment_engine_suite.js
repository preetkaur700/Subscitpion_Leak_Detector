/**
 * SubSense AI — Global Payment Detection, Classification, Renewal Date,
 * Timezone Invariance & Deduplication End-to-End Test Suite
 */

const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });

const jwt = require("jsonwebtoken");
const { execFileSync } = require("child_process");
const { pool: db, initializeDatabase } = require("./src/config/db");
const app = require("./src/app");
const {
  detectPayment,
  parseEmail,
} = (() => {
  const sd = require("./src/services/subscriptionDetector");
  const gs = require("./src/services/gmailServices");
  return { detectPayment: sd.detectPayment, parseEmail: gs.parseEmail };
})();
const { persistDetectedEmailPayment } = require("./src/services/gmailSyncService");
const { mergeDuplicatePayments } = require("./src/utils/paymentDeduplication");
const {
  parseCalendarDate,
  formatCalendarDate,
  computeFallbackNextBillingDate,
} = require("./src/utils/dateUtils");

let passed = 0;
let failed = 0;

function assert(condition, label) {
  if (condition) {
    console.log(`  [PASS] ${label}`);
    passed++;
  } else {
    console.error(`  [FAIL] ${label}`);
    failed++;
  }
}

async function runSuite() {
  console.log("=========================================================================");
  console.log("  SUBSENSE AI: GLOBAL PAYMENT ENGINE, TIMEZONE & DEDUPLICATION TEST SUITE  ");
  console.log("=========================================================================");

  let server = null;
  let userAId = null;
  let userBId = null;

  try {
    await initializeDatabase();

    // -----------------------------------------------------------------------
    // SECTION A: POSITIVE PAYMENT EVIDENCE TESTS (Table 9A + HTML Table)
    // -----------------------------------------------------------------------
    console.log("\n--- Section A: Global Positive Payment Evidence Tests ---");

    const positiveCases = [
      {
        label: "Payment Status: Paid",
        email: {
          from: "billing@genericservice.io",
          subject: "Subscription Receipt",
          body: "Merchant: GenericService\nAmount: INR 299.00\nBilling Cycle: Monthly\nPayment Status: Paid\nNext Renewal: 30 December 2026",
          gmailMessageId: "pos_1",
        },
        expectCategory: "SUBSCRIPTION",
      },
      {
        label: "Status: Successful",
        email: {
          from: "billing@appcloud.io",
          subject: "Billing Receipt",
          body: "Merchant: AppCloud\nAmount: USD 15.00\nBilling Cycle: Monthly\nStatus: Successful\nNext Billing Date: 30 December 2026",
          gmailMessageId: "pos_2",
        },
        expectCategory: "SUBSCRIPTION",
      },
      {
        label: "Payment Status: Completed",
        email: {
          from: "orders@digitalstore.com",
          subject: "Order Confirmation",
          body: "Order Confirmation\nAmount: EUR 24.99\nPayment Status: Completed\nOrder ID: ORD-8812",
          gmailMessageId: "pos_3",
        },
        expectCategory: "PAYMENT",
      },
      {
        label: "Payment successful",
        email: {
          from: "no-reply@toolsuite.dev",
          subject: "Payment successful",
          body: "Payment successful for ToolSuite Pro Monthly Plan.\nAmount: INR 499.00",
          gmailMessageId: "pos_4",
        },
        expectCategory: "SUBSCRIPTION",
      },
      {
        label: "Your payment has been received",
        email: {
          from: "receipts@cloudhost.net",
          subject: "Receipt for CloudHost",
          body: "Your payment has been received. Amount: USD 12.00. Billing Cycle: Monthly.",
          gmailMessageId: "pos_5",
        },
        expectCategory: "SUBSCRIPTION",
      },
      {
        label: "Subscription payment successful",
        email: {
          from: "mailer@streambox.tv",
          subject: "Subscription renewal",
          body: "Your subscription payment successful for StreamBox.\nAmount: INR 649.00\nBilling Cycle: Monthly",
          gmailMessageId: "pos_6",
        },
        expectCategory: "SUBSCRIPTION",
      },
      {
        label: "Transaction Successful",
        email: {
          from: "alerts@merchantsaas.com",
          subject: "Transaction alert",
          body: "Transaction Successful.\nMerchant: MerchantSaaS\nAmount: INR 1200.00\nBilling Cycle: Quarterly",
          gmailMessageId: "pos_7",
        },
        expectCategory: "SUBSCRIPTION",
        expectAmount: 1200,
      },
      {
        label: "Amount Paid: INR 499 WITH confirmation context",
        email: {
          from: "receipts@designapp.io",
          subject: "Your Receipt",
          body: "Receipt from DesignApp\nAmount Paid: INR 499.00\nTransaction ID: txn_des_499\nBilling Cycle: Monthly\nThank you.",
          gmailMessageId: "pos_8",
        },
        expectCategory: "SUBSCRIPTION",
        expectAmount: 499,
      },
      {
        label: "Total Paid: USD 18 WITH confirmation context",
        email: {
          from: "billing@devtools.co",
          subject: "Payment Receipt",
          body: "Invoice Paid Receipt\nTotal Paid: USD 18.00\nPayment ID: pay_dev_18\nBilling Cycle: Monthly",
          gmailMessageId: "pos_9",
        },
        expectCategory: "SUBSCRIPTION",
        expectCurrency: "USD",
        expectAmount: 18,
      },
      {
        label: "Payment Completed Successfully",
        email: {
          from: "billing@notesapp.io",
          subject: "Payment Completed Successfully",
          body: "Your payment completed successfully.\nAmount Charged: INR 299.00\nBilling Cycle: Yearly",
          gmailMessageId: "pos_10",
        },
        expectCategory: "SUBSCRIPTION",
      },
    ];

    for (const tc of positiveCases) {
      const res = detectPayment(tc.email);
      assert(res && res.payment_status === "completed", `A: ${tc.label} -> completed`);
      if (tc.expectCategory) {
        assert(res && res.category === tc.expectCategory, `A: ${tc.label} -> category=${tc.expectCategory}`);
      }
      if (tc.expectAmount !== undefined) {
        assert(res && res.amount === tc.expectAmount, `A: ${tc.label} -> amount=${tc.expectAmount}`);
      }
      if (tc.expectCurrency) {
        assert(res && res.currency === tc.expectCurrency, `A: ${tc.label} -> currency=${tc.expectCurrency}`);
      }
    }

    // Amount Paid WITHOUT confirmation context (promotional / conditional) -> must NOT be completed!
    const barePromoEmail = {
      from: "promo@marketingapp.io",
      subject: "Save 50% if you upgrade today",
      body: "Limited time discount offer! You could save on the Amount Paid: INR 499 if you join our plan.",
      gmailMessageId: "pos_bare_promo",
    };
    const barePromoRes = detectPayment(barePromoEmail);
    assert(
      barePromoRes === null || barePromoRes.payment_status !== "completed",
      "A.11 Amount Paid in promotional/conditional context is NOT classified as completed"
    );

    // HTML Table Format via Gmail parseEmail()
    const htmlPayload = Buffer.from(
      `<html><body><table>
        <tr><td>Merchant:</td><td>Linear</td></tr>
        <tr><td>Payment Status</td><td>Paid</td></tr>
        <tr><td>Total Paid:</td><td>USD 16.00</td></tr>
        <tr><td>Billing Cycle:</td><td>Monthly</td></tr>
        <tr><td>Next Renewal:</td><td>30 December 2026</td></tr>
      </table></body></html>`,
      "utf-8"
    )
      .toString("base64")
      .replace(/\+/g, "-")
      .replace(/\//g, "_");
    const parsedHtml = parseEmail({
      id: "html_msg_1",
      snippet: "Receipt from Linear",
      payload: {
        mimeType: "text/html",
        headers: [
          { name: "From", value: "Linear <billing@linear.app>" },
          { name: "Subject", value: "Your Linear monthly receipt" },
          { name: "Date", value: "Mon, 30 Nov 2026 10:00:00 +0530" },
        ],
        body: { data: htmlPayload },
      },
    });
    const htmlDetected = detectPayment(parsedHtml);
    assert(
      htmlDetected &&
        htmlDetected.payment_status === "completed" &&
        htmlDetected.service_name === "Linear" &&
        htmlDetected.amount === 16 &&
        htmlDetected.currency === "USD" &&
        htmlDetected.next_billing_date === "2026-12-30",
      "A.12 HTML table email parsed cleanly via parseEmail() + detectPayment()"
    );

    // -----------------------------------------------------------------------
    // SECTION B: NEGATIVE, AUTH, CONTRADICTION & REFUND TESTS (Table 9B)
    // -----------------------------------------------------------------------
    console.log("\n--- Section B: Negative, Auth-Only, Contradiction & Refund Tests ---");

    const negativeCases = [
      { label: "Payment Status: Pending", body: "Merchant: SaaSBox\nAmount: INR 499\nPayment Status: Pending", expectStatus: "pending" },
      { label: "Payment Status: Failed", body: "Merchant: SaaSBox\nAmount: INR 499\nPayment Status: Failed", expectStatus: "failed" },
      { label: "Payment Status: Unpaid", body: "Merchant: SaaSBox\nAmount: INR 499\nPayment Status: Unpaid", expectStatus: "unpaid" },
      { label: "Payment Status: Declined", body: "Merchant: SaaSBox\nAmount: INR 499\nPayment Status: Declined", expectStatus: "failed" },
      { label: "Payment Processing", body: "Merchant: SaaSBox\nAmount: INR 499\nPayment Processing. We will notify you.", expectStatus: "pending" },
      { label: "Free trial activated", body: "Merchant: SaaSBox\nFree trial activated! Enjoy 14 days free. Renews at INR 499/month.", expectStatus: "trial" },
      { label: "Invoice generated", body: "Merchant: SaaSBox\nInvoice generated for INR 499. Due on Dec 5.", expectStatus: "unpaid" },
      { label: "Payment authorization successful", body: "Merchant: SaaSBox\nAmount: INR 499\nPayment authorization successful. Hold placed on card.", expectStatus: "pending" },
      { label: "Refund completed", body: "Merchant: SaaSBox\nAmount: INR 499\nRefund completed to your original payment method.", expectStatus: "refunded" },
      { label: "Upcoming renewal reminder", body: "Merchant: SaaSBox\nUpcoming renewal reminder: Your plan of INR 499 will renew on Dec 30.", expectStatus: "unpaid" },
      { label: "Insufficient Funds", body: "Merchant: SaaSBox\nAmount: INR 499\nTransaction failed due to insufficient funds.", expectStatus: "failed" },
      { label: "Contradictory Paid + Failed", body: "Merchant: SaaSBox\nAmount: INR 499\nPayment Status: Paid\nPayment Status: Failed", expectStatus: "needs_review" },
    ];

    for (const tc of negativeCases) {
      const res = detectPayment({
        from: "billing@saasbox.io",
        subject: tc.label,
        body: tc.body,
        gmailMessageId: `neg_${tc.label}`,
      });
      assert(
        res && res.payment_status === tc.expectStatus && res.payment_status !== "completed",
        `B: ${tc.label} -> status=${res?.payment_status} (expected ${tc.expectStatus}, NOT completed)`
      );
      assert(
        res && res.next_billing_date === null,
        `B: ${tc.label} -> next_billing_date is null (not calculated for non-completed emails)`
      );
    }

    // -----------------------------------------------------------------------
    // SECTION C: RENEWAL DATE PARSING TESTS (Table 9C + Multi-Date Emails)
    // -----------------------------------------------------------------------
    console.log("\n--- Section C: Renewal Date Parsing & Multi-Date Context Tests ---");

    const renewalDateFormats = [
      "Next Renewal: 30 December 2026",
      "Next Renewal Date: 30 December 2026",
      "Renewal Date: 30 December 2026",
      "Renews On: 30 December 2026",
      "Next Billing Date: 2026-12-30",
      "Next Payment Date: December 30, 2026",
      "Upcoming Renewal: 30/12/2026",
      "Subscription Renews On: 12/30/2026",
      "Your next charge is on 30 Dec 2026",
    ];

    for (const line of renewalDateFormats) {
      const res = detectPayment({
        from: "billing@cloudtool.io",
        subject: "Subscription Receipt",
        body: `Merchant: CloudTool\nAmount: INR 299.00\nInvoice Date: 15 November 2026\nTransaction Date: 30 November 2026\nBilling Cycle: Monthly\nPayment Status: Paid\n${line}`,
        gmailMessageId: `ren_${line}`,
      });
      assert(
        res && res.next_billing_date === "2026-12-30",
        `C: "${line}" (with multiple earlier dates in email) -> 2026-12-30`
      );
    }

    // -----------------------------------------------------------------------
    // SECTION D: TIMEZONE INVARIANCE TESTS (Asia/Kolkata, UTC, America/New_York)
    // -----------------------------------------------------------------------
    console.log("\n--- Section D: Cross-Timezone Calendar Date Invariance ---");

    const timezones = ["Asia/Kolkata", "UTC", "America/New_York"];
    for (const tz of timezones) {
      const out = execFileSync(
        process.execPath,
        [
          "-e",
          `
          const { detectPayment } = require('./src/services/subscriptionDetector');
          const { formatCalendarDate, computeFallbackNextBillingDate } = require('./src/utils/dateUtils');
          const res = detectPayment({
            from: 'billing@anyvendor.io',
            subject: 'Receipt',
            body: 'Merchant: AnyVendor\\nAmount: INR 299\\nTransaction Date: 30 November 2026\\nBilling Cycle: Monthly\\nPayment Status: Paid\\nNext Renewal: 30 December 2026',
            gmailMessageId: 'tz_test'
          });
          const fallback = computeFallbackNextBillingDate('2026-11-30', 'monthly');
          const fmt = formatCalendarDate('December 30, 2026');
          console.log(JSON.stringify({ next: res.next_billing_date, fallback, fmt }));
          `,
        ],
        { cwd: __dirname, env: { ...process.env, TZ: tz, PAYMENT_DIAGNOSTIC_LOGS: "false" } }
      )
        .toString()
        .trim()
        .split("\n")
        .pop();
      const parsedTz = JSON.parse(out);
      assert(
        parsedTz.next === "2026-12-30" && parsedTz.fallback === "2026-12-30" && parsedTz.fmt === "2026-12-30",
        `D: TZ=${tz} preserves 2026-12-30 identically (got next=${parsedTz.next}, fallback=${parsedTz.fallback}, fmt=${parsedTz.fmt})`
      );
    }

    // Also test frontend dateFormat.js across all 3 timezones using dynamic import
    for (const tz of timezones) {
      const frontOut = execFileSync(
        process.execPath,
        [
          "--input-type=module",
          "-e",
          `
          import { formatCalendarDate, extractCalendarYmd } from '../frontend/src/utils/dateFormat.js';
          const ymd1 = extractCalendarYmd('2026-12-30');
          const ymd2 = extractCalendarYmd('2026-12-30T00:00:00.000Z');
          const label = formatCalendarDate('2026-12-30', 'en-US', { day: 'numeric', month: 'short', year: 'numeric' });
          console.log(JSON.stringify({ ymd1, ymd2, label }));
          `,
        ],
        { cwd: __dirname, env: { ...process.env, TZ: tz } }
      )
        .toString()
        .trim();
      const parsedFront = JSON.parse(frontOut);
      assert(
        parsedFront.ymd1 === "2026-12-30" &&
          parsedFront.ymd2 === "2026-12-30" &&
          parsedFront.label === "Dec 30, 2026",
        `D.FE: TZ=${tz} React dateFormat preserves Dec 30, 2026 (got ${parsedFront.label})`
      );
    }

    // -----------------------------------------------------------------------
    // SECTION E: MERCHANT-INDEPENDENT TESTS (12+ Merchants + Unknown Merchants)
    // -----------------------------------------------------------------------
    console.log("\n--- Section E: Merchant-Independent Detection & Billing Cycles ---");

    const merchants = [
      { name: "Spotify", from: "no-reply@spotify.com", amount: "INR 119.00", currency: "INR", cycle: "Monthly" },
      { name: "Netflix", from: "info@mailer.netflix.com", amount: "INR 649.00", currency: "INR", cycle: "Monthly" },
      { name: "Amazon Prime", from: "auto-confirm@amazon.in", amount: "INR 299.00", currency: "INR", cycle: "Monthly" },
      { name: "YouTube Premium", from: "payments-noreply@google.com", amount: "INR 149.00", currency: "INR", cycle: "Monthly" },
      { name: "Microsoft 365", from: "billing@microsoft.com", amount: "INR 4899.00", currency: "INR", cycle: "Yearly" },
      { name: "Adobe", from: "message@adobe.com", amount: "INR 4230.00", currency: "INR", cycle: "Monthly" },
      { name: "ChatGPT Plus", from: "noreply@tm.openai.com", amount: "USD 20.00", currency: "USD", cycle: "Monthly" },
      { name: "Canva", from: "no-reply@canva.com", amount: "INR 499.00", currency: "INR", cycle: "Monthly" },
      { name: "GitHub Copilot", from: "noreply@github.com", amount: "USD 10.00", currency: "USD", cycle: "Monthly" },
      { name: "Dropbox", from: "no-reply@dropbox.com", amount: "USD 11.99", currency: "USD", cycle: "Monthly" },
      { name: "Notion", from: "notify@notion.so", amount: "USD 10.00", currency: "USD", cycle: "Quarterly" },
      { name: "Google One", from: "googleone-noreply@google.com", amount: "INR 1300.00", currency: "INR", cycle: "Half-yearly" },
      { name: "Cursor AI", from: "receipts@stripe.com", amount: "USD 20.00", currency: "USD", cycle: "Monthly" },
      { name: "Vercel Pro", from: "billing@vercel.com", amount: "USD 20.00", currency: "USD", cycle: "Monthly" },
      { name: "Acme Cloud", from: "alerts@razorpay.com", amount: "EUR 9.99", currency: "EUR", cycle: "Weekly" },
    ];

    for (const m of merchants) {
      const email = {
        from: m.from,
        subject: `Payment receipt for ${m.name}`,
        body: `Merchant: ${m.name}\nAmount: ${m.amount}\nBilling Cycle: ${m.cycle}\nPayment Status: Paid\nNext Renewal: 30 December 2026`,
        gmailMessageId: `merch_${m.name}`,
      };
      const res = detectPayment(email);
      assert(
        res &&
          res.payment_status === "completed" &&
          res.category === "SUBSCRIPTION" &&
          res.service_name === m.name &&
          res.currency === m.currency &&
          res.next_billing_date === "2026-12-30",
        `E: ${m.name} (${m.cycle}, ${m.amount}) -> detected cleanly as completed SUBSCRIPTION`
      );
    }

    // -----------------------------------------------------------------------
    // SECTION F: END-TO-END DB, DUPLICATE PREVENTION, REFUND & API ISOLATION
    // -----------------------------------------------------------------------
    console.log("\n--- Section F: DB Persistence, Duplicate Prevention, Refunds & User Isolation ---");

    const ts = Date.now();
    const emailA = `global_test_a_${ts}@example.com`;
    const emailB = `global_test_b_${ts}@example.com`;

    const [resA] = await db.query(
      "INSERT INTO users (name, email, password_hash, email_verified, base_currency) VALUES ('Global User A', ?, 'hash', 1, 'INR')",
      [emailA]
    );
    userAId = resA.insertId;

    const [resB] = await db.query(
      "INSERT INTO users (name, email, password_hash, email_verified, base_currency) VALUES ('Global User B', ?, 'hash', 1, 'INR')",
      [emailB]
    );
    userBId = resB.insertId;

    const [connA] = await db.query(
      "INSERT INTO gmail_connections (user_id, email, is_active, sync_status, last_synced_at) VALUES (?, ?, 1, 'active', NOW())",
      [userAId, emailA]
    );
    const connAId = connA.insertId;

    const [connB] = await db.query(
      "INSERT INTO gmail_connections (user_id, email, is_active, sync_status, last_synced_at) VALUES (?, ?, 1, 'active', NOW())",
      [userBId, emailB]
    );
    const connBId = connB.insertId;

    // 1. Same email synced twice -> 1 payment, 1 subscription
    const spotifyEmail = detectPayment({
      from: "no-reply@spotify.com",
      subject: "Your Spotify receipt",
      date: "Mon, 30 Nov 2026 10:00:00 +0530",
      body: "Merchant: Spotify\nPlan: Premium Individual\nAmount: INR 119.00\nBilling Cycle: Monthly\nPayment Status: Paid\nTransaction ID: spot_txn_nov\nNext Billing Date: 30 December 2026",
      gmailMessageId: "msg_spot_nov_1",
    });

    await persistDetectedEmailPayment(userAId, emailA, connAId, spotifyEmail, "test_sync");
    await persistDetectedEmailPayment(userAId, emailA, connAId, spotifyEmail, "test_sync");

    // 2. Same transaction in a second email format (same payment_id, different gmailMessageId)
    const spotifyAltEmail = detectPayment({
      from: "receipts@razorpay.com",
      subject: "Payment Receipt from Spotify",
      date: "Mon, 30 Nov 2026 10:01:00 +0530",
      body: "Merchant: Spotify\nAmount Paid: INR 119.00\nPayment Status: Successful\nBilling Cycle: Monthly\nPayment ID: spot_txn_nov\nNext Renewal: 30 December 2026",
      gmailMessageId: "msg_spot_nov_razorpay",
    });
    const altOutcome = await persistDetectedEmailPayment(userAId, emailA, connAId, spotifyAltEmail, "test_sync");
    assert(altOutcome.duplicate === true, "F.1 Same transaction ID in second email format skipped as duplicate");

    // 3. Same merchant & same amount on SAME DAY with DIFFERENT transaction ID -> MUST preserve both!
    const spotifySecondChargeSameDay = detectPayment({
      from: "no-reply@spotify.com",
      subject: "Your Spotify receipt #2",
      date: "Mon, 30 Nov 2026 18:00:00 +0530",
      body: "Merchant: Spotify\nAmount: INR 119.00\nBilling Cycle: Monthly\nPayment Status: Paid\nTransaction ID: spot_txn_nov_family\nNext Billing Date: 30 December 2026",
      gmailMessageId: "msg_spot_nov_2",
    });
    await persistDetectedEmailPayment(userAId, emailA, connAId, spotifySecondChargeSameDay, "test_sync");

    // 4. Legitimate prior monthly payment (Oct 30, 2026) -> MUST preserve!
    const spotifyOct = detectPayment({
      from: "no-reply@spotify.com",
      subject: "Your Spotify October receipt",
      date: "Fri, 30 Oct 2026 10:00:00 +0530",
      body: "Merchant: Spotify\nAmount: INR 119.00\nBilling Cycle: Monthly\nPayment Status: Paid\nTransaction ID: spot_txn_oct\nNext Billing Date: 30 November 2026",
      gmailMessageId: "msg_spot_oct_1",
    });
    await persistDetectedEmailPayment(userAId, emailA, connAId, spotifyOct, "test_sync");

    // 5. Netflix payment + refund linking
    const netflixPaid = detectPayment({
      from: "info@mailer.netflix.com",
      subject: "Your Netflix subscription payment was successful",
      date: "Mon, 30 Nov 2026 09:00:00 +0530",
      body: "Your subscription payment was successful.\nMerchant: Netflix\nAmount: INR 649.00\nBilling Cycle: Monthly\nPayment ID: nflx_txn_999\nNext Renewal: 30 December 2026",
      gmailMessageId: "msg_nflx_paid",
    });
    await persistDetectedEmailPayment(userAId, emailA, connAId, netflixPaid, "test_sync");

    const netflixRefund = detectPayment({
      from: "info@mailer.netflix.com",
      subject: "Refund processed for your Netflix payment",
      date: "Mon, 30 Nov 2026 15:00:00 +0530",
      body: "Refund completed for INR 649.00.\nMerchant: Netflix\nPayment ID: nflx_txn_999",
      gmailMessageId: "msg_nflx_refund",
    });
    const refOutcome = await persistDetectedEmailPayment(userAId, emailA, connAId, netflixRefund, "test_sync");
    assert(refOutcome.refunded === true && Boolean(refOutcome.relatedOriginalId), "F.2 Refund notification links to and updates existing Netflix payment");

    // 6. User B identical Spotify payment (User isolation test)
    const userBSpotify = detectPayment({
      from: "no-reply@spotify.com",
      subject: "Your Spotify receipt",
      date: "Mon, 30 Nov 2026 10:00:00 +0530",
      body: "Merchant: Spotify\nAmount: INR 119.00\nBilling Cycle: Monthly\nPayment Status: Paid\nTransaction ID: spot_txn_nov\nNext Billing Date: 30 December 2026",
      gmailMessageId: "msg_spot_nov_userB",
    });
    await persistDetectedEmailPayment(userBId, emailB, connBId, userBSpotify, "test_sync");

    // Verify DB records
    const [userAPays] = await db.query("SELECT * FROM payments WHERE user_id = ? ORDER BY id ASC", [userAId]);
    const completedA = userAPays.filter((p) => p.payment_status === "completed");
    const refundedA = userAPays.filter((p) => p.payment_status === "refunded");
    assert(completedA.length === 3, `F.3 User A has 3 completed Spotify payments (Nov 1, Nov 2 distinct txnId, Oct) (got ${completedA.length})`);
    assert(refundedA.length === 2, `F.4 Original Netflix payment preserved with status='refunded' alongside refund notice (got ${refundedA.length})`);

    // Verify mergeDuplicatePayments preserves distinct txn IDs and monthly charges
    const dedupedA = mergeDuplicatePayments(completedA);
    assert(dedupedA.length === 3, `F.5 mergeDuplicatePayments preserves all 3 distinct legitimate Spotify payments (got ${dedupedA.length})`);

    // Start ephemeral API server to verify live endpoints
    const port = await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve(server.address().port));
    });
    const jwtSecret = process.env.JWT_SECRET || "subsense_ai_super_secret_jwt_key_2026";
    const tokenA = jwt.sign({ id: userAId, email: emailA }, jwtSecret, { expiresIn: "1h" });
    const tokenB = jwt.sign({ id: userBId, email: emailB }, jwtSecret, { expiresIn: "1h" });

    const dashResA = await fetch(`http://127.0.0.1:${port}/api/payments/dashboard`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    const dashDataA = await dashResA.json();
    assert(dashResA.status === 200, "F.6 GET /api/payments/dashboard returns 200");
    assert(dashDataA.payment_history.length === 3, `F.7 Dashboard shows only 3 completed payments (refunded excluded) (got ${dashDataA.payment_history.length})`);
    assert(dashDataA.summary.total_spending === 119 * 3, `F.8 Dashboard total_spending excludes refunded Netflix charge (got ${dashDataA.summary.total_spending})`);

    const subsResA = await fetch(`http://127.0.0.1:${port}/api/subscriptions`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    });
    const subsDataA = await subsResA.json();
    const spotSub = subsDataA.subscriptions.find((s) => s.normalized_merchant === "spotify");
    assert(Boolean(spotSub), "F.9 GET /api/subscriptions returns Spotify subscription");
    assert(
      spotSub && spotSub.next_billing_date === "2026-12-30",
      `F.10 MySQL DATE column returned identically as calendar string '2026-12-30' (got ${spotSub?.next_billing_date})`
    );

    const dashResB = await fetch(`http://127.0.0.1:${port}/api/payments/dashboard`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    });
    const dashDataB = await dashResB.json();
    assert(
      dashDataB.payment_history.length === 1 && dashDataB.summary.total_spending === 119,
      "F.11 User B data is strictly isolated from User A"
    );
  } finally {
    if (server) {
      if (typeof server.closeAllConnections === "function") server.closeAllConnections();
      server.close();
    }
    if (userAId || userBId) {
      const ids = [userAId, userBId].filter(Boolean);
      await db.query("DELETE FROM subscriptions WHERE user_id IN (?)", [ids]);
      await db.query("DELETE FROM payments WHERE user_id IN (?)", [ids]);
      await db.query("DELETE FROM gmail_connections WHERE user_id IN (?)", [ids]);
      await db.query("DELETE FROM users WHERE id IN (?)", [ids]);
    }
    await db.end();
  }

  console.log("=========================================================================");
  console.log(`  GLOBAL PAYMENT ENGINE RESULTS: ${passed} PASSED / ${failed} FAILED`);
  console.log("=========================================================================");

  if (failed > 0) process.exit(1);
}

runSuite().catch((err) => {
  console.error("Fatal test error:", err);
  process.exit(1);
});
