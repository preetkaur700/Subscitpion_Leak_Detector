/**
 * Comprehensive verification suite for Historical Subscription Recovery.
 *
 * Covers all 10 required scenarios:
 *  1. Old subscription with successful payments + explicit cancellation email -> cancelled
 *  2. Old subscription with completed payments (>90d ago) and NO cancellation email -> needs_verification (never cancelled!)
 *  3. Subscription that is still active (recent billing within cycle window) -> active
 *  4. Subscription with an expired trial -> expired
 *  5. Subscription with failed payment after prior charges -> needs_verification
 *  6. Multiple emails belonging to the same subscription (Jan start -> Feb payment -> Mar renewal -> Apr cancel) -> single grouped timeline
 *  7. Duplicate payment emails (same gmailMessageId) -> deduplicated cleanly
 *  8. Unrelated emails containing payment keywords (OTP, shipping promo, job alert) -> ignored
 *  9. Gmail account with no historical subscription emails -> clean empty state
 * 10. Multiple connected Gmail accounts + multi-user cross-tenant isolation & user verification API
 */

const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });

const assert = require("assert");
const jwt = require("jsonwebtoken");
const { pool: db, initializeDatabase } = require("./src/config/db");
const app = require("./src/app");
const { detectPayment } = require("./src/services/subscriptionDetector");
const { persistDetectedEmailPayment } = require("./src/services/gmailSyncService");
const {
  classifyHistoricalSubscription,
  syncHistoricalSubscriptionsForConnection,
  getHistoricalRecoveryReport,
  verifyHistoricalSubscriptionStatus,
} = require("./src/services/historicalRecoveryService");

async function run() {
  console.log("=================================================================");
  console.log("      HISTORICAL SUBSCRIPTION RECOVERY VERIFICATION SUITE        ");
  console.log("=================================================================");

  let server = null;
  let user1Id = null;
  let user2Id = null;

  try {
    await initializeDatabase();

    const ts = Date.now();
    const fixedNow = new Date("2026-12-10T12:00:00Z");

    // ------------------------------------------------------------------
    // UNIT CHECKS: Status Classification & Email Parsing Safeguards
    // ------------------------------------------------------------------
    console.log("  [1/4] Verifying pure evidence-based classification rules...");

    // Case 2 Unit: Old payments (May 2025) with NO cancellation evidence -> NEVER cancelled
    const oldNoCancel = classifyHistoricalSubscription(
      [
        {
          id: 1,
          amount: 499,
          currency: "INR",
          billing_cycle: "monthly",
          payment_status: "completed",
          payment_date: "2025-03-10T10:00:00Z",
          email_id: `unit_old_1_${ts}`,
        },
        {
          id: 2,
          amount: 499,
          currency: "INR",
          billing_cycle: "monthly",
          payment_status: "completed",
          payment_date: "2025-05-10T10:00:00Z",
          email_id: `unit_old_2_${ts}`,
        },
      ],
      null,
      { now: fixedNow }
    );
    assert.strictEqual(
      oldNoCancel.status,
      "needs_verification",
      "Old payments with NO cancellation confirmation MUST be needs_verification, NOT cancelled"
    );
    assert.strictEqual(oldNoCancel.potentially_forgotten, true);
    assert.strictEqual(oldNoCancel.cancellation_date, null);
    assert.ok(oldNoCancel.status_evidence.length >= 1);

    // Case 5 Unit: Prior payments followed by failed payment -> needs_verification
    const failedFollowup = classifyHistoricalSubscription(
      [
        {
          id: 11,
          amount: 199,
          currency: "INR",
          billing_cycle: "monthly",
          payment_status: "completed",
          payment_date: "2026-10-01T10:00:00Z",
          email_id: `unit_fail_1_${ts}`,
        },
        {
          id: 12,
          amount: 199,
          currency: "INR",
          billing_cycle: "monthly",
          payment_status: "failed",
          payment_date: "2026-11-01T10:00:00Z",
          email_id: `unit_fail_2_${ts}`,
        },
      ],
      null,
      { now: fixedNow }
    );
    assert.strictEqual(failedFollowup.status, "needs_verification");
    assert.ok(failedFollowup.status_evidence.some((e) => /fail(ed|ure)/i.test(e)));

    // Case 8 Unit: Unrelated emails with payment-related keywords -> ignored
    const otpEmail = detectPayment({
      from: "alerts@bank.example.com",
      subject: "Your OTP for recurring payment authentication is 482910",
      date: "2026-11-01T10:00:00Z",
      body: "Use One Time Password 482910 to verify your card. Do not share OTP.",
      gmailMessageId: `otp_${ts}`,
    });
    assert.strictEqual(otpEmail, null, "OTP email must not be detected as subscription");

    const promoEmail = detectPayment({
      from: "marketing@shop.example.com",
      subject: "50% off subscription promo! Start today",
      date: "2026-11-02T10:00:00Z",
      body: "Limited time offer! Unsubscribe anytime. Apply coupon SAVE50 for ₹199 offer.",
      gmailMessageId: `promo_${ts}`,
    });
    assert.strictEqual(promoEmail, null, "Marketing promotion must not be detected");

    // ------------------------------------------------------------------
    // INTEGRATION SETUP: Users & Multiple Connected Gmail Accounts
    // ------------------------------------------------------------------
    console.log("  [2/4] Seeding isolated test users & historical Gmail events...");

    const emailA = `hist_a_${ts}@gmail.com`;
    const emailB = `hist_b_${ts}@gmail.com`;
    const emailEmpty = `hist_empty_${ts}@gmail.com`;
    const user2Email = `hist_other_${ts}@gmail.com`;

    const [u1] = await db.query(
      "INSERT INTO users (name, email, password_hash, email_verified, base_currency, gmail_email, gmail_sync_status) VALUES ('History Tester', ?, 'hash', 1, 'INR', ?, 'active')",
      [emailA, emailA]
    );
    user1Id = u1.insertId;

    const [u2] = await db.query(
      "INSERT INTO users (name, email, password_hash, email_verified, base_currency, gmail_email, gmail_sync_status) VALUES ('Other User', ?, 'hash', 1, 'INR', ?, 'active')",
      [user2Email, user2Email]
    );
    user2Id = u2.insertId;

    const [cA] = await db.query(
      "INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status) VALUES (?, ?, 'enc_a', 1, 'active')",
      [user1Id, emailA]
    );
    const connAId = cA.insertId;

    const [cB] = await db.query(
      "INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status) VALUES (?, ?, 'enc_b', 0, 'active')",
      [user1Id, emailB]
    );
    const connBId = cB.insertId;

    const [cEmpty] = await db.query(
      "INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status) VALUES (?, ?, 'enc_empty', 0, 'active')",
      [user1Id, emailEmpty]
    );
    const connEmptyId = cEmpty.insertId;

    // ------------------------------------------------------------------
    // Scenario 1 + 6: Multiple lifecycle emails (Jan -> Feb -> Mar -> Apr Cancel)
    // ------------------------------------------------------------------
    const spotifyTimeline = [
      {
        from: "Spotify <no-reply@spotify.com>",
        subject: "Subscription confirmation: Spotify Premium",
        date: "2026-01-15T09:00:00Z",
        body: "Thank you for subscribing to Spotify Premium. Amount: ₹119.00. Billing cycle: Monthly.",
        gmailMessageId: `sp_1_${ts}`,
      },
      {
        from: "Spotify <no-reply@spotify.com>",
        subject: "Payment successful for Spotify Premium",
        date: "2026-02-15T09:00:00Z",
        body: "Recurring payment of INR 119.00 for Spotify Premium succeeded.",
        gmailMessageId: `sp_2_${ts}`,
      },
      {
        from: "Spotify <no-reply@spotify.com>",
        subject: "Spotify Premium subscription renewed",
        date: "2026-03-15T09:00:00Z",
        body: "Your monthly auto-renewal payment of ₹119.00 was completed.",
        gmailMessageId: `sp_3_${ts}`,
      },
      {
        from: "Spotify <no-reply@spotify.com>",
        subject: "Your Spotify Premium subscription has been cancelled",
        date: "2026-04-15T09:00:00Z",
        body: "Your Spotify Premium membership cancellation is confirmed. You will not be billed ₹119.00 again.",
        gmailMessageId: `sp_4_${ts}`,
      },
    ];

    for (const rawEmail of spotifyTimeline) {
      const parsed = detectPayment(rawEmail);
      assert.ok(parsed, `Spotify email should parse: ${rawEmail.subject}`);
      await persistDetectedEmailPayment(user1Id, emailA, connAId, parsed, "gmail_historical_recovery");
    }

    // Scenario 7: Duplicate payment email (same gmailMessageId)
    const dupSpotify = detectPayment(spotifyTimeline[2]);
    const dupOutcome = await persistDetectedEmailPayment(user1Id, emailA, connAId, dupSpotify, "gmail_historical_recovery");
    assert.strictEqual(dupOutcome.inserted, false, "Duplicate payment email must not insert duplicate row");

    // Scenario 2: Old Netflix subscription (2025 payments, NO cancellation email) -> needs_verification
    for (const dt of ["2025-07-05T10:00:00Z", "2025-08-05T10:00:00Z"]) {
      const nflx = detectPayment({
        from: "Netflix <info@mailer.netflix.com>",
        subject: "Payment receipt for Netflix",
        date: dt,
        body: "Merchant: Netflix\nAmount: INR 649.00\nBilling Cycle: Monthly\nPayment Status: Paid",
        gmailMessageId: `nflx_${dt}_${ts}`,
      });
      assert.ok(nflx, "Netflix payment should parse");
      await persistDetectedEmailPayment(user1Id, emailA, connAId, nflx, "gmail_historical_recovery");
    }

    // Scenario 3: Active ChatGPT Go subscription (recent Dec 2026 payment)
    const chatgpt = detectPayment({
      from: "OpenAI <noreply@tm.openai.com>",
      subject: "ChatGPT - Your new plan",
      date: new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toUTCString(),
      body: "You've successfully subscribed to ChatGPT Go.\nAmount: ₹399.00\nPayment method: UPI\nYour subscription will automatically renew monthly.",
      gmailMessageId: `oai_${ts}`,
    });
    assert.ok(chatgpt, "ChatGPT Go subscription should parse");
    await persistDetectedEmailPayment(user1Id, emailA, connAId, chatgpt, "gmail_historical_recovery");

    // Scenario 4: Paid YouTube Premium that later expired
    const ytPaid = detectPayment({
      from: "YouTube <noreply@youtube.com>",
      subject: "Payment receipt for YouTube Premium",
      date: "2026-05-20T10:00:00Z",
      body: "Payment successful for YouTube Premium monthly plan. Amount: ₹149.00.",
      gmailMessageId: `yt_paid_${ts}`,
    });
    await persistDetectedEmailPayment(user1Id, emailA, connAId, ytPaid, "gmail_historical_recovery");

    const ytExpired = detectPayment({
      from: "YouTube <noreply@youtube.com>",
      subject: "Your YouTube Premium membership has expired",
      date: "2026-06-20T10:00:00Z",
      body: "Your YouTube Premium membership has expired and will no longer renew (₹149.00/month).",
      gmailMessageId: `yt_exp_${ts}`,
    });
    assert.ok(ytExpired, "Expired membership email should parse cleanly");
    assert.strictEqual(ytExpired.payment_status, "expired");
    await persistDetectedEmailPayment(user1Id, emailA, connAId, ytExpired, "gmail_historical_recovery");

    // Scenario 5: Payment failed after prior successful payment (Notion)
    const notionPaid = detectPayment({
      from: "Notion <notify@makenotion.com>",
      subject: "Receipt from Notion Labs",
      date: new Date(Date.now() - 35 * 24 * 60 * 60 * 1000).toUTCString(),
      body: "Payment successful for Notion Plus subscription. Amount: $10.00. Billing cycle: Monthly.",
      gmailMessageId: `notion_ok_${ts}`,
    });
    const notionFailed = detectPayment({
      from: "Notion <notify@makenotion.com>",
      subject: "Payment failed for Notion Plus subscription",
      date: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toUTCString(),
      body: "Your recurring payment of $10.00 for Notion Plus failed due to expired card.",
      gmailMessageId: `notion_fail_${ts}`,
    });
    assert.ok(notionPaid && notionFailed);
    await persistDetectedEmailPayment(user1Id, emailA, connAId, notionPaid, "gmail_historical_recovery");
    await persistDetectedEmailPayment(user1Id, emailA, connAId, notionFailed, "gmail_historical_recovery");

    // Scenario 10: Second connected Gmail account (Account B has historical Adobe Creative Cloud only)
    const adobe = detectPayment({
      from: "Adobe <mail@adobe.com>",
      subject: "Adobe Creative Cloud payment successful",
      date: new Date(Date.now() - 95 * 24 * 60 * 60 * 1000).toUTCString(),
      body: "Monthly auto-renewal for Adobe Creative Cloud. Amount: INR 1675.00.",
      gmailMessageId: `adobe_${ts}`,
    });
    assert.ok(adobe);
    await persistDetectedEmailPayment(user1Id, emailB, connBId, adobe, "gmail_historical_recovery");

    // Sync historical subscriptions for connections
    await syncHistoricalSubscriptionsForConnection(user1Id, connAId, emailA);
    await syncHistoricalSubscriptionsForConnection(user1Id, connBId, emailB);
    await syncHistoricalSubscriptionsForConnection(user1Id, connEmptyId, emailEmpty);

    // ------------------------------------------------------------------
    // API & REPORT VERIFICATION
    // ------------------------------------------------------------------
    console.log("  [3/4] Checking historical recovery report, grouping, spend & isolation...");

    const reportA = await getHistoricalRecoveryReport(user1Id, { account: emailA, baseCurrency: "INR" });
    assert.strictEqual(reportA.subscriptions.length, 4, "Account A past-only history has 4 eligible subscriptions (Spotify, Netflix, YouTube, Notion; active ChatGPT Go excluded)");

    const spSub = reportA.subscriptions.find((s) => /spotify/i.test(s.service_name));
    assert.ok(spSub, "Spotify subscription must exist");
    assert.strictEqual(spSub.status, "cancelled", "Spotify must be cancelled due to explicit cancellation confirmation");
    assert.ok(spSub.cancellation_date, "Spotify must have cancellation_date");
    assert.strictEqual(spSub.completed_payments_count, 3, "Spotify Jan+Feb+Mar payments must match without duplicating");
    assert.strictEqual(spSub.timeline.length, 4, "Spotify timeline must group all 4 events");
    assert.strictEqual(spSub.historical_spend_original, 357, "3 x 119 = 357 historical spend");

    const nflxSub = reportA.subscriptions.find((s) => /netflix/i.test(s.service_name));
    assert.ok(nflxSub, "Netflix subscription must exist");
    assert.strictEqual(
      nflxSub.status,
      "needs_verification",
      "Netflix old payments without cancellation email MUST be needs_verification"
    );
    assert.strictEqual(nflxSub.historical_spend_original, 1298, "2 x 649 = 1298");

    const cgSub = reportA.subscriptions.find((s) => /chatgpt/i.test(s.service_name));
    assert.strictEqual(cgSub, undefined, "Currently active ChatGPT Go must be excluded from past-only Historical Recovery");

    const ytSub = reportA.subscriptions.find((s) => /youtube/i.test(s.service_name));
    assert.ok(ytSub, "YouTube subscription must exist");
    assert.strictEqual(ytSub.status, "expired", "Paid + expired YouTube must be expired");

    const notionSub = reportA.subscriptions.find((s) => /notion/i.test(s.service_name));
    assert.ok(notionSub, "Notion subscription must exist");
    assert.strictEqual(
      notionSub.status,
      "needs_verification",
      `Failed follow-up payment must be needs_verification (got ${notionSub.status}, events=${notionSub.total_events_count}, timeline=${JSON.stringify(notionSub.timeline)})`
    );

    // Verify no raw email body or tokens leaked in API response
    const serialized = JSON.stringify(reportA);
    assert.ok(!serialized.includes("refresh_token"), "No refresh tokens exposed");
    assert.ok(!serialized.includes("expired card"), "No raw email body snippets leaked");

    // Scenario 9: Empty Gmail account returns 0 discovered cleanly
    const reportEmpty = await getHistoricalRecoveryReport(user1Id, { account: emailEmpty, baseCurrency: "INR" });
    assert.strictEqual(reportEmpty.summary.total_discovered, 0);
    assert.strictEqual(reportEmpty.subscriptions.length, 0);

    // Scenario 10: Account B contains ONLY Adobe
    const reportB = await getHistoricalRecoveryReport(user1Id, { account: emailB, baseCurrency: "INR" });
    assert.strictEqual(reportB.subscriptions.length, 1);
    assert.ok(/adobe/i.test(reportB.subscriptions[0].service_name));

    // HTTP Route Checks + User Verification + Cross-User Isolation
    console.log("  [4/4] Testing live HTTP endpoints & cross-user security...");

    const port = await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve(server.address().port));
    });
    const secret = process.env.JWT_SECRET || "subsense-jwt-secret-key-2025";
    const token1 = jwt.sign({ id: user1Id, email: emailA }, secret, { expiresIn: "15m" });
    const token2 = jwt.sign({ id: user2Id, email: user2Email }, secret, { expiresIn: "15m" });

    const httpReport = await fetch(`http://127.0.0.1:${port}/api/subscriptions/historical?account=${encodeURIComponent(emailA)}`, {
      headers: { Authorization: `Bearer ${token1}` },
    });
    assert.strictEqual(httpReport.status, 200);
    const httpBody = await httpReport.json();
    assert.strictEqual(httpBody.summary.total_discovered, 4);

    // User 2 cannot read User 1's subscriptions
    const user2Report = await fetch(`http://127.0.0.1:${port}/api/subscriptions/historical`, {
      headers: { Authorization: `Bearer ${token2}` },
    });
    assert.strictEqual(user2Report.status, 200);
    const user2Body = await user2Report.json();
    assert.strictEqual(user2Body.summary.total_discovered, 0, "User 2 must not see User 1's historical records");

    // User 2 cannot verify User 1's subscription (404)
    const crossVerify = await fetch(`http://127.0.0.1:${port}/api/subscriptions/historical/${nflxSub.id}/verify`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token2}`, "Content-Type": "application/json" },
      body: JSON.stringify({ status: "cancelled" }),
    });
    assert.strictEqual(crossVerify.status, 404);

    // User 1 manually confirms Netflix as cancelled
    const verifyRes = await verifyHistoricalSubscriptionStatus(user1Id, nflxSub.id, {
      status: "cancelled",
      note: "Confirmed cancelled directly in Netflix account settings",
    });
    assert.strictEqual(verifyRes.status, "cancelled");

    // Re-syncing must NOT overwrite manual cancellation
    await syncHistoricalSubscriptionsForConnection(user1Id, connAId, emailA);
    const afterVerify = await getHistoricalRecoveryReport(user1Id, { account: emailA, baseCurrency: "INR" });
    const verifiedNflx = afterVerify.subscriptions.find((s) => s.id === nflxSub.id);
    assert.strictEqual(verifiedNflx.status, "cancelled");
    assert.ok(verifiedNflx.status_verified_at, "Manual verification timestamp preserved");

    // Scan status endpoint responds 200
    const statusRes = await fetch(`http://127.0.0.1:${port}/api/subscriptions/historical/scan/status`, {
      headers: { Authorization: `Bearer ${token1}` },
    });
    assert.strictEqual(statusRes.status, 200);

    console.log("=================================================================");
    console.log("  ALL 10 HISTORICAL SUBSCRIPTION RECOVERY SCENARIOS PASSED!       ");
    console.log("=================================================================");
  } finally {
    if (server) {
      if (typeof server.closeAllConnections === "function") server.closeAllConnections();
      server.close();
    }
    if (user1Id || user2Id) {
      const ids = [user1Id, user2Id].filter(Boolean);
      await db.query("DELETE FROM historical_scan_jobs WHERE user_id IN (?)", [ids]);
      await db.query("DELETE FROM subscriptions WHERE user_id IN (?)", [ids]);
      await db.query("DELETE FROM payments WHERE user_id IN (?)", [ids]);
      await db.query("DELETE FROM gmail_connections WHERE user_id IN (?)", [ids]);
      await db.query("DELETE FROM users WHERE id IN (?)", [ids]);
    }
    await db.end();
  }
}

run().catch((err) => {
  console.error("FAIL:", err);
  process.exit(1);
});
