// test_login_gmail_onboarding_route.js
require("./backend/node_modules/dotenv").config({ path: "./backend/.env" });
const assert = require("assert");
const bcrypt = require("./backend/node_modules/bcryptjs");
const { pool: db } = require("./backend/src/config/db");

async function runTests() {
  console.log("=== Testing Login Gmail Onboarding Flow & isGmailConnected ===");
  let passed = 0;

  const testEmailUnconnected = `unconnected_user_${Date.now()}@example.com`;
  const testEmailConnected = `connected_user_${Date.now()}@example.com`;
  const testPassword = "Password123!@#";
  const passwordHash = await bcrypt.hash(testPassword, 10);

  let unconnectedUserId;
  let connectedUserId;

  try {
    // 1. Create unconnected test user
    const [u1] = await db.query(
      `INSERT INTO users (email, name, password_hash, email_verified) VALUES (?, ?, ?, 1)`,
      [testEmailUnconnected, "Unconnected User", passwordHash]
    );
    unconnectedUserId = u1.insertId;
    assert(unconnectedUserId, "Unconnected user created in DB");
    passed++;
    console.log(`[PASS 1] Created test user without Gmail (id: ${unconnectedUserId})`);

    // 2. Create connected test user with an active connection in gmail_connections
    const [u2] = await db.query(
      `INSERT INTO users (email, name, password_hash, email_verified) VALUES (?, ?, ?, 1)`,
      [testEmailConnected, "Connected User", passwordHash]
    );
    connectedUserId = u2.insertId;
    assert(connectedUserId, "Connected user created in DB");
    passed++;

    await db.query(
      `INSERT INTO gmail_connections (user_id, email, is_active, sync_status, refresh_token_encrypted)
       VALUES (?, ?, 1, 'connected', 'dummy_encrypted_token')`,
      [connectedUserId, "connected_mailbox@gmail.com"]
    );
    passed++;
    console.log(`[PASS 2] Created test user with connected Gmail (id: ${connectedUserId})`);

    // 3. Test API /auth/login for unconnected user
    const resUnconnected = await fetch("http://localhost:5000/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: testEmailUnconnected, password: testPassword }),
    });
    const dataUnconnected = await resUnconnected.json();
    assert.strictEqual(dataUnconnected.success, true, "Login succeeds for unconnected user");
    assert.strictEqual(dataUnconnected.user.isGmailConnected, false, "isGmailConnected must be FALSE for unconnected user");
    passed++;
    console.log(`[PASS 3] /api/auth/login returned isGmailConnected = false for unconnected user`);

    // 4. Test API /auth/login for connected user
    const resConnected = await fetch("http://localhost:5000/api/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: testEmailConnected, password: testPassword }),
    });
    const dataConnected = await resConnected.json();
    assert.strictEqual(dataConnected.success, true, "Login succeeds for connected user");
    assert.strictEqual(dataConnected.user.isGmailConnected, true, "isGmailConnected must be TRUE for connected user");
    passed++;
    console.log(`[PASS 4] /api/auth/login returned isGmailConnected = true for connected user`);

    // 5. Test Frontend Navigation Decision Logic Simulation
    function getNextRoute(user) {
      if (user?.isGmailConnected) {
        return "/dashboard";
      }
      return "/connect-gmail";
    }

    assert.strictEqual(getNextRoute(dataUnconnected.user), "/connect-gmail", "Unconnected user MUST be routed to /connect-gmail");
    passed++;
    console.log(`[PASS 5] Unconnected user routes to /connect-gmail (Option to connect Gmail where payments detect)`);

    assert.strictEqual(getNextRoute(dataConnected.user), "/dashboard", "Connected user routes directly to /dashboard");
    passed++;
    console.log(`[PASS 6] Connected user routes directly to /dashboard`);

    // 6. Test Google Auth query parameter determination logic
    async function determineGoogleSSORoute(userId) {
      const [connections] = await db.query(
        `SELECT id FROM gmail_connections WHERE user_id = ? AND sync_status != 'disconnected' LIMIT 1`,
        [userId]
      );
      const [userRows] = await db.query(
        `SELECT refresh_token_encrypted FROM users WHERE id = ?`,
        [userId]
      );
      const isGmailConnected = Boolean(connections.length > 0 || userRows[0]?.refresh_token_encrypted);
      return isGmailConnected ? "/dashboard" : "/connect-gmail";
    }

    const routeForUnconnected = await determineGoogleSSORoute(unconnectedUserId);
    assert.strictEqual(routeForUnconnected, "/connect-gmail", "Google SSO for unconnected user targets /connect-gmail");
    passed++;
    console.log(`[PASS 7] Google SSO unconnected user targets /connect-gmail`);

    const routeForConnected = await determineGoogleSSORoute(connectedUserId);
    assert.strictEqual(routeForConnected, "/dashboard", "Google SSO for connected user targets /dashboard");
    passed++;
    console.log(`[PASS 8] Google SSO connected user targets /dashboard`);

    console.log(`\nAll ${passed} assertions passed successfully!`);
  } finally {
    // Cleanup test users
    if (unconnectedUserId) {
      await db.query("DELETE FROM sessions WHERE user_id = ?", [unconnectedUserId]);
      await db.query("DELETE FROM users WHERE id = ?", [unconnectedUserId]);
    }
    if (connectedUserId) {
      await db.query("DELETE FROM gmail_connections WHERE user_id = ?", [connectedUserId]);
      await db.query("DELETE FROM sessions WHERE user_id = ?", [connectedUserId]);
      await db.query("DELETE FROM users WHERE id = ?", [connectedUserId]);
    }
    await db.end();
  }
}

runTests().catch((err) => {
  console.error("Test error:", err);
  process.exit(1);
});
