const webPush = require("web-push");
const { pool: db } = require("../config/db");

const VAPID_PUBLIC_KEY = process.env.VAPID_PUBLIC_KEY;
const VAPID_PRIVATE_KEY = process.env.VAPID_PRIVATE_KEY;
const VAPID_SUBJECT = process.env.VAPID_SUBJECT || "mailto:support@subsense.ai";

let isVapidConfigured = false;

if (VAPID_PUBLIC_KEY && VAPID_PRIVATE_KEY) {
  try {
    webPush.setVapidDetails(VAPID_SUBJECT, VAPID_PUBLIC_KEY, VAPID_PRIVATE_KEY);
    isVapidConfigured = true;
    console.log("[webPushService] VAPID details configured successfully.");
  } catch (err) {
    console.error("[webPushService] Failed to initialize VAPID:", err.message);
  }
} else {
  console.log("[webPushService] VAPID keys not configured in environment; push notifications disabled.");
}

function getVapidPublicKey() {
  return VAPID_PUBLIC_KEY || null;
}

/**
 * Registers or updates a client browser push subscription
 */
async function savePushSubscription(userId, subscription, userAgent = null) {
  if (!userId || !subscription?.endpoint || !subscription?.keys?.p256dh || !subscription?.keys?.auth) {
    throw new Error("Invalid push subscription format: endpoint, p256dh, and auth keys are required.");
  }

  const endpoint = subscription.endpoint;
  const p256dh = subscription.keys.p256dh;
  const auth = subscription.keys.auth;

  // Insert or update subscription
  const [existing] = await db.query(
    "SELECT id FROM push_subscriptions WHERE user_id = ? AND endpoint = ?",
    [userId, endpoint]
  );

  if (existing.length > 0) {
    await db.query(
      `UPDATE push_subscriptions
       SET p256dh = ?, auth = ?, user_agent = ?, updated_at = UTC_TIMESTAMP()
       WHERE id = ?`,
      [p256dh, auth, userAgent, existing[0].id]
    );
    return { id: existing[0].id, updated: true };
  }

  const [result] = await db.query(
    `INSERT INTO push_subscriptions (user_id, endpoint, p256dh, auth, user_agent)
     VALUES (?, ?, ?, ?, ?)`,
    [userId, endpoint, p256dh, auth, userAgent]
  );

  return { id: result.insertId, created: true };
}

/**
 * Removes a browser push subscription for a user (e.g. user toggles off or logs out)
 */
async function removePushSubscription(userId, endpoint) {
  if (!userId || !endpoint) return false;
  const [result] = await db.query(
    "DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?",
    [userId, endpoint]
  );
  return result.affectedRows > 0;
}

/**
 * Removes an invalid / revoked push subscription across any user
 */
async function removeInvalidSubscription(endpoint) {
  if (!endpoint) return false;
  const [result] = await db.query(
    "DELETE FROM push_subscriptions WHERE endpoint = ?",
    [endpoint]
  );
  return result.affectedRows > 0;
}

/**
 * Updates user browser push notifications preference
 */
async function setPushPreference(userId, enabled) {
  await db.query(
    "UPDATE users SET browser_notifications_enabled = ? WHERE id = ?",
    [enabled ? 1 : 0, userId]
  );
  return { enabled: Boolean(enabled) };
}

/**
 * Gets user browser push preference
 */
async function getPushPreference(userId) {
  const [rows] = await db.query(
    "SELECT browser_notifications_enabled FROM users WHERE id = ?",
    [userId]
  );
  const enabled = rows[0]?.browser_notifications_enabled !== 0;
  return { enabled };
}

/**
 * Sends a browser push notification to all active devices registered to a user.
 * Automatically cleans up expired or unsubscribed (410/404) push subscriptions.
 */
async function sendPushToUser(userId, payload) {
  if (!isVapidConfigured || !userId) return { sent: 0, failed: 0 };

  // 1. Check if user enabled browser notifications
  const [userRows] = await db.query(
    "SELECT browser_notifications_enabled FROM users WHERE id = ?",
    [userId]
  );
  if (userRows.length === 0 || userRows[0].browser_notifications_enabled === 0) {
    return { sent: 0, failed: 0, reason: "user_disabled" };
  }

  // 2. Fetch all registered subscription endpoints for this user
  const [subs] = await db.query(
    "SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?",
    [userId]
  );

  if (subs.length === 0) {
    return { sent: 0, failed: 0, reason: "no_active_subscriptions" };
  }

  const notificationBody = JSON.stringify({
    title: payload.title || "SubSense AI Alert",
    body: payload.message || payload.body || "New subscription update detected.",
    icon: payload.icon || "/vite.svg",
    badge: payload.badge || "/vite.svg",
    data: {
      url: payload.url || payload.data?.url || "/notifications",
      type: payload.type || "general",
      timestamp: Date.now(),
      ...payload.data,
    },
    tag: payload.tag || `subsense-${Date.now()}`,
    requireInteraction: payload.severity === "danger",
  });

  let sent = 0;
  let failed = 0;

  for (const sub of subs) {
    const pushSub = {
      endpoint: sub.endpoint,
      keys: {
        p256dh: sub.p256dh,
        auth: sub.auth,
      },
    };

    try {
      await webPush.sendNotification(pushSub, notificationBody);
      sent++;
    } catch (err) {
      failed++;
      // HTTP 404 Not Found or 410 Gone indicates the push subscription has expired or been revoked
      if (err.statusCode === 404 || err.statusCode === 410) {
        console.log(`[webPushService] Removing expired push subscription ${sub.id}`);
        await db.query("DELETE FROM push_subscriptions WHERE id = ?", [sub.id]).catch(() => {});
      } else {
        console.warn(`[webPushService] Push delivery failed for subscription ${sub.id}:`, err.message);
      }
    }
  }

  return { sent, failed };
}

module.exports = {
  getVapidPublicKey,
  savePushSubscription,
  removePushSubscription,
  removeInvalidSubscription,
  setPushPreference,
  getPushPreference,
  sendPushToUser,
};
