const { pool: db } = require("../config/db");
const { syncConnection, syncUser, isAuthRevokedError } = require("./gmailSyncService");
const { isQuotaError, getRetryAfterSeconds } = require("../utils/gmailErrors");
const { decrypt } = require("../utils/encryption");
const { setupGmailWatch } = require("./gmailServices");

let intervalTimer = null;
let initialTimeout = null;
let initialWatchTimeout = null;
let watchRenewalTimer = null;
let isSyncing = false;
let lastSyncTimestamp = null;
let nextSyncTimestamp = null;
let lastCycleStats = { processed: 0, successes: 0, failures: 0, skipped: 0 };

// Mutex locks to prevent overlapping syncs per connection ID
const activeConnectionSyncs = new Set();

/**
 * Gets configured sync interval in minutes (default: 60 minutes, minimum: 5 minutes)
 */
function getIntervalMinutes() {
  const val = Number(process.env.GMAIL_SYNC_INTERVAL_MINUTES || 60);
  return Number.isFinite(val) && val >= 5 ? val : 60;
}

/**
 * Gets maximum worker concurrency limit (default: 3, clamp between 1 and 10)
 */
function getConcurrencyLimit() {
  const val = Number(process.env.GMAIL_SYNC_CONCURRENCY || 3);
  if (!Number.isFinite(val) || val < 1) return 3;
  return Math.min(val, 10);
}

/**
 * Startup recovery: clears any orphaned 'syncing' status from prior server restarts
 */
async function recoverOrphanedSyncs() {
  try {
    const [connResult] = await db.query(
      "UPDATE gmail_connections SET sync_status = 'active' WHERE sync_status = 'syncing'"
    );
    const [userResult] = await db.query(
      "UPDATE users SET gmail_sync_status = 'active' WHERE gmail_sync_status = 'syncing'"
    );
    if (connResult.affectedRows > 0 || userResult.affectedRows > 0) {
      console.log(
        `[gmailBackgroundSync] Recovered ${connResult.affectedRows} connection(s) and ${userResult.affectedRows} user(s) from interrupted syncs.`
      );
    }
  } catch (err) {
    console.error("[gmailBackgroundSync] Error during startup recovery:", err.message);
  }
}

/**
 * Proactively renews expiring or unset Gmail watches (runs every 12 hours)
 */
async function renewExpiringWatches() {
  console.log("[gmailBackgroundSync] Checking for expiring Gmail watches...");
  let renewed = 0;
  let failed = 0;
  let skipped = 0;

  try {
    const [watchDiagnostics] = await db.query(
      `SELECT
         COUNT(*) AS total_active,
         SUM(CASE WHEN watch_expiration IS NOT NULL AND watch_expiration > DATE_ADD(UTC_TIMESTAMP(), INTERVAL 24 HOUR) THEN 1 ELSE 0 END) AS healthy_watches,
         SUM(CASE WHEN watch_expiration IS NULL OR watch_expiration <= DATE_ADD(UTC_TIMESTAMP(), INTERVAL 24 HOUR) THEN 1 ELSE 0 END) AS needing_renewal
       FROM gmail_connections
       WHERE is_active = 1
         AND (sync_status != 'auth_expired' OR sync_status IS NULL)
         AND (sync_status != 'disconnected' OR sync_status IS NULL)
         AND refresh_token_encrypted IS NOT NULL
         AND refresh_token_encrypted != ''`
    );

    const wStats = watchDiagnostics[0] || {};
    const healthyWatches = Number(wStats.healthy_watches || 0);
    const totalActive = Number(wStats.total_active || 0);

    const [conns] = await db.query(
      `SELECT id, user_id, email, refresh_token_encrypted, watch_expiration, sync_attempts
       FROM gmail_connections
       WHERE is_active = 1
         AND (sync_status != 'auth_expired' OR sync_status IS NULL)
         AND (sync_status != 'disconnected' OR sync_status IS NULL)
         AND (retry_after IS NULL OR retry_after <= NOW())
         AND refresh_token_encrypted IS NOT NULL
         AND refresh_token_encrypted != ''
         AND (
           watch_expiration IS NULL
           OR watch_expiration <= DATE_ADD(NOW(), INTERVAL 24 HOUR)
         )`
    );

    if (conns.length === 0) {
      console.log(
        `[gmailBackgroundSync] Found 0 watch(es) needing renewal. Active watch status: ${healthyWatches}/${totalActive} active watch(es) are healthy (valid for >24h).`
      );
    } else {
      console.log(`[gmailBackgroundSync] Found ${conns.length} watch(es) needing renewal (${healthyWatches}/${totalActive} currently healthy).`);
    }

    for (const conn of conns) {
      if (!conn.refresh_token_encrypted) {
        skipped++;
        continue;
      }
      try {
        const refreshToken = decrypt(conn.refresh_token_encrypted);
        const watchInfo = await setupGmailWatch(refreshToken);
        if (watchInfo) {
          await db.query(
            `UPDATE gmail_connections
             SET history_id = COALESCE(?, history_id),
                 watch_expiration = ?,
                 sync_status = 'active',
                 last_error = NULL
             WHERE id = ?`,
            [watchInfo.historyId || null, watchInfo.expiration, conn.id]
          );
          renewed++;
          console.log(`[gmailBackgroundSync] Renewed watch for connection ${conn.id} (${conn.email}). Expires: ${watchInfo.expiration?.toISOString()}`);
        } else {
          skipped++;
        }
      } catch (err) {
        failed++;
        console.warn(
          `[gmailBackgroundSync] Failed to renew watch for connection ${conn.id} (${conn.email}):`,
          err.message
        );

        if (isQuotaError(err) || err.isQuota) {
          const attempts = (conn.sync_attempts || 0) + 1;
          const delaySec = getRetryAfterSeconds(err, attempts);
          const errMsg = `Gmail watch renewal quota exceeded. Retrying automatically in ${delaySec}s.`;
          await db.query(
            `UPDATE gmail_connections
             SET sync_status = 'rate_limited',
                 retry_after = DATE_ADD(NOW(), INTERVAL ? SECOND),
                 sync_attempts = ?,
                 last_error = ?
             WHERE id = ?`,
            [delaySec, attempts, errMsg, conn.id]
          );
        } else if (isAuthRevokedError(err)) {
          const isCredentialCorruption =
            err.message.includes("Invalid initialization vector") ||
            err.message.includes("token format must be") ||
            err.message.includes("Token decryption failed") ||
            err.message.includes("bad decrypt");
          const errMsg = isCredentialCorruption
            ? "Gmail authorization credentials corrupted or unreadable. Please reconnect your account."
            : "Gmail authorization expired or revoked. Please reconnect.";
          await db.query(
            "UPDATE gmail_connections SET sync_status = 'auth_expired', last_error = ? WHERE id = ?",
            [errMsg, conn.id]
          );
          await db.query(
            "UPDATE users SET gmail_sync_status = 'auth_expired', gmail_last_error = ? WHERE id = ? AND gmail_email = ?",
            [errMsg, conn.user_id, conn.email]
          );
        }
      }
    }
  } catch (err) {
    console.error("[gmailBackgroundSync] Watch renewal scan error:", err.message);
  }

  console.log(
    `[gmailBackgroundSync] Watch renewal scan complete: ${renewed} renewed, ${failed} failed, ${skipped} skipped.`
  );
  return { renewed, failed, skipped };
}

/**
 * Synchronizes an individual connection with lock, backoff handling, and error isolation
 */
async function processConnectionSync(conn) {
  // Check if connection is currently in backoff from previous quota / rate-limit error
  if (conn.retry_after && new Date(conn.retry_after) > new Date()) {
    const remainingSec = Math.ceil((new Date(conn.retry_after).getTime() - Date.now()) / 1000);
    console.log(`[gmailBackgroundSync] Connection ${conn.id} (${conn.email}) is currently rate-limited (${remainingSec}s remaining). Skipping.`);
    return { skipped: true, reason: "RATE_LIMITED_BACKOFF", retry_after_seconds: remainingSec };
  }

  // Prevent duplicate concurrent execution for the same connection
  if (activeConnectionSyncs.has(conn.id)) {
    console.log(`[gmailBackgroundSync] Connection ${conn.id} is already syncing. Skipping duplicate trigger.`);
    return { skipped: true, reason: "ALREADY_SYNCING" };
  }

  activeConnectionSyncs.add(conn.id);

  try {
    console.log(`[gmailBackgroundSync] Worker syncing connection ${conn.id} (${conn.email})...`);
    const result = await syncConnection(conn.id, { onlyNew: true, maxResults: 50 });

    if (result.success) {
      console.log(
        `[gmailBackgroundSync] Connection ${conn.id} synced successfully: ${result.new_payments} new payment(s), ${result.duplicates_skipped} duplicates skipped.`
      );
      return {
        success: true,
        connectionId: conn.id,
        watch: result.watch_renewal || { attempted: false, success: false },
      };
    } else {
      // Check for rate limit or transient error needing backoff (if syncConnection didn't already backoff)
      if (result.code === "RATE_LIMITED") {
        console.warn(`[gmailBackgroundSync] Connection ${conn.id} rate-limited. Retry after ${result.retry_after_seconds || 60}s.`);
      } else {
        const msg = String(result.message || "").toLowerCase();
        if (msg.includes("rate") || msg.includes("quota") || msg.includes("429") || msg.includes("503")) {
          const attempts = (conn.sync_attempts || 0) + 1;
          const delaySec = Math.min(3600, Math.pow(2, Math.min(attempts, 6)) * 60);
          await db.query(
            `UPDATE gmail_connections
             SET retry_after = DATE_ADD(NOW(), INTERVAL ? SECOND),
                 sync_attempts = ?
             WHERE id = ?`,
            [delaySec, attempts, conn.id]
          );
          console.warn(`[gmailBackgroundSync] Connection ${conn.id} rate-limited. Backing off for ${delaySec} seconds.`);
        }
      }
      return {
        success: false,
        connectionId: conn.id,
        code: result.code,
        error: result.message,
        watch: result.watch_renewal || { attempted: false, success: false },
      };
    }
  } catch (err) {
    console.error(`[gmailBackgroundSync] Unhandled error syncing connection ${conn.id}:`, err.message);
    return { success: false, connectionId: conn.id, error: err.message, watch: { attempted: false, success: false } };
  } finally {
    activeConnectionSyncs.delete(conn.id);
  }
}

/**
 * Concurrency Pool Helper: Runs a list of tasks with a fixed concurrency limit
 */
async function runWithConcurrencyLimit(items, limit, taskFn) {
  const results = [];
  const executing = new Set();

  for (const item of items) {
    const p = Promise.resolve().then(() => taskFn(item));
    results.push(p);
    executing.add(p);

    const clean = () => executing.delete(p);
    p.then(clean, clean);

    if (executing.size >= limit) {
      await Promise.race(executing);
    }
  }

  return Promise.all(results);
}

/**
 * Main background sync loop. Processes multiple inboxes concurrently within limit.
 */
async function runBackgroundSync() {
  if (isSyncing) {
    console.log("[gmailBackgroundSync] Background sync cycle already in progress, skipping concurrent run.");
    return;
  }

  isSyncing = true;
  const intervalMinutes = getIntervalMinutes();
  const concurrencyLimit = getConcurrencyLimit();
  console.log(
    `[gmailBackgroundSync] Starting multi-inbox sync cycle (Concurrency Limit: ${concurrencyLimit})...`
  );

  try {
    // 1. Ensure any legacy users with refresh tokens have rows in gmail_connections (only if gmail_email is explicitly set)
    await db.query(
      `INSERT IGNORE INTO gmail_connections (user_id, email, refresh_token_encrypted, is_active, sync_status)
       SELECT id, gmail_email, refresh_token_encrypted, 1, 'active'
       FROM users
       WHERE refresh_token_encrypted IS NOT NULL
         AND gmail_email IS NOT NULL
         AND gmail_email != ''
         AND (gmail_sync_status != 'auth_expired' OR gmail_sync_status IS NULL)`
    );

    // Ensure active Gmail accounts from users table align with gmail_connections
    // ONLY when the user has no other healthy connection already marked active.
    await db.query(
      `UPDATE gmail_connections gc
       JOIN users u ON gc.user_id = u.id AND LOWER(gc.email) = LOWER(u.gmail_email)
       SET gc.is_active = 1
       WHERE u.gmail_email IS NOT NULL
         AND u.refresh_token_encrypted IS NOT NULL
         AND u.gmail_sync_status = 'active'
         AND (gc.sync_status != 'auth_expired' AND gc.sync_status != 'disconnected')
         AND NOT EXISTS (
           SELECT 1 FROM (SELECT * FROM gmail_connections) gc2
           WHERE gc2.user_id = gc.user_id
             AND gc2.id != gc.id
             AND gc2.is_active = 1
             AND (gc2.sync_status IS NULL OR gc2.sync_status NOT IN ('auth_expired', 'disconnected'))
         )`
    );

    // Ensure that if a user has a healthy connection with NO other active healthy/non-expired connection,
    // it is marked is_active = 1 (do NOT activate old connections just because the active one is syncing or rate_limited).
    await db.query(
      `UPDATE gmail_connections gc
       SET gc.is_active = 1
       WHERE gc.is_active = 0
         AND gc.sync_status = 'active'
         AND gc.refresh_token_encrypted IS NOT NULL
         AND NOT EXISTS (
           SELECT 1 FROM (SELECT * FROM gmail_connections) gc2
           WHERE gc2.user_id = gc.user_id
             AND gc2.id != gc.id
             AND gc2.is_active = 1
             AND (gc2.sync_status IS NULL OR gc2.sync_status NOT IN ('auth_expired', 'disconnected'))
         )`
    );

    // Ensure auth_expired or disconnected connections are not left as is_active = 1 if the user has a healthy connection
    await db.query(
      `UPDATE gmail_connections gc
       SET gc.is_active = 0
       WHERE gc.is_active = 1
         AND gc.sync_status IN ('auth_expired', 'disconnected')
         AND EXISTS (
           SELECT 1 FROM (SELECT * FROM gmail_connections) gc2
           WHERE gc2.user_id = gc.user_id
             AND gc2.id != gc.id
             AND gc2.sync_status = 'active'
         )`
    );

    // 2. Safe diagnostic breakdown of connections and exclusion reasons
    const [exclusionStats] = await db.query(
      `SELECT
         COUNT(*) AS total_connections,
         SUM(CASE WHEN is_active = 0 THEN 1 ELSE 0 END) AS inactive_count,
         SUM(CASE WHEN sync_status = 'auth_expired' THEN 1 ELSE 0 END) AS auth_expired_count,
         SUM(CASE WHEN sync_status = 'disconnected' THEN 1 ELSE 0 END) AS disconnected_count,
         SUM(CASE WHEN refresh_token_encrypted IS NULL OR refresh_token_encrypted = '' THEN 1 ELSE 0 END) AS missing_token_count,
         SUM(CASE WHEN retry_after IS NOT NULL AND retry_after > NOW() THEN 1 ELSE 0 END) AS rate_limited_count,
         SUM(CASE 
               WHEN is_active = 1 
                AND (sync_status != 'auth_expired' OR sync_status IS NULL)
                AND (sync_status != 'disconnected' OR sync_status IS NULL)
                AND refresh_token_encrypted IS NOT NULL 
                AND refresh_token_encrypted != ''
                AND (retry_after IS NULL OR retry_after <= NOW())
               THEN 1 ELSE 0 END) AS eligible_count
       FROM gmail_connections`
    );

    const stats = exclusionStats[0] || {};
    const total = Number(stats.total_connections || 0);

    // 3. Query all active connections that are eligible for sync (respecting retry_after)
    const [connections] = await db.query(
      `SELECT id, user_id, email, sync_status, last_synced_at, retry_after, sync_attempts
       FROM gmail_connections
       WHERE is_active = 1
         AND (sync_status != 'auth_expired' OR sync_status IS NULL)
         AND (sync_status != 'disconnected' OR sync_status IS NULL)
         AND (retry_after IS NULL OR retry_after <= NOW())
         AND refresh_token_encrypted IS NOT NULL
         AND refresh_token_encrypted != ''
       ORDER BY last_synced_at ASC`
    );

    if (connections.length === 0) {
      console.log(
        `[gmailBackgroundSync] Found 0 eligible inbox(es) to synchronize. Exclusion breakdown (total ${total}): ` +
        `auth_expired=${stats.auth_expired_count || 0}, ` +
        `inactive=${stats.inactive_count || 0}, ` +
        `disconnected=${stats.disconnected_count || 0}, ` +
        `rate_limited_backoff=${stats.rate_limited_count || 0}, ` +
        `missing_token=${stats.missing_token_count || 0}.`
      );
    } else {
      console.log(
        `[gmailBackgroundSync] Found ${connections.length} eligible inbox(es) to synchronize (out of ${total} total: ` +
        `${stats.auth_expired_count || 0} auth_expired, ${stats.inactive_count || 0} inactive, ${stats.disconnected_count || 0} disconnected).`
      );
    }

    let successes = 0;
    let failures = 0;
    let skipped = 0;
    let watchRenewed = 0;
    let watchFailed = 0;
    let watchSkipped = 0;

    // 3. Process concurrently using the configured concurrency pool
    const results = await runWithConcurrencyLimit(connections, concurrencyLimit, async (conn) => {
      const res = await processConnectionSync(conn);
      if (res.skipped) skipped++;
      else if (res.success) successes++;
      else failures++;

      if (res.watch?.attempted) {
        if (res.watch.success) watchRenewed++;
        else watchFailed++;
      } else {
        watchSkipped++;
      }
      return res;
    });

    lastCycleStats = {
      processed: connections.length,
      successes,
      failures,
      skipped,
      sync: {
        processed: connections.length,
        successes,
        failures,
        skipped,
      },
      watch: {
        renewed: watchRenewed,
        failed: watchFailed,
        skipped: watchSkipped,
      },
    };

    lastSyncTimestamp = new Date();
    nextSyncTimestamp = new Date(Date.now() + intervalMinutes * 60000);
    console.log(
      `[gmailBackgroundSync] Cycle complete. Sync: [Processed: ${connections.length}, Success: ${successes}, Failures: ${failures}, Skipped: ${skipped}], Watch Renewal: [Renewed: ${watchRenewed}, Failed: ${watchFailed}, Skipped: ${watchSkipped}]. Next cycle: ${nextSyncTimestamp.toISOString()}`
    );
  } catch (error) {
    console.error("[gmailBackgroundSync] Error during background synchronization cycle:", error.message);
  } finally {
    isSyncing = false;
  }
}

/**
 * Initializes the background synchronization scheduler and periodic watch renewer
 */
function startBackgroundSync() {
  const intervalMinutes = getIntervalMinutes();
  const intervalMs = intervalMinutes * 60000;
  nextSyncTimestamp = new Date(Date.now() + intervalMs);

  console.log(
    `[gmailBackgroundSync] Initialized Multi-Inbox Gmail Worker. Interval: ${intervalMinutes}m, Concurrency: ${getConcurrencyLimit()}`
  );

  // Clear any existing timers
  if (intervalTimer) clearInterval(intervalTimer);
  if (initialTimeout) clearTimeout(initialTimeout);
  if (initialWatchTimeout) clearTimeout(initialWatchTimeout);
  if (watchRenewalTimer) clearInterval(watchRenewalTimer);

  // 1. Recover any interrupted syncs on server boot
  recoverOrphanedSyncs().catch((err) =>
    console.error("[gmailBackgroundSync] Boot recovery error:", err.message)
  );

  // 2. Start periodic inbox sync timer
  intervalTimer = setInterval(() => {
    runBackgroundSync().catch((err) =>
      console.error("[gmailBackgroundSync] Scheduled sync run failed:", err.message)
    );
  }, intervalMs);

  // 3. Start periodic watch renewal check every 12 hours (43,200,000 ms)
  watchRenewalTimer = setInterval(() => {
    renewExpiringWatches().catch((err) =>
      console.error("[gmailBackgroundSync] Scheduled watch renewal failed:", err.message)
    );
  }, 12 * 60 * 60 * 1000);

  // 4. Initial runs after boot: Stagger inbox sync and watch renewal to prevent concurrent API bursts
  initialTimeout = setTimeout(() => {
    runBackgroundSync().catch((err) =>
      console.error("[gmailBackgroundSync] Initial boot sync failed:", err.message)
    );
  }, 15000);

  initialWatchTimeout = setTimeout(() => {
    renewExpiringWatches().catch((err) =>
      console.error("[gmailBackgroundSync] Initial watch check failed:", err.message)
    );
  }, 45000);
}

/**
 * Stops all background timers (useful for tests and graceful shutdown)
 */
function stopBackgroundSync() {
  if (intervalTimer) clearInterval(intervalTimer);
  if (initialTimeout) clearTimeout(initialTimeout);
  if (initialWatchTimeout) clearTimeout(initialWatchTimeout);
  if (watchRenewalTimer) clearInterval(watchRenewalTimer);
  intervalTimer = null;
  initialTimeout = null;
  initialWatchTimeout = null;
  watchRenewalTimer = null;
}

/**
 * Calculates the next expected sync timestamp for a given user
 */
function getNextSyncTimeForUser(user) {
  const intervalMs = getIntervalMinutes() * 60000;
  if (user?.gmail_last_synced_at) {
    const last = new Date(user.gmail_last_synced_at).getTime();
    if (!Number.isNaN(last)) {
      const next = new Date(last + intervalMs);
      if (next > new Date()) {
        return next.toISOString();
      }
    }
  }

  if (nextSyncTimestamp && nextSyncTimestamp > new Date()) {
    return nextSyncTimestamp.toISOString();
  }

  return new Date(Date.now() + 60000).toISOString();
}

/**
 * Returns current scheduler telemetry
 */
function getBackgroundSyncTelemetry() {
  return {
    intervalMinutes: getIntervalMinutes(),
    concurrencyLimit: getConcurrencyLimit(),
    activeSyncCount: activeConnectionSyncs.size,
    isSyncing,
    lastCycleStats,
    lastSyncTimestamp: lastSyncTimestamp?.toISOString() || null,
    nextSyncTimestamp: nextSyncTimestamp?.toISOString() || null,
  };
}

module.exports = {
  startBackgroundSync,
  stopBackgroundSync,
  runBackgroundSync,
  renewExpiringWatches,
  processConnectionSync,
  getNextSyncTimeForUser,
  getBackgroundSyncTelemetry,
  activeConnectionSyncs,
};
