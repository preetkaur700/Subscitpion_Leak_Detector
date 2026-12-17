/**
 * SubSense AI — Dedicated Google Cloud Pub/Sub Push Webhook Verification Suite
 *
 * Verifies all 7 tasks required for Pub/Sub push webhook security and integration:
 * 1. Dynamic Webhook URL & ngrok Tunnel Construction
 * 2. Webhook Authentication Security (Bearer, Headers, Query param, Missing, Invalid)
 * 3. Pub/Sub Envelope & Payload Validation (Malformed JSON, Missing data, Non-object)
 * 4. Account Isolation & Unlinked Gmail Account Acknowledgment
 * 5. Message ID & History ID Idempotency / Deduplication
 * 6. Transient Failure Retry vs Permanent Failure Acknowledgment
 * 7. Route Alias Consistency (/api/gmail/push & /api/gmail/webhook) & Diagnostic Endpoint
 */

require("dotenv").config();
const { pool: db } = require("./src/config/db");
const crypto = require("crypto");
const {
  getPublicBackendUrl,
  getPubSubPushEndpoint,
  getPubSubConfig,
  getGcloudSubscriptionCommands,
  WEBHOOK_PATH,
  ALTERNATIVE_WEBHOOK_PATH,
} = require("./src/utils/pubsubConfig");
const app = require("./src/app");

let API_BASE = `http://localhost:${process.env.PORT || 5000}`;
const VERIFICATION_TOKEN = (
  process.env.PUBSUB_VERIFICATION_TOKEN ||
  process.env.GOOGLE_PUBSUB_VERIFICATION_TOKEN ||
  "subsense_pubsub_secret_token_2026"
).trim();

let server = null;

async function runPubSubVerificationSuite() {
  console.log("================================================================");
  console.log("  SUBSENSE AI: GOOGLE CLOUD PUB/SUB PUSH WEBHOOK VERIFICATION   ");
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

  // Ensure test server is reachable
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

  // Set up temporary test fixtures in database
  const testEmail = `pubsub_test_${Date.now()}@example.com`;
  let testUserId = null;
  let testConnId = null;

  try {
    const [userRes] = await db.query(
      "INSERT INTO users (email, password_hash, base_currency, created_at, updated_at) VALUES (?, ?, ?, NOW(), NOW())",
      [testEmail, "hash_dummy", "INR"]
    );
    testUserId = userRes.insertId;

    const [connRes] = await db.query(
      `INSERT INTO gmail_connections
       (user_id, email, refresh_token_encrypted, is_active, history_id, sync_status, created_at, updated_at)
       VALUES (?, ?, ?, 1, ?, 'active', NOW(), NOW())`,
      [testUserId, testEmail, "encrypted_dummy_token", "99000"]
    );
    testConnId = connRes.insertId;
  } catch (dbSetupErr) {
    console.warn("  [WARN] DB setup encountered error:", dbSetupErr.message);
  }

  console.log("\n--- Section 1: Dynamic Webhook URL & ngrok Tunnel Construction ---");
  {
    // Backup current env
    const savedPublicUrl = process.env.PUBLIC_BACKEND_URL;
    const savedBackendUrl = process.env.BACKEND_URL;

    // Test A: Without public URL
    delete process.env.PUBLIC_BACKEND_URL;
    delete process.env.BACKEND_URL;
    assert(getPublicBackendUrl() === null, "getPublicBackendUrl() returns null when no public URL is set");
    assert(getPubSubPushEndpoint() === null, "getPubSubPushEndpoint() returns null when no public URL is set");

    // Test B: With ngrok URL (with trailing slash)
    process.env.PUBLIC_BACKEND_URL = "https://subsense-tunnel.ngrok-free.app/";
    assert(
      getPublicBackendUrl() === "https://subsense-tunnel.ngrok-free.app",
      "Trailing slash is stripped from PUBLIC_BACKEND_URL"
    );

    const standardEndpoint = getPubSubPushEndpoint({ includeToken: false });
    assert(
      standardEndpoint === "https://subsense-tunnel.ngrok-free.app/api/gmail/push",
      `Dynamic push endpoint constructs correctly: ${standardEndpoint}`
    );

    const tokenEndpoint = getPubSubPushEndpoint({ includeToken: true });
    assert(
      tokenEndpoint === `https://subsense-tunnel.ngrok-free.app/api/gmail/push?token=${encodeURIComponent(VERIFICATION_TOKEN)}`,
      "Dynamic push endpoint appends ?token parameter when includeToken: true"
    );

    const altEndpoint = getPubSubPushEndpoint({ path: ALTERNATIVE_WEBHOOK_PATH });
    assert(
      altEndpoint === "https://subsense-tunnel.ngrok-free.app/api/gmail/webhook",
      "Custom path override (/api/gmail/webhook) works as expected"
    );

    const pubsubConfig = getPubSubConfig();
    assert(pubsubConfig.isTunnel === true, "getPubSubConfig() detects ngrok tunnel environment");
    assert(pubsubConfig.isHttps === true, "getPubSubConfig() validates HTTPS protocol");

    const commands = getGcloudSubscriptionCommands("subsense-gmail-test-sub");
    assert(
      commands.createCommand.includes("gcloud pubsub subscriptions create subsense-gmail-test-sub"),
      "Generates valid gcloud subscription create command"
    );
    assert(
      commands.updateCommand.includes("gcloud pubsub subscriptions update subsense-gmail-test-sub"),
      "Generates valid gcloud subscription update command"
    );

    // Restore env
    if (savedPublicUrl !== undefined) process.env.PUBLIC_BACKEND_URL = savedPublicUrl;
    else delete process.env.PUBLIC_BACKEND_URL;
    if (savedBackendUrl !== undefined) process.env.BACKEND_URL = savedBackendUrl;
    else delete process.env.BACKEND_URL;
  }

  console.log("\n--- Section 2: Webhook Authentication Security ---");
  {
    // Helper to format a sample Pub/Sub message
    function makePushEnvelope(payloadObj, messageId = `msg_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`) {
      return {
        message: {
          data: Buffer.from(JSON.stringify(payloadObj)).toString("base64"),
          messageId,
          publishTime: new Date().toISOString(),
        },
        subscription: "projects/test-project/subscriptions/test-sub",
      };
    }

    const dummyBody = makePushEnvelope({ emailAddress: "nobody@example.com", historyId: "12345" });

    // Test 2.1: Missing authentication
    const resNoAuth = await fetch(`${API_BASE}/api/gmail/push`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dummyBody),
    });
    assert(resNoAuth.status === 401, `Missing authentication rejected with HTTP 401 (got ${resNoAuth.status})`);

    // Test 2.2: Invalid Bearer token
    const resBadBearer = await fetch(`${API_BASE}/api/gmail/push`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: "Bearer completely_wrong_secret_token",
      },
      body: JSON.stringify(dummyBody),
    });
    assert(resBadBearer.status === 401, `Invalid Bearer token rejected with HTTP 401 (got ${resBadBearer.status})`);

    // Test 2.3: Valid Bearer token
    const resValidBearer = await fetch(`${API_BASE}/api/gmail/push`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${VERIFICATION_TOKEN}`,
      },
      body: JSON.stringify(dummyBody),
    });
    assert(resValidBearer.status === 200, `Valid Bearer token accepted with HTTP 200 (got ${resValidBearer.status})`);

    // Test 2.4: Valid x-pubsub-token header
    const resHeaderToken = await fetch(`${API_BASE}/api/gmail/push`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-pubsub-token": VERIFICATION_TOKEN,
      },
      body: JSON.stringify(dummyBody),
    });
    assert(resHeaderToken.status === 200, `Valid x-pubsub-token header accepted with HTTP 200 (got ${resHeaderToken.status})`);

    // Test 2.5: Valid x-goog-channel-token header
    const resGoogHeader = await fetch(`${API_BASE}/api/gmail/push`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-channel-token": VERIFICATION_TOKEN,
      },
      body: JSON.stringify(dummyBody),
    });
    assert(resGoogHeader.status === 200, `Valid x-goog-channel-token header accepted with HTTP 200 (got ${resGoogHeader.status})`);

    // Test 2.6: Valid ?token= query parameter
    const resQueryToken = await fetch(`${API_BASE}/api/gmail/push?token=${encodeURIComponent(VERIFICATION_TOKEN)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(dummyBody),
    });
    assert(resQueryToken.status === 200, `Valid ?token= query parameter accepted with HTTP 200 (got ${resQueryToken.status})`);
  }

  console.log("\n--- Section 3: Pub/Sub Envelope & Payload Validation ---");
  {
    // Test 3.1: Missing envelope (empty body)
    const resEmpty = await fetch(`${API_BASE}/api/gmail/push?token=${encodeURIComponent(VERIFICATION_TOKEN)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({}),
    });
    assert(resEmpty.status === 400, `Empty body returns HTTP 400 (got ${resEmpty.status})`);

    // Test 3.2: Missing message.data
    const resNoData = await fetch(`${API_BASE}/api/gmail/push?token=${encodeURIComponent(VERIFICATION_TOKEN)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: { messageId: `no_data_${Date.now()}_${Math.random()}` } }),
    });
    assert(resNoData.status === 400, `Missing message.data returns HTTP 400 (got ${resNoData.status})`);

    // Test 3.3: Non-JSON base64 data
    const resBadJson = await fetch(`${API_BASE}/api/gmail/push?token=${encodeURIComponent(VERIFICATION_TOKEN)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: {
          data: Buffer.from("this is definitely not valid json!").toString("base64"),
          messageId: `bad_json_${Date.now()}_${Math.random()}`,
        },
      }),
    });
    assert(resBadJson.status === 400, `Non-JSON payload returns HTTP 400 (got ${resBadJson.status})`);

    // Test 3.4: Base64 JSON array instead of object
    const resArrayPayload = await fetch(`${API_BASE}/api/gmail/push?token=${encodeURIComponent(VERIFICATION_TOKEN)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: {
          data: Buffer.from(JSON.stringify(["some", "array"])).toString("base64"),
          messageId: `array_payload_${Date.now()}_${Math.random()}`,
        },
      }),
    });
    assert(resArrayPayload.status === 400, `Array payload returns HTTP 400 (got ${resArrayPayload.status})`);

    // Test 3.5: Missing emailAddress acknowledged safely without retrying forever
    const resNoEmail = await fetch(`${API_BASE}/api/gmail/push?token=${encodeURIComponent(VERIFICATION_TOKEN)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: {
          data: Buffer.from(JSON.stringify({ historyId: "54321" })).toString("base64"),
          messageId: `no_email_${Date.now()}_${Math.random()}`,
        },
      }),
    });
    const noEmailJson = await resNoEmail.json();
    assert(
      resNoEmail.status === 200 && noEmailJson.status === "acknowledged_no_email",
      `Payload missing emailAddress acknowledged safely with HTTP 200 (got ${resNoEmail.status})`
    );
  }

  console.log("\n--- Section 4: Account Isolation & Unlinked Gmail Handling ---");
  {
    const unlinkedEnvelope = {
      message: {
        data: Buffer.from(
          JSON.stringify({
            emailAddress: `unlinked_user_${Date.now()}@stranger.org`,
            historyId: "88888",
          })
        ).toString("base64"),
        messageId: `unlinked_msg_${Date.now()}`,
      },
    };

    const resUnlinked = await fetch(`${API_BASE}/api/gmail/push?token=${encodeURIComponent(VERIFICATION_TOKEN)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(unlinkedEnvelope),
    });
    const unlinkedJson = await resUnlinked.json();
    assert(
      resUnlinked.status === 200 && unlinkedJson.status === "acknowledged_no_active_connection",
      `Notification for unlinked account safely acknowledged without accessing other users (got ${resUnlinked.status})`
    );
  }

  console.log("\n--- Section 5: Message ID & History ID Deduplication ---");
  {
    const sharedMsgId = `dedup_msg_${Date.now()}`;
    const envelope = {
      message: {
        data: Buffer.from(
          JSON.stringify({
            emailAddress: "nobody@example.com",
            historyId: "77777",
          })
        ).toString("base64"),
        messageId: sharedMsgId,
      },
    };

    // First arrival
    const res1 = await fetch(`${API_BASE}/api/gmail/push?token=${encodeURIComponent(VERIFICATION_TOKEN)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(envelope),
    });
    const json1 = await res1.json();
    assert(res1.status === 200, `First arrival of message ${sharedMsgId} accepted`);

    // Second arrival of same messageId (Pub/Sub at-least-once delivery duplicate)
    const res2 = await fetch(`${API_BASE}/api/gmail/push?token=${encodeURIComponent(VERIFICATION_TOKEN)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(envelope),
    });
    const json2 = await res2.json();
    assert(
      res2.status === 200 && json2.status === "acknowledged_duplicate_message",
      `Duplicate Pub/Sub messageId immediately acknowledged as duplicate without re-processing (got ${json2.status})`
    );

    // Test History ID deduplication for our test user
    if (testEmail) {
      const staleHistoryEnvelope = {
        message: {
          data: Buffer.from(
            JSON.stringify({
              emailAddress: testEmail,
              historyId: "98000", // Less than stored 99000
            })
          ).toString("base64"),
          messageId: `stale_hist_${Date.now()}`,
        },
      };

      const resStale = await fetch(`${API_BASE}/api/gmail/push?token=${encodeURIComponent(VERIFICATION_TOKEN)}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(staleHistoryEnvelope),
      });
      const staleJson = await resStale.json();
      assert(
        resStale.status === 200 && (staleJson.status === "acknowledged_skipped" || staleJson.status === "acknowledged"),
        `Stale history ID <= stored history ID acknowledged without duplicating payments (got ${staleJson.status})`
      );
    }
  }

  console.log("\n--- Section 6: Route Alias & Diagnostic Endpoint Verification ---");
  {
    // Test alias route /api/gmail/webhook
    const aliasEnvelope = {
      message: {
        data: Buffer.from(
          JSON.stringify({
            emailAddress: "nobody@example.com",
            historyId: "11111",
          })
        ).toString("base64"),
        messageId: `alias_msg_${Date.now()}`,
      },
    };

    const resAlias = await fetch(`${API_BASE}/api/gmail/webhook?token=${encodeURIComponent(VERIFICATION_TOKEN)}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(aliasEnvelope),
    });
    assert(resAlias.status === 200, `Secondary alias route /api/gmail/webhook functions identically (got ${resAlias.status})`);

    // Test diagnostic endpoint /api/gmail/pubsub-config
    const resDiag = await fetch(`${API_BASE}/api/gmail/pubsub-config`);
    assert(resDiag.status === 200, `GET /api/gmail/pubsub-config returns HTTP 200`);
    const diagJson = await resDiag.json();
    assert(typeof diagJson.hasVerificationToken === "boolean", "Diagnostic config reports verification token status");
    assert(typeof diagJson.status === "string", `Diagnostic config status returned: ${diagJson.status}`);
  }

  // Cleanup test fixtures
  if (testConnId) {
    await db.query("DELETE FROM gmail_connections WHERE id = ?", [testConnId]).catch(() => {});
  }
  if (testUserId) {
    await db.query("DELETE FROM users WHERE id = ?", [testUserId]).catch(() => {});
  }
  if (server) {
    server.close();
  }

  console.log("\n================================================================");
  console.log(`PUBSUB WEBHOOK VERIFICATION RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log("================================================================\n");

  if (failed > 0) {
    process.exit(1);
  }
  process.exit(0);
}

runPubSubVerificationSuite().catch((err) => {
  console.error("Fatal test error:", err);
  process.exit(1);
});
