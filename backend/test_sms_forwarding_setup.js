const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });

const assert = require("assert");
const jwt = require("jsonwebtoken");
const { pool: db, initializeDatabase } = require("./src/config/db");
const app = require("./src/app");
const gmailServices = require("./src/services/gmailServices");
const { encrypt } = require("./src/utils/encryption");

async function run() {
  await initializeDatabase();
  const runId = Date.now();
  const secret = process.env.JWT_SECRET;
  let server;
  let userA;
  let userB;
  const originalFetch = gmailServices.fetchSmsForwardingEmails;

  try {
    const [insertA] = await db.query(
      "INSERT INTO users (name, email, password_hash, base_currency, email_verified) VALUES (?, ?, 'hash', 'INR', 1)",
      ["SMS Forwarding Test A", `sms_forward_a_${runId}@test.local`]
    );
    const [insertB] = await db.query(
      "INSERT INTO users (name, email, password_hash, base_currency, email_verified) VALUES (?, ?, 'hash', 'INR', 1)",
      ["SMS Forwarding Test B", `sms_forward_b_${runId}@test.local`]
    );
    userA = insertA.insertId;
    userB = insertB.insertId;
    await db.query(
      `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status)
       VALUES (?, ?, ?, 1, 'active')`,
      [userA, `sms-forward-${runId}@gmail.test`, encrypt("test-token")]
    );

    const tokenA = jwt.sign({ id: userA, email: `sms_forward_a_${runId}@test.local` }, secret, { expiresIn: "15m" });
    const tokenB = jwt.sign({ id: userB, email: `sms_forward_b_${runId}@test.local` }, secret, { expiresIn: "15m" });
    server = await new Promise((resolve) => {
      const instance = app.listen(0, "127.0.0.1", () => resolve(instance));
    });
    const base = `http://127.0.0.1:${server.address().port}`;
    const request = async (pathName, options = {}, token = null) => {
      const response = await fetch(`${base}/api/sms/forwarding${pathName}`, {
        ...options,
        headers: { ...(options.body ? { "Content-Type": "application/json" } : {}), ...(token ? { Authorization: `Bearer ${token}` } : {}), ...(options.headers || {}) },
      });
      return { status: response.status, data: await response.json() };
    };

    assert.equal((await request("/status")).status, 401, "Forwarding status must require authentication");
    assert.equal((await request("/setup", { method: "POST", body: JSON.stringify({ method: "unknown" }) }, tokenA)).status, 400, "Unsupported methods must be rejected");
    assert.equal((await request("/setup", { method: "POST", body: JSON.stringify({ method: "automatic_email" }) }, tokenB)).status, 409, "Setup requires an authorized Gmail destination");

    const setup = await request("/setup", { method: "POST", body: JSON.stringify({ method: "manual_email" }) }, tokenA);
    assert.equal(setup.status, 200);
    assert.equal(setup.data.status, "setup_in_progress", "Setup must not mark the integration connected");
    assert.equal(setup.data.forwarding_email, `sms-forward-${runId}@gmail.test`);

    const fakeMessage = {
      gmailMessageId: `forwarded-${runId}`,
      subject: "Fwd: SubSense SMS",
      body: "INR 649.00 debited from HDFC A/c XX1234 on 05-12-26 to NETFLIX UPI Ref 634000111222",
      from: "sms-forwarder@example.test",
      receivedAt: Date.now(),
    };
    gmailServices.fetchSmsForwardingEmails = async () => [fakeMessage];
    const verification = await request("/verify", { method: "POST" }, tokenA);
    assert.equal(verification.status, 200);
    assert.equal(verification.data.verification_result, "verified", "Only a real eligible message result may verify setup");
    assert.equal(verification.data.status, "connected");
    assert.equal(verification.data.message_count, 1);
    const [processed] = await db.query(
      "SELECT COUNT(*) AS count FROM sms_imports WHERE user_id = ? AND ingest_mode = 'email_forwarded'",
      [userA]
    );
    assert.equal(Number(processed[0].count), 1, "Forwarded transactions must use the existing SMS ingestion pipeline");
    const repeatedVerification = await request("/verify", { method: "POST" }, tokenA);
    assert.equal(repeatedVerification.data.message_count, 1, "Repeated checks must not reprocess a Gmail message");
    gmailServices.fetchSmsForwardingEmails = originalFetch;

    const otherUserStatus = await request("/status", {}, tokenB);
    assert.equal(otherUserStatus.status, 200);
    assert.equal(otherUserStatus.data.status, "not_connected");
    assert.equal(otherUserStatus.data.forwarding_email, null, "One user's forwarding address must not be visible to another user");

    const disconnected = await request("/disconnect", { method: "DELETE" }, tokenA);
    assert.equal(disconnected.status, 200);
    assert.equal(disconnected.data.preserved_records, true);
    assert.equal((await request("/status", {}, tokenA)).data.status, "not_connected");
    console.log("SMS forwarding setup, auth, isolation, and disconnect tests passed.");
  } finally {
    // Restore the provider client even if an assertion fails.
    gmailServices.fetchSmsForwardingEmails = originalFetch;
    if (server) await new Promise((resolve) => server.close(resolve));
    if (userA || userB) {
      await db.query("DELETE FROM users WHERE id IN (?, ?)", [userA || 0, userB || 0]);
    }
    await db.end();
  }
}

run().catch((error) => {
  console.error("SMS forwarding setup tests failed:", error.message);
  process.exitCode = 1;
});
