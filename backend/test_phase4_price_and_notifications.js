/**
 * SubSense AI — Phase 4 & Phase 5: Verified Price-Increase Detection & Notification Integrity Test Suite
 *
 * Verifies:
 * 1. Apple-to-apple price comparison (same currency AND same billing cycle required)
 * 2. Cross-currency change rejection (exchange rate shifts are NOT price hikes)
 * 3. Billing cycle change rejection (e.g. monthly to annual switch is a plan change, NOT a 900% hike)
 * 4. Factual calculation of absolute price change and percentage change (price_change_pct)
 * 5. Chronological price history timeline assembly without fabrication
 * 6. Single transaction history returns null previous_amount and 0 change
 * 7. In-app notification creation for verified price increases with percentage & comparison dates
 * 8. Notification deduplication via dedup_key prevents duplicate entries
 * 9. Mark-as-read and Mark-all-as-read state mutations
 * 10. Gmail sync failure (auth_expired) notification generation
 */

require("dotenv").config();
const { pool: db } = require("./src/config/db");
const { groupSubscriptions } = require("./src/utils/subscriptionGroups");
const {
  createNotification,
  evaluateUserNotifications,
  getNotifications,
  markAsRead,
  markAllAsRead,
  deleteNotification,
} = require("./src/services/notificationService");

let passed = 0;
let failed = 0;

function assert(condition, message) {
  if (condition) {
    console.log(`  ✓ [PASS] ${message}`);
    passed++;
  } else {
    console.error(`  ✗ [FAIL] ${message}`);
    failed++;
  }
}

async function runTestSuite() {
  console.log("====================================================================");
  console.log(" SubSense AI: Price-Increase Detection & Notification Integrity Test ");
  console.log("====================================================================\n");

  // -------------------------------------------------------------
  // TEST SUITE 1: Price-Increase Detection Invariants
  // -------------------------------------------------------------
  console.log("--- Suite 1: Price-Increase Detection Invariants & Math ---");

  // 1.1 Verified price hike: Same currency (USD) and same cycle (monthly)
  const paymentsHike = [
    {
      id: 101,
      payment_type: "subscription",
      service_name: "GitHub Copilot",
      normalized_merchant: "github copilot",
      amount: 10.0,
      currency: "USD",
      billing_cycle: "monthly",
      payment_date: "2026-01-15",
      source: "gmail",
    },
    {
      id: 102,
      payment_type: "subscription",
      service_name: "GitHub Copilot",
      normalized_merchant: "github copilot",
      amount: 14.0,
      currency: "USD",
      billing_cycle: "monthly",
      payment_date: "2026-02-15",
      source: "gmail",
    },
  ];

  const groupedHike = groupSubscriptions(paymentsHike);
  assert(groupedHike.length === 1, "Groups consecutive payments into 1 subscription");
  const subHike = groupedHike[0];
  assert(subHike.amount === 14.0, "Current amount is 14.00");
  assert(subHike.previous_amount === 10.0, "Previous amount is 10.00");
  assert(subHike.price_change === 4.0, "Absolute price change is +4.00");
  assert(subHike.price_change_pct === 40.0, "Percentage change is exactly +40.00%");
  assert(subHike.has_price_increase === true, "has_price_increase is true");
  assert(subHike.previous_date === "2026-01-15", "Captures previous comparison date");
  assert(subHike.current_date === "2026-02-15", "Captures current comparison date");
  assert(subHike.price_history.length === 2, "Generates 2 chronological price history timeline records");
  assert(subHike.price_history[1].price_change === 4.0, "Timeline record contains verified delta");
  assert(subHike.price_history[1].price_change_pct === 40.0, "Timeline record contains verified delta pct");

  // 1.2 Cross-currency invariance: USD to EUR is NOT a price hike
  const paymentsCurrencyShift = [
    {
      id: 201,
      payment_type: "subscription",
      service_name: "Spotify",
      normalized_merchant: "spotify",
      amount: 10.0,
      currency: "USD",
      billing_cycle: "monthly",
      payment_date: "2026-01-10",
      source: "gmail",
    },
    {
      id: 202,
      payment_type: "subscription",
      service_name: "Spotify",
      normalized_merchant: "spotify",
      amount: 12.0,
      currency: "EUR", // Different currency
      billing_cycle: "monthly",
      payment_date: "2026-02-10",
      source: "gmail",
    },
  ];

  const groupedCurrency = groupSubscriptions(paymentsCurrencyShift);
  const subCurrency = groupedCurrency[0];
  assert(subCurrency.previous_amount === null, "Disqualifies cross-currency prior amount");
  assert(subCurrency.price_change === 0, "Price change is 0 when currency changed");
  assert(subCurrency.price_change_pct === 0, "Price change pct is 0 when currency changed");
  assert(subCurrency.has_price_increase === false, "Does NOT falsely trigger price increase on currency shift");

  // 1.3 Billing cycle invariance: Monthly to Annual switch is a plan change, NOT a 900% price hike
  const paymentsCycleShift = [
    {
      id: 301,
      payment_type: "subscription",
      service_name: "Figma Pro",
      normalized_merchant: "figma",
      amount: 15.0,
      currency: "USD",
      billing_cycle: "monthly",
      payment_date: "2026-01-01",
      source: "manual",
    },
    {
      id: 302,
      payment_type: "subscription",
      service_name: "Figma Pro",
      normalized_merchant: "figma",
      amount: 144.0,
      currency: "USD",
      billing_cycle: "yearly", // Switched from monthly to annual plan
      payment_date: "2026-02-01",
      source: "manual",
    },
  ];

  const groupedCycle = groupSubscriptions(paymentsCycleShift);
  const subCycle = groupedCycle[0];
  assert(subCycle.previous_amount === null, "Disqualifies prior amount when billing cycle differs");
  assert(subCycle.price_change === 0, "Price change is 0 for billing cycle change");
  assert(subCycle.has_price_increase === false, "Does NOT falsely trigger price increase for plan upgrades");

  // 1.4 Single payment invariance: No prior data available
  const paymentsSingle = [
    {
      id: 401,
      payment_type: "subscription",
      service_name: "New York Times",
      normalized_merchant: "new york times",
      amount: 4.0,
      currency: "USD",
      billing_cycle: "monthly",
      payment_date: "2026-03-01",
      source: "gmail",
    },
  ];

  const groupedSingle = groupSubscriptions(paymentsSingle);
  const subSingle = groupedSingle[0];
  assert(subSingle.previous_amount === null, "previous_amount is null when no history exists");
  assert(subSingle.previous_date === null, "previous_date is null when no history exists");
  assert(subSingle.price_change === 0, "price_change is 0 without historical evidence");
  assert(subSingle.has_price_increase === false, "has_price_increase is false without historical evidence");

  // -------------------------------------------------------------
  // TEST SUITE 2: Persistent In-App Notifications & Deduplication
  // -------------------------------------------------------------
  console.log("\n--- Suite 2: Notification Generation, Deduplication & Read State ---");

  const testEmail = `notify_test_${Date.now()}@example.com`;
  let testUserId = null;

  try {
    const [userRes] = await db.query(
      `INSERT INTO users (email, password_hash, name, gmail_sync_status)
       VALUES (?, 'dummy_hash', 'Notify Tester', 'active')`,
      [testEmail]
    );
    testUserId = userRes.insertId;

    // Insert payments with price hike into database for test user
    const [p1] = await db.query(
      `INSERT INTO payments (user_id, payment_type, service_name, amount, currency, billing_cycle, payment_date, source)
       VALUES (?, 'subscription', 'Canva Pro', 500.00, 'INR', 'monthly', '2026-01-01', 'manual')`,
      [testUserId]
    );
    const [p2] = await db.query(
      `INSERT INTO payments (user_id, payment_type, service_name, amount, currency, billing_cycle, payment_date, next_billing_date, source)
       VALUES (?, 'subscription', 'Canva Pro', 650.00, 'INR', 'monthly', '2026-02-01', DATE_ADD(CURRENT_DATE(), INTERVAL 3 DAY), 'manual')`,
      [testUserId]
    );

    // 2.1 Evaluate notifications
    const evalRes = await evaluateUserNotifications(testUserId);
    assert(evalRes.evaluated_groups >= 1, "Evaluated subscription groups for user");

    // Fetch user notifications
    const notifs = await getNotifications(testUserId);
    assert(notifs.notifications.length >= 1, `Generated in-app notifications (got ${notifs.notifications.length})`);
    
    // Check price hike notification
    const hikeNotif = notifs.notifications.find((n) => n.type === "price_increase");
    assert(Boolean(hikeNotif), "Generated price_increase notification");
    assert(hikeNotif?.message.includes("+30%"), "Notification message includes verified percentage (+30%)");
    assert(hikeNotif?.message.includes("500.00") && hikeNotif?.message.includes("650.00"), "Notification message includes previous and new prices");

    // Check renewal notification (next_billing_date is 3 days away)
    const renewalNotif = notifs.notifications.find((n) => n.type === "renewal_approaching");
    assert(Boolean(renewalNotif), "Generated renewal_approaching notification for payment due in <= 7 days");

    // 2.2 Deduplication Test: Re-evaluating notifications must NOT create duplicate rows
    const countBefore = notifs.notifications.length;
    await evaluateUserNotifications(testUserId);
    const notifsAfter = await getNotifications(testUserId);
    assert(
      notifsAfter.notifications.length === countBefore,
      `Deduplication key prevents duplicate notifications on re-evaluation (${countBefore} === ${notifsAfter.notifications.length})`
    );

    // 2.3 Mark individual notification as read
    const firstNotifId = notifs.notifications[0].id;
    const marked = await markAsRead(testUserId, firstNotifId);
    assert(marked === true, "markAsRead succeeds");
    const unreadAfterOne = await getNotifications(testUserId, { unreadOnly: true });
    assert(
      unreadAfterOne.notifications.every((n) => n.id !== firstNotifId),
      "Marked notification is excluded from unread list"
    );

    // 2.4 Mark all notifications as read
    const allMarkedCount = await markAllAsRead(testUserId);
    assert(allMarkedCount >= 0, "markAllAsRead succeeds");
    const unreadFinal = await getNotifications(testUserId, { unreadOnly: true });
    assert(unreadFinal.notifications.length === 0, "Zero unread notifications remain after markAllAsRead");
    assert(unreadFinal.unread_count === 0, "unread_count reports 0");

    // 2.5 Gmail Sync Failure Notification
    await db.query("UPDATE users SET gmail_sync_status = 'auth_expired' WHERE id = ?", [testUserId]);
    await evaluateUserNotifications(testUserId);
    const postSyncNotifs = await getNotifications(testUserId);
    const syncFailureNotif = postSyncNotifs.notifications.find((n) => n.type === "sync_failure");
    assert(Boolean(syncFailureNotif), "Created sync_failure notification when gmail_sync_status is 'auth_expired'");
    assert(
      syncFailureNotif?.title.includes("Gmail Sync Authorization Expired"),
      "Sync failure notification title is actionable"
    );

  } finally {
    if (testUserId) {
      await db.query("DELETE FROM notifications WHERE user_id = ?", [testUserId]);
      await db.query("DELETE FROM payments WHERE user_id = ?", [testUserId]);
      await db.query("DELETE FROM users WHERE id = ?", [testUserId]);
      console.log("  [DONE] Test user fixtures cleaned up.");
    }
  }

  console.log("\n====================================================================");
  console.log(`TEST SUITE RESULTS: ${passed} PASSED, ${failed} FAILED`);
  console.log("====================================================================\n");

  if (failed > 0) {
    process.exit(1);
  } else {
    process.exit(0);
  }
}

runTestSuite().catch((err) => {
  console.error("Fatal test error:", err);
  process.exit(1);
});
