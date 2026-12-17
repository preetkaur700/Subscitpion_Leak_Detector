require('dotenv').config();
const assert = require('assert');
const { pool: db } = require('./src/config/db');
const bcrypt = require('bcryptjs');

const BASE_URL = 'http://localhost:5000/api';

async function runTests() {
  console.log("=== STARTING LOGIN & CONNECT GMAIL FLOW VERIFICATION ===");

  // 1. Verify unknown email returns USER_NOT_FOUND
  console.log("\nTest 1: Verify unknown email returns USER_NOT_FOUND code");
  const nonExistentEmail = `unknown_user_${Date.now()}@example.com`;
  const nonExistRes = await fetch(`${BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: nonExistentEmail, password: 'Password123!' }),
  });
  const nonExistData = await nonExistRes.json();
  console.log(`- Status: ${nonExistRes.status}`);
  console.log(`- Response code: ${nonExistData.code}`);
  console.log(`- Response message: ${nonExistData.message}`);
  assert.strictEqual(nonExistRes.status, 401);
  assert.strictEqual(nonExistData.code, 'USER_NOT_FOUND');
  console.log("✓ Test 1 Passed: Unknown email returns 401 USER_NOT_FOUND");

  // 2. Create a test user for login verification
  console.log("\nTest 2: Create a verified test user and log in");
  const testEmail = `test_flow_${Date.now()}@example.com`;
  const plainPassword = 'FlowPassword123!';
  const hashedPassword = await bcrypt.hash(plainPassword, 10);

  const [createResult] = await db.query(
    `INSERT INTO users (name, email, password_hash, email_verified, created_at)
     VALUES (?, ?, ?, 1, NOW())`,
    ['Flow Tester', testEmail, hashedPassword]
  );
  const testUserId = createResult.insertId;
  console.log(`- Created user ID: ${testUserId}, email: ${testEmail}`);

  // Perform login
  const loginRes = await fetch(`${BASE_URL}/auth/login`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: testEmail, password: plainPassword }),
  });
  const loginData = await loginRes.json();
  console.log(`- Login Status: ${loginRes.status}`);
  console.log(`- Login Token exists: ${Boolean(loginData.token)}`);
  console.log(`- Gmail connected initially: ${loginData.user.isGmailConnected}`);
  assert.strictEqual(loginRes.status, 200);
  assert.ok(loginData.token, 'Token must be present in login response');
  assert.strictEqual(loginData.user.email, testEmail);
  console.log("✓ Test 2 Passed: User logs in successfully and receives token");

  // 3. Verify Gmail status for this new user before connecting Gmail
  console.log("\nTest 3: Verify /api/gmail/status for unconnected user");
  const statusRes1 = await fetch(`${BASE_URL}/gmail/status`, {
    headers: { Authorization: `Bearer ${loginData.token}` },
  });
  const statusData1 = await statusRes1.json();
  console.log(`- Connected status: ${statusData1.connected}`);
  assert.strictEqual(statusRes1.status, 200);
  assert.strictEqual(statusData1.connected, false);
  console.log("✓ Test 3 Passed: Gmail status reports connected = false");

  // 4. Verify dashboard loads for this user (empty state when Gmail is skipped)
  console.log("\nTest 4: Verify dashboard data when user skips Gmail");
  const dashRes1 = await fetch(`${BASE_URL}/payments/dashboard`, {
    headers: { Authorization: `Bearer ${loginData.token}` },
  });
  const dashData1 = await dashRes1.json();
  console.log(`- Dashboard status: ${dashRes1.status}`);
  console.log(`- Active subscriptions count: ${dashData1.active_subscriptions_count || 0}`);
  console.log(`- Total monthly spend: ${dashData1.total_monthly_spend || 0}`);
  assert.strictEqual(dashRes1.status, 200);
  assert.strictEqual(dashData1.gmail_connected, false);
  console.log("✓ Test 4 Passed: Dashboard returns clean 0/empty state for new user without Gmail");

  // 5. Connect a simulated Gmail connection for this user
  console.log("\nTest 5: Connect Gmail and verify /api/gmail/status reports connected = true");
  const simulatedGmailEmail = `gmail_inbox_${Date.now()}@gmail.com`;
  await db.query(
    `INSERT INTO gmail_connections (user_id, email, is_active, sync_status, created_at, updated_at)
     VALUES (?, ?, 1, 'connected', NOW(), NOW())`,
    [testUserId, simulatedGmailEmail]
  );

  const statusRes2 = await fetch(`${BASE_URL}/gmail/status`, {
    headers: { Authorization: `Bearer ${loginData.token}` },
  });
  const statusData2 = await statusRes2.json();
  console.log(`- Connected status: ${statusData2.connected}`);
  console.log(`- Connected inbox email: ${statusData2.email}`);
  assert.strictEqual(statusRes2.status, 200);
  assert.strictEqual(statusData2.connected, true);
  assert.strictEqual(statusData2.email, simulatedGmailEmail);
  console.log("✓ Test 5 Passed: Gmail status reports connected = true with connected email");

  // 6. Clean up test user and connection
  console.log("\nCleaning up test artifacts...");
  await db.query(`DELETE FROM gmail_connections WHERE user_id = ?`, [testUserId]);
  await db.query(`DELETE FROM sessions WHERE user_id = ?`, [testUserId]);
  await db.query(`DELETE FROM users WHERE id = ?`, [testUserId]);
  console.log("✓ Cleanup finished.");

  console.log("\n==========================================");
  console.log("ALL TESTS COMPLETED SUCCESSFULLY! (5/5)");
  console.log("==========================================");
  process.exit(0);
}

runTests().catch((err) => {
  console.error("Test execution failed:", err);
  process.exit(1);
});
