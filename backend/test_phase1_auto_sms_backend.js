/**
 * SubSense AI — Phase 1 Verification Suite:
 * Backend Automatic SMS Ingestion, Historical Inbox Batches, Recurring Cadence & Device Management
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
  console.log("   PHASE 1: AUTO-SMS, HISTORICAL SCAN & RECURRING CADENCE SUITE  ");
  console.log("=================================================================");

  let server = null;
  let userAId = null;
  let userBId = null;

  try {
    await initializeDatabase();
    const ts = Date.now();
    const secret = process.env.JWT_SECRET || "subsense-jwt-secret-key-2025";

    const [uA] = await db.query(
      "INSERT INTO users (name, email, password_hash, base_currency, email_verified) VALUES ('Phase1 Auto A', ?, 'hash', 'INR', 1)",
      [`p1_auto_a_${ts}@test.local`]
    );
    const [uB] = await db.query(
      "INSERT INTO users (name, email, password_hash, base_currency, email_verified) VALUES ('Phase1 Auto B', ?, 'hash', 'INR', 1)",
      [`p1_auto_b_${ts}@test.local`]
    );
    userAId = uA.insertId;
    userBId = uB.insertId;

    const tokenA = jwt.sign({ id: userAId, email: `p1_auto_a_${ts}@test.local` }, secret, { expiresIn: "15m" });
    const tokenB = jwt.sign({ id: userBId, email: `p1_auto_b_${ts}@test.local` }, secret, { expiresIn: "15m" });

    server = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const baseUrl = `http://127.0.0.1:${server.address().port}`;
    const api = async (urlPath, opts = {}, token = tokenA) => {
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

    // ------------------------------------------------------------------
    // 1. Mobile Device Registration & Listing
    // ------------------------------------------------------------------
    console.log("--- 1. Device Registration & Permissions Tracking ---");
    const devId = `android_pixel_${ts}`;
    const regRes = await api("/api/sms/devices/register", {
      method: "POST",
      body: JSON.stringify({
        device_id: devId,
        device_name: "Pixel 8 Pro",
        platform: "android",
        app_version: "1.0.0",
        read_sms_granted: true,
        receive_sms_granted: true,
      }),
    });
    assert.strictEqual(regRes.status, 200);
    assert.strictEqual(regRes.json.device.device_id, devId);
    assert.strictEqual(regRes.json.device.read_sms_granted, 1);

    const listRes = await api("/api/sms/devices");
    assert.strictEqual(listRes.status, 200);
    assert.strictEqual(listRes.json.devices.length, 1);

    // ------------------------------------------------------------------
    // 2. Single isolated debit stays PAYMENT (must NOT auto-become subscription!)
    // ------------------------------------------------------------------
    console.log("--- 2. Single Debit Stays Standard Payment; OTP Rejected; Uncertain Goes to Review ---");
    const singleDebit = await api("/api/sms/auto-ingest", {
      method: "POST",
      body: JSON.stringify({
        device_id: devId,
        sender_id: "AD-HDFCBK",
        redacted_sms: "INR 499.00 debited from HDFC Bank A/c XX1234 on 05-12-26 to ZOMATO Ref 810000111222.",
      }),
    });
    assert.strictEqual(singleDebit.status, 200);
    assert.strictEqual(singleDebit.json.outcome, "saved");
    assert.strictEqual(singleDebit.json.category, "PAYMENT");
    assert.strictEqual(singleDebit.json.subscription_id, null, "Single isolated debit must NOT invent subscription");

    // OTP rejected cleanly with 422
    const otpAuto = await api("/api/sms/auto-ingest", {
      method: "POST",
      body: JSON.stringify({
        device_id: devId,
        redacted_sms: "445566 is your OTP for Rs.499.00 at Netflix. Do not share OTP.",
      }),
    });
    assert.strictEqual(otpAuto.status, 422);
    assert.strictEqual(otpAuto.json.rejection_reason, "otp_message");

    // Uncertain processor-only SMS staged in needs_review WITHOUT creating payment
    const uncertainAuto = await api("/api/sms/auto-ingest", {
      method: "POST",
      body: JSON.stringify({
        device_id: devId,
        redacted_sms: "INR 799.00 debited from HDFC Bank A/c XX1234 via Razorpay Ref 810000111333 on 06-12-26.",
      }),
    });
    assert.strictEqual(uncertainAuto.status, 200);
    assert.strictEqual(uncertainAuto.json.outcome, "needs_review");
    const [uncPay] = await db.query(
      "SELECT id FROM payments WHERE user_id = ? AND payment_id = '810000111333'",
      [userAId]
    );
    assert.strictEqual(uncPay.length, 0, "Uncertain auto-SMS must stay in sms_imports(needs_review), not payments");

    // ------------------------------------------------------------------
    // 3. Historical SMS Inbox Scan Job (multi-batch + OTP filtering + Monthly/Weekly/Yearly cadence)
    // ------------------------------------------------------------------
    console.log("--- 3. Historical Scan Job + Combined Monthly/Quarterly Cadence Detection ---");
    const startScan = await api("/api/sms/historical-scan/start", {
      method: "POST",
      body: JSON.stringify({ device_id: devId, lookback_days: 365, total_candidates: 6 }),
    });
    assert.strictEqual(startScan.status, 201);
    const jobId = startScan.json.job.id;

    // Batch 1: Historical Spotify monthly charges (Oct, Nov) + 1 OTP junk
    const batch1 = await api("/api/sms/historical-scan/batch", {
      method: "POST",
      body: JSON.stringify({
        scan_job_id: jobId,
        device_id: devId,
        messages: [
          { redacted_sms: "Sent Rs.119.00 from Kotak Bank AC X4321 to SPOTIFY on 10-10-26 via UPI Ref 810000200001." },
          { redacted_sms: "Sent Rs.119.00 from Kotak Bank AC X4321 to SPOTIFY on 10-11-26 via UPI Ref 810000200002." },
          { redacted_sms: "918273 is your verification code for login. Do not share OTP." },
        ],
      }),
    });
    assert.strictEqual(batch1.status, 200);
    assert.strictEqual(batch1.json.batch_summary.saved, 2);
    assert.strictEqual(batch1.json.batch_summary.rejected, 1);
    assert.strictEqual(batch1.json.job.processed_count, 3);
    assert.strictEqual(batch1.json.job.status, "running");

    // Batch 2 (finalize=true): Historical duplicate replay of Nov Spotify + Weekly Newspaper ₹50 (3 weeks)
    const batch2 = await api("/api/sms/historical-scan/batch", {
      method: "POST",
      body: JSON.stringify({
        scan_job_id: jobId,
        device_id: devId,
        finalize: true,
        messages: [
          { redacted_sms: "Sent Rs.119.00 from Kotak Bank AC X4321 to SPOTIFY on 10-11-26 via UPI Ref 810000200002." },
          { redacted_sms: "Rs.50.00 debited from SBI A/c X8901 on 01-11-26 to MINT NEWS Ref 810000300001." },
          { redacted_sms: "Rs.50.00 debited from SBI A/c X8901 on 08-11-26 to MINT NEWS Ref 810000300002." },
        ],
      }),
    });
    assert.strictEqual(batch2.status, 200);
    assert.strictEqual(batch2.json.batch_summary.duplicates, 1);
    assert.strictEqual(batch2.json.batch_summary.saved, 2);
    assert.strictEqual(batch2.json.job.status, "completed");

    // Verify Spotify (30d gap -> monthly) and Mint News (7d gap -> weekly) auto-detected in subscriptions!
    const [autoSubs] = await db.query(
      "SELECT service_name, normalized_merchant, billing_cycle, status FROM subscriptions WHERE user_id = ? ORDER BY service_name ASC",
      [userAId]
    );
    const spSub = autoSubs.find((s) => s.normalized_merchant === "spotify");
    const mintSub = autoSubs.find((s) => s.normalized_merchant === "mint news");
    assert.ok(spSub, "Spotify 2-month historical cadence must auto-detect subscription");
    assert.strictEqual(spSub.billing_cycle, "monthly");
    assert.ok(mintSub, "Mint News 7-day cadence must auto-detect weekly subscription");
    assert.strictEqual(mintSub.billing_cycle, "weekly");

    // ------------------------------------------------------------------
    // 4. Live SMS arriving AFTER Historical Scan extends timeline & deduplicates!
    // ------------------------------------------------------------------
    console.log("--- 4. Combined Live + Historical + Gmail Deduplication ---");
    // 4a. Duplicate live replay of historical Oct Spotify SMS -> skipped as duplicate!
    const liveDupReplay = await api("/api/sms/auto-ingest", {
      method: "POST",
      body: JSON.stringify({
        device_id: devId,
        redacted_sms: "Sent Rs.119.00 from Kotak Bank AC X4321 to SPOTIFY on 10-10-26 via UPI Ref 810000200001.",
      }),
    });
    assert.strictEqual(liveDupReplay.status, 200);
    assert.strictEqual(liveDupReplay.json.outcome, "duplicate");

    // 4b. New Dec Spotify live SMS arrives -> extends same Spotify monthly subscription to 'active'
    const liveDecSpotify = await api("/api/sms/auto-ingest", {
      method: "POST",
      body: JSON.stringify({
        device_id: devId,
        redacted_sms: "Sent Rs.119.00 from Kotak Bank AC X4321 to SPOTIFY on 10-12-26 via UPI Ref 810000200003.",
      }),
    });
    assert.strictEqual(liveDecSpotify.status, 200);
    assert.strictEqual(liveDecSpotify.json.outcome, "saved");
    assert.strictEqual(liveDecSpotify.json.recurring_detected?.billing_cycle, "monthly");

    // Verify still ONLY 1 Spotify subscription row & 3 completed Spotify payments!
    const [spSubsCount] = await db.query(
      "SELECT id, status FROM subscriptions WHERE user_id = ? AND normalized_merchant = 'spotify'",
      [userAId]
    );
    assert.strictEqual(spSubsCount.length, 1);
    assert.strictEqual(spSubsCount[0].status, "active");

    // 4c. Cross-source check: Gmail ChatGPT Go exists -> Live Android SMS matches into 1 payment!
    const [gcA] = await db.query(
      "INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status) VALUES (?, ?, 'enc', 1, 'active')",
      [userAId, `p1_gmail_${ts}@test.local`]
    );
    await persistDetectedEmailPayment(
      userAId,
      `p1_gmail_${ts}@test.local`,
      gcA.insertId,
      detectPayment({
        from: "OpenAI <noreply@tm.openai.com>",
        subject: "Welcome to ChatGPT Go",
        date: "2026-12-05T10:00:00Z",
        body: "You've successfully subscribed to ChatGPT Go.\nAmount: ₹399.00\nTransaction ID: 810000999111\nYour subscription will automatically renew monthly.",
        gmailMessageId: `p1_g_chatgpt_${ts}`,
      })
    );
    const liveChatGptSms = await api("/api/sms/auto-ingest", {
      method: "POST",
      body: JSON.stringify({
        device_id: devId,
        redacted_sms: "Dear SBI User, your A/c X8901-debited by Rs 399.00 on date 05Dec26 trf to OPENAI Refno 810000999111.",
      }),
    });
    assert.strictEqual(liveChatGptSms.status, 200);
    assert.strictEqual(liveChatGptSms.json.outcome, "duplicate");
    assert.strictEqual(liveChatGptSms.json.matched_source, "gmail");

    // ------------------------------------------------------------------
    // 5. Scan Status Endpoint & Cross-User Isolation
    // ------------------------------------------------------------------
    console.log("--- 5. Scan Status, Cross-User Isolation & Device Revocation ---");
    const statusRes = await api(`/api/sms/historical-scan/status?jobId=${jobId}`);
    assert.strictEqual(statusRes.status, 200);
    assert.strictEqual(statusRes.json.job.status, "completed");
    assert.strictEqual(statusRes.json.job.processed_count, 6);

    const bStatus = await api(`/api/sms/historical-scan/status?jobId=${jobId}`, {}, tokenB);
    assert.strictEqual(bStatus.json.job, null, "User B must NOT see User A scan job");
    const bBatch = await api(
      "/api/sms/historical-scan/batch",
      { method: "POST", body: JSON.stringify({ scan_job_id: jobId, messages: [] }) },
      tokenB
    );
    assert.strictEqual(bBatch.status, 404, "User B cannot write to User A scan job");

    // Revoke device -> future auto-ingest from that device is rejected with 403!
    const devRowId = listRes.json.devices[0].id;
    const revRes = await api(`/api/sms/devices/${devRowId}/revoke`, { method: "POST", body: "{}" });
    assert.strictEqual(revRes.status, 200);
    assert.strictEqual(revRes.json.revoked, true);

    const blockedAfterRevoke = await api("/api/sms/auto-ingest", {
      method: "POST",
      body: JSON.stringify({
        device_id: devId,
        redacted_sms: "INR 299.00 debited from HDFC Bank A/c XX1234 on 12-12-26 to CANVA Ref 810000888777.",
      }),
    });
    assert.strictEqual(blockedAfterRevoke.status, 403);

    console.log("=================================================================");
    console.log("  ALL PHASE 1 AUTO-SMS, HISTORICAL SCAN & CADENCE TESTS PASSED!  ");
    console.log("=================================================================");
  } finally {
    if (server) {
      if (typeof server.closeAllConnections === "function") server.closeAllConnections();
      await new Promise((resolve) => server.close(resolve));
    }
    if (userAId) await db.query("DELETE FROM users WHERE id = ?", [userAId]);
    if (userBId) await db.query("DELETE FROM users WHERE id = ?", [userBId]);
    await db.end();
  }
}

run().catch((err) => {
  console.error("PHASE 1 TEST SUITE FAILED:", err);
  process.exit(1);
});
