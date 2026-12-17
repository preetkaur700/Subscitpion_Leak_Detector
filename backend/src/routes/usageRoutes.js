const express = require("express");
const rateLimit = require("express-rate-limit");
const jwt = require("jsonwebtoken");
const { randomUUID } = require("crypto");
const { pool: db } = require("../config/db");
const authMiddleware = require("../middleware/middleware");
const { createUsageAnalyticsService } = require("../services/usageAnalytics");

const router = express.Router();
const service = createUsageAnalyticsService(db);
const writeLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 120, standardHeaders: true, legacyHeaders: false, message: { error: "Too many usage updates. Please try again shortly." } });
const providers = {
  netflix: { domain: "netflix.com", names: ["netflix"] },
  spotify: { domain: "spotify.com", names: ["spotify"] },
  youtube: { domain: "youtube.com", names: ["youtube", "youtube premium"] },
  disney: { domain: "disneyplus.com", names: ["disney+", "disney plus", "hotstar"] },
  primevideo: { domain: "primevideo.com", names: ["prime video", "amazon prime"] },
  chatgpt: { domain: "chatgpt.com", names: ["chatgpt", "openai"] },
  microsoft365: { domain: "microsoft365.com", names: ["microsoft 365", "office 365"] },
  adobe: { domain: "adobe.com", names: ["adobe"] },
  canva: { domain: "canva.com", names: ["canva"] },
  notion: { domain: "notion.so", names: ["notion"] },
};
function mapSupportedServices(rows) {
  const candidates = rows.map((row) => {
    const normalized = String(row.service_name || "").trim().toLowerCase();
    const match = Object.entries(providers).find(([, provider]) => provider.names.some((name) => normalized.includes(name)));
    return match ? { id: Number(row.id), service_name: row.service_name, provider: match[0], domain: match[1].domain } : null;
  }).filter(Boolean);
  const counts = new Map();
  candidates.forEach(({ provider }) => counts.set(provider, (counts.get(provider) || 0) + 1));
  // A domain visit cannot distinguish multiple subscriptions for the same service.
  // Leave those subscriptions unclassified instead of attributing use incorrectly.
  return candidates.filter(({ provider }) => counts.get(provider) === 1);
}
const extensionAuth = async (req, res, next) => {
  if (req.user?.usage_extension !== true) return res.status(403).json({ error: "A connected SubSense usage tracker is required." });
  try {
    const [rows] = await db.query("SELECT id FROM subscription_usage_tracking WHERE user_id = ? AND source = 'browser_extension' AND connection_token_id = ? LIMIT 1", [req.user.id, req.user.jti]);
    if (!rows.length) return res.status(403).json({ error: "This extension connection has been disconnected. Connect again from Analytics." });
    return next();
  } catch (error) { return res.status(500).json({ error: "Unable to verify usage tracker connection." }); }
};
const validProviderDomain = (provider, domain) => {
  const expected = providers[provider]?.domain;
  const value = String(domain || "").toLowerCase().replace(/\.$/, "");
  return Boolean(expected && (value === expected || value.endsWith(`.${expected}`)));
};

router.get("/analytics", authMiddleware, async (req, res) => {
  if (req.user.usage_extension) return res.status(403).json({ error: "Sign in to SubSense AI to view billing analytics." });
  try { return res.json(await service.getAnalytics(req.user.id, req.query.period)); }
  catch (error) { console.error("[usageRoutes] Analytics query failed:", error.message); return res.status(500).json({ error: "Unable to load subscription usage analytics." }); }
});

function validIsoDate(value) {
  if (value === null || value === "") return true;
  if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value && value <= new Date().toISOString().slice(0, 10);
}

async function saveManualUsage(req, res) {
  if (req.user.usage_extension) return res.status(403).json({ error: "Manual usage updates require your signed-in SubSense account." });
  const subscriptionId = /^\d+$/.test(String(req.body?.subscription_id ?? req.params?.id))
    ? Number(req.body?.subscription_id ?? req.params?.id) : 0;
  const usageDays = Number(req.body?.usage_days);
  const lastUsedDate = req.body?.last_used_date || null;
  const periodStart = new Date(Date.now() - 29 * 86400000).toISOString().slice(0, 10);
  if (!subscriptionId || !Number.isInteger(usageDays) || usageDays < 0 || usageDays > 30 || !validIsoDate(lastUsedDate) || (usageDays > 0 && (!lastUsedDate || lastUsedDate < periodStart))) {
    return res.status(400).json({ error: "Choose a subscription, enter 0–30 usage days, and provide a valid last used date when usage days are above zero." });
  }
  try {
    const [owned] = await db.query("SELECT id FROM subscriptions WHERE id = ? AND user_id = ? LIMIT 1", [subscriptionId, req.user.id]);
    if (!owned.length) return res.status(404).json({ error: "Subscription not found." });
    await db.query(
      `INSERT INTO subscription_usage_tracking
        (user_id, subscription_id, source, enabled, manual_usage_days, manual_last_used_date, manual_updated_at)
       VALUES (?, ?, 'manual', 1, ?, ?, UTC_TIMESTAMP())
       ON DUPLICATE KEY UPDATE enabled = 1, manual_usage_days = VALUES(manual_usage_days),
         manual_last_used_date = VALUES(manual_last_used_date), manual_updated_at = UTC_TIMESTAMP()`,
      [req.user.id, subscriptionId, usageDays, lastUsedDate]
    );
    return res.json({ success: true, subscription_id: subscriptionId, usage_days: usageDays, last_used_date: lastUsedDate, tracking_method: "manual" });
  } catch (error) {
    console.error("[usageRoutes] Manual usage save failed:", error.message);
    return res.status(500).json({ error: "Unable to save manual usage data." });
  }
}

router.post("/manual", authMiddleware, writeLimiter, saveManualUsage);
router.put("/:id", authMiddleware, writeLimiter, saveManualUsage);

router.post("/connect", authMiddleware, writeLimiter, async (req, res) => {
  if (req.user.usage_extension) return res.status(403).json({ error: "Reconnect from the signed-in SubSense Analytics page." });
  if (req.body?.consent !== true) return res.status(400).json({ error: "Explicit consent is required to enable automatic usage tracking." });
  try {
    const [rows] = await db.query("SELECT id, service_name, status FROM subscriptions WHERE user_id = ? AND status = 'active' ORDER BY service_name", [req.user.id]);
    const supported = mapSupportedServices(rows);
    if (!supported.length) return res.status(422).json({ error: "No active subscriptions match a currently supported automatic tracking service. Add a supported service first; no usage will be fabricated." });
    const tokenId = randomUUID();
    const token = jwt.sign({ id: req.user.id, usage_extension: true }, process.env.JWT_SECRET, { expiresIn: "90d", issuer: "subsense-usage-extension", jwtid: tokenId });
    await db.query("UPDATE subscription_usage_tracking SET enabled = 1, enabled_since = COALESCE(enabled_since, UTC_TIMESTAMP()), connection_token_id = ? WHERE user_id = ? AND source = 'browser_extension'", [tokenId, req.user.id]);
    for (const item of supported) await db.query(
      `INSERT INTO subscription_usage_tracking (user_id, subscription_id, source, enabled, enabled_since, connection_token_id)
       VALUES (?, ?, 'browser_extension', 1, UTC_TIMESTAMP(), ?)
       ON DUPLICATE KEY UPDATE enabled = 1, enabled_since = COALESCE(enabled_since, UTC_TIMESTAMP()), connection_token_id = VALUES(connection_token_id)`, [req.user.id, item.id, tokenId]
    );
    return res.status(201).json({ token, tracking_status: "active", services: supported, expires_in_days: 90, privacy: "Only active time on listed supported services is counted. Page content, URLs, messages, and unrelated browsing are never collected." });
  } catch (error) { console.error("[usageRoutes] Connect failed:", error.message); return res.status(500).json({ error: "Unable to connect the usage tracker." }); }
});

router.get("/status", authMiddleware, async (req, res) => {
  try {
    const [rows] = await db.query(
      `SELECT t.id, t.enabled, t.last_seen_at, s.service_name
       FROM subscription_usage_tracking t
       INNER JOIN subscriptions s ON s.id = t.subscription_id AND s.user_id = t.user_id
       WHERE t.user_id = ? AND t.source = 'browser_extension' AND s.status = 'active'${req.user.usage_extension ? " AND t.connection_token_id = ?" : ""}`,
      req.user.usage_extension ? [req.user.id, req.user.jti] : [req.user.id]
    );
    const supportedIds = new Set(mapSupportedServices(rows).map((row) => row.id));
    const supported = rows.filter((row) => supportedIds.has(Number(row.id)));
    const enabledRows = supported.filter((row) => Number(row.enabled) === 1);
    let coverageDays = 0;
    if (enabledRows.length) {
      const ids = enabledRows.map((row) => row.id);
      const [coverageRows] = await db.query(
        `SELECT tracking_id, COUNT(DISTINCT coverage_date) AS coverage_days
         FROM subscription_usage_coverage
         WHERE user_id = ? AND tracking_id IN (?) AND coverage_date BETWEEN UTC_DATE() - INTERVAL 29 DAY AND UTC_DATE()
         GROUP BY tracking_id`, [req.user.id, ids]
      );
      const coverageByTracking = new Map(coverageRows.map((row) => [Number(row.tracking_id), Number(row.coverage_days)]));
      coverageDays = Math.min(...ids.map((id) => coverageByTracking.get(Number(id)) || 0));
    }
    const status = !supported.length ? "not_connected" : !enabledRows.length ? "paused" : coverageDays < 30 ? "insufficient_data" : "active";
    const lastSeen = supported.map((row) => row.last_seen_at).filter(Boolean).sort((a, b) => new Date(b) - new Date(a))[0] || null;
    return res.json({ status, service_count: supported.length, last_seen_at: lastSeen, coverage_days: coverageDays });
  } catch (error) { console.error("[usageRoutes] Status failed:", error.message); return res.status(500).json({ error: "Unable to load usage tracker status." }); }
});

router.post("/heartbeat", authMiddleware, extensionAuth, writeLimiter, async (req, res) => {
  try {
    const [trackingRows] = await db.query(
      `SELECT t.id, s.service_name FROM subscription_usage_tracking t
       INNER JOIN subscriptions s ON s.id = t.subscription_id AND s.user_id = t.user_id
       WHERE t.user_id = ? AND t.source = 'browser_extension' AND t.enabled = 1 AND t.connection_token_id = ? AND s.status = 'active'`, [req.user.id, req.user.jti]
    );
    const supportedIds = new Set(mapSupportedServices(trackingRows).map((row) => row.id));
    const supportedRows = trackingRows.filter((row) => supportedIds.has(Number(row.id)));
    for (const row of supportedRows) await db.query(
      "INSERT IGNORE INTO subscription_usage_coverage (tracking_id, user_id, coverage_date) VALUES (?, ?, UTC_DATE())", [row.id, req.user.id]
    );
    if (supportedRows.length) await db.query("UPDATE subscription_usage_tracking SET last_seen_at = UTC_TIMESTAMP() WHERE id IN (?) AND user_id = ? AND connection_token_id = ?", [supportedRows.map((row) => row.id), req.user.id, req.user.jti]);
    return res.json({ success: true });
  } catch (error) { console.error("[usageRoutes] Heartbeat failed:", error.message); return res.status(500).json({ error: "Unable to update tracker coverage." }); }
});

router.get("/extension-services", authMiddleware, extensionAuth, async (req, res) => {
  try {
    const [connectionRows] = await db.query("SELECT COUNT(*) AS count, MAX(enabled) AS enabled FROM subscription_usage_tracking WHERE user_id = ? AND source = 'browser_extension' AND connection_token_id = ?", [req.user.id, req.user.jti]);
    if (!Number(connectionRows[0]?.count)) return res.status(403).json({ error: "This extension connection has been disconnected. Connect again from Analytics." });
    const enabled = Number(connectionRows[0]?.enabled) === 1 ? 1 : 0;
    const [rows] = await db.query(
      `SELECT s.id, s.service_name FROM subscriptions s
       WHERE s.user_id = ? AND s.status = 'active'`, [req.user.id]
    );
    const services = mapSupportedServices(rows);
    for (const item of services) await db.query(
      `INSERT INTO subscription_usage_tracking (user_id, subscription_id, source, enabled, enabled_since, connection_token_id)
       VALUES (?, ?, 'browser_extension', ?, IF(? = 1, UTC_TIMESTAMP(), NULL), ?)
       ON DUPLICATE KEY UPDATE id = id`, [req.user.id, item.id, enabled, enabled, req.user.jti]
    );
    return res.json({ services });
  } catch (error) { console.error("[usageRoutes] Extension service list failed:", error.message); return res.status(500).json({ error: "Unable to load supported services." }); }
});

router.post("/events", authMiddleware, extensionAuth, writeLimiter, async (req, res) => {
  const { subscription_id: rawId, provider, domain, active_minutes: rawMinutes, event_id: eventKey } = req.body || {};
  const subscriptionId = /^\d+$/.test(String(rawId)) ? Number(rawId) : 0;
  const minutes = Number(rawMinutes);
  if (!subscriptionId || !validProviderDomain(provider, domain) || !Number.isInteger(minutes) || minutes < 1 || minutes > 5 || typeof eventKey !== "string" || !/^[a-f0-9-]{20,80}$/i.test(eventKey)) {
    return res.status(400).json({ error: "Usage event is invalid." });
  }
  try {
    const [trackingRows] = await db.query(
      `SELECT t.id FROM subscription_usage_tracking t
       INNER JOIN subscriptions s ON s.id = t.subscription_id AND s.user_id = t.user_id
       WHERE t.user_id = ? AND t.subscription_id = ? AND t.source = 'browser_extension' AND t.enabled = 1 AND t.connection_token_id = ? AND s.status = 'active' LIMIT 1`,
      [req.user.id, subscriptionId, req.user.jti]
    );
    if (!trackingRows.length) return res.status(404).json({ error: "No active tracker is connected to this subscription." });
    const [subscriptionRows] = await db.query("SELECT id, service_name FROM subscriptions WHERE user_id = ? AND status = 'active'", [req.user.id]);
    const providerSubscription = mapSupportedServices(subscriptionRows).find((item) => item.id === subscriptionId);
    if (!providerSubscription || providerSubscription.provider !== provider || !validProviderDomain(provider, domain)) return res.status(400).json({ error: "The selected service does not match a uniquely trackable subscription." });
    const [result] = await db.query(
      `INSERT IGNORE INTO subscription_usage_events (tracking_id, user_id, activity_date, active_minutes, domain, event_key)
       VALUES (?, ?, UTC_DATE(), ?, ?, ?)`, [trackingRows[0].id, req.user.id, minutes, providers[provider].domain, eventKey]
    );
    if (result.affectedRows) await db.query("UPDATE subscription_usage_tracking SET last_seen_at = UTC_TIMESTAMP(), active_minutes = active_minutes + ? WHERE id = ? AND user_id = ? AND connection_token_id = ?", [minutes, trackingRows[0].id, req.user.id, req.user.jti]);
    return res.status(result.affectedRows ? 201 : 200).json({ success: true, duplicate: !result.affectedRows });
  } catch (error) { console.error("[usageRoutes] Event failed:", error.message); return res.status(500).json({ error: "Unable to record automatic usage." }); }
});

router.post("/pause", authMiddleware, async (req, res) => {
  await db.query(`UPDATE subscription_usage_tracking SET enabled = 0, enabled_since = NULL WHERE user_id = ? AND source = 'browser_extension'${req.user.usage_extension ? " AND connection_token_id = ?" : ""}`, req.user.usage_extension ? [req.user.id, req.user.jti] : [req.user.id]);
  return res.json({ status: "paused" });
});
router.post("/resume", authMiddleware, async (req, res) => {
  await db.query(`UPDATE subscription_usage_tracking SET enabled = 1, enabled_since = UTC_TIMESTAMP() WHERE user_id = ? AND source = 'browser_extension'${req.user.usage_extension ? " AND connection_token_id = ?" : ""}`, req.user.usage_extension ? [req.user.id, req.user.jti] : [req.user.id]);
  return res.json({ status: "active" });
});
router.delete("/disconnect", authMiddleware, async (req, res) => {
  await db.query("DELETE FROM subscription_usage_tracking WHERE user_id = ? AND source = 'browser_extension'", [req.user.id]);
  return res.json({ status: "not_connected" });
});
router.delete("/:id", authMiddleware, async (req, res) => {
  if (req.user.usage_extension) return res.status(403).json({ error: "Manual usage records require your signed-in SubSense account." });
  const subscriptionId = /^\d+$/.test(String(req.params.id)) ? Number(req.params.id) : 0;
  if (!subscriptionId) return res.status(400).json({ error: "A valid subscription ID is required." });
  const [result] = await db.query("DELETE FROM subscription_usage_tracking WHERE user_id = ? AND subscription_id = ? AND source = 'manual'", [req.user.id, subscriptionId]);
  return result.affectedRows ? res.json({ success: true }) : res.status(404).json({ error: "Manual usage record not found." });
});

module.exports = router;
