/**
 * SubSense AI — Independent Financial Source Detection & Cross-Source Matching Test Suite
 *
 * Verifies all 7 required cases end-to-end against MySQL + Express HTTP APIs:
 *  1. SMS notification exists, NO Gmail exists (user has 0 Gmail connections) -> parsed, confirmed, saved & visible.
 *  2. Gmail email exists, NO SMS exists -> parsed, saved & visible independently.
 *  3. Both sources contain the same transaction -> ONE payment row stored, BOTH source references retained.
 *  4. SMS arrives FIRST, Gmail arrives LATER -> Gmail matches existing SMS payment cleanly (1 payment row, both refs).
 *  5. Gmail arrives FIRST, SMS arrives LATER -> SMS matches existing Gmail payment cleanly (1 payment row, both refs).
 *  6. Matching candidate is uncertain (possible 60-79%) -> NOT automatically merged (kept separate, surfaced for review).
 *  7. Two distinct payments have the same amount -> BOTH kept separate (both across sources and within same source).
 */

const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });

const assert = require("assert");
const jwt = require("jsonwebtoken");
const { pool: db, initializeDatabase } = require("./src/config/db");
const app = require("./src/app");
const { persistDetectedEmailPayment } = require("./src/services/gmailSyncService");
const { detectPayment } = require("./src/services/subscriptionDetector");

async function run() {
  console.log("=================================================================");
  console.log("   INDEPENDENT SOURCE DETECTION & 7-CASE CROSS-SOURCE VERIFICATION");
  console.log("=================================================================");

  let server = null;
  let smsOnlyUserId = null;
  let gmailOnlyUserId = null;
  let combinedUserId = null;

  try {
    await initializeDatabase();
    const ts = Date.now();
    const secret = process.env.JWT_SECRET || "subsense-jwt-secret-key-2025";

    server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const api = async (urlPath, opts = {}, token) => {
      const r = await fetch(`${baseUrl}${urlPath}`, {
        ...opts,
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
          ...(opts.headers || {}),
        },
      });
      const json = await r.json().catch(() => ({}));
      return { status: r.status, json };
    };

    // =================================================================
    // CASE 1: SMS exists, NO Gmail exists (0 Gmail connections)
    // =================================================================
    console.log("--- Case 1: SMS-only user (zero Gmail connections) ---");
    const smsOnlyEmail = `sms_only_${ts}@test.local`;
    const [u1] = await db.query(
      "INSERT INTO users (name, email, password_hash, base_currency, email_verified) VALUES ('SMS Only', ?, 'hash', 'INR', 1)",
      [smsOnlyEmail]
    );
    smsOnlyUserId = u1.insertId;
    const tokenSmsOnly = jwt.sign({ id: smsOnlyUserId, email: smsOnlyEmail }, secret, { expiresIn: "15m" });

    const parseSmsOnly = await api(
      "/api/sms/parse",
      {
        method: "POST",
        body: JSON.stringify({
          text: "INR 499.00 debited from HDFC Bank A/c XX1234 on 05-12-26 via UPI AutoPay to NETFLIX Ref 700100200301.",
        }),
      },
      tokenSmsOnly
    );
    assert.strictEqual(parseSmsOnly.status, 200);
    assert.strictEqual(parseSmsOnly.json.extracted.merchant_name, "Netflix");

    const confirmSmsOnly = await api(
      "/api/sms/confirm",
      {
        method: "POST",
        body: JSON.stringify({
          import_id: parseSmsOnly.json.import_id,
          extracted: { ...parseSmsOnly.json.extracted, transaction_type: "Subscription Renewal", billing_cycle: "Monthly" },
          create_subscription: true,
        }),
      },
      tokenSmsOnly
    );
    assert.strictEqual(confirmSmsOnly.status, 200);
    assert.ok(confirmSmsOnly.json.payment_id);
    assert.ok(confirmSmsOnly.json.subscription_id);

    const smsOnlyPays = await api("/api/payments", {}, tokenSmsOnly);
    assert.strictEqual(smsOnlyPays.status, 200);
    assert.strictEqual(smsOnlyPays.json.payments.length, 1);
    assert.strictEqual(smsOnlyPays.json.payments[0].source, "sms");
    assert.strictEqual(smsOnlyPays.json.payments[0].amount, 499);

    const smsOnlySubs = await api("/api/subscriptions", {}, tokenSmsOnly);
    assert.strictEqual(smsOnlySubs.status, 200);
    assert.strictEqual(smsOnlySubs.json.subscriptions.length, 1);
    assert.strictEqual(smsOnlySubs.json.subscriptions[0].service_name, "Netflix");
    console.log("  [PASS] Case 1: SMS-only flow parsed, confirmed, and saved without any Gmail connection.");

    // =================================================================
    // CASE 2: Gmail exists, NO SMS exists
    // =================================================================
    console.log("--- Case 2: Gmail-only user (zero SMS imports) ---");
    const gmailOnlyEmail = `gmail_only_${ts}@test.local`;
    const [u2] = await db.query(
      "INSERT INTO users (name, email, password_hash, base_currency, email_verified, gmail_email, gmail_sync_status) VALUES ('Gmail Only', ?, 'hash', 'INR', 1, ?, 'active')",
      [gmailOnlyEmail, gmailOnlyEmail]
    );
    gmailOnlyUserId = u2.insertId;
    const [gc2] = await db.query(
      "INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status) VALUES (?, ?, 'enc', 1, 'active')",
      [gmailOnlyUserId, gmailOnlyEmail]
    );
    const tokenGmailOnly = jwt.sign({ id: gmailOnlyUserId, email: gmailOnlyEmail }, secret, { expiresIn: "15m" });

    const gmailRes2 = await persistDetectedEmailPayment(
      gmailOnlyUserId,
      gmailOnlyEmail,
      gc2.insertId,
      detectPayment({
        from: "Spotify <no-reply@spotify.com>",
        subject: "Your Spotify Premium receipt",
        date: "2026-12-06T10:00:00Z",
        body: "Payment successful for Spotify Premium monthly subscription.\nAmount Paid: INR 119.00\nTransaction ID: 700100200302",
        gmailMessageId: `g_only_${ts}`,
      })
    );
    assert.strictEqual(gmailRes2.inserted, true);

    const gmailOnlyPays = await api("/api/payments?account=" + encodeURIComponent(gmailOnlyEmail), {}, tokenGmailOnly);
    assert.strictEqual(gmailOnlyPays.status, 200);
    assert.strictEqual(gmailOnlyPays.json.payments.length, 1);
    assert.strictEqual(gmailOnlyPays.json.payments[0].source, "gmail");
    assert.strictEqual(gmailOnlyPays.json.payments[0].amount, 119);
    console.log("  [PASS] Case 2: Gmail-only flow parsed and saved independently without any SMS.");

    // =================================================================
    // Combined user setup for CASES 3, 4, 5, 6, 7
    // =================================================================
    const combEmail = `combined_${ts}@test.local`;
    const [u3] = await db.query(
      "INSERT INTO users (name, email, password_hash, base_currency, email_verified, gmail_email, gmail_sync_status) VALUES ('Combined', ?, 'hash', 'INR', 1, ?, 'active')",
      [combEmail, combEmail]
    );
    combinedUserId = u3.insertId;
    const [gc3] = await db.query(
      "INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status) VALUES (?, ?, 'enc', 1, 'active')",
      [combinedUserId, combEmail]
    );
    const conn3Id = gc3.insertId;
    const tokenComb = jwt.sign({ id: combinedUserId, email: combEmail }, secret, { expiresIn: "15m" });

    // =================================================================
    // CASES 3 & 4: SMS arrives FIRST, Gmail arrives LATER -> 1 payment, both source refs retained
    // =================================================================
    console.log("--- Cases 3 & 4: SMS arrives first, Gmail arrives later ---");
    const parseSmsFirst = await api(
      "/api/sms/parse",
      {
        method: "POST",
        body: JSON.stringify({
          text: "Dear SBI User, your A/c X8901-debited by Rs 399.00 on date 05Dec26 trf to OPENAI Refno 700100200401.",
        }),
      },
      tokenComb
    );
    assert.strictEqual(parseSmsFirst.status, 200);
    const confSmsFirst = await api(
      "/api/sms/confirm",
      {
        method: "POST",
        body: JSON.stringify({ import_id: parseSmsFirst.json.import_id, extracted: parseSmsFirst.json.extracted }),
      },
      tokenComb
    );
    assert.strictEqual(confSmsFirst.status, 200);
    const smsFirstPayId = confSmsFirst.json.payment_id;

    // Now Gmail receipt for the SAME ChatGPT Go ₹399 transaction arrives later!
    const gmailLater = await persistDetectedEmailPayment(
      combinedUserId,
      combEmail,
      conn3Id,
      detectPayment({
        from: "OpenAI <noreply@tm.openai.com>",
        subject: "Welcome to ChatGPT Go",
        date: "2026-12-05T14:00:00Z",
        body: "You've successfully subscribed to ChatGPT Go.\nAmount: ₹399.00\nTransaction ID: 700100200401\nYour subscription will automatically renew monthly.",
        gmailMessageId: `g_after_sms_${ts}`,
      })
    );
    assert.strictEqual(gmailLater.duplicate, true, "Gmail arriving after SMS must match existing SMS row");
    assert.strictEqual(gmailLater.matched_cross_source, true);
    assert.strictEqual(gmailLater.existing_payment_id, smsFirstPayId);

    // Re-syncing the exact same Gmail email must ALSO stay idempotent
    const gmailLaterResync = await persistDetectedEmailPayment(
      combinedUserId,
      combEmail,
      conn3Id,
      detectPayment({
        from: "OpenAI <noreply@tm.openai.com>",
        subject: "Welcome to ChatGPT Go",
        date: "2026-12-05T14:00:00Z",
        body: "You've successfully subscribed to ChatGPT Go.\nAmount: ₹399.00\nTransaction ID: 700100200401\nYour subscription will automatically renew monthly.",
        gmailMessageId: `g_after_sms_${ts}`,
      })
    );
    assert.strictEqual(gmailLaterResync.inserted, false);
    assert.strictEqual(gmailLaterResync.duplicate, true);

    const [case4Rows] = await db.query(
      "SELECT id, source, email_id, payment_id, metadata FROM payments WHERE user_id = ? AND payment_id = '700100200401'",
      [combinedUserId]
    );
    assert.strictEqual(case4Rows.length, 1, "Must store strictly ONE payment row when SMS arrives first and Gmail later");
    const case4Meta = typeof case4Rows[0].metadata === "string" ? JSON.parse(case4Rows[0].metadata) : case4Rows[0].metadata;
    assert.ok(case4Meta.linked_sources.includes("sms") && case4Meta.linked_sources.includes("gmail"));
    assert.ok(case4Meta.cross_source_refs?.sms && case4Meta.cross_source_refs?.gmail === `g_after_sms_${ts}`);
    console.log("  [PASS] Cases 3 & 4: SMS-then-Gmail merged into 1 payment with both source refs retained.");

    // =================================================================
    // CASE 5: Gmail arrives FIRST, SMS arrives LATER -> 1 payment, both source refs retained
    // =================================================================
    console.log("--- Case 5: Gmail arrives first, SMS arrives later ---");
    await persistDetectedEmailPayment(
      combinedUserId,
      combEmail,
      conn3Id,
      detectPayment({
        from: "Canva <billing@canva.com>",
        subject: "Your Canva Pro receipt",
        date: "2026-12-08T10:00:00Z",
        body: "Payment successful for Canva Pro.\nAmount Paid: INR 499.00\nTransaction ID: 700100200501",
        gmailMessageId: `g_before_sms_${ts}`,
      })
    );

    const parseSmsAfter = await api(
      "/api/sms/parse",
      {
        method: "POST",
        body: JSON.stringify({
          text: "INR 499.00 debited from Axis Bank A/c XX7788 on 08-12-26 to CANVA Ref 700100200501.",
        }),
      },
      tokenComb
    );
    assert.strictEqual(parseSmsAfter.status, 200);
    assert.strictEqual(parseSmsAfter.json.duplicate_warning?.type, "cross_source_match");

    const confSmsAfter = await api(
      "/api/sms/confirm",
      {
        method: "POST",
        body: JSON.stringify({ import_id: parseSmsAfter.json.import_id, extracted: parseSmsAfter.json.extracted }),
      },
      tokenComb
    );
    assert.strictEqual(confSmsAfter.status, 200);
    assert.strictEqual(confSmsAfter.json.duplicate, true);
    assert.strictEqual(confSmsAfter.json.matched_source, "gmail");

    const [case5Rows] = await db.query(
      "SELECT id, source, email_id, payment_id, metadata FROM payments WHERE user_id = ? AND payment_id = '700100200501'",
      [combinedUserId]
    );
    assert.strictEqual(case5Rows.length, 1, "Must store strictly ONE payment row when Gmail arrives first and SMS later");
    const case5Meta = typeof case5Rows[0].metadata === "string" ? JSON.parse(case5Rows[0].metadata) : case5Rows[0].metadata;
    assert.ok(case5Meta.linked_sources.includes("gmail") && case5Meta.linked_sources.includes("sms"));
    assert.ok(case5Meta.cross_source_refs?.gmail && case5Meta.cross_source_refs?.sms);
    console.log("  [PASS] Case 5: Gmail-then-SMS merged into 1 payment with both source refs retained.");

    // =================================================================
    // CASE 6: Uncertain matching candidate ("possible" 60-79%) -> Do NOT auto-merge
    // =================================================================
    console.log("--- Case 6: Uncertain matching candidate must NOT auto-merge ---");
    // Seed Gmail Figma payment (₹900, 2026-12-01, no external ref)
    await persistDetectedEmailPayment(
      combinedUserId,
      combEmail,
      conn3Id,
      detectPayment({
        from: "Figma <billing@figma.com>",
        subject: "Figma subscription payment receipt",
        date: "2026-12-01T10:00:00Z",
        body: "Payment successful for Figma monthly subscription.\nAmount Paid: INR 900.00",
        gmailMessageId: `g_uncertain_figma_${ts}`,
      })
    );

    // Incoming SMS for Figma 1 day later with 4% tax variance (₹935 vs ₹900, no ref ID -> "possible" match)
    const parseUncertain = await api(
      "/api/sms/parse",
      {
        method: "POST",
        body: JSON.stringify({
          text: "INR 935.00 debited from HDFC Bank A/c XX1234 on 02-12-26 to FIGMA.",
        }),
      },
      tokenComb
    );
    assert.strictEqual(parseUncertain.status, 200);
    assert.ok(parseUncertain.json.possible_matches.length >= 1, "Uncertain candidate surfaced as possible match");
    assert.strictEqual(parseUncertain.json.duplicate_warning?.type, "possible_cross_source_match");

    const confirmUncertain = await api(
      "/api/sms/confirm",
      {
        method: "POST",
        body: JSON.stringify({ import_id: parseUncertain.json.import_id, extracted: parseUncertain.json.extracted }),
      },
      tokenComb
    );
    assert.strictEqual(confirmUncertain.status, 200);
    assert.notStrictEqual(confirmUncertain.json.duplicate, true, "Uncertain match must NOT auto-merge!");

    const [figmaRows] = await db.query(
      "SELECT id, source, amount FROM payments WHERE user_id = ? AND normalized_merchant = 'figma' AND payment_status = 'completed'",
      [combinedUserId]
    );
    assert.strictEqual(figmaRows.length, 2, "Both uncertain Figma payments must stay separate");
    console.log("  [PASS] Case 6: Uncertain candidate (68% possible match) surfaced for review and NOT auto-merged.");

    // =================================================================
    // CASE 7: Two distinct payments with the SAME amount -> Keep both separate
    // =================================================================
    console.log("--- Case 7: Two distinct payments with same amount kept separate ---");
    // 7a. Same amount ₹649 on same day, DIFFERENT merchants (Netflix Gmail vs Adobe SMS)
    await persistDetectedEmailPayment(
      combinedUserId,
      combEmail,
      conn3Id,
      detectPayment({
        from: "Netflix <info@mailer.netflix.com>",
        subject: "Netflix subscription payment receipt",
        date: "2026-12-10T10:00:00Z",
        body: "Payment successful for Netflix monthly subscription.\nAmount Paid: INR 649.00\nTransaction ID: 700100200701",
        gmailMessageId: `g_sameamt_nf_${ts}`,
      })
    );
    const parseSameAmtAdobe = await api(
      "/api/sms/parse",
      {
        method: "POST",
        body: JSON.stringify({
          text: "INR 649.00 debited from Kotak Bank AC X4321 on 10-12-26 to ADOBE Ref 700100200702.",
        }),
      },
      tokenComb
    );
    const confSameAmtAdobe = await api(
      "/api/sms/confirm",
      {
        method: "POST",
        body: JSON.stringify({ import_id: parseSameAmtAdobe.json.import_id, extracted: parseSameAmtAdobe.json.extracted }),
      },
      tokenComb
    );
    assert.notStrictEqual(confSameAmtAdobe.json.duplicate, true);

    // 7b. Same amount ₹649 on same day, SAME merchant (Netflix), DIFFERENT external reference IDs
    const parseSameMerchantDiffRef = await api(
      "/api/sms/parse",
      {
        method: "POST",
        body: JSON.stringify({
          text: "INR 649.00 debited from HDFC A/c XX1234 on 10-12-26 to NETFLIX Ref 700100200703.",
        }),
      },
      tokenComb
    );
    const confSameMerchantDiffRef = await api(
      "/api/sms/confirm",
      {
        method: "POST",
        body: JSON.stringify({
          import_id: parseSameMerchantDiffRef.json.import_id,
          extracted: parseSameMerchantDiffRef.json.extracted,
        }),
      },
      tokenComb
    );
    assert.notStrictEqual(confSameMerchantDiffRef.json.duplicate, true);

    const [rows649] = await db.query(
      "SELECT id, service_name, payment_id FROM payments WHERE user_id = ? AND amount = 649 AND payment_status = 'completed'",
      [combinedUserId]
    );
    assert.strictEqual(rows649.length, 3, "All 3 distinct ₹649 transactions must remain separate");

    // Verify API endpoint reflects exact combined summary spending without double counting:
    // 399 (OpenAI SMS+Gmail) + 499 (Canva Gmail+SMS) + 900 (Figma Gmail) + 935 (Figma SMS) + 3*649 (1947) = 4680
    const combSummary = await api("/api/payments/summary?base_currency=INR&account=" + encodeURIComponent(combEmail), {}, tokenComb);
    assert.strictEqual(combSummary.status, 200);
    assert.strictEqual(
      combSummary.json.summary.total_spending,
      4680,
      `Combined spending must equal 4680 (got ${combSummary.json.summary.total_spending})`
    );
    console.log("  [PASS] Case 7: Two distinct payments with same amount kept separate (spending=₹4680).");

    console.log("=================================================================");
    console.log("   ALL 7 INDEPENDENT SOURCE & CROSS-SOURCE CASES PASSED!        ");
    console.log("=================================================================");
  } finally {
    if (server) {
      if (typeof server.closeAllConnections === "function") server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    if (smsOnlyUserId) await db.query("DELETE FROM users WHERE id = ?", [smsOnlyUserId]);
    if (gmailOnlyUserId) await db.query("DELETE FROM users WHERE id = ?", [gmailOnlyUserId]);
    if (combinedUserId) await db.query("DELETE FROM users WHERE id = ?", [combinedUserId]);
    await db.end();
  }
}

run().catch((err) => {
  console.error("INDEPENDENT SOURCE TEST FAILED:", err);
  process.exit(1);
});
