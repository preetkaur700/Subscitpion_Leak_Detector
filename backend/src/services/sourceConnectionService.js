const { pool: db } = require("../config/db");
const { getSourceAdapter } = require("./sourceAdapters");
const { ingestSubscription } = require("./subscriptionService");

/**
 * Source Connection Service (Phase 3 Multi-Source Production Integrations)
 *
 * Coordinates source connection statuses, official external API verification,
 * deduplication, and synchronization tracking for:
 * - Gmail
 * - Google Play
 * - Apple App Store
 * - Manual
 *
 * STRICT HONESTY & ZERO FAKE DATA:
 * - Never invents subscriptions or fake connections.
 * - If credentials are missing, explicitly reports 'not_configured'.
 * - If credentials exist but user has not connected, reports 'not_connected'.
 * - Reports 'connected' only when valid integration & verified subscription/connection exists.
 * - Reports 'error' when external authentication or verification fails.
 */

/**
 * Returns dynamic connection status and subscription counts for all supported sources for a user.
 *
 * @param {number|string} userId
 * @returns {Promise<Array<object>>}
 */
async function getSourceStatuses(userId) {
  // 1. Fetch count of active subscriptions per source for this user
  const [countsRows] = await db.query(
    `SELECT source, COUNT(*) as count
     FROM payments
     WHERE user_id = ? AND ignored_at IS NULL AND payment_type = 'subscription' AND payment_status = 'completed'
     GROUP BY source`,
    [userId]
  );
  const countMap = {};
  countsRows.forEach((r) => {
    countMap[r.source] = Number(r.count) || 0;
  });

  // 2. Fetch stored source connection records for this user
  const [connections] = await db.query(
    `SELECT source, status, account_identifier, last_synced_at, last_error
     FROM source_connections
     WHERE user_id = ?`,
    [userId]
  );
  const connMap = {};
  connections.forEach((c) => {
    connMap[c.source] = c;
  });

  // 3. Inspect Gmail connection from gmail_connections table
  let gmailConn = null;
  const isGmailConfigured = Boolean(process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET);
  try {
    const [gmailRows] = await db.query(
      `SELECT email, is_active, sync_status, last_synced_at, last_error
       FROM gmail_connections
       WHERE user_id = ? AND is_active = 1
       LIMIT 1`,
      [userId]
    );
    if (gmailRows.length > 0) {
      gmailConn = gmailRows[0];
    }
  } catch (err) {
    console.warn("[sourceConnectionService] Error querying gmail_connections:", err.message);
  }

  // Evaluate Gmail status
  let gmailStatus = "not_connected";
  if (!isGmailConfigured) {
    gmailStatus = "not_configured";
  } else if (gmailConn) {
    if (gmailConn.sync_status === "auth_expired" || gmailConn.sync_status === "error") {
      gmailStatus = "error";
    } else {
      gmailStatus = "connected";
    }
  }

  const gmailResult = {
    source: "gmail",
    name: "Gmail",
    display_title: "Gmail Subscription Scanner",
    status: gmailStatus,
    configured: isGmailConfigured,
    connected: gmailStatus === "connected",
    account_identifier: gmailConn?.email || null,
    last_synced_at: gmailConn?.last_synced_at || null,
    active_subscriptions_count: countMap["gmail"] || 0,
    last_error: gmailConn?.last_error || null,
    capabilities: {
      user_auth_supported: true,
      auth_type: "OAuth 2.0 (User Authorization Code)",
      scope: "https://www.googleapis.com/auth/gmail.readonly",
    },
    description: "Scans financial receipts and recurring billing confirmations from connected Google Workspace or personal Gmail accounts.",
  };

  // Evaluate Google Play status
  const googlePlayAdapter = getSourceAdapter("google_play");
  const isGooglePlayConfigured = googlePlayAdapter.isAvailable();
  const playConn = connMap["google_play"];
  const playSubCount = countMap["google_play"] || 0;

  let googlePlayStatus = "not_connected";
  if (!isGooglePlayConfigured) {
    googlePlayStatus = "not_configured";
  } else if (playConn?.status === "error") {
    googlePlayStatus = "error";
  } else if (playConn?.status === "not_connected") {
    googlePlayStatus = "not_connected";
  } else if (playConn?.status === "connected" || playSubCount > 0) {
    googlePlayStatus = "connected";
  }

  const googlePlayResult = {
    source: "google_play",
    name: "Google Play",
    display_title: "Google Play In-App Subscriptions",
    status: googlePlayStatus,
    configured: isGooglePlayConfigured,
    connected: googlePlayStatus === "connected",
    account_identifier: playConn?.account_identifier || (isGooglePlayConfigured ? process.env.GOOGLE_PLAY_PACKAGE_NAME : null),
    last_synced_at: playConn?.last_synced_at || null,
    active_subscriptions_count: playSubCount,
    last_error: playConn?.last_error || null,
    capabilities: {
      user_auth_supported: false,
      auth_type: "Developer Service Account (Google Play Developer API v3)",
      api_endpoint: "purchases.subscriptionsv2.get",
      requires_developer_credentials: true,
    },
    description: "Verifies in-app billing purchases directly with Google Play Developer Subscriptions API using Service Account authentication.",
  };

  // Evaluate Apple App Store status
  const appleAdapter = getSourceAdapter("apple_app_store");
  const isAppleConfigured = appleAdapter.isAvailable();
  const appleConn = connMap["apple_app_store"];
  const appleSubCount = countMap["apple_app_store"] || 0;

  let appleStatus = "not_connected";
  if (!isAppleConfigured) {
    appleStatus = "not_configured";
  } else if (appleConn?.status === "error") {
    appleStatus = "error";
  } else if (appleConn?.status === "not_connected") {
    appleStatus = "not_connected";
  } else if (appleConn?.status === "connected" || appleSubCount > 0) {
    appleStatus = "connected";
  }

  const appleResult = {
    source: "apple_app_store",
    name: "Apple App Store",
    display_title: "Apple App Store Server Subscriptions",
    status: appleStatus,
    configured: isAppleConfigured,
    connected: appleStatus === "connected",
    account_identifier: appleConn?.account_identifier || (isAppleConfigured ? process.env.APPLE_BUNDLE_ID : null),
    last_synced_at: appleConn?.last_synced_at || null,
    active_subscriptions_count: appleSubCount,
    last_error: appleConn?.last_error || null,
    capabilities: {
      user_auth_supported: false,
      auth_type: "App Store Connect ES256 Signed JWT (StoreKit Server API)",
      api_endpoint: "GET /inApps/v1/subscriptions/{originalTransactionId}",
      requires_developer_credentials: true,
    },
    description: "Verifies StoreKit in-app auto-renewable subscriptions with Apple App Store Server API using ECDSA P-256 JWT authorization.",
  };

  // Manual source status
  const manualResult = {
    source: "manual",
    name: "Manual",
    display_title: "Direct / Manual Entries",
    status: "connected",
    configured: true,
    connected: true,
    account_identifier: "Local User Records",
    last_synced_at: null,
    active_subscriptions_count: countMap["manual"] || 0,
    last_error: null,
    capabilities: {
      user_auth_supported: true,
      auth_type: "Direct User Entry",
    },
    description: "Subscriptions entered manually by you with customizable billing cycles and renewal alerts.",
  };

  return [gmailResult, googlePlayResult, appleResult, manualResult];
}

/**
 * Synchronizes Google Play subscription(s) for an authenticated user.
 *
 * @param {number|string} userId
 * @param {object} payload - { purchase_token, package_name, subscription_id }
 * @returns {Promise<object>} Factual sync summary
 */
async function syncGooglePlay(userId, payload = {}) {
  const adapter = getSourceAdapter("google_play");

  if (!adapter.isAvailable()) {
    throw new Error(
      "Google Play integration is not configured. Administrator configuration is required (Service Account key & package name in environment)."
    );
  }

  const purchaseToken = (payload.purchase_token || payload.purchaseToken || "").trim();
  const packageName = (payload.package_name || payload.packageName || process.env.GOOGLE_PLAY_PACKAGE_NAME || "").trim();
  const subscriptionId = (payload.subscription_id || payload.subscriptionId || "").trim();

  // If no new purchase token is provided in payload, look up existing tokens previously synced by this user
  const tokensToSync = [];
  if (purchaseToken) {
    tokensToSync.push({ token: purchaseToken, packageName, subscriptionId });
  } else {
    const [existing] = await db.query(
      `SELECT source_id, metadata
       FROM payments
       WHERE user_id = ? AND source = 'google_play' AND ignored_at IS NULL`,
      [userId]
    );

    for (const row of existing) {
      let meta = {};
      try {
        meta = typeof row.metadata === "string" ? JSON.parse(row.metadata) : (row.metadata || {});
      } catch {}

      if (row.source_id) {
        tokensToSync.push({
          token: row.source_id,
          packageName: meta.package_name || packageName,
          subscriptionId: meta.raw_service_name || null,
        });
      }
    }
  }

  if (tokensToSync.length === 0) {
    throw new Error(
      "No Google Play purchase token provided. Please enter a valid Google Play purchase token to verify and link your subscription."
    );
  }

  let checked = 0;
  let newCount = 0;
  let updatedCount = 0;
  let unchangedCount = 0;
  const syncedSubs = [];

  try {
    for (const item of tokensToSync) {
      checked++;
      // Call real Google Play Developer API
      const normalized = await adapter.verifySubscription(item.token, {
        packageName: item.packageName,
        subscriptionId: item.subscriptionId,
      });

      // Pass through unified ingestion and deduplication
      const result = await ingestSubscription("google_play", normalized, userId, {
        packageName: item.packageName,
      });

      if (result.is_new) newCount++;
      else if (result.is_duplicate) updatedCount++;
      else unchangedCount++;

      syncedSubs.push(result.normalized);
    }

    // Record successful connection status
    await db.query(
      `INSERT INTO source_connections (user_id, source, status, account_identifier, last_synced_at, last_error)
       VALUES (?, 'google_play', 'connected', ?, NOW(), NULL)
       ON DUPLICATE KEY UPDATE
         status = 'connected',
         account_identifier = VALUES(account_identifier),
         last_synced_at = NOW(),
         last_error = NULL`,
      [userId, packageName]
    );

    return {
      success: true,
      source: "google_play",
      checked,
      new_count: newCount,
      updated_count: updatedCount,
      unchanged_count: unchangedCount,
      subscriptions: syncedSubs,
    };
  } catch (error) {
    // Audit failure in source_connections for user
    await db.query(
      `INSERT INTO source_connections (user_id, source, status, account_identifier, last_error)
       VALUES (?, 'google_play', 'error', ?, ?)
       ON DUPLICATE KEY UPDATE
         status = 'error',
         last_error = VALUES(last_error)`,
      [userId, packageName, error.message]
    );
    throw error;
  }
}

/**
 * Synchronizes Apple App Store subscription(s) for an authenticated user.
 *
 * @param {number|string} userId
 * @param {object} payload - { original_transaction_id, environment }
 * @returns {Promise<object>} Factual sync summary
 */
async function syncApple(userId, payload = {}) {
  const adapter = getSourceAdapter("apple_app_store");

  if (!adapter.isAvailable()) {
    throw new Error(
      "Apple App Store integration is not configured. Administrator configuration is required (App Store Connect API key & Issuer ID in environment)."
    );
  }

  const originalTransactionId = (
    payload.original_transaction_id ||
    payload.originalTransactionId ||
    payload.transaction_id ||
    ""
  ).trim();

  // If no new transaction ID is provided, look up existing originalTransactionIds previously synced by this user
  const txsToSync = [];
  if (originalTransactionId) {
    txsToSync.push(originalTransactionId);
  } else {
    const [existing] = await db.query(
      `SELECT source_id
       FROM payments
       WHERE user_id = ? AND source = 'apple_app_store' AND ignored_at IS NULL`,
      [userId]
    );

    for (const row of existing) {
      if (row.source_id) {
        txsToSync.push(row.source_id);
      }
    }
  }

  if (txsToSync.length === 0) {
    throw new Error(
      "No Apple Original Transaction ID provided. Please enter a valid App Store Original Transaction ID to verify and link your subscription."
    );
  }

  let checked = 0;
  let newCount = 0;
  let updatedCount = 0;
  let unchangedCount = 0;
  const syncedSubs = [];
  const bundleId = process.env.APPLE_BUNDLE_ID || null;

  try {
    for (const txId of txsToSync) {
      checked++;
      // Call real Apple App Store Server API
      const normalized = await adapter.verifySubscription(txId, {
        environment: payload.environment,
      });

      // Ingest through unified ingestion and deduplication
      const result = await ingestSubscription("apple_app_store", normalized, userId, {
        bundleId,
      });

      if (result.is_new) newCount++;
      else if (result.is_duplicate) updatedCount++;
      else unchangedCount++;

      syncedSubs.push(result.normalized);
    }

    // Record successful connection status
    await db.query(
      `INSERT INTO source_connections (user_id, source, status, account_identifier, last_synced_at, last_error)
       VALUES (?, 'apple_app_store', 'connected', ?, NOW(), NULL)
       ON DUPLICATE KEY UPDATE
         status = 'connected',
         account_identifier = VALUES(account_identifier),
         last_synced_at = NOW(),
         last_error = NULL`,
      [userId, bundleId]
    );

    return {
      success: true,
      source: "apple_app_store",
      checked,
      new_count: newCount,
      updated_count: updatedCount,
      unchanged_count: unchangedCount,
      subscriptions: syncedSubs,
    };
  } catch (error) {
    // Record error in source_connections
    await db.query(
      `INSERT INTO source_connections (user_id, source, status, account_identifier, last_error)
       VALUES (?, 'apple_app_store', 'error', ?, ?)
       ON DUPLICATE KEY UPDATE
         status = 'error',
         last_error = VALUES(last_error)`,
      [userId, bundleId, error.message]
    );
    throw error;
  }
}

/**
 * Disconnects a source for the authenticated user.
 *
 * @param {number|string} userId
 * @param {string} source - 'google_play', 'apple_app_store', etc.
 */
async function disconnectSource(userId, source) {
  const normSource = String(source || "").toLowerCase().trim();

  if (normSource === "gmail") {
    // Mark active Gmail connections inactive
    await db.query(
      "UPDATE gmail_connections SET is_active = 0 WHERE user_id = ?",
      [userId]
    );
    return { success: true, message: "Gmail disconnected successfully." };
  }

  if (normSource === "google_play" || normSource === "apple_app_store" || normSource === "apple") {
    const key = normSource === "apple" ? "apple_app_store" : normSource;
    await db.query(
      `INSERT INTO source_connections (user_id, source, status, last_error)
       VALUES (?, ?, 'not_connected', NULL)
       ON DUPLICATE KEY UPDATE status = 'not_connected', last_error = NULL`,
      [userId, key]
    );
    return { success: true, message: `${key} disconnected successfully.` };
  }

  throw new Error(`Unsupported source to disconnect: "${source}".`);
}

module.exports = {
  getSourceStatuses,
  syncGooglePlay,
  syncApple,
  disconnectSource,
};
