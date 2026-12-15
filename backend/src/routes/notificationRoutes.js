const express = require("express");
const authMiddleware = require("../middleware/middleware");
const {
  getNotifications,
  evaluateUserNotifications,
  markAsRead,
  markAllAsRead,
  deleteNotification,
} = require("../services/notificationService");
const {
  getVapidPublicKey,
  savePushSubscription,
  removePushSubscription,
  setPushPreference,
  getPushPreference,
  sendPushToUser,
} = require("../services/webPushService");

const router = express.Router();

/**
 * GET /api/notifications
 * Retrieves user's notifications and unread count.
 */
router.get("/", authMiddleware, async (req, res) => {
  try {
    const unreadOnly = req.query.unread_only === "true" || req.query.unread_only === "1";
    const limit = req.query.limit ? parseInt(req.query.limit, 10) : 50;
    const account = req.query.account || null;

    // Evaluate latest rules before returning notification list
    await evaluateUserNotifications(req.user.id, account).catch((err) => {
      console.warn("[notificationRoutes] Background notification evaluation notice:", err.message);
    });

    const data = await getNotifications(req.user.id, { limit, unreadOnly, account, evaluate: false });
    res.json(data);
  } catch (error) {
    console.error("[notificationRoutes] Error getting notifications:", error.message);
    res.status(500).json({ error: "Failed to fetch notifications." });
  }
});

/**
 * PATCH /api/notifications/read-all
 * Marks all unread notifications as read for current user.
 */
router.patch("/read-all", authMiddleware, async (req, res) => {
  try {
    const count = await markAllAsRead(req.user.id);
    res.json({ success: true, updated_count: count });
  } catch (error) {
    console.error("[notificationRoutes] Error marking all notifications as read:", error.message);
    res.status(500).json({ error: "Failed to mark notifications as read." });
  }
});

/**
 * PATCH /api/notifications/:id/read
 * Marks a specific notification as read.
 */
router.patch("/:id/read", authMiddleware, async (req, res) => {
  try {
    const success = await markAsRead(req.user.id, req.params.id);
    if (!success) {
      return res.status(404).json({ error: "Notification not found." });
    }
    res.json({ success: true, id: req.params.id });
  } catch (error) {
    console.error("[notificationRoutes] Error marking notification as read:", error.message);
    res.status(500).json({ error: "Failed to mark notification as read." });
  }
});

/**
 * GET /api/notifications/vapid-public-key
 * Returns VAPID public key needed by client service worker
 */
router.get("/vapid-public-key", authMiddleware, (req, res) => {
  const key = getVapidPublicKey();
  res.json({ publicKey: key });
});

/**
 * GET /api/notifications/push-preferences
 * Returns current user's push notification settings
 */
router.get("/push-preferences", authMiddleware, async (req, res) => {
  try {
    const pref = await getPushPreference(req.user.id);
    res.json(pref);
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch push preference" });
  }
});

/**
 * PATCH /api/notifications/push-preferences
 * Toggles user's browser push notifications setting
 */
router.patch("/push-preferences", authMiddleware, async (req, res) => {
  try {
    const { enabled } = req.body;
    const result = await setPushPreference(req.user.id, Boolean(enabled));
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ error: "Failed to update push preference" });
  }
});

/**
 * POST /api/notifications/push-subscription
 * Stores a browser push subscription for current user
 */
router.post("/push-subscription", authMiddleware, async (req, res) => {
  try {
    const subscription = req.body.subscription;
    const userAgent = req.headers["user-agent"] || null;
    const result = await savePushSubscription(req.user.id, subscription, userAgent);
    res.status(201).json({ success: true, ...result });
  } catch (err) {
    console.error("[notificationRoutes] Failed to save push subscription:", err.message);
    res.status(400).json({ error: err.message });
  }
});

/**
 * DELETE /api/notifications/push-subscription
 * Removes a browser push subscription for current user
 */
router.delete("/push-subscription", authMiddleware, async (req, res) => {
  try {
    const endpoint = req.body?.endpoint || req.query?.endpoint;
    await removePushSubscription(req.user.id, endpoint);
    res.json({ success: true, message: "Push subscription removed." });
  } catch (err) {
    console.error("[notificationRoutes] Failed to remove push subscription:", err.message);
    res.status(500).json({ error: "Failed to remove push subscription", details: err.message });
  }
});

/**
 * DELETE /api/notifications/:id
 * Deletes a specific notification.
 */
router.delete("/:id", authMiddleware, async (req, res) => {
  try {
    const success = await deleteNotification(req.user.id, req.params.id);
    if (!success) {
      return res.status(404).json({ error: "Notification not found." });
    }
    res.json({ success: true, id: req.params.id });
  } catch (error) {
    console.error("[notificationRoutes] Error deleting notification:", error.message);
    res.status(500).json({ error: "Failed to delete notification." });
  }
});

/**
 * POST /api/notifications/test-push
 * Dispatches a test browser push notification to verify setup
 */
router.post("/test-push", authMiddleware, async (req, res) => {
  try {
    const result = await sendPushToUser(req.user.id, {
      title: "SubSense AI — Test Notification",
      message: "Browser push notifications are connected and working properly!",
      severity: "info",
      type: "test",
      url: "/dashboard",
    });
    res.json({ success: true, ...result });
  } catch (err) {
    res.status(500).json({ error: err.message || "Failed to dispatch test push" });
  }
});

module.exports = router;
