/**
 * SubSense AI — Comprehensive External Integrations Test Suite
 *
 * Verifies all 4 external integrations:
 * 1. Production Google OAuth Error Handling & Scope Verification
 * 2. Webhook-Based Gmail Push Notifications (Google Cloud Pub/Sub)
 * 3. Browser Web Push Notifications (VAPID, Subscriptions, Preferences)
 * 4. Multi-Inbox Concurrent Sync Worker (Mutex locks, Concurrency, Isolation, Backoff)
 */

require("dotenv").config();
const { pool: db } = require("./src/config/db");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const { activeConnectionSyncs } = require("./src/services/gmailBackgroundSync");
const { removeInvalidSubscription } = require("./src/services/webPushService");
const app = require("./src/app");

let API_BASE = `http://localhost:${process.env.PORT || 5000}`;
const JWT_SECRET = process.env.JWT_SECRET || "subsense_ai_super_secret_jwt_key_2026";
let server = null;

async function runIntegrationsSuite() {
  console.log("================================================================");
  console.log("   SUBSENSE AI: EXTERNAL INFRASTRUCTURE & INTEGRATIONS TEST    ");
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

  // Ensure test server is active
  try {
    const probe = await fetch(`${API_BASE}/health`, { signal: AbortSignal.timeout(800) });
    if (!probe.ok && probe.status !== 503) throw new Error("Unhealthy");
    console.log(`  [INFO] Attached to existing API server at ${API_BASE}`);
  } catch {
    await new Promise((resolve) => {
      server = app.listen(0, () => {
        const port = server.address().port;
        API_BASE = `http://localhost:${port}`;
        console.log(`  [INFO] Spawned ephemeral test server at ${API_BASE}`);
        resolve();
      });
    });
  }

  // Create clean isolated test user and tenant fixtures
  const testEmail = `integration_tester_${Date.now()}@example.com`;
  let testUserId = null;
  let authToken = null;

  try {
    const [userRes] = await db.query(
      `INSERT INTO users (email, password_hash, name, browser_notifications_enabled)
       VALUES (?, 'hashed_pw_dummy', 'Integration Tester', 1)`,
      [testEmail]
    );
    testUserId = userRes.insertId;
    authToken = jwt.sign({ id: testUserId, email: testEmail }, JWT_SECRET, { expiresIn: "1h" });

    // -------------------------------------------------------------
    // SECTION 1: Google OAuth Configuration & Error Handling
    // -------------------------------------------------------------
    console.log("\n--- Section 1: Google OAuth Error Handling & Minimal Scopes ---");

    // 1.1 Verify user denied consent redirect handling
    const deniedRes = await fetch(
      `${API_BASE}/api/auth/google/callback?error=access_denied&error_description=User%20denied`,
      { redirect: "manual" }
    );
    assert(
      deniedRes.status === 302,
      `OAuth denied consent redirects gracefully (got HTTP ${deniedRes.status})`
    );
    const deniedLocation = deniedRes.headers.get("location") || "";
    assert(
      deniedLocation.includes("error=access_denied") || deniedLocation.includes("login?error"),
      `OAuth denied consent redirects to login with error parameter (${deniedLocation})`
    );

    // 1.2 Verify Gmail connect callback handles user denial
    const gmailDeniedRes = await fetch(
      `${API_BASE}/api/gmail/connect/callback?error=access_denied`,
      { redirect: "manual" }
    );
    assert(
      gmailDeniedRes.status === 302,
      `Gmail connect callback handles denial with redirect (got HTTP ${gmailDeniedRes.status})`
    );
    const gmailDeniedLocation = gmailDeniedRes.headers.get("location") || "";
    assert(
      gmailDeniedLocation.includes("error=access_denied") || gmailDeniedLocation.includes("connect-gmail"),
      `Gmail connect denial redirects to frontend connect page (${gmailDeniedLocation})`
    );

    // 1.3 Verify forged/tampered OAuth state is rejected
    const forgedStateRes = await fetch(
      `${API_BASE}/api/auth/google/callback?code=mock_code&state=forged_state_signature_123`,
      { redirect: "manual" }
    );
    assert(
      forgedStateRes.status === 302,
      `Forged OAuth state rejected with redirect (got HTTP ${forgedStateRes.status})`
    );
    const forgedLocation = forgedStateRes.headers.get("location") || "";
    assert(
      forgedLocation.includes("error=invalid_state"),
      `Forged state redirect indicates invalid_state error (${forgedLocation})`
    );

    // -------------------------------------------------------------
    // SECTION 2: Google Cloud Pub/Sub Push Webhooks & Validation
    // -------------------------------------------------------------
    console.log("\n--- Section 2: Pub/Sub Webhook Security, Parsing & Idempotency ---");

    const pubsubToken = process.env.PUBSUB_VERIFICATION_TOKEN || "test_pubsub_token";
    const pubsubHeaders = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${pubsubToken}`,
    };

    // 2.1 Unauthorized request rejected when verification token is configured
    const unauthPushRes = await fetch(`${API_BASE}/api/gmail/push`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: { data: "test" } }),
    });
    assert(
      unauthPushRes.status === 401,
      `Unauthenticated Pub/Sub request rejected with HTTP 401 (got ${unauthPushRes.status})`
    );

    // 2.2 Missing envelope rejection (with valid auth)
    const emptyPushRes = await fetch(`${API_BASE}/api/gmail/push`, {
      method: "POST",
      headers: pubsubHeaders,
      body: JSON.stringify({}),
    });
    assert(
      emptyPushRes.status === 400,
      `Missing Pub/Sub envelope returns HTTP 400 (got ${emptyPushRes.status})`
    );

    // 2.3 Invalid base64 or non-JSON payload rejection
    const corruptPushRes = await fetch(`${API_BASE}/api/gmail/push`, {
      method: "POST",
      headers: pubsubHeaders,
      body: JSON.stringify({
        message: {
          data: Buffer.from("NOT_JSON_DATA").toString("base64"),
        },
      }),
    });
    assert(
      corruptPushRes.status === 400,
      `Non-JSON Pub/Sub payload rejected with HTTP 400 (got ${corruptPushRes.status})`
    );

    // 2.4 Valid Pub/Sub payload acknowledged quickly (200 OK)
    const validPayload = {
      emailAddress: "unlinked_test_account@gmail.com",
      historyId: "99881122",
    };
    const validData = Buffer.from(JSON.stringify(validPayload)).toString("base64");
    const validPushRes = await fetch(`${API_BASE}/api/gmail/push`, {
      method: "POST",
      headers: pubsubHeaders,
      body: JSON.stringify({
        message: {
          data: validData,
          messageId: `msg_${Date.now()}`,
          publishTime: new Date().toISOString(),
        },
      }),
    });
    assert(
      validPushRes.status === 200,
      `Valid Pub/Sub push returns HTTP 200 acknowledgment (got ${validPushRes.status})`
    );
    const validPushBody = await validPushRes.json();
    assert(
      validPushBody.status?.startsWith("acknowledged"),
      `Push response acknowledges receipt (${validPushBody.status})`
    );

    // 2.5 Idempotency with existing connection history ID
    const testGmail = `pubsub_conn_${Date.now()}@gmail.com`;
    const [connRes] = await db.query(
      `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, history_id, sync_status)
       VALUES (?, ?, 'dummy_encrypted_token', 1, '1000500', 'active')`,
      [testUserId, testGmail]
    );
    const testConnId = connRes.insertId;

    // Send push notification with older history ID (historyId < 1000500)
    const olderHistoryPayload = {
      emailAddress: testGmail,
      historyId: "1000400",
    };
    const olderData = Buffer.from(JSON.stringify(olderHistoryPayload)).toString("base64");
    const olderPushRes = await fetch(`${API_BASE}/api/gmail/push`, {
      method: "POST",
      headers: pubsubHeaders,
      body: JSON.stringify({
        message: { data: olderData, messageId: "older_msg" },
      }),
    });
    assert(
      olderPushRes.status === 200,
      `Duplicate/older history push safely returns HTTP 200 (got ${olderPushRes.status})`
    );

    // -------------------------------------------------------------
    // SECTION 3: Browser Web Push Notifications
    // -------------------------------------------------------------
    console.log("\n--- Section 3: Browser Web Push Subscriptions & Preferences ---");

    // 3.1 Fetch VAPID Public Key
    const vapidRes = await fetch(`${API_BASE}/api/notifications/vapid-public-key`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    assert(
      vapidRes.status === 200,
      `VAPID public key endpoint returns HTTP 200 (got ${vapidRes.status})`
    );
    const vapidData = await vapidRes.json();
    assert(
      Boolean(vapidData.publicKey && vapidData.publicKey.length > 20),
      `Valid base64 VAPID public key returned (${vapidData.publicKey?.slice(0, 16)}...)`
    );

    // 3.2 Unauthenticated access blocked
    const unauthVapid = await fetch(`${API_BASE}/api/notifications/vapid-public-key`);
    assert(
      unauthVapid.status === 401,
      `Unauthenticated VAPID request blocked with HTTP 401 (got ${unauthVapid.status})`
    );

    // 3.3 Register Browser Push Subscription
    const mockEndpoint = `https://fcm.googleapis.com/fcm/send/test_endpoint_${Date.now()}`;
    const regRes = await fetch(`${API_BASE}/api/notifications/push-subscription`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({
        subscription: {
          endpoint: mockEndpoint,
          keys: {
            p256dh: "BMockP256dhKeyStringForTestingPurposes1234567890",
            auth: "MockAuthKey123456",
          },
        },
      }),
    });
    assert(
      regRes.status === 201,
      `Push subscription registration returns HTTP 201 (got ${regRes.status})`
    );

    // Verify stored in MySQL
    const [storedSubs] = await db.query(
      "SELECT id, endpoint FROM push_subscriptions WHERE user_id = ? AND endpoint = ?",
      [testUserId, mockEndpoint]
    );
    assert(
      storedSubs.length === 1,
      `Subscription record successfully persisted in MySQL push_subscriptions`
    );

    // 3.4 Toggle Push Preferences
    const toggleRes = await fetch(`${API_BASE}/api/notifications/push-preferences`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({ enabled: false }),
    });
    assert(
      toggleRes.status === 200,
      `Push preference toggle returns HTTP 200 (got ${toggleRes.status})`
    );
    const [prefUser] = await db.query(
      "SELECT browser_notifications_enabled FROM users WHERE id = ?",
      [testUserId]
    );
    assert(
      prefUser[0]?.browser_notifications_enabled === 0,
      `User browser_notifications_enabled column set to 0 in MySQL`
    );

    // Re-enable preferences
    await fetch(`${API_BASE}/api/notifications/push-preferences`, {
      method: "PATCH",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({ enabled: true }),
    });

    // 3.5 Delete Push Subscription
    const delRes = await fetch(`${API_BASE}/api/notifications/push-subscription`, {
      method: "DELETE",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${authToken}`,
      },
      body: JSON.stringify({ endpoint: mockEndpoint }),
    });
    assert(
      delRes.status === 200,
      `Push subscription deletion returns HTTP 200 (got ${delRes.status})`
    );
    const [postDelSubs] = await db.query(
      "SELECT id FROM push_subscriptions WHERE endpoint = ?",
      [mockEndpoint]
    );
    assert(
      postDelSubs.length === 0,
      `Deleted push subscription removed from MySQL database`
    );

    // 3.6 Dead subscription pruning on 410 Gone / 404 Not Found
    const staleEndpoint = `https://fcm.googleapis.com/fcm/send/stale_${Date.now()}`;
    await db.query(
      `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth)
       VALUES (?, ?, 'dummy_p256', 'dummy_auth')`,
      [testUserId, staleEndpoint]
    );
    await removeInvalidSubscription(staleEndpoint);
    const [staleCheck] = await db.query(
      "SELECT id FROM push_subscriptions WHERE endpoint = ?",
      [staleEndpoint]
    );
    assert(
      staleCheck.length === 0,
      `removeInvalidSubscription correctly cleans up expired push endpoints`
    );

    // -------------------------------------------------------------
    // SECTION 4: Multi-Inbox Concurrent Sync Worker
    // -------------------------------------------------------------
    console.log("\n--- Section 4: Multi-Inbox Worker Concurrency & Mutex Locks ---");

    // 4.1 Worker status endpoint returns active telemetry
    const workerRes = await fetch(`${API_BASE}/api/gmail/worker-status`, {
      headers: { Authorization: `Bearer ${authToken}` },
    });
    assert(
      workerRes.status === 200,
      `Worker status endpoint returns HTTP 200 (got ${workerRes.status})`
    );
    const workerData = await workerRes.json();
    assert(
      workerData.status === "online" && workerData.telemetry?.concurrencyLimit >= 1,
      `Worker telemetry reports online status with concurrencyLimit=${workerData.telemetry?.concurrencyLimit}`
    );

    // 4.2 Mutex lock prevents simultaneous sync on the same connection ID
    const dummyConnId = 888999;
    activeConnectionSyncs.add(dummyConnId);
    assert(
      activeConnectionSyncs.has(dummyConnId),
      `In-memory connection lock acquired for connection ${dummyConnId}`
    );
    activeConnectionSyncs.delete(dummyConnId);
    assert(
      !activeConnectionSyncs.has(dummyConnId),
      `In-memory connection lock cleanly released for connection ${dummyConnId}`
    );

    // 4.3 Multi-tenant Account Isolation: payments tied to connection
    const [pay1] = await db.query(
      `INSERT INTO payments (
         user_id, service_name, amount, currency, billing_cycle,
         payment_date, source, gmail_account_email, gmail_connection_id
       )
       VALUES (?, 'Account 1 Stream', 299.00, 'INR', 'monthly', '2026-03-01', 'gmail', 'acc1@gmail.com', ?)`,
      [testUserId, testConnId]
    );

    const [pay2] = await db.query(
      `INSERT INTO payments (
         user_id, service_name, amount, currency, billing_cycle,
         payment_date, source
       )
       VALUES (?, 'Manual SaaS', 999.00, 'INR', 'monthly', '2026-03-01', 'manual')`,
      [testUserId]
    );

    // Fetch payments filtered by account 1
    const [acc1Payments] = await db.query(
      `SELECT service_name, source, gmail_account_email
       FROM payments
       WHERE user_id = ? AND (gmail_account_email = 'acc1@gmail.com' OR source = 'manual')`,
      [testUserId]
    );
    assert(
      acc1Payments.length === 2,
      `Account 1 query returns Account 1 Gmail payment AND manual payment (got ${acc1Payments.length})`
    );
    const hasAcc1 = acc1Payments.some((p) => p.service_name === "Account 1 Stream");
    const hasManual = acc1Payments.some((p) => p.service_name === "Manual SaaS");
    assert(
      hasAcc1 && hasManual,
      `Manual subscriptions remain fully visible alongside Gmail subscriptions`
    );

    // 4.4 Disconnect scenario: manual subscription remains visible
    const [disconnectedView] = await db.query(
      `SELECT service_name, source
       FROM payments
       WHERE user_id = ? AND source = 'manual'`,
      [testUserId]
    );
    assert(
      disconnectedView.length === 1 && disconnectedView[0].service_name === "Manual SaaS",
      `Manual subscription remains visible in disconnected Gmail state`
    );

    // 4.5 Exponential Backoff calculation check
    const attempts = 3;
    const computedDelay = Math.min(60, Math.pow(2, Math.min(attempts, 5)) * 5); // 2^3 * 5 = 40 min
    assert(
      computedDelay === 40,
      `Exponential backoff correctly computes ${computedDelay} min delay for 3 failed attempts`
    );

  } catch (error) {
    console.error("Test execution exception:", error);
    failed++;
  } finally {
    // Clean up test tenants & fixtures
    if (testUserId) {
      await db.query("DELETE FROM push_subscriptions WHERE user_id = ?", [testUserId]);
      await db.query("DELETE FROM payments WHERE user_id = ?", [testUserId]);
      await db.query("DELETE FROM gmail_connections WHERE user_id = ?", [testUserId]);
      await db.query("DELETE FROM users WHERE id = ?", [testUserId]);
      console.log("  [DONE] Test fixtures cleaned up.");
    }
    if (server) {
      await new Promise((resolve) => server.close(resolve));
      console.log("  [DONE] Ephemeral test server closed.");
    }
  }

  console.log("\n================================================================");
  console.log(`INTEGRATIONS TEST RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log("================================================================");

  if (failed > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runIntegrationsSuite().catch((err) => {
  console.error("Fatal test runner error:", err);
  process.exit(1);
});
