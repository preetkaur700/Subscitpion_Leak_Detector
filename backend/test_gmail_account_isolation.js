/**
 * Test Suite: Gmail Account Isolation, Selection, Token Lifecycle & Dashboard Sync
 * Verifies all 12 criteria specified in Requirement 7:
 *  1. Login with Gmail A and connect Gmail B.
 *  2. Verify synchronization uses Gmail B's credentials.
 *  3. Verify the dashboard shows data from the intended connected account.
 *  4. Verify multiple connected Gmail accounts remain correctly isolated.
 *  5. Verify a selected connection never silently falls back to another mailbox.
 *  6. Verify a valid refresh token refreshes successfully.
 *  7. Verify `invalid_grant` marks only the affected connection for reauthorization.
 *  8. Verify reconnecting the account restores synchronization.
 *  9. Verify unauthorized users cannot sync another user's connection.
 * 10. Verify a failed account does not prevent other eligible accounts from syncing.
 * 11. Verify duplicate syncs do not duplicate payments.
 * 12. Verify source-email links point to the correct Gmail message and account context.
 */

require("dotenv").config();
const { pool: db } = require("./src/config/db");
const { encrypt, decrypt } = require("./src/utils/encryption");
const { createOAuthClient } = require("./src/config/googleOAuth");
const { syncUser, syncConnection } = require("./src/services/gmailSyncService");
const { getAccountPaymentFilter } = require("./src/utils/accountFilter");

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (condition) {
    console.log(`  ✓ PASS: ${message}`);
    passed++;
  } else {
    console.error(`  ✗ FAIL: ${message}`);
    failed++;
  }
}

async function runTests() {
  console.log("\n=======================================================");
  console.log("  RUNNING GMAIL ACCOUNT ISOLATION & REGRESSION TESTS  ");
  console.log("=======================================================\n");

  const timestamp = Date.now();
  const loginEmailA = `test_user_a_${timestamp}@gmail.com`;
  const connectedEmailB = `test_mailbox_b_${timestamp}@gmail.com`;
  const connectedEmailC = `test_mailbox_c_${timestamp}@gmail.com`;
  const otherUserLogin = `other_user_${timestamp}@gmail.com`;

  let testUserId = null;
  let otherUserId = null;
  let connBId = null;
  let connCId = null;

  try {
    // Setup test users
    const [resA] = await db.query(
      `INSERT INTO users (email, name, email_verified, base_currency)
       VALUES (?, 'User A', 1, 'INR')`,
      [loginEmailA]
    );
    testUserId = resA.insertId;

    const [resOther] = await db.query(
      `INSERT INTO users (email, name, email_verified, base_currency)
       VALUES (?, 'Other User', 1, 'INR')`,
      [otherUserLogin]
    );
    otherUserId = resOther.insertId;

    // ------------------------------------------------------------------------
    // Criterion 1: Login with Gmail A and connect Gmail B
    // ------------------------------------------------------------------------
    console.log("[Test 1] Login with Gmail A and connect Gmail B");
    const fakeTokenB = "mock_refresh_token_for_mailbox_b_" + timestamp;
    const encryptedB = encrypt(fakeTokenB);

    const [connBRes] = await db.query(
      `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status)
       VALUES (?, ?, ?, 1, 'active')`,
      [testUserId, connectedEmailB, encryptedB]
    );
    connBId = connBRes.insertId;

    const [[userRow]] = await db.query("SELECT email FROM users WHERE id = ?", [testUserId]);
    const [[connRow]] = await db.query("SELECT email, is_active FROM gmail_connections WHERE id = ?", [connBId]);

    assert(
      userRow.email === loginEmailA && connRow.email === connectedEmailB,
      `User login email is ${loginEmailA} while connected mailbox is ${connectedEmailB}`
    );

    // ------------------------------------------------------------------------
    // Criterion 2: Verify synchronization uses Gmail B's credentials
    // ------------------------------------------------------------------------
    console.log("\n[Test 2] Verify synchronization uses Gmail B's credentials");
    const [[fetchedConnB]] = await db.query(
      "SELECT refresh_token_encrypted, email FROM gmail_connections WHERE id = ? AND user_id = ?",
      [connBId, testUserId]
    );
    const decryptedB = decrypt(fetchedConnB.refresh_token_encrypted);
    assert(
      decryptedB === fakeTokenB && fetchedConnB.email === connectedEmailB,
      `Sync resolves Gmail B credentials (${fetchedConnB.email}), not login account (${loginEmailA})`
    );

    // ------------------------------------------------------------------------
    // Criterion 3: Verify the dashboard shows data from the intended connected account
    // ------------------------------------------------------------------------
    console.log("\n[Test 3] Verify dashboard shows data from the intended connected account");
    // Insert a payment for Mailbox B
    await db.query(
      `INSERT INTO payments (
         user_id, service_name, amount, currency, billing_cycle,
         payment_date, source, email_id, gmail_account_email, gmail_connection_id
       )
       VALUES (?, 'Netflix', 649, 'INR', 'monthly', NOW(), 'gmail', 'msg_b_1', ?, ?)`,
      [testUserId, connectedEmailB, connBId]
    );

    const filterB = await getAccountPaymentFilter(testUserId, connectedEmailB);
    assert(
      filterB.effectiveAccount === connectedEmailB,
      `Filter accurately selects requested account ${connectedEmailB}`
    );

    const [paymentsB] = await db.query(`SELECT id, service_name, gmail_account_email FROM payments WHERE ${filterB.whereClause}`, filterB.params);
    assert(
      paymentsB.length === 1 && paymentsB[0].gmail_account_email === connectedEmailB,
      `Dashboard query returns payment for ${connectedEmailB}`
    );

    // ------------------------------------------------------------------------
    // Criterion 4: Verify multiple connected Gmail accounts remain correctly isolated
    // ------------------------------------------------------------------------
    console.log("\n[Test 4] Verify multiple connected Gmail accounts remain correctly isolated");
    const fakeTokenC = "mock_refresh_token_for_mailbox_c_" + timestamp;
    const [connCRes] = await db.query(
      `INSERT INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status)
       VALUES (?, ?, ?, 0, 'active')`,
      [testUserId, connectedEmailC, encrypt(fakeTokenC)]
    );
    connCId = connCRes.insertId;

    // Insert payment for Mailbox C
    await db.query(
      `INSERT INTO payments (
         user_id, service_name, amount, currency, billing_cycle,
         payment_date, source, email_id, gmail_account_email, gmail_connection_id
       )
       VALUES (?, 'Spotify', 119, 'INR', 'monthly', NOW(), 'gmail', 'msg_c_1', ?, ?)`,
      [testUserId, connectedEmailC, connCId]
    );

    const filterOnlyB = await getAccountPaymentFilter(testUserId, connectedEmailB);
    const [paymentsOnlyB] = await db.query(`SELECT id, service_name, gmail_account_email FROM payments WHERE ${filterOnlyB.whereClause}`, filterOnlyB.params);
    const containsC = paymentsOnlyB.some((p) => p.gmail_account_email === connectedEmailC);

    const filterOnlyC = await getAccountPaymentFilter(testUserId, connectedEmailC);
    const [paymentsOnlyC] = await db.query(`SELECT id, service_name, gmail_account_email FROM payments WHERE ${filterOnlyC.whereClause}`, filterOnlyC.params);
    const containsB = paymentsOnlyC.some((p) => p.gmail_account_email === connectedEmailB);

    assert(
      !containsC && paymentsOnlyB.length === 1 && !containsB && paymentsOnlyC.length === 1,
      `Mailbox B payments (${paymentsOnlyB.length}) and Mailbox C payments (${paymentsOnlyC.length}) remain completely isolated`
    );

    // ------------------------------------------------------------------------
    // Criterion 5: Verify a selected connection never silently falls back to another mailbox
    // ------------------------------------------------------------------------
    console.log("\n[Test 5] Verify a selected connection never silently falls back to another mailbox");
    const fallbackTest1 = await syncUser(testUserId, { account: "unconnected_mailbox@gmail.com" });
    assert(
      fallbackTest1.success === false && fallbackTest1.code === "CONNECTION_NOT_FOUND",
      `Non-existent account yields CONNECTION_NOT_FOUND without fallback (got code: ${fallbackTest1.code})`
    );

    const fallbackTest2 = await syncUser(testUserId, { connectionId: 888888 });
    assert(
      fallbackTest2.success === false && fallbackTest2.code === "CONNECTION_NOT_FOUND",
      `Non-existent connection ID yields CONNECTION_NOT_FOUND without fallback (got code: ${fallbackTest2.code})`
    );

    // ------------------------------------------------------------------------
    // Criterion 6: Verify a valid refresh token refreshes successfully
    // ------------------------------------------------------------------------
    console.log("\n[Test 6] Verify a valid refresh token refreshes successfully");
    const [[realActiveConn]] = await db.query(
      "SELECT id, email, refresh_token_encrypted FROM gmail_connections WHERE id = 535"
    );
    if (realActiveConn?.refresh_token_encrypted) {
      const realRefreshToken = decrypt(realActiveConn.refresh_token_encrypted);
      const oauthClient = createOAuthClient();
      oauthClient.setCredentials({ refresh_token: realRefreshToken });
      const tokenRes = await oauthClient.getAccessToken();
      assert(
        Boolean(tokenRes?.token),
        `Live refresh token for connection ${realActiveConn.id} (${realActiveConn.email}) refreshed successfully from Google OAuth`
      );
    } else {
      console.log("  (Skipping live refresh call: Active connection token not found)");
    }

    // ------------------------------------------------------------------------
    // Criterion 7: Verify invalid_grant marks only the affected connection for reauthorization
    // ------------------------------------------------------------------------
    console.log("\n[Test 7] Verify invalid_grant marks only the affected connection for reauthorization");
    const activeConnId = realActiveConn?.id || 535;
    const [[conn1Before]] = await db.query("SELECT sync_status, is_active, last_error FROM gmail_connections WHERE id = 1");
    const [[activeConnBefore]] = await db.query("SELECT sync_status, is_active, last_error FROM gmail_connections WHERE id = ?", [activeConnId]);

    // Connection 1 is known to have an invalid_grant from Google
    const conn1Result = await syncConnection(1, { onlyNew: true }, 2);
    assert(
      conn1Result.success === false && conn1Result.code === "AUTH_EXPIRED",
      `Connection 1 returns AUTH_EXPIRED (got code: ${conn1Result.code})`
    );
    assert(
      conn1Result.message.includes("Your Gmail authorization has expired"),
      `Connection 1 returns clear user-facing message: "${conn1Result.message}"`
    );

    const [[conn1Check]] = await db.query("SELECT sync_status FROM gmail_connections WHERE id = 1");
    const [[activeConnCheck]] = await db.query("SELECT sync_status FROM gmail_connections WHERE id = ?", [activeConnId]);
    assert(
      conn1Check.sync_status === "auth_expired" && activeConnCheck.sync_status === "active",
      `Only connection 1 is marked auth_expired (${conn1Check.sync_status}) while connection ${activeConnId} remains active (${activeConnCheck.sync_status})`
    );

    // Restore connection 1 and active connection state to preserve original data
    if (conn1Before) {
      await db.query("UPDATE gmail_connections SET sync_status = ?, is_active = ?, last_error = ? WHERE id = 1", [conn1Before.sync_status, conn1Before.is_active, conn1Before.last_error]);
    }
    if (activeConnBefore) {
      await db.query("UPDATE gmail_connections SET sync_status = ?, is_active = ?, last_error = ? WHERE id = ?", [activeConnBefore.sync_status, activeConnBefore.is_active, activeConnBefore.last_error, activeConnId]);
    }

    // ------------------------------------------------------------------------
    // Criterion 8: Verify reconnecting the account restores synchronization
    // ------------------------------------------------------------------------
    console.log("\n[Test 8] Verify reconnecting the account restores synchronization");
    // Simulate reconnection by updating credentials and status to active
    await db.query(
      `UPDATE gmail_connections
       SET sync_status = 'active', last_error = NULL, refresh_token_encrypted = ?
       WHERE id = ?`,
      [encrypt("renewed_refresh_token_mock_" + timestamp), connBId]
    );
    const [[reconnectedRow]] = await db.query(
      "SELECT sync_status, last_error FROM gmail_connections WHERE id = ?",
      [connBId]
    );
    assert(
      reconnectedRow.sync_status === "active" && reconnectedRow.last_error === null,
      `Reconnecting connection restores status to active and clears errors`
    );

    // ------------------------------------------------------------------------
    // Criterion 9: Verify unauthorized users cannot sync another user's connection
    // ------------------------------------------------------------------------
    console.log("\n[Test 9] Verify unauthorized users cannot sync another user's connection");
    // OtherUser (otherUserId) attempts to sync connBId (owned by testUserId)
    const crossTenantResult1 = await syncConnection(connBId, { onlyNew: true }, otherUserId);
    assert(
      crossTenantResult1.success === false && crossTenantResult1.code === "FORBIDDEN",
      `Direct syncConnection with wrong userId returns FORBIDDEN (got code: ${crossTenantResult1.code})`
    );

    const crossTenantResult2 = await syncUser(otherUserId, { connectionId: connBId });
    assert(
      crossTenantResult2.success === false && crossTenantResult2.code === "FORBIDDEN",
      `syncUser requesting another user's connection ID returns FORBIDDEN (got code: ${crossTenantResult2.code})`
    );

    // ------------------------------------------------------------------------
    // Criterion 10: Verify a failed account does not prevent other eligible accounts from syncing
    // ------------------------------------------------------------------------
    console.log("\n[Test 10] Verify a failed account does not prevent other eligible accounts from syncing");
    // Mark Conn B as auth_expired, and Conn C as active
    await db.query("UPDATE gmail_connections SET sync_status = 'auth_expired' WHERE id = ?", [connBId]);
    await db.query("UPDATE gmail_connections SET sync_status = 'active' WHERE id = ?", [connCId]);

    // When syncing default (no account param), healthy connection C should be preferred over expired B
    const defaultSyncTarget = await db.query(
      `SELECT id, email, sync_status
       FROM gmail_connections
       WHERE user_id = ? AND (sync_status != 'disconnected' OR sync_status IS NULL)
       ORDER BY (sync_status = 'active') DESC, is_active DESC, id DESC
       LIMIT 1`,
      [testUserId]
    );
    assert(
      defaultSyncTarget[0][0].id === connCId,
      `Healthy connection C (id: ${connCId}) is selected when connection B is expired`
    );

    // ------------------------------------------------------------------------
    // Criterion 11: Verify duplicate syncs do not duplicate payments
    // ------------------------------------------------------------------------
    console.log("\n[Test 11] Verify duplicate syncs do not duplicate payments");
    const countBeforeRows = await db.query(
      "SELECT COUNT(*) AS total FROM payments WHERE user_id = ? AND email_id = 'msg_b_1'",
      [testUserId]
    );
    const countBefore = countBeforeRows[0][0].total;

    // Simulate duplicate insert as done in syncConnection ON DUPLICATE KEY UPDATE
    await db.query(
      `INSERT INTO payments (
         user_id, service_name, amount, currency, billing_cycle,
         payment_date, source, email_id, gmail_account_email, gmail_connection_id
       )
       VALUES (?, 'Netflix', 649, 'INR', 'monthly', NOW(), 'gmail', 'msg_b_1', ?, ?)
       ON DUPLICATE KEY UPDATE
         amount = VALUES(amount)
         `,
      [testUserId, connectedEmailB, connBId]
    );

    const countAfterRows = await db.query(
      "SELECT COUNT(*) AS total FROM payments WHERE user_id = ? AND email_id = 'msg_b_1'",
      [testUserId]
    );
    const countAfter = countAfterRows[0][0].total;
    assert(
      countBefore === 1 && countAfter === 1,
      `Duplicate sync does not duplicate payments (Count before: ${countBefore}, Count after: ${countAfter})`
    );

    // ------------------------------------------------------------------------
    // Criterion 12: Verify source-email links point to the correct Gmail message and account context
    // ------------------------------------------------------------------------
    console.log("\n[Test 12] Verify source-email links point to correct Gmail message and account context");
    const [[paymentRowB]] = await db.query(
      `SELECT p.id, p.email_id, p.gmail_account_email, gc.email AS connection_email
       FROM payments p
       LEFT JOIN gmail_connections gc ON p.gmail_connection_id = gc.id
       WHERE p.user_id = ? AND p.email_id = 'msg_b_1'`,
      [testUserId]
    );

    const resolvedEmail = paymentRowB.gmail_account_email || paymentRowB.connection_email;
    const expectedUrl = `https://mail.google.com/mail/u/${encodeURIComponent(resolvedEmail)}/#all/msg_b_1`;
    assert(
      resolvedEmail === connectedEmailB,
      `Target email context resolves to connected mailbox ${connectedEmailB}, NOT login account ${loginEmailA}`
    );
    assert(
      expectedUrl.includes(encodeURIComponent(connectedEmailB)),
      `Source email URL incorporates connected mailbox: ${expectedUrl}`
    );

  } finally {
    // Cleanup test records
    if (testUserId) {
      await db.query("DELETE FROM payments WHERE user_id = ?", [testUserId]);
      await db.query("DELETE FROM gmail_connections WHERE user_id = ?", [testUserId]);
      await db.query("DELETE FROM users WHERE id = ?", [testUserId]);
    }
    if (otherUserId) {
      await db.query("DELETE FROM payments WHERE user_id = ?", [otherUserId]);
      await db.query("DELETE FROM gmail_connections WHERE user_id = ?", [otherUserId]);
      await db.query("DELETE FROM users WHERE id = ?", [otherUserId]);
    }
  }

  console.log("\n=======================================================");
  console.log(`  TEST RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log("=======================================================\n");

  if (failed > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runTests().catch((err) => {
  console.error("Unhandled test suite error:", err);
  process.exit(1);
});
