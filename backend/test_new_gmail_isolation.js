/**
 * Verifies that when a user signs in with Gmail A (even if Gmail A was previously connected)
 * and connects a NEW Gmail B, the application activates and displays ONLY Gmail B's data
 * (and never reverts to or leaks Gmail A's data across status, dashboard, payments, subscriptions,
 * or background sync cycles).
 */

const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });

const assert = require("assert");
const jwt = require("jsonwebtoken");
const { pool: db, initializeDatabase } = require("./src/config/db");
const app = require("./src/app");
const { detectPayment } = require("./src/services/subscriptionDetector");
const { persistDetectedEmailPayment } = require("./src/services/gmailSyncService");

async function run() {
  console.log("=================================================================");
  console.log("  NEW GMAIL CONNECTION DATA ISOLATION & SWITCHING VERIFICATION   ");
  console.log("=================================================================");

  let server = null;
  let userId = null;

  try {
    await initializeDatabase();

    const ts = Date.now();
    const signInEmail = `signin_${ts}@gmail.com`;
    const newGmail = `newconnected_${ts}@gmail.com`;

    const [uRes] = await db.query(
      "INSERT INTO users (name, email, password_hash, email_verified, base_currency, gmail_email, gmail_sync_status) VALUES ('Switch Tester', ?, 'hash', 1, 'INR', ?, 'active')",
      [signInEmail, signInEmail]
    );
    userId = uRes.insertId;

    // 1. User previously had their sign-in Gmail connected with Netflix
    const [c1] = await db.query(
      "INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status) VALUES (?, ?, 'enc_a', 1, 'active')",
      [userId, signInEmail]
    );
    const connAId = c1.insertId;

    const netflix = detectPayment({
      from: "info@mailer.netflix.com",
      subject: "Your Netflix subscription payment was successful",
      date: "Mon, 30 Nov 2026 10:00:00 +0530",
      body: "Merchant: Netflix\nAmount: INR 649.00\nBilling Cycle: Monthly\nPayment Status: Paid\nNext Renewal: 30 December 2026",
      gmailMessageId: `signin_nflx_${ts}`,
    });
    await persistDetectedEmailPayment(userId, signInEmail, connAId, netflix, "gmail_receipt_scan");

    // 2. User connects a NEW Gmail B (mimicking handleGmailOAuthConnection)
    await db.query("UPDATE gmail_connections SET is_active = 0 WHERE user_id = ?", [userId]);
    const [c2] = await db.query(
      "INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status) VALUES (?, ?, 'enc_b', 1, 'rate_limited')",
      [userId, newGmail]
    );
    const connBId = c2.insertId;
    await db.query("UPDATE users SET gmail_email = ?, refresh_token_encrypted = 'enc_b', gmail_sync_status = 'active' WHERE id = ?", [newGmail, userId]);

    const chatGptGo = detectPayment({
      from: "OpenAI <noreply@tm.openai.com>",
      subject: "ChatGPT - Your new plan",
      date: "Sat, 05 Dec 2026 10:00:00 +0530",
      body: "You've successfully subscribed to ChatGPT Go.\nOrder date: 5 December 2026\nAmount: ₹399.00\nPayment method: UPI\nYour subscription will automatically renew monthly.",
      gmailMessageId: `new_oai_${ts}`,
    });
    await persistDetectedEmailPayment(userId, newGmail, connBId, chatGptGo, "gmail_receipt_scan");

    // 3. Simulate background sync safety queries even while new Gmail is rate_limited
    await db.query(
      `UPDATE gmail_connections gc
       SET gc.is_active = 1
       WHERE gc.user_id = ? AND gc.is_active = 0 AND gc.sync_status = 'active' AND gc.refresh_token_encrypted IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM (SELECT * FROM gmail_connections) gc2
           WHERE gc2.user_id = gc.user_id AND gc2.id != gc.id AND gc2.is_active = 1
             AND (gc2.sync_status IS NULL OR gc2.sync_status NOT IN ('auth_expired', 'disconnected'))
         )`,
      [userId]
    );

    const [connRows] = await db.query("SELECT id, email, is_active FROM gmail_connections WHERE user_id = ? ORDER BY id", [userId]);
    assert.strictEqual(connRows.find((r) => r.id === connAId).is_active, 0, "Sign-in Gmail must remain is_active = 0");
    assert.strictEqual(connRows.find((r) => r.id === connBId).is_active, 1, "Newly connected Gmail must remain is_active = 1");

    // 4. Verify live API endpoints WITHOUT ?account= query param
    const port = await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve(server.address().port));
    });
    const token = jwt.sign({ id: userId, email: signInEmail }, process.env.JWT_SECRET, { expiresIn: "15m" });
    const headers = { Authorization: `Bearer ${token}` };

    const statusRes = await (await fetch(`http://127.0.0.1:${port}/api/gmail/status`, { headers })).json();
    assert.strictEqual(statusRes.active_account, newGmail, "GET /api/gmail/status active_account must be new Gmail");
    assert.strictEqual(statusRes.email, newGmail, "GET /api/gmail/status email must be new Gmail");

    const dashRes = await (await fetch(`http://127.0.0.1:${port}/api/payments/dashboard`, { headers })).json();
    assert.strictEqual(dashRes.active_account, newGmail, "Dashboard active_account must be new Gmail");
    assert.strictEqual(dashRes.payment_history.length, 1, "Dashboard shows only new Gmail's 1 payment");
    assert.strictEqual(dashRes.payment_history[0].service_name, "ChatGPT Go", "Dashboard shows ChatGPT Go, NOT Netflix from sign-in Gmail");

    const payRes = await (await fetch(`http://127.0.0.1:${port}/api/payments`, { headers })).json();
    assert.strictEqual(payRes.payments.length, 1);
    assert.strictEqual(payRes.payments[0].service_name, "ChatGPT Go");

    const subRes = await (await fetch(`http://127.0.0.1:${port}/api/subscriptions`, { headers })).json();
    assert.strictEqual(subRes.subscriptions.length, 1);
    assert.strictEqual(subRes.subscriptions[0].service_name, "ChatGPT Go");

    console.log("  [PASS] All checks passed: New Gmail shows ONLY new Gmail data (ChatGPT Go), never sign-in Gmail data (Netflix).");
  } finally {
    if (server) {
      if (typeof server.closeAllConnections === "function") server.closeAllConnections();
      server.close();
    }
    if (userId) {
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
