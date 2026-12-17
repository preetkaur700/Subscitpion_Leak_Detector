const { pool: db } = require("../config/db");
const { decrypt } = require("../utils/encryption");
const gmailServices = require("./gmailServices");
const { parseSmsDeterministically } = require("./smsExtractionService");
const { ingestSingleAutoSms } = require("./smsAutoIngestService");

const ALLOWED_METHODS = new Set(["automatic_email", "manual_email"]);

function parseMetadata(value) {
  if (value && typeof value === "object") return value;
  try { return JSON.parse(value || "{}"); } catch { return {}; }
}

async function getConnection(userId) {
  const [rows] = await db.query(
    "SELECT status, account_identifier, sync_metadata FROM source_connections WHERE user_id = ? AND source = 'sms' LIMIT 1",
    [userId]
  );
  const row = rows[0] || {};
  return { row, metadata: parseMetadata(row.sync_metadata), forwarding: parseMetadata(row.sync_metadata).sms_forwarding || null };
}

async function getGmailConnection(userId, email = null) {
  const [rows] = await db.query(
    `SELECT email, refresh_token_encrypted FROM gmail_connections
     WHERE user_id = ? AND is_active = 1 AND refresh_token_encrypted IS NOT NULL AND refresh_token_encrypted <> ''
       AND (sync_status IS NULL OR sync_status NOT IN ('disconnected', 'auth_expired', 'error'))
       AND (? IS NULL OR LOWER(email) = LOWER(?))
     ORDER BY updated_at DESC, id DESC LIMIT 1`,
    [userId, email, email]
  );
  return rows[0] || null;
}

async function getSmsForwardingStatus(userId) {
  const { row, forwarding } = await getConnection(userId);
  const activeGmail = await getGmailConnection(userId, forwarding?.forwarding_email || null);
  const [counts] = await db.query(
    `SELECT COUNT(*) AS message_count,
            SUM(status = 'confirmed') AS processed_count,
            COUNT(DISTINCT subscription_id) AS subscription_count
     FROM sms_imports WHERE user_id = ? AND ingest_mode = 'email_forwarded'`,
    [userId]
  );
  const data = counts[0] || {};
  const connected = Boolean(forwarding?.enabled && forwarding?.verified_at && activeGmail);
  const configured = Boolean(forwarding?.enabled && forwarding?.setup_started_at);
  return {
    status: connected ? "connected" : configured ? "setup_in_progress" : "not_connected",
    forwarding_method: forwarding?.method || null,
    forwarding_email: forwarding?.forwarding_email || activeGmail?.email || null,
    gmail_connected: Boolean(activeGmail),
    subject_tag_supported: Boolean(activeGmail),
    subject_tag_required: Boolean(activeGmail),
    verification_subject_tag: activeGmail ? "SubSense SMS" : null,
    setup_started_at: forwarding?.setup_started_at || null,
    verified_at: connected ? forwarding.verified_at : null,
    last_checked_at: forwarding?.last_checked_at || null,
    message_count: Math.max(Number(data.message_count) || 0, Number(forwarding?.forwarded_message_count) || 0),
    processed_count: Math.max(Number(data.processed_count) || 0, Number(forwarding?.forwarded_message_count) || 0),
    subscription_count: Number(data.subscription_count) || 0,
    last_message_received_at: forwarding?.last_message_received_at || null,
    source_status: row.status || "not_connected",
  };
}

async function setupSmsForwarding(userId, method) {
  if (!ALLOWED_METHODS.has(method)) {
    const error = new Error("Choose a supported email forwarding method.");
    error.statusCode = 400;
    throw error;
  }
  const gmail = await getGmailConnection(userId);
  if (!gmail) {
    const error = new Error("Connect a Gmail account first. Forwarded SMS messages are received through your authorized Gmail inbox.");
    error.statusCode = 409;
    throw error;
  }

  const { metadata } = await getConnection(userId);
  const forwarding = {
    method,
    forwarding_email: gmail.email,
    enabled: true,
    setup_started_at: new Date().toISOString(),
    verified_at: null,
    last_checked_at: null,
    last_message_received_at: null,
  };
  const nextMetadata = { ...metadata, sms_forwarding: forwarding };
  await db.query(
    `INSERT INTO source_connections (user_id, source, status, account_identifier, last_error, sync_metadata)
     VALUES (?, 'sms', 'not_connected', ?, NULL, ?)
     ON DUPLICATE KEY UPDATE status = 'not_connected', account_identifier = VALUES(account_identifier),
       last_error = NULL, sync_metadata = VALUES(sync_metadata), updated_at = NOW()`,
    [userId, gmail.email, JSON.stringify(nextMetadata)]
  );
  return getSmsForwardingStatus(userId);
}

async function verifySmsForwarding(userId) {
  const { forwarding, metadata } = await getConnection(userId);
  if (!forwarding?.enabled || !forwarding?.setup_started_at) {
    const error = new Error("Start SMS forwarding setup before checking for a message.");
    error.statusCode = 409;
    throw error;
  }
  const gmail = await getGmailConnection(userId, forwarding.forwarding_email);
  if (!gmail) {
    const error = new Error("The Gmail account used for forwarding is no longer connected. Reconnect it in Settings.");
    error.statusCode = 409;
    throw error;
  }

  let emails;
  try {
    const lastCheckedAt = forwarding.last_checked_at ? new Date(forwarding.last_checked_at) : null;
    const setupTime = new Date(forwarding.setup_started_at).getTime();
    const scanAfter = lastCheckedAt && !Number.isNaN(lastCheckedAt.getTime()) && !Number.isNaN(setupTime)
      ? new Date(Math.max(setupTime, lastCheckedAt.getTime() - 120000)).toISOString()
      : forwarding.setup_started_at;
    emails = await gmailServices.fetchSmsForwardingEmails(
      decrypt(gmail.refresh_token_encrypted),
      scanAfter,
      50
    );
  } catch {
    const error = new Error("Unable to check the connected Gmail inbox. Reconnect Gmail or try again shortly.");
    error.statusCode = 502;
    throw error;
  }

  let accepted = false;
  let receivedAt = null;
  const processedEmailIds = new Set(Array.isArray(forwarding.processed_email_ids) ? forwarding.processed_email_ids : []);
  const newlyProcessedEmailIds = [];
  for (const email of [...emails].sort((a, b) => (a.receivedAt || 0) - (b.receivedAt || 0))) {
    const text = String(email.body || "").trim().slice(0, 12000);
    if (!text || !email.gmailMessageId || processedEmailIds.has(email.gmailMessageId) || !/\bsubsense\s+sms\b/i.test(email.subject || "")) continue;
    const parsed = parseSmsDeterministically(text, { sender_info: email.from || "" });
    if (parsed?.is_rejected || !parsed?.merchant_name || !(Number(parsed?.amount) > 0)) continue;
    const result = await ingestSingleAutoSms(
      userId,
      { text, sender_info: email.from || "" },
      { ingest_mode: "email_forwarded" }
    );
    if (result.outcome !== "rejected") {
      accepted = true;
      newlyProcessedEmailIds.push(email.gmailMessageId);
      receivedAt = email.receivedAt ? new Date(email.receivedAt).toISOString() : new Date().toISOString();
    }
  }

  const nextForwarding = {
    ...forwarding,
    last_checked_at: new Date().toISOString(),
    processed_email_ids: [...(Array.isArray(forwarding.processed_email_ids) ? forwarding.processed_email_ids : []), ...newlyProcessedEmailIds].slice(-100),
    forwarded_message_count: (Number(forwarding.forwarded_message_count) || 0) + newlyProcessedEmailIds.length,
    ...(accepted ? { verified_at: forwarding.verified_at || new Date().toISOString(), last_message_received_at: receivedAt } : {}),
  };
  await db.query(
    "UPDATE source_connections SET status = ?, last_synced_at = COALESCE(?, last_synced_at), sync_metadata = ?, updated_at = NOW() WHERE user_id = ? AND source = 'sms'",
    [accepted || forwarding.verified_at ? "connected" : "not_connected", accepted ? new Date() : null, JSON.stringify({ ...metadata, sms_forwarding: nextForwarding }), userId]
  );

  const status = await getSmsForwardingStatus(userId);
  return {
    ...status,
    verification_result: accepted ? "verified" : status.verified_at ? "verified" : "waiting_for_message",
    message: accepted || status.verified_at
      ? "Your SMS forwarding connection has been verified."
      : "Waiting for a forwarded SMS. Please configure your forwarding service and try again.",
  };
}

async function syncSmsForwardingForGmail(userId, gmailEmail) {
  const { forwarding } = await getConnection(userId);
  if (!forwarding?.enabled || String(forwarding.forwarding_email || "").toLowerCase() !== String(gmailEmail || "").toLowerCase()) {
    return null;
  }
  return verifySmsForwarding(userId);
}

async function disconnectSmsForwarding(userId) {
  const { metadata, forwarding } = await getConnection(userId);
  const nextMetadata = {
    ...metadata,
    sms_forwarding: {
      ...(forwarding || {}),
      enabled: false,
      disconnected_at: new Date().toISOString(),
    },
  };
  await db.query(
    `INSERT INTO source_connections (user_id, source, status, account_identifier, last_error, sync_metadata)
     VALUES (?, 'sms', 'not_connected', NULL, NULL, ?)
     ON DUPLICATE KEY UPDATE status = 'not_connected', account_identifier = NULL,
       last_error = NULL, sync_metadata = VALUES(sync_metadata), updated_at = NOW()`,
    [userId, JSON.stringify(nextMetadata)]
  );
  return { success: true, status: "not_connected", preserved_records: true };
}

module.exports = { getSmsForwardingStatus, setupSmsForwarding, verifySmsForwarding, syncSmsForwardingForGmail, disconnectSmsForwarding };
