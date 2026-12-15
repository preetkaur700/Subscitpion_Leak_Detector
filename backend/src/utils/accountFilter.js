const { pool: db } = require("../config/db");

function accountScope(connection, allConnections = []) {
  if (connection) {
    return {
      sql: "(COALESCE(LOWER(source), '') <> 'gmail' OR gmail_connection_id = ? OR (gmail_connection_id IS NULL AND LOWER(gmail_account_email) COLLATE utf8mb4_unicode_ci = LOWER(?) COLLATE utf8mb4_unicode_ci))",
      params: [connection.id, connection.email],
    };
  }

  const ids = allConnections.map((item) => item.id).filter(Boolean);
  const emails = allConnections.map((item) => item.email).filter(Boolean);
  if (ids.length || emails.length) {
    const idClause = ids.length ? `gmail_connection_id IN (${ids.map(() => "?").join(",")})` : "0 = 1";
    const emailClause = emails.length
      ? `gmail_connection_id IS NULL AND LOWER(gmail_account_email) COLLATE utf8mb4_unicode_ci IN (${emails.map(() => "LOWER(?) COLLATE utf8mb4_unicode_ci").join(",")})`
      : "0 = 1";
    return {
      sql: `(COALESCE(LOWER(source), '') <> 'gmail' OR ${idClause} OR (${emailClause}))`,
      params: [...ids, ...emails],
    };
  }

  // Keep manual and other non-Gmail sources visible. Gmail rows without reliable
  // mailbox ownership are deliberately excluded from account views.
  return { sql: "COALESCE(LOWER(source), '') <> 'gmail'", params: [] };
}

/**
 * Creates ownership-safe scopes for payments and normalized subscriptions.
 * A Gmail row is visible only when its connection ID matches the selected
 * connection, or when it is a legacy row with no ID and an exact mailbox email.
 * Non-Gmail records keep their existing user-level ownership behavior.
 */
async function getAccountPaymentFilter(userId, requestedAccount = null) {
  const [users] = await db.query(
    `SELECT id, name, email, profile_picture, base_currency, gmail_email,
            refresh_token_encrypted, gmail_last_synced_at, gmail_sync_status
     FROM users WHERE id = ? LIMIT 1`,
    [userId]
  );
  const userRecord = users[0];
  const [connections] = await db.query(
    `SELECT id, email, is_active, sync_status, last_synced_at, refresh_token_encrypted
     FROM gmail_connections WHERE user_id = ?
     ORDER BY is_active DESC, (LOWER(email) = LOWER(?)) DESC, updated_at DESC, id DESC`,
    [userId, userRecord?.gmail_email || ""]
  );

  const connectedAccounts = connections.filter((connection) => connection.sync_status !== "disconnected");
  const activeConn = connectedAccounts.find((connection) => Boolean(connection.is_active)) || connectedAccounts[0] || null;
  let selectedConn = null;
  let invalidAccount = false;
  let effectiveAccount = null;
  let scopedConnections = connections;

  if (requestedAccount === "all") {
    effectiveAccount = "all";
    scopedConnections = connections;
  } else if (requestedAccount) {
    selectedConn = connections.find(
      (connection) => String(connection.email).toLowerCase() === String(requestedAccount).toLowerCase()
    ) || null;
    invalidAccount = !selectedConn;
    effectiveAccount = selectedConn?.email || null;
    scopedConnections = selectedConn ? [selectedConn] : [];
  } else if (activeConn) {
    selectedConn = activeConn;
    effectiveAccount = activeConn.email;
    scopedConnections = [activeConn];
  } else if (connections.length > 0) {
    // Disconnected accounts still retain scanned Gmail payments and subscriptions
    effectiveAccount = "all";
    scopedConnections = connections;
  } else {
    effectiveAccount = userRecord?.refresh_token_encrypted ? userRecord.gmail_email : null;
    scopedConnections = [];
  }

  const scope = invalidAccount
    ? { sql: "0 = 1", params: [] }
    : effectiveAccount === "all"
    ? accountScope(null, scopedConnections)
    : accountScope(selectedConn);
  const whereClause = `user_id = ? AND ${scope.sql} AND ignored_at IS NULL`;
  const subscriptionWhereClause = `user_id = ? AND ${scope.sql}`;
  const params = [userId, ...scope.params];
  const subscriptionParams = [userId, ...scope.params];
  const statusConn = requestedAccount === "all" ? null : selectedConn;
  const isGmailConnected = requestedAccount === "all"
    ? connectedAccounts.length > 0
    : Boolean(statusConn && statusConn.sync_status !== "disconnected") ||
      (!requestedAccount && Boolean(userRecord?.refresh_token_encrypted && userRecord?.gmail_sync_status !== "disconnected"));
  const hasSynced = requestedAccount === "all" || (!activeConn && connections.length > 0)
    ? connections.some((connection) => Boolean(connection.last_synced_at))
    : Boolean(statusConn?.last_synced_at || (!requestedAccount && userRecord?.gmail_last_synced_at));

  return {
    userRecord,
    isGmailConnected,
    hasSynced,
    activeGmailEmail: effectiveAccount === "all" ? (activeConn?.email || null) : effectiveAccount,
    effectiveAccount,
    selectedConnection: selectedConn,
    connections,
    availableConnections: connections,
    connectedAccounts,
    invalidAccount,
    sourceScopeSql: scope.sql,
    sourceScopeParams: scope.params,
    whereClause,
    params,
    subscriptionWhereClause,
    subscriptionParams,
  };
}

module.exports = { getAccountPaymentFilter };
