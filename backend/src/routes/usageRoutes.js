const express = require("express");
const rateLimit = require("express-rate-limit");
const { pool: db } = require("../config/db");
const authMiddleware = require("../middleware/middleware");
const { createUsageAnalyticsService } = require("../services/usageAnalytics");

const router = express.Router();
const service = createUsageAnalyticsService(db);
const writeLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Too many usage updates. Please try again shortly." },
});

router.get("/analytics", authMiddleware, async (req, res) => {
  try {
    const result = await service.getAnalytics(req.user.id, req.query.period);
    return res.json(result);
  } catch (error) {
    console.error("[usageRoutes] Analytics query failed:", error.message);
    return res.status(500).json({ error: "Unable to load subscription usage analytics." });
  }
});

router.post("/subscriptions/:id/tracking", authMiddleware, writeLimiter, async (req, res) => {
  const subscriptionId = /^\d+$/.test(String(req.params.id)) ? Number(req.params.id) : 0;
  if (!subscriptionId) return res.status(400).json({ error: "A valid subscription ID is required." });
  try {
    const tracking = await service.enableManualTracking(req.user.id, subscriptionId);
    if (!tracking) return res.status(404).json({ error: "Subscription not found." });
    return res.status(201).json({ tracking: { id: tracking.id, source: "manual", enabled: true } });
  } catch (error) {
    console.error("[usageRoutes] Tracking setup failed:", error.message);
    return res.status(500).json({ error: "Unable to enable manual usage tracking." });
  }
});

router.post("/subscriptions/:id/events", authMiddleware, writeLimiter, async (req, res) => {
  const subscriptionId = /^\d+$/.test(String(req.params.id)) ? Number(req.params.id) : 0;
  const activityDate = typeof req.body?.activity_date === "string" ? req.body.activity_date : "";
  const parsedActivityDate = new Date(`${activityDate}T00:00:00Z`);
  if (!subscriptionId || !/^\d{4}-\d{2}-\d{2}$/.test(activityDate) || Number.isNaN(parsedActivityDate.getTime()) || parsedActivityDate.toISOString().slice(0, 10) !== activityDate) {
    return res.status(400).json({ error: "A valid subscription ID and activity date are required." });
  }
  if (activityDate > new Date().toISOString().slice(0, 10)) {
    return res.status(400).json({ error: "Activity date cannot be in the future." });
  }
  try {
    const event = await service.recordActivity(req.user.id, subscriptionId, {
      activity_date: activityDate,
    });
    if (!event) return res.status(409).json({ error: "Enable manual tracking for this subscription first." });
    return res.status(201).json({ success: true, event_id: event.id, source: "manual" });
  } catch (error) {
    console.error("[usageRoutes] Activity record failed:", error.message);
    return res.status(500).json({ error: "Unable to record usage activity." });
  }
});

module.exports = router;
