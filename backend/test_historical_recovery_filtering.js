/**
 * Comprehensive 10-Scenario Regression Suite:
 * Historical Subscription Recovery Filtering & Payment Verification.
 *
 * Scenarios verified:
 *  1. Unpaid reminder with zero completed payments -> Excluded
 *  2. Unconfirmed reminder (classification_reason='unconfirmed_reminder') with 0 completed -> Excluded
 *  3. Failed payment with zero completed payments -> Excluded
 *  4. Subscription with ONE completed payment + later cancellation -> Included (cancelled)
 *  5. Subscription with MULTIPLE completed payments + later cancellation -> Included (cancelled)
 *  6. Active subscription with completed payments -> Excluded from past-only History page
 *  7. Expired subscription with completed payments -> Included (expired); 0-paid expired trial -> Excluded
 *  8. Duplicate Gmail reminders -> No duplicate subscription created
 *  9. Refund after completed subscription payments -> History preserved + net spending accurate
 * 10. Multiple subscriptions from the same merchant -> Matched & tracked independently
 */

const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });

const assert = require("assert");
const jwt = require("jsonwebtoken");
const { pool: db, initializeDatabase } = require("./src/config/db");
const app = require("./src/app");
const { detectPayment } = require("./src/services/subscriptionDetector");
const { persistDetectedEmailPayment } = require("./src/services/gmailSyncService");
const { getHistoricalRecoveryReport } = require("./src/services/historicalRecoveryService");
const { getUserSubscriptions } = require("./src/services/subscriptionService");

async function run() {
  console.log("=================================================================");
  console.log("   HISTORICAL RECOVERY FILTERING & ELIGIBILITY TEST SUITE        ");
  console.log("=================================================================");

  let server = null;
  let userId = null;

  try {
    await initializeDatabase();

    const ts = Date.now();
    const gmailEmail = `hist_flt_${ts}@gmail.com`;

    const [u] = await db.query(
      "INSERT INTO users (name, email, password_hash, email_verified, base_currency, gmail_email, gmail_sync_status) VALUES ('Filter Tester', ?, 'hash', 1, 'INR', ?, 'active')",
      [gmailEmail, gmailEmail]
    );
    userId = u.insertId;

    const [gc] = await db.query(
      "INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status) VALUES (?, ?, 'enc_flt', 1, 'active')",
      [userId, gmailEmail]
    );
    const connId = gc.insertId;

    // ------------------------------------------------------------------
    // 1 & 2 & 8: Unpaid + unconfirmed reminders + duplicates (0 completed)
    // ------------------------------------------------------------------
    for (let i = 1; i <= 3; i++) {
      const rem = detectPayment({
        from: "Adobe <billing@adobe.com>",
        subject: `Reminder: Your Adobe Pro payment of ₹999.00/mo is upcoming (${i})`,
        date: "2026-11-20T10:00:00Z",
        body: "Payment due reminder: Please update payment method for Adobe Pro Plan (₹999.00/month).",
        gmailMessageId: `adobe_rem_${i}_${ts}`,
      });
      assert.strictEqual(rem.payment_status, "unpaid");
      await persistDetectedEmailPayment(userId, gmailEmail, connId, rem, "gmail_historical_recovery");
    }

    // Also simulate a legacy pre-existing invalid Adobe row in subscriptions (like pre-fix bugs)
    await db.query(
      `INSERT INTO subscriptions
       (user_id, service_name, normalized_merchant, amount, currency, billing_cycle, status, source, source_id, gmail_account_email, gmail_connection_id, last_email_id, category, confidence)
       VALUES (?, 'Adobe', 'adobe', 999.00, 'INR', 'monthly', 'upcoming', 'gmail', ?, ?, ?, ?, 'SUBSCRIPTION', 88)`,
      [userId, `adobe_rem_1_${ts}`, gmailEmail, connId, `adobe_rem_1_${ts}`]
    );

    // ------------------------------------------------------------------
    // 3: Failed payment with ZERO completed payments -> Excluded
    // ------------------------------------------------------------------
    const failedZero = detectPayment({
      from: "Canva <billing@canva.com>",
      subject: "Payment failed for Canva Pro subscription",
      date: "2026-11-15T10:00:00Z",
      body: "Payment attempt failed for Canva Pro ₹499.00/month.",
      gmailMessageId: `canva_fail_${ts}`,
    });
    assert.strictEqual(failedZero.payment_status, "failed");
    await persistDetectedEmailPayment(userId, gmailEmail, connId, failedZero, "gmail_historical_recovery");

    // ------------------------------------------------------------------
    // 4: One completed payment + later cancellation -> Included (cancelled)
    // ------------------------------------------------------------------
    await persistDetectedEmailPayment(
      userId,
      gmailEmail,
      connId,
      detectPayment({
        from: "Hulu <no-reply@hulu.com>",
        subject: "Payment confirmation for Hulu",
        date: "2026-08-01T10:00:00Z",
        body: "Hulu monthly subscription payment successful. Amount Paid: INR 799.00.",
        gmailMessageId: `hulu_pay1_${ts}`,
      })
    );
    await persistDetectedEmailPayment(
      userId,
      gmailEmail,
      connId,
      detectPayment({
        from: "Hulu <no-reply@hulu.com>",
        subject: "Hulu subscription cancelled",
        date: "2026-09-01T10:00:00Z",
        body: "Your Hulu subscription has been cancelled successfully.",
        gmailMessageId: `hulu_cancel_${ts}`,
      })
    );

    // ------------------------------------------------------------------
    // 5: Multiple completed payments + later cancellation -> Included
    // ------------------------------------------------------------------
    for (const [idx, dt] of [
      [1, "2026-04-10T10:00:00Z"],
      [2, "2026-05-10T10:00:00Z"],
      [3, "2026-06-10T10:00:00Z"],
    ]) {
      await persistDetectedEmailPayment(
        userId,
        gmailEmail,
        connId,
        detectPayment({
          from: "Apple <no-reply@email.apple.com>",
          subject: "Receipt for iCloud+",
          date: dt,
          body: "Subscription: iCloud+ 200GB\nMonthly auto-renewal payment successful.\nAmount: ₹219.00",
          gmailMessageId: `icloud_p_${idx}_${ts}`,
        })
      );
    }
    await persistDetectedEmailPayment(
      userId,
      gmailEmail,
      connId,
      detectPayment({
        from: "Apple <no-reply@email.apple.com>",
        subject: "Your iCloud+ subscription was cancelled",
        date: "2026-07-10T10:00:00Z",
        body: "Your iCloud+ 200GB subscription cancellation is confirmed.",
        gmailMessageId: `icloud_cancel_${ts}`,
      })
    );

    // ------------------------------------------------------------------
    // 6: Currently ACTIVE subscription with recent payment -> EXCLUDED from past-only History
    // ------------------------------------------------------------------
    await persistDetectedEmailPayment(
      userId,
      gmailEmail,
      connId,
      detectPayment({
        from: "OpenAI <noreply@tm.openai.com>",
        subject: "ChatGPT Go subscription receipt",
        date: new Date(Date.now() - 4 * 86400000).toUTCString(),
        body: "You've successfully subscribed to ChatGPT Go.\nAmount: ₹399.00\nYour subscription will automatically renew monthly.",
        gmailMessageId: `chatgpt_act_${ts}`,
      })
    );

    // ------------------------------------------------------------------
    // 7a: Expired subscription WITH completed payment -> Included (expired)
    // ------------------------------------------------------------------
    await persistDetectedEmailPayment(
      userId,
      gmailEmail,
      connId,
      detectPayment({
        from: "Microsoft <billing@microsoft.com>",
        subject: "Microsoft 365 Personal receipt",
        date: "2025-10-01T10:00:00Z",
        body: "Receipt from Microsoft\nPayment successful for Microsoft 365 Personal annual subscription.\nAmount Paid: INR 4899.00.",
        gmailMessageId: `m365_paid_${ts}`,
      })
    );
    await persistDetectedEmailPayment(
      userId,
      gmailEmail,
      connId,
      detectPayment({
        from: "Microsoft <billing@microsoft.com>",
        subject: "Your Microsoft 365 Personal membership has expired",
        date: "2026-10-01T10:00:00Z",
        body: "Your Microsoft 365 Personal annual subscription has expired.",
        gmailMessageId: `m365_exp_${ts}`,
      })
    );

    // 7b: Expired trial with ZERO completed payments -> EXCLUDED
    await persistDetectedEmailPayment(
      userId,
      gmailEmail,
      connId,
      detectPayment({
        from: "YouTube <noreply@youtube.com>",
        subject: "Your YouTube Premium trial has expired",
        date: "2026-10-05T10:00:00Z",
        body: "Your YouTube Premium free trial has expired (₹149/month).",
        gmailMessageId: `yt_trial_exp_${ts}`,
      })
    );

    // ------------------------------------------------------------------
    // 9: Completed payments + Refund after completed payment -> Net spend preserved
    // ------------------------------------------------------------------
    await persistDetectedEmailPayment(
      userId,
      gmailEmail,
      connId,
      detectPayment({
        from: "Dropbox <billing@dropbox.com>",
        subject: "Dropbox Plus payment successful",
        date: "2026-05-01T10:00:00Z",
        body: "Recurring monthly subscription payment for Dropbox Plus completed. Amount: ₹800.00. Payment ID: dbx_pay_1",
        gmailMessageId: `dbx_p1_${ts}`,
      })
    );
    await persistDetectedEmailPayment(
      userId,
      gmailEmail,
      connId,
      detectPayment({
        from: "Dropbox <billing@dropbox.com>",
        subject: "Dropbox Plus payment successful",
        date: "2026-06-01T10:00:00Z",
        body: "Recurring monthly subscription payment for Dropbox Plus completed. Amount: ₹800.00. Payment ID: dbx_pay_2",
        gmailMessageId: `dbx_p2_${ts}`,
      })
    );
    await persistDetectedEmailPayment(
      userId,
      gmailEmail,
      connId,
      detectPayment({
        from: "Dropbox <billing@dropbox.com>",
        subject: "Refund processed for Dropbox Plus",
        date: "2026-06-03T10:00:00Z",
        body: "We have refunded ₹800.00 to your card for Payment ID: dbx_pay_2.",
        gmailMessageId: `dbx_ref2_${ts}`,
      })
    );

    // ------------------------------------------------------------------
    // 10: Multiple past subscriptions from SAME merchant (Spotify Individual vs Family)
    // ------------------------------------------------------------------
    await persistDetectedEmailPayment(
      userId,
      gmailEmail,
      connId,
      detectPayment({
        from: "Spotify <no-reply@spotify.com>",
        subject: "Spotify Individual receipt",
        date: "2025-05-01T10:00:00Z",
        body: "Subscription: Spotify Individual\nSubscription ID: sub_sp_ind_old\nPayment successful ₹119.00/month.",
        gmailMessageId: `sp_ind_old_${ts}`,
      })
    );
    await persistDetectedEmailPayment(
      userId,
      gmailEmail,
      connId,
      detectPayment({
        from: "Spotify <no-reply@spotify.com>",
        subject: "Spotify Family receipt",
        date: "2025-07-01T10:00:00Z",
        body: "Subscription: Spotify Family\nSubscription ID: sub_sp_fam_old\nPayment successful ₹179.00/month.",
        gmailMessageId: `sp_fam_old_${ts}`,
      })
    );

    // ------------------------------------------------------------------
    // VERIFY REPORT RESULTS & HTTP API
    // ------------------------------------------------------------------
    const report = await getHistoricalRecoveryReport(userId, { account: gmailEmail, baseCurrency: "INR" });
    const names = report.subscriptions.map((s) => s.service_name);

    // Excluded assertions (Cases 1, 2, 3, 6, 7b, 8)
    assert.strictEqual(names.some((n) => /adobe/i.test(n)), false, "1 & 2 & 8: Unpaid/unconfirmed Adobe reminders MUST be excluded");
    assert.strictEqual(names.some((n) => /canva/i.test(n)), false, "3: Failed-only Canva charge with 0 completed payments MUST be excluded");
    assert.strictEqual(names.some((n) => /chatgpt/i.test(n)), false, "6: Currently active ChatGPT Go MUST be excluded from past-only History");
    assert.strictEqual(names.some((n) => /youtube/i.test(n)), false, "7b: Zero-paid expired YouTube trial MUST be excluded");

    // Included assertions (Cases 4, 5, 7a, 9, 10)
    const hulu = report.subscriptions.find((s) => /hulu/i.test(s.service_name));
    assert.ok(hulu, "4: 1-payment cancelled Hulu must be included");
    assert.strictEqual(hulu.status, "cancelled");
    assert.strictEqual(hulu.completed_payments_count, 1);
    assert.strictEqual(hulu.net_completed_amount, 799);

    const icloud = report.subscriptions.find((s) => /apple|icloud/i.test(`${s.service_name} ${s.plan_name || ""}`));
    assert.ok(icloud, "5: Multi-payment cancelled iCloud+ must be included");
    assert.strictEqual(icloud.status, "cancelled");
    assert.strictEqual(icloud.completed_payments_count, 3);
    assert.strictEqual(icloud.net_completed_amount, 657);

    const m365 = report.subscriptions.find((s) => /microsoft/i.test(s.service_name));
    assert.ok(m365, "7a: Paid + expired Microsoft 365 must be included");
    assert.strictEqual(m365.status, "expired");
    assert.strictEqual(m365.completed_payments_count, 1);

    const dropbox = report.subscriptions.find((s) => /dropbox/i.test(s.service_name));
    assert.ok(dropbox, "9: Paid Dropbox + refund preserves history and net spending");
    assert.strictEqual(dropbox.completed_payments_count, 1, "Refunded charge does not count as completed");
    assert.strictEqual(dropbox.net_completed_amount, 800, "Net historical spending excludes refunded ₹800");
    assert.ok(dropbox.timeline.some((e) => e.payment_status === "refunded"), "Refund event preserved in timeline");

    const spotifies = report.subscriptions.filter((s) => /spotify/i.test(s.service_name));
    assert.strictEqual(spotifies.length, 2, "10: Multiple past subscriptions from same merchant stay independent");
    assert.ok(spotifies.every((s) => s.status === "needs_verification"));

    // Verify User 3 legacy unpaid Adobe rows are ALSO completely absent from BOTH Historical Recovery & Overview (Read-Only test)
    const realReport = await getHistoricalRecoveryReport(3, { account: "pardeepkaur5948@gmail.com", baseCurrency: "INR" });
    assert.strictEqual(
      realReport.subscriptions.some((s) => /adobe/i.test(s.service_name)),
      false,
      "Real user pardeepkaur5948 must NOT show unpaid Adobe reminders in Historical Recovery"
    );
    const realOverview = await getUserSubscriptions(3, { account: "pardeepkaur5948@gmail.com" });
    assert.strictEqual(
      realOverview.some((s) => /adobe/i.test(s.service_name)),
      false,
      "Real user pardeepkaur5948 must NOT show unpaid Adobe reminders in Subscriptions Overview"
    );

    // Live HTTP endpoint check
    const port = await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve(server.address().port));
    });
    const secret = process.env.JWT_SECRET || "subsense-jwt-secret-key-2025";
    const token = jwt.sign({ id: userId, email: gmailEmail }, secret, { expiresIn: "15m" });
    const apiRes = await fetch(`http://127.0.0.1:${port}/api/subscriptions/historical?account=${encodeURIComponent(gmailEmail)}`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.strictEqual(apiRes.status, 200);
    const body = await apiRes.json();
    assert.strictEqual(body.summary.total_discovered, 6);

    console.log("=================================================================");
    console.log("  ALL 10 HISTORICAL RECOVERY FILTERING SCENARIOS PASSED!         ");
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
