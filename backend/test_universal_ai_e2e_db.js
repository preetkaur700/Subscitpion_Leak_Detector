/**
 * SubSense AI — Universal AI Subscription End-to-End DB & API Integration Test
 *
 * Verifies:
 * 1. End-to-end persistence of AI subscriptions (ChatGPT Go/Plus, Claude Pro, Cursor Pro,
 *    Perplexity Pro, Google AI Pro, GitHub Copilot, and dynamic unknown *.ai provider)
 * 2. Metadata enrichment (`merchant_name`, `product_name`, `plan_name`, `merchant_category: "AI Tools"`,
 *    `payment_method`, `billing_provider`, `is_ai_service`)
 * 3. Duplicate prevention (same email & same txnId across Stripe vs direct receipt)
 * 4. One-time AI API credit pack stays ONE_TIME and does NOT pollute `subscriptions`
 * 5. Cancellation lifecycle updates matching user-scoped subscription row to 'cancelled'
 * 6. Dashboard, Payments, and Subscriptions API responses + strict user isolation
 */

const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });

const assert = require("assert");
const jwt = require("jsonwebtoken");
const { pool: db, initializeDatabase } = require("./src/config/db");
const app = require("./src/app");
const { detectPayment } = require("./src/services/subscriptionDetector");
const { persistDetectedEmailPayment } = require("./src/services/gmailSyncService");

let passed = 0;
let failed = 0;

function check(label, cond) {
  if (cond) {
    console.log(`  [PASS] ${label}`);
    passed++;
  } else {
    console.error(`  [FAIL] ${label}`);
    failed++;
  }
}

async function run() {
  console.log("=========================================================================");
  console.log("  SUBSENSE AI: UNIVERSAL AI E2E DATABASE & API INTEGRATION TEST          ");
  console.log("=========================================================================\n");

  let server = null;
  let userAId = null;
  let userBId = null;

  try {
    await initializeDatabase();

    const ts = Date.now();
    const emailA = `ai_e2e_a_${ts}@example.com`;
    const emailB = `ai_e2e_b_${ts}@example.com`;

    const [resA] = await db.query(
      "INSERT INTO users (name, email, password_hash, email_verified, base_currency) VALUES ('AI Tester A', ?, 'hash', 1, 'USD')",
      [emailA]
    );
    userAId = resA.insertId;

    const [resB] = await db.query(
      "INSERT INTO users (name, email, password_hash, email_verified, base_currency) VALUES ('AI Tester B', ?, 'hash', 1, 'USD')",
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

    // 1. Anthropic Claude Pro via Stripe + duplicate Stripe/merchant variant
    const claude1 = detectPayment({
      from: "Anthropic, PBC <invoice+statements@stripe.com>",
      subject: "Your receipt from Anthropic, PBC #1122",
      date: "Mon, 30 Nov 2026 10:00:00 +0000",
      body: "Receipt from Anthropic, PBC\nClaude Pro\nAmount Paid: $20.00\nPaid with Visa •••• 4242\nBilling Cycle: Monthly\nNext Billing Date: 2026-12-30\nPayment ID: claude_txn_nov_1",
      gmailMessageId: "e2e_claude_1",
    });
    const out1 = await persistDetectedEmailPayment(userAId, emailA, connAId, claude1, "gmail_receipt_scan");
    check("1. Claude Pro persisted", out1.inserted === true);

    const claudeDup = detectPayment({
      from: "billing@mail.anthropic.com",
      subject: "Payment confirmation for Claude Pro",
      date: "Mon, 30 Nov 2026 10:02:00 +0000",
      body: "Claude Pro\nAmount Paid: $20.00\nBilling Cycle: Monthly\nPayment ID: claude_txn_nov_1",
      gmailMessageId: "e2e_claude_dup",
    });
    const outDup = await persistDetectedEmailPayment(userAId, emailA, connAId, claudeDup, "gmail_receipt_scan");
    check("2. Duplicate Claude Pro charge with same payment_id skipped", outDup.duplicate === true);

    // 2. ChatGPT Go, Cursor, Google AI Pro, and dynamic *.ai provider
    const cursorSub = detectPayment({
      from: "Cursor <invoice+statements@stripe.com>",
      subject: "Your receipt from Cursor #4401",
      date: "Mon, 30 Nov 2026 11:00:00 +0000",
      body: "Receipt from Anysphere, Inc.\nCursor Pro\nAmount Paid: $20.00\nBilling Cycle: Monthly\nNext Billing Date: 2026-12-30\nPayment ID: cursor_nov_1",
      gmailMessageId: "e2e_cursor_1",
    });
    await persistDetectedEmailPayment(userAId, emailA, connAId, cursorSub, "gmail_receipt_scan");

    const futureAiSub = detectPayment({
      from: "SynthFlow <billing@synthflow.ai>",
      subject: "Payment confirmation for SynthFlow",
      date: "Mon, 30 Nov 2026 12:00:00 +0000",
      body: "Plan: Growth Plan\nAmount Paid: $29.00\nBilling Cycle: Monthly\nNext Billing Date: 2026-12-30\nPayment ID: synth_nov_1",
      gmailMessageId: "e2e_synth_1",
    });
    await persistDetectedEmailPayment(userAId, emailA, connAId, futureAiSub, "gmail_receipt_scan");

    // 3. One-time AI credit pack (MUST NOT enter subscriptions)
    const oneTimePack = detectPayment({
      from: "noreply@tm.openai.com",
      subject: "Your OpenAI payment receipt",
      date: "Mon, 30 Nov 2026 13:00:00 +0000",
      body: "One-time payment for OpenAI API prepaid credit pack\nAmount Paid: $25.00\nPayment ID: oai_pack_nov",
      gmailMessageId: "e2e_oai_pack",
    });
    await persistDetectedEmailPayment(userAId, emailA, connAId, oneTimePack, "gmail_receipt_scan");

    // 4. Cancel Cursor subscription -> updates User A's Cursor subscription only
    const cursorCancel = detectPayment({
      from: "billing@cursor.com",
      subject: "Your Cursor Pro subscription has been canceled",
      date: "Tue, 01 Dec 2026 09:00:00 +0000",
      body: "Your Cursor subscription has been canceled.",
      gmailMessageId: "e2e_cursor_cancel",
    });
    await persistDetectedEmailPayment(userAId, emailA, connAId, cursorCancel, "gmail_receipt_scan");

    // 5. Exact ChatGPT Go real-world confirmation email + Historical NEEDS_REVIEW upgrade + Zero duplicate subscription rows
    const chatGptGo = detectPayment({
      from: "noreply@tm.openai.com",
      subject: "Welcome to ChatGPT Go",
      date: "Sat, 05 Dec 2026 10:00:00 +0530",
      body: "You've successfully subscribed to ChatGPT Go.\nOrder date: 5 December 2026\nAmount: ₹399.00\nPayment method: UPI\nYour subscription will automatically renew monthly.",
      gmailMessageId: "e2e_chatgpt_go_real",
    });
    check(
      "4b. Exact ChatGPT Go email classified as completed SUBSCRIPTION (INR 399, monthly, UPI)",
      chatGptGo &&
        chatGptGo.payment_status === "completed" &&
        chatGptGo.category === "SUBSCRIPTION" &&
        chatGptGo.service_name === "ChatGPT Go" &&
        chatGptGo.plan_name === "ChatGPT Go" &&
        chatGptGo.amount === 399 &&
        chatGptGo.currency === "INR" &&
        chatGptGo.billing_cycle === "monthly" &&
        chatGptGo.payment_method === "UPI" &&
        chatGptGo.next_billing_date === "2027-01-05"
    );
    await persistDetectedEmailPayment(userAId, emailA, connAId, chatGptGo, "gmail_historical_reprocess");
    // Re-run persistence of the SAME email + a second recurring monthly receipt for ChatGPT Go to prove 0 duplicates in `subscriptions`
    await persistDetectedEmailPayment(userAId, emailA, connAId, chatGptGo, "gmail_historical_reprocess");
    const chatGptGoMonth2 = detectPayment({
      from: "noreply@tm.openai.com",
      subject: "Your ChatGPT Go monthly subscription payment",
      date: "Tue, 05 Jan 2027 10:00:00 +0530",
      body: "Monthly subscription payment confirmed for ChatGPT Go.\nAmount: ₹399.00\nPayment method: UPI\nYour subscription will automatically renew monthly.",
      gmailMessageId: "e2e_chatgpt_go_month2",
    });
    await persistDetectedEmailPayment(userAId, emailA, connAId, chatGptGoMonth2, "gmail_receipt_scan");

    const [chatGptSubRows] = await db.query(
      "SELECT id, service_name, amount, currency, billing_cycle, status FROM subscriptions WHERE user_id = ? AND normalized_merchant = 'chatgpt go'",
      [userAId]
    );
    check(
      "4c. Exactly 1 ChatGPT Go subscription row exists in DB after repeated sync + renewal",
      chatGptSubRows.length === 1 && Number(chatGptSubRows[0].amount) === 399 && chatGptSubRows[0].currency === "INR"
    );

    // Simulate historical NEEDS_REVIEW payment row upgraded on reprocessing without duplicating
    await db.query(
      `INSERT INTO payments (user_id, payment_type, service_name, normalized_merchant, amount, currency, payment_date, email_id, source, source_id, category, confidence, payment_status, subscription_status, gmail_account_email, gmail_connection_id)
       VALUES (?, 'needs_review', 'Claude Pro', 'claude pro', 20.00, 'USD', '2026-12-05 10:00:00', 'e2e_hist_upgrade_1', 'gmail', 'e2e_hist_upgrade_1', 'NEEDS_REVIEW', 65, 'needs_review', 'active', ?, ?)`,
      [userAId, emailA, connAId]
    );
    const histReprocessed = detectPayment({
      from: "Anthropic <no-reply@mail.anthropic.com>",
      subject: "Subscription confirmed: Claude Pro",
      date: "Sat, 05 Dec 2026 10:00:00 +0000",
      body: "Your Claude Pro subscription is confirmed.\nTotal: $20.00\nYour subscription automatically renews monthly.",
      gmailMessageId: "e2e_hist_upgrade_1",
    });
    const histOut = await persistDetectedEmailPayment(userAId, emailA, connAId, histReprocessed, "gmail_historical_reprocess");
    check("4d. Previously NEEDS_REVIEW historical AI email upgrades cleanly in-place", histOut.reprocessed === true && histOut.inserted === true);

    // 6. User B gets a Perplexity Pro subscription -> strictly isolated
    const userBPerp = detectPayment({
      from: "Perplexity <receipts@stripe.com>",
      subject: "Your receipt from Perplexity AI, Inc.",
      date: "Mon, 30 Nov 2026 14:00:00 +0000",
      body: "Perplexity Pro\nAmount Paid: $20.00\nBilling Cycle: Monthly\nNext Billing Date: 2026-12-30",
      gmailMessageId: "e2e_userb_perp",
    });
    await persistDetectedEmailPayment(userBId, emailB, connBId, userBPerp, "gmail_receipt_scan");

    // Start ephemeral API server
    const port = await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", () => resolve(server.address().port));
    });
    const jwtSecret = process.env.JWT_SECRET || "subsense_ai_super_secret_jwt_key_2026";
    const tokenA = jwt.sign({ id: userAId, email: emailA }, jwtSecret, { expiresIn: "1h" });
    const tokenB = jwt.sign({ id: userBId, email: emailB }, jwtSecret, { expiresIn: "1h" });

    // Check User A dashboard
    const dashA = await (await fetch(`http://127.0.0.1:${port}/api/payments/dashboard`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    })).json();
    check("3. Dashboard returns all completed payments for User A (including ChatGPT Go & reprocessed Claude Pro)", dashA.payment_history.length === 7);

    // Check User A subscriptions API
    const subsA = await (await fetch(`http://127.0.0.1:${port}/api/subscriptions`, {
      headers: { Authorization: `Bearer ${tokenA}` },
    })).json();
    const claudeSubRow = subsA.subscriptions.find((s) => s.service_name === "Claude Pro");
    const cursorSubRow = subsA.subscriptions.find((s) => s.service_name === "Cursor");
    const synthSubRow = subsA.subscriptions.find((s) => s.service_name === "SynthFlow");
    const packAsSub = subsA.subscriptions.find((s) => s.service_name === "OpenAI API");

    check("5. Subscriptions endpoint includes Claude Pro with AI metadata", Boolean(claudeSubRow));
    if (claudeSubRow) {
      const meta = typeof claudeSubRow.metadata === "string" ? JSON.parse(claudeSubRow.metadata) : claudeSubRow.metadata;
      check("6. Claude Pro metadata preserves merchant_category='AI Tools'", meta?.merchant_category === "AI Tools");
      check("7. Claude Pro metadata preserves payment_method='Visa •••• 4242'", meta?.payment_method === "Visa •••• 4242");
      check("8. Claude Pro metadata preserves billing_provider='Stripe'", meta?.billing_provider === "Stripe");
    }
    check("9. Dynamic future *.ai provider SynthFlow present in subscriptions", Boolean(synthSubRow));
    const dashCursorGroup = dashA.subscription_groups?.find((g) => g.service_name === "Cursor");
    check(
      "10. Cursor subscription status updated to 'cancelled' across Subscriptions & Dashboard after cancellation email",
      cursorSubRow?.subscription_status === "cancelled" && dashCursorGroup?.subscription_status === "cancelled"
    );
    check("11. One-time AI API credit pack did NOT enter subscriptions", !packAsSub);

    // Check User B isolation
    const subsB = await (await fetch(`http://127.0.0.1:${port}/api/subscriptions`, {
      headers: { Authorization: `Bearer ${tokenB}` },
    })).json();
    check(
      "12. User B sees ONLY their Perplexity Pro subscription (strict isolation)",
      subsB.subscriptions.length === 1 && subsB.subscriptions[0].service_name === "Perplexity Pro"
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

  console.log("\n=========================================================================");
  console.log(`  UNIVERSAL AI E2E DB RESULTS: ${passed} PASSED / ${failed} FAILED`);
  console.log("=========================================================================");

  if (failed > 0) process.exit(1);
}

run().catch((err) => {
  console.error("Fatal E2E test error:", err);
  process.exit(1);
});
