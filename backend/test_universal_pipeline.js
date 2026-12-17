/**
 * Comprehensive 20-Scenario Verification Suite for the Universal Subscription
 * Detection, Matching, Reconciliation & Status Classification Pipeline.
 */

const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });

const assert = require("assert");
const jwt = require("jsonwebtoken");
const { pool: db, initializeDatabase } = require("./src/config/db");
const app = require("./src/app");
const { detectPayment } = require("./src/services/subscriptionDetector");
const { persistDetectedEmailPayment } = require("./src/services/gmailSyncService");
const { ingestSubscription, getUserSubscriptions } = require("./src/services/subscriptionService");
const {
  resolveBillingCycle,
  addBillingCycleUtc,
  calculateRenewalDate,
  evaluateSubscriptionStatus,
} = require("./src/services/subscriptionPipelineService");
const { isAuthRevokedError } = require("./src/utils/gmailErrors");

async function run() {
  console.log("=================================================================");
  console.log("   UNIVERSAL SUBSCRIPTION DETECTION & CLASSIFICATION TEST SUITE    ");
  console.log("=================================================================");

  let server = null;
  let userId = null;

  try {
    await initializeDatabase();

    const ts = Date.now();
    const userEmail = `universal_${ts}@gmail.com`;
    const [u] = await db.query(
      "INSERT INTO users (name, email, password_hash, email_verified, base_currency, gmail_email, gmail_sync_status) VALUES ('Universal Tester', ?, 'hash', 1, 'INR', ?, 'active')",
      [userEmail, userEmail]
    );
    userId = u.insertId;

    const [gc] = await db.query(
      "INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status) VALUES (?, ?, 'enc_tok', 1, 'active')",
      [userId, userEmail]
    );
    const connId = gc.insertId;

    // ------------------------------------------------------------------
    // 1. New active monthly subscription
    // ------------------------------------------------------------------
    const recentDate = new Date(Date.now() - 4 * 86400000).toUTCString();
    const monthlyEmail = detectPayment({
      from: "OpenAI <noreply@tm.openai.com>",
      subject: "Your ChatGPT Go subscription payment",
      date: recentDate,
      body: "You've successfully subscribed to ChatGPT Go.\nAmount: ₹399.00\nYour subscription will automatically renew monthly.",
      gmailMessageId: `c1_monthly_${ts}`,
    });
    assert.strictEqual(monthlyEmail.billing_cycle, "monthly");
    assert.strictEqual(monthlyEmail.renewal_type, "estimated");
    assert.ok(monthlyEmail.next_billing_date);
    await persistDetectedEmailPayment(userId, userEmail, connId, monthlyEmail);

    // ------------------------------------------------------------------
    // 2. New yearly subscription
    // ------------------------------------------------------------------
    const yearlyEmail = detectPayment({
      from: "JetBrains <sales@jetbrains.com>",
      subject: "Your annual subscription renewal receipt",
      date: recentDate,
      body: "Payment successful for JetBrains All Products subscription.\nBilling Cycle: Yearly\nTotal Paid: $289.00",
      gmailMessageId: `c2_yearly_${ts}`,
    });
    assert.strictEqual(yearlyEmail.billing_cycle, "yearly");
    await persistDetectedEmailPayment(userId, userEmail, connId, yearlyEmail);

    // ------------------------------------------------------------------
    // 3. Trial subscription
    // ------------------------------------------------------------------
    const trialEmail = detectPayment({
      from: "Figma <no-reply@figma.com>",
      subject: "Your Figma Professional free trial has started",
      date: recentDate,
      body: "Welcome to your 14-day free trial of Figma Professional. You won't be charged until trial ends.",
      gmailMessageId: `c3_trial_${ts}`,
    });
    assert.strictEqual(trialEmail.payment_status, "trial");
    assert.strictEqual(trialEmail.next_billing_date, null);
    await persistDetectedEmailPayment(userId, userEmail, connId, trialEmail);

    // ------------------------------------------------------------------
    // 4. Cancelled subscription
    // ------------------------------------------------------------------
    const cancelPaid = detectPayment({
      from: "Hulu <noreply@hulu.com>",
      subject: "Payment confirmation for Hulu",
      date: "2026-09-01T10:00:00Z",
      body: "Hulu monthly subscription payment successful. Amount: $17.99.",
      gmailMessageId: `c4_paid_${ts}`,
    });
    const cancelNotice = detectPayment({
      from: "Hulu <noreply@hulu.com>",
      subject: "Your Hulu subscription has been cancelled",
      date: "2026-10-01T10:00:00Z",
      body: "Your Hulu subscription cancellation is confirmed.",
      gmailMessageId: `c4_cancel_${ts}`,
    });
    await persistDetectedEmailPayment(userId, userEmail, connId, cancelPaid);
    await persistDetectedEmailPayment(userId, userEmail, connId, cancelNotice);

    // ------------------------------------------------------------------
    // 5. Expired subscription
    // ------------------------------------------------------------------
    const expiredNotice = detectPayment({
      from: "YouTube <noreply@youtube.com>",
      subject: "Your YouTube Premium membership has expired",
      date: "2026-08-15T10:00:00Z",
      body: "Your YouTube Premium subscription has expired. Renew ₹149/month anytime.",
      gmailMessageId: `c5_exp_${ts}`,
    });
    assert.strictEqual(expiredNotice.payment_status, "expired");
    await persistDetectedEmailPayment(userId, userEmail, connId, expiredNotice);

    // ------------------------------------------------------------------
    // 6. Paused subscription
    // ------------------------------------------------------------------
    const pausedNotice = detectPayment({
      from: "Headspace <noreply@headspace.com>",
      subject: "Your Headspace subscription is paused",
      date: "2026-11-01T10:00:00Z",
      body: "Your Headspace monthly subscription has been paused per your request.",
      gmailMessageId: `c6_pause_${ts}`,
    });
    assert.strictEqual(pausedNotice.payment_status, "paused");
    await persistDetectedEmailPayment(userId, userEmail, connId, pausedNotice);

    // ------------------------------------------------------------------
    // 7. One-time payment does NOT create a subscription
    // ------------------------------------------------------------------
    const oneTimePurchase = detectPayment({
      from: "Amazon <auto-confirm@amazon.in>",
      subject: "Your Amazon.in order confirmation",
      date: recentDate,
      body: "Order summary: Sony Headphones\nItems ordered: 1\nShipping address: Bengaluru\nAmount Paid: ₹2,499.00",
      gmailMessageId: `c7_onetime_${ts}`,
    });
    assert.strictEqual(oneTimePurchase.payment_type, "payment");
    await persistDetectedEmailPayment(userId, userEmail, connId, oneTimePurchase);

    // ------------------------------------------------------------------
    // 8. Failed payment does NOT become active subscription
    // ------------------------------------------------------------------
    const failedOnly = detectPayment({
      from: "Canva <billing@canva.com>",
      subject: "Payment failed for Canva Pro subscription",
      date: recentDate,
      body: "We could not process your recurring payment of ₹499.00/month due to expired card.",
      gmailMessageId: `c8_fail_${ts}`,
    });
    assert.strictEqual(failedOnly.payment_status, "failed");
    assert.notStrictEqual(failedOnly.subscription_status, "expired");
    await persistDetectedEmailPayment(userId, userEmail, connId, failedOnly);

    // ------------------------------------------------------------------
    // 9. Missing renewal date & unspecified billing cycle -> cycle='unknown', renewal=null
    // ------------------------------------------------------------------
    const unknownCycle = detectPayment({
      from: "CustomApp <billing@customapp.io>",
      subject: "Subscription payment confirmed",
      date: recentDate,
      body: "Your subscription payment of $15.00 was paid successfully. Transaction ID: txn_unk_123",
      gmailMessageId: `c9_unk_${ts}`,
    });
    assert.strictEqual(unknownCycle.billing_cycle, "unknown", "Single charge with unstated cycle MUST remain 'unknown'");
    assert.strictEqual(unknownCycle.next_billing_date, null, "Never invent renewal date when cycle is unknown");
    assert.strictEqual(unknownCycle.renewal_type, "not_detected");

    // ------------------------------------------------------------------
    // 10. Multiple historical payments infer cadence cleanly
    // ------------------------------------------------------------------
    const cadenceRes = resolveBillingCycle({
      explicitCycle: "unknown",
      events: [
        { payment_status: "completed", payment_date: "2026-09-05T10:00:00Z" },
        { payment_status: "completed", payment_date: "2026-10-05T10:00:00Z" },
        { payment_status: "completed", payment_date: "2026-11-05T10:00:00Z" },
      ],
    });
    assert.strictEqual(cadenceRes.billing_cycle, "monthly");
    assert.strictEqual(cadenceRes.cycle_source, "historical_cadence");

    // ------------------------------------------------------------------
    // 11. Duplicate Gmail messages idempotent
    // ------------------------------------------------------------------
    const dupGmail = await persistDetectedEmailPayment(userId, userEmail, connId, monthlyEmail);
    const [dupCheckRows] = await db.query("SELECT id, email_id, source_id, payment_status FROM payments WHERE user_id = ? AND email_id = ?", [userId, monthlyEmail.source_email_id]);
    assert.strictEqual(dupCheckRows.length, 1, `Duplicate Gmail message must keep 1 row in DB (got ${dupCheckRows.length})`);
    assert.strictEqual(dupGmail.inserted, false, `Duplicate Gmail message must be idempotent (got ${JSON.stringify(dupGmail)})`);

    // ------------------------------------------------------------------
    // 12 & 20. Matching Gmail + SMS (₹399 vs conflicting SMS ₹450)
    // ------------------------------------------------------------------
    const smsRes = await ingestSubscription(
      "sms",
      {
        merchant_name: "ChatGPT Go",
        amount: 450, // weaker conflicting SMS amount on same day should not overwrite Gmail ₹399
        currency: "INR",
        transaction_date: new Date(Date.now() - 4 * 86400000).toISOString().slice(0, 10),
        transaction_type: "Subscription Renewal",
        billing_cycle: "Monthly",
        status: "Successful",
        confidence: 70,
        evidence: ["Auto-debit alert"],
      },
      userId,
      { content_hash: `sms_hash_${ts}`, import_id: 9001 }
    );
    assert.ok(smsRes);

    // Also test exact amount cross-source match between Gmail and SMS (no duplicate payment row)
    const exactSmsMatch = await ingestSubscription(
      "sms",
      {
        merchant_name: "ChatGPT Go",
        amount: 399,
        currency: "INR",
        transaction_date: new Date(Date.now() - 4 * 86400000).toISOString().slice(0, 10),
        transaction_type: "Subscription Renewal",
        billing_cycle: "Monthly",
        status: "Successful",
        confidence: 75,
        evidence: ["UPI autopay debited Rs 399"],
      },
      userId,
      { content_hash: `sms_hash_exact_${ts}`, import_id: 9002 }
    );
    assert.strictEqual(exactSmsMatch.is_duplicate, true, "Exact Gmail+SMS charge must merge without duplicating payment");

    // ------------------------------------------------------------------
    // 13. Matching Receipt and Gmail transactions
    // ------------------------------------------------------------------
    const receiptMatch = await ingestSubscription(
      "receipt",
      {
        service_name: "JetBrains",
        amount: 289,
        currency: "USD",
        billing_cycle: "yearly",
        payment_date: new Date(Date.now() - 4 * 86400000).toISOString().slice(0, 10),
        save_as: "both",
        confidence: 80,
      },
      userId,
      { receipt_id: 7001 }
    );
    assert.strictEqual(receiptMatch.is_duplicate, true, "Matching Gmail+Receipt charge must link without double-counting");

    // ------------------------------------------------------------------
    // 14. Two DIFFERENT subscriptions from the same merchant
    // ------------------------------------------------------------------
    await persistDetectedEmailPayment(
      userId,
      userEmail,
      connId,
      detectPayment({
        from: "Spotify <no-reply@spotify.com>",
        subject: "Spotify Individual receipt",
        date: recentDate,
        body: "Subscription: Spotify Individual\nSubscription ID: sub_spotify_ind_1\nAmount Paid: ₹119.00\nBilling cycle: Monthly",
        gmailMessageId: `c14_ind_${ts}`,
      })
    );
    await persistDetectedEmailPayment(
      userId,
      userEmail,
      connId,
      detectPayment({
        from: "Spotify <no-reply@spotify.com>",
        subject: "Spotify Family receipt",
        date: recentDate,
        body: "Subscription: Spotify Family\nSubscription ID: sub_spotify_fam_2\nAmount Paid: ₹179.00\nBilling cycle: Monthly",
        gmailMessageId: `c14_fam_${ts}`,
      })
    );

    // ------------------------------------------------------------------
    // 15. Old subscription with unknown current status -> needs_verification
    // ------------------------------------------------------------------
    const staleEval = evaluateSubscriptionStatus(
      [{ payment_status: "completed", amount: 500, currency: "INR", billing_cycle: "monthly", payment_date: "2025-05-01T10:00:00Z" }],
      null,
      { now: new Date("2026-12-10T10:00:00Z") }
    );
    assert.strictEqual(staleEval.status, "needs_verification");
    assert.strictEqual(staleEval.renewal_type, "not_detected");

    // Future renewal date alone without charge/activation -> needs_verification
    const futureOnly = evaluateSubscriptionStatus(
      [{ payment_status: "unpaid", amount: 499, currency: "INR", billing_cycle: "monthly", next_billing_date: "2027-01-10", payment_date: "2026-12-08T10:00:00Z" }],
      null,
      { now: new Date("2026-12-10T10:00:00Z") }
    );
    assert.strictEqual(futureOnly.status, "needs_verification");

    // ------------------------------------------------------------------
    // 16 & 17. Month-end & Leap-year renewal calculations
    // ------------------------------------------------------------------
    assert.strictEqual(addBillingCycleUtc("2026-01-31", "monthly"), "2026-02-28", "Non-leap month-end Jan 31 -> Feb 28");
    assert.strictEqual(addBillingCycleUtc("2024-01-31", "monthly"), "2024-02-29", "Leap-year month-end Jan 31 -> Feb 29");
    assert.strictEqual(addBillingCycleUtc("2024-02-29", "yearly"), "2025-02-28", "Leap-day annual Feb 29 -> Feb 28");
    assert.strictEqual(addBillingCycleUtc("2026-08-31", "monthly"), "2026-09-30", "Aug 31 -> Sep 30");

    const explicitCalc = calculateRenewalDate({
      status: "active",
      explicitRenewalDate: "2027-01-15",
      lastPaymentDate: "2026-12-15",
      billingCycle: "monthly",
    });
    assert.strictEqual(explicitCalc.renewal_type, "confirmed");
    assert.strictEqual(explicitCalc.next_billing_date, "2027-01-15");

    // ------------------------------------------------------------------
    // 18. Expired Gmail authorization detection
    // ------------------------------------------------------------------
    assert.strictEqual(isAuthRevokedError({ response: { data: { error: "invalid_grant" } } }), true);

    // ------------------------------------------------------------------
    // 19. Repeated background sync & DB / API assertions
    // ------------------------------------------------------------------
    await persistDetectedEmailPayment(userId, userEmail, connId, monthlyEmail);
    const allSubs = await getUserSubscriptions(userId, { account: userEmail });

    const chatgpt = allSubs.find((s) => /chatgpt/i.test(s.service_name));
    assert.ok(chatgpt, "ChatGPT Go subscription exists");
    assert.strictEqual(chatgpt.subscription_status, "active");
    assert.strictEqual(chatgpt.amount, 399, "Gmail ₹399 preserved over weaker SMS ₹450");
    assert.ok(chatgpt.sources.includes("gmail") && chatgpt.sources.includes("sms"), "Cross-source sources tracked");
    assert.strictEqual(chatgpt.renewal_type, "estimated");

    const figma = allSubs.find((s) => /figma/i.test(s.service_name));
    assert.ok(figma && figma.subscription_status === "trial", "Trial status surfaced cleanly");

    const hulu = allSubs.find((s) => /hulu/i.test(s.service_name));
    assert.ok(hulu && hulu.subscription_status === "cancelled", "Cancelled status preserved");

    const yt = allSubs.find((s) => /youtube/i.test(s.service_name));
    assert.ok(yt && yt.subscription_status === "expired", "Expired status surfaced cleanly");

    const headspace = allSubs.find((s) => /headspace/i.test(s.service_name));
    assert.ok(headspace && headspace.subscription_status === "paused", "Paused status surfaced cleanly");

    assert.strictEqual(allSubs.some((s) => /amazon/i.test(s.service_name)), false, "One-time purchase never creates subscription");
    assert.strictEqual(allSubs.some((s) => /canva/i.test(s.service_name)), false, "Failed-only charge never creates active subscription");

    const spotifyRows = allSubs.filter((s) => /spotify/i.test(s.service_name));
    assert.strictEqual(spotifyRows.length, 2, "Two distinct Spotify plans stored separately");

    // Check payments table count for matching transactions (Gmail ₹399 + SMS ₹399 -> 1 row; Gmail $289 + Receipt $289 -> 1 row)
    const [cgPayments] = await db.query(
      "SELECT COUNT(*) AS cnt FROM payments WHERE user_id = ? AND normalized_merchant LIKE '%chatgpt%' AND amount = 399",
      [userId]
    );
    assert.strictEqual(Number(cgPayments[0].cnt), 1, "Exact Gmail+SMS matching produces 1 payment record for 399");

    const [jbPayments] = await db.query(
      "SELECT COUNT(*) AS cnt FROM payments WHERE user_id = ? AND normalized_merchant LIKE '%jetbrains%'",
      [userId]
    );
    assert.strictEqual(Number(jbPayments[0].cnt), 1, "Exact Gmail+Receipt matching produces 1 payment record");

    // Live API response check (/api/subscriptions & /api/payments/dashboard)
    const port = await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve(server.address().port));
    });
    const secret = process.env.JWT_SECRET || "subsense-jwt-secret-key-2025";
    const token = jwt.sign({ id: userId, email: userEmail }, secret, { expiresIn: "15m" });

    const subApi = await (await fetch(`http://127.0.0.1:${port}/api/subscriptions?account=${encodeURIComponent(userEmail)}`, {
      headers: { Authorization: `Bearer ${token}` },
    })).json();
    assert.ok(Array.isArray(subApi.subscriptions));
    assert.strictEqual(
      subApi.subscriptions.some((s) => s.subscription_status === "upcoming"),
      false,
      "API must NEVER emit 'upcoming' as a subscription_status"
    );

    const dashApi = await (await fetch(`http://127.0.0.1:${port}/api/payments/dashboard?account=${encodeURIComponent(userEmail)}`, {
      headers: { Authorization: `Bearer ${token}` },
    })).json();
    assert.ok(Array.isArray(dashApi.subscription_groups));

    console.log("=================================================================");
    console.log("  ALL 20 UNIVERSAL SUBSCRIPTION PIPELINE SCENARIOS PASSED!       ");
    console.log("=================================================================");
  } finally {
    if (server) {
      if (typeof server.closeAllConnections === "function") server.closeAllConnections();
      server.close();
    }
    if (userId) {
      await db.query("DELETE FROM historical_scan_jobs WHERE user_id = ?", [userId]);
      await db.query("DELETE FROM subscriptions WHERE user_id = ?", [userId]);
      await db.query("DELETE FROM payments WHERE user_id = ?", [userId]);
      await db.query("DELETE FROM gmail_connections WHERE user_id = ?", [userId]);
      await db.query("DELETE FROM users WHERE id = ?", [userId]);
    }
    await db.end();
  }
}

run().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
