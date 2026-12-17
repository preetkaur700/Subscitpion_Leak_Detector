const express = require("express");
const jwt = require("jsonwebtoken");
const { pool: db } = require("../config/db");
const { encrypt } = require("../utils/encryption");
const { createOAuthClient } = require("../config/googleOAuth");
const { getConnectedGmailEmail, handleGmailOAuthConnection } = require("../services/gmailServices");
const { syncUser, syncConnection, syncGmailHistory } = require("../services/gmailSyncService");
const { getNextSyncTimeForUser, getBackgroundSyncTelemetry } = require("../services/gmailBackgroundSync");
const authMiddleware = require("../middleware/middleware");
const rateLimit = require("express-rate-limit");
const crypto = require("crypto");
const { OAuth2Client } = require("google-auth-library");

const googleAuthClient = new OAuth2Client();

const router = express.Router();
const FRONTEND_URL = process.env.FRONTEND_URL || "http://localhost:5173";
const GMAIL_SCOPES = ["https://www.googleapis.com/auth/gmail.readonly"];
const GMAIL_CALLBACK_URL = process.env.GOOGLE_GMAIL_CALLBACK_URL || process.env.GOOGLE_CALLBACK_URL;

const gmailSyncLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: Number(process.env.GMAIL_SYNC_RATE_LIMIT || 10),
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: "Sync in progress or rate limit exceeded. Please wait a few minutes before syncing again." }
});

router.get("/status", authMiddleware, async (req, res) => {
  try {
    const [users] = await db.query(
      `SELECT refresh_token_encrypted, gmail_last_synced_at, gmail_email,
              gmail_sync_status, gmail_last_error
       FROM users
       WHERE id = ?`,
      [req.user.id]
    );
    const user = users[0];

    const [connections] = await db.query(
      `SELECT id, email, is_active, sync_status, last_synced_at, last_error
       FROM gmail_connections
       WHERE user_id = ?
       ORDER BY is_active DESC, (LOWER(email) = LOWER(?)) DESC, updated_at DESC, id DESC`,
      [req.user.id, user?.gmail_email || ""]
    );

    let activeConn = connections.find((c) => Boolean(c.is_active) && c.sync_status !== "disconnected");
    if (!activeConn && connections.length > 0) {
      const candidate = connections.find((c) => c.sync_status !== "disconnected");
      if (candidate) {
        await db.query("UPDATE gmail_connections SET is_active = 1 WHERE id = ?", [candidate.id]);
        candidate.is_active = 1;
        activeConn = candidate;
      }
    }

    const isConnected = Boolean(
      (activeConn && activeConn.sync_status !== "disconnected") ||
      (user?.refresh_token_encrypted && user?.gmail_sync_status !== "disconnected")
    );
    const intervalMinutes = Number(process.env.GMAIL_SYNC_INTERVAL_MINUTES || 60);

    res.json({
      connected: isConnected,
      connectionId: isConnected && activeConn?.id ? activeConn.id : null,
      email: isConnected ? (activeConn?.email || user?.gmail_email || null) : null,
      provider: "google",
      status: activeConn ? (activeConn.sync_status || "connected") : (isConnected ? "connected" : "disconnected"),
      last_synced_at: activeConn?.last_synced_at || user?.gmail_last_synced_at || connections[0]?.last_synced_at || null,
      next_sync_at: isConnected ? getNextSyncTimeForUser(activeConn || user) : null,
      sync_status: activeConn?.sync_status || user?.gmail_sync_status || (isConnected ? "active" : "idle"),
      sync_interval_minutes: intervalMinutes,
      gmail_email: isConnected ? (activeConn?.email || user?.gmail_email || null) : null,
      active_account: isConnected ? (activeConn?.email || user?.gmail_email || null) : null,
      last_error: activeConn?.last_error || user?.gmail_last_error || null,
      accounts: connections.map((c) => ({
        id: c.id,
        email: c.email,
        is_active: Boolean(c.is_active),
        sync_status: c.sync_status,
        last_synced_at: c.last_synced_at,
        last_error: c.last_error,
      })),
    });
  } catch (error) {
    console.error("Failed to check Gmail status:", error.message);
    res.status(500).json({ error: "Unable to check Gmail connection." });
  }
});

router.get("/accounts", authMiddleware, async (req, res) => {
  try {
    const [connections] = await db.query(
      `SELECT id, email, is_active, sync_status, last_synced_at, last_error
       FROM gmail_connections
       WHERE user_id = ?
       ORDER BY is_active DESC, updated_at DESC`,
      [req.user.id]
    );
    res.json({ accounts: connections });
  } catch (error) {
    console.error("Failed to fetch accounts:", error.message);
    res.status(500).json({ error: "Failed to fetch accounts." });
  }
});

router.post("/select-account", authMiddleware, async (req, res) => {
  try {
    const { email, connectionId, connection_id } = req.body;
    const targetId = connectionId || connection_id;
    if (!email && !targetId) {
      return res.status(400).json({ error: "Email or connectionId is required." });
    }

    const [connections] = await db.query(
      "SELECT id, email, refresh_token_encrypted, last_synced_at, sync_status FROM gmail_connections WHERE user_id = ? AND (LOWER(email) = LOWER(?) OR id = ?) AND (sync_status IS NULL OR sync_status != 'disconnected')",
      [req.user.id, email || null, targetId || null]
    );

    if (!connections.length) {
      return res.status(404).json({ error: "Connected Gmail account not found for this user." });
    }

    const selected = connections[0];
    await db.query("UPDATE gmail_connections SET is_active = 0 WHERE user_id = ?", [req.user.id]);
    await db.query("UPDATE gmail_connections SET is_active = 1 WHERE id = ?", [selected.id]);

    await db.query(
      `UPDATE users
       SET refresh_token_encrypted = ?,
           gmail_email = ?,
           gmail_last_synced_at = ?,
           gmail_sync_status = ?
       WHERE id = ?`,
      [selected.refresh_token_encrypted, selected.email, selected.last_synced_at, selected.sync_status || "active", req.user.id]
    );

    res.json({ success: true, connectionId: selected.id, active_account: selected.email });
  } catch (error) {
    console.error("Failed to select account:", error);
    res.status(500).json({ error: "Failed to switch Gmail account." });
  }
});

router.post("/disconnect", authMiddleware, async (req, res) => {
  try {
    const accountToDisconnect = req.body?.email;
    const connectionIdToDisconnect = req.body?.connectionId || req.body?.connection_id;

    if (connectionIdToDisconnect) {
      await db.query(
        `UPDATE gmail_connections
         SET is_active = 0, sync_status = 'disconnected', refresh_token_encrypted = NULL
         WHERE user_id = ? AND id = ?`,
        [req.user.id, connectionIdToDisconnect]
      );
    } else if (accountToDisconnect) {
      await db.query(
        `UPDATE gmail_connections
         SET is_active = 0, sync_status = 'disconnected', refresh_token_encrypted = NULL
         WHERE user_id = ? AND email = ?`,
        [req.user.id, accountToDisconnect]
      );
    } else {
      await db.query(
        `UPDATE gmail_connections
         SET is_active = 0, sync_status = 'disconnected', refresh_token_encrypted = NULL
         WHERE user_id = ?`,
        [req.user.id]
      );
    }

    // Check if any active connections remain for this user
    const [remainingActive] = await db.query(
      "SELECT id, email, refresh_token_encrypted, last_synced_at, sync_status FROM gmail_connections WHERE user_id = ? AND sync_status <> 'disconnected' AND is_active = 1 LIMIT 1",
      [req.user.id]
    );

    if (remainingActive.length > 0) {
      const nextActive = remainingActive[0];
      await db.query(
        `UPDATE users
        SET refresh_token_encrypted = ?,
            gmail_email = ?,
            gmail_last_synced_at = ?,
            gmail_sync_status = ?
        WHERE id = ?`,
        [nextActive.refresh_token_encrypted, nextActive.email, nextActive.last_synced_at, nextActive.sync_status || "active", req.user.id]
      );
    } else {
      await db.query(
        `UPDATE users
         SET refresh_token_encrypted = NULL,
             gmail_email = NULL,
             gmail_sync_status = 'disconnected',
             gmail_last_error = NULL
         WHERE id = ?`,
        [req.user.id]
      );
    }

    res.json({ message: "Gmail disconnected. Previously scanned payment data was kept safely." });
  } catch (error) {
    console.error("Failed to disconnect Gmail:", error.message);
    res.status(500).json({ error: "Unable to disconnect Gmail." });
  }
});

const { createOAuthState, validateOAuthState } = require("../utils/oauthStateManager");

router.get("/connect", authMiddleware, (req, res) => {
  const needsRenewedConsent = req.query.reconnect === "true" || req.query.consent === "true";
  let prompt = req.query.prompt;
  if (!prompt) {
    prompt = "consent select_account";
  }

  const state = createOAuthState(res, { id: req.user.id, purpose: "gmail_connect", redirectUri: GMAIL_CALLBACK_URL });

  const authorizationUrl = createOAuthClient(GMAIL_CALLBACK_URL).generateAuthUrl({
    access_type: "offline",
    scope: GMAIL_SCOPES,
    prompt,
    state,
  });
  res.json({ authorizationUrl, prompt });
});

router.get(["/callback", "/connect/callback"], async (req, res) => {
  const validation = validateOAuthState(req, res, "/connect-gmail");
  if (!validation.valid) {
    return res.redirect(validation.errorRedirectUrl);
  }

  const { code, state } = validation;

  try {
    if (state.purpose !== "gmail_connect") {
      console.error("[OAuth Safe Diagnostic] Invalid OAuth state purpose:", state.purpose);
      return res.redirect(`${FRONTEND_URL}/connect-gmail?error=invalid_oauth_callback`);
    }

    const redirectUri = state.redirectUri || GMAIL_CALLBACK_URL;
    await handleGmailOAuthConnection(code, state.id, redirectUri);
    return res.redirect(`${FRONTEND_URL}/gmail-connected`);
  } catch (error) {
    const errorDetails = error.response?.data?.error_description || error.message;
    console.error(`[OAuth Safe Diagnostic] Gmail connection failed: ${errorDetails} (code: ${error.code || error.response?.data?.error || "unknown"})`);
    if (error.code === "CONSENT_REQUIRED") {
      return res.redirect(`${FRONTEND_URL}/connect-gmail?error=consent_required&reconnect=true`);
    }
    res.redirect(`${FRONTEND_URL}/connect-gmail?error=gmail_connection_failed`);
  }
});

router.post("/sync", authMiddleware, gmailSyncLimiter, async (req, res) => {
  try {
    const connectionId = req.body?.connectionId || req.body?.connection_id;
    const account = req.body?.account || req.body?.email;
    const reprocess = Boolean(req.body?.reprocess);
    const onlyNew = req.body?.onlyNew !== undefined ? Boolean(req.body.onlyNew) : !reprocess;
    const maxResults = Number(req.body?.maxResults) || (reprocess ? 150 : 100);

    const result = await syncUser(req.user.id, {
      connectionId,
      account,
      onlyNew,
      reprocess,
      maxResults,
    });

    if (!result.success) {
      const statusCode =
        result.code === "RATE_LIMITED"
          ? 429
          : result.code === "NOT_CONNECTED"
          ? 409
          : result.code === "AUTH_EXPIRED"
          ? 400
          : result.code === "FORBIDDEN"
          ? 403
          : result.code === "CONNECTION_NOT_FOUND"
          ? 404
          : 500;

      if (result.code === "RATE_LIMITED" && result.retry_after_seconds) {
        res.setHeader("Retry-After", String(result.retry_after_seconds));
      }

      return res.status(statusCode).json({
        success: false,
        error: result.message,
        message: result.message,
        code: result.code,
        retry_after_seconds: result.retry_after_seconds || undefined,
        connection_id: result.connection_id || connectionId || null,
        email: result.email || null,
        results: result.results || null,
      });
    }

    return res.json(result);
  } catch (error) {
    console.error("Payment sync failed:", error.message);
    res.status(500).json({ success: false, error: "Failed to scan Gmail payments." });
  }
});

const {
  getPubSubConfig,
  getPubSubPushEndpoint,
  getPublicBackendUrl,
} = require("../utils/pubsubConfig");

// Memory cache for recently processed Pub/Sub message IDs (prevents duplicate processing on at-least-once delivery)
const recentPubSubMessageIds = new Map();
setInterval(() => {
  const now = Date.now();
  for (const [msgId, expiresAt] of recentPubSubMessageIds.entries()) {
    if (now > expiresAt) {
      recentPubSubMessageIds.delete(msgId);
    }
  }
}, 5 * 60 * 1000).unref();

/**
 * Constant-time safe string comparison for verification tokens.
 */
function safeTokenCompare(provided, expected) {
  if (typeof provided !== "string" || typeof expected !== "string") return false;
  const bufA = Buffer.from(provided);
  const bufB = Buffer.from(expected);
  if (bufA.length === 0 || bufB.length === 0 || bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Authenticates incoming Google Cloud Pub/Sub push requests.
 * Supports both shared verification token (via query, header, or Bearer)
 * and Google-signed OIDC ID tokens (issued by accounts.google.com).
 *
 * Security rule:
 * If the backend is exposed via a public URL (ngrok, tunnel, or production),
 * unauthenticated requests are STRICTLY rejected with 401.
 */
async function authenticatePubSubRequest(req) {
  const expectedToken = (process.env.PUBSUB_VERIFICATION_TOKEN || process.env.GOOGLE_PUBSUB_VERIFICATION_TOKEN || "").trim();
  const bearer = req.headers.authorization?.replace(/^Bearer\s+/i, "")?.trim();
  const headerToken = (req.headers["x-pubsub-token"] || req.headers["x-goog-channel-token"])?.trim();
  const queryToken = req.query?.token?.trim();

  // 1. Shared secret token verification (configured in deployment)
  if (expectedToken) {
    const isMatch =
      safeTokenCompare(bearer, expectedToken) ||
      safeTokenCompare(headerToken, expectedToken) ||
      safeTokenCompare(queryToken, expectedToken);

    if (isMatch) {
      return { authenticated: true, method: "shared_token" };
    }
  }

  // 2. Google-signed OIDC ID Token verification (Google Cloud Pub/Sub service account authentication)
  if (bearer && bearer.split(".").length === 3) {
    try {
      const publicUrl = getPublicBackendUrl();
      const expectedAudience = (process.env.PUBSUB_AUDIENCE || publicUrl || "").trim();
      const verifyOptions = { idToken: bearer };
      if (expectedAudience) {
        verifyOptions.audience = expectedAudience;
      }
      const ticket = await googleAuthClient.verifyIdToken(verifyOptions);
      const payload = ticket.getPayload();
      const iss = payload?.iss;
      if (iss === "https://accounts.google.com" || iss === "accounts.google.com") {
        return { authenticated: true, method: "google_oidc", payload };
      }
    } catch (err) {
      // Not a valid Google-signed OIDC token or verification error
    }
  }

  // 3. Fallback for offline local dev ONLY when NOT exposed via public URL / ngrok
  const publicUrl = getPublicBackendUrl();
  if (!expectedToken && process.env.NODE_ENV !== "production" && !publicUrl) {
    return { authenticated: true, method: "unrestricted_local_dev" };
  }

  return { authenticated: false };
}

/**
 * POST /api/gmail/push & POST /api/gmail/webhook
 * Receives incoming Google Cloud Pub/Sub push notifications for new email events.
 */
async function handlePubSubPush(req, res) {
  // 1. Verify Pub/Sub request authentication (shared secret or Google OIDC)
  const authResult = await authenticatePubSubRequest(req);
  if (!authResult.authenticated) {
    console.warn(`[gmailRoutes] Unauthorized Pub/Sub push request rejected from ${req.ip || "unknown"}.`);
    return res.status(401).json({ error: "Unauthorized Pub/Sub token" });
  }

  // 2. Validate envelope
  const message = req.body?.message;
  if (!message || typeof message !== "object" || !message.data || typeof message.data !== "string") {
    return res.status(400).json({ error: "Missing Pub/Sub message envelope" });
  }

  // Deduplicate by messageId (Pub/Sub at-least-once delivery guarantee)
  if (message.messageId && typeof message.messageId === "string") {
    if (recentPubSubMessageIds.has(message.messageId)) {
      console.log(`[gmailRoutes] Duplicate Pub/Sub messageId ${message.messageId}; acknowledged.`);
      return res.status(200).json({ status: "acknowledged_duplicate_message", messageId: message.messageId });
    }
    recentPubSubMessageIds.set(message.messageId, Date.now() + 10 * 60 * 1000);
  }

  let payload;
  try {
    const decoded = Buffer.from(message.data.trim(), "base64").toString("utf-8");
    payload = JSON.parse(decoded);
  } catch (err) {
    console.error("[gmailRoutes] Failed to parse Pub/Sub envelope:", err.message);
    return res.status(400).json({ error: "Invalid Pub/Sub JSON payload" });
  }

  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    console.error("[gmailRoutes] Failed to parse Pub/Sub envelope: payload is not a valid JSON object");
    return res.status(400).json({ error: "Invalid Pub/Sub JSON payload" });
  }

  const emailAddress = typeof payload.emailAddress === "string" ? payload.emailAddress.trim().toLowerCase() : null;
  const historyId = payload.historyId;

  if (!emailAddress) {
    console.warn("[gmailRoutes] Pub/Sub message missing emailAddress:", payload);
    return res.status(200).json({ status: "acknowledged_no_email" });
  }

  // 3. Find matching active connection with retryable database error handling
  let conns;
  try {
    [conns] = await db.query(
      `SELECT id, user_id, email, history_id, sync_status
       FROM gmail_connections
       WHERE LOWER(email) = ? AND is_active = 1
       ORDER BY (sync_status = 'active') DESC, updated_at DESC, id DESC
       LIMIT 1`,
      [emailAddress]
    );
  } catch (dbErr) {
    console.error(`[gmailRoutes] Database error during Pub/Sub connection lookup for ${emailAddress}:`, dbErr.message);
    // Return HTTP 500 so Pub/Sub retries transient database failures
    return res.status(500).json({ error: "Internal database error during connection lookup" });
  }

  if (!conns || conns.length === 0) {
    console.log(`[gmailRoutes] No active connection for push notification (${emailAddress}); acknowledging.`);
    return res.status(200).json({ status: "acknowledged_no_active_connection" });
  }

  const conn = conns[0];
  console.log(`[gmailRoutes] Received Gmail push for ${conn.email} (historyId: ${historyId})`);

  // 4. Synchronize history while preserving appropriate HTTP status and retry behavior for transient errors
  try {
    const syncRes = await syncGmailHistory(conn.id, historyId);
    console.log(`[gmailRoutes] Push history sync finished for ${conn.email}:`, syncRes);

    if (syncRes.skipped) {
      return res.status(200).json({
        status: "acknowledged_skipped",
        email: emailAddress,
        historyId,
        message: syncRes.message || "History ID already processed; skipped.",
      });
    }

    if (syncRes.success) {
      return res.status(200).json({
        status: "acknowledged",
        email: emailAddress,
        historyId,
        new_payments: syncRes.new_payments || 0,
      });
    }

    // Work failed. Determine whether it is transient (retryable) or permanent:
    if (syncRes.code === "RATE_LIMITED") {
      if (syncRes.retry_after_seconds) {
        res.setHeader("Retry-After", String(syncRes.retry_after_seconds));
      }
      return res.status(429).json({
        error: syncRes.message || "Rate limit reached; retry later",
        retry_after_seconds: syncRes.retry_after_seconds,
      });
    }

    if (syncRes.code === "NETWORK_ERROR" || syncRes.code === "SYNC_ERROR") {
      // Return 500 so Pub/Sub retries transient network or sync failures
      return res.status(500).json({
        error: syncRes.message || "Transient sync failure; retrying",
      });
    }

    // Unrecoverable errors (e.g. AUTH_EXPIRED, NOT_CONNECTED) should be acknowledged
    // to prevent endless Pub/Sub loops until the user explicitly re-authenticates in the UI
    return res.status(200).json({
      status: "acknowledged_permanent_failure",
      code: syncRes.code,
      message: syncRes.message,
    });
  } catch (err) {
    console.error(`[gmailRoutes] Error during push history sync for ${conn.email}:`, err.message);
    return res.status(500).json({ error: "Failed to process push notification; retrying" });
  }
}

router.post("/push", handlePubSubPush);
router.post("/webhook", handlePubSubPush);

/**
 * GET /api/gmail/pubsub-config
 * Diagnostic endpoint returning the active Pub/Sub webhook configuration and gcloud setup commands.
 */
router.get("/pubsub-config", (req, res) => {
  const config = getPubSubConfig();
  res.json(config);
});

/**
 * GET /api/gmail/worker-status
 * Health and telemetry endpoint for the multi-inbox background sync worker.
 */
router.get("/worker-status", authMiddleware, (req, res) => {
  try {
    const telemetry = getBackgroundSyncTelemetry();
    res.json({
      status: "online",
      telemetry,
    });
  } catch (err) {
    res.status(500).json({ error: "Failed to fetch worker status", message: err.message });
  }
});

module.exports = router;
