const crypto = require("crypto");
const { pool: db } = require("../../config/db");
const { validateWebhookPayload } = require("./bank.validation");

function getWebhookSecret(mode = "sandbox") {
  if (mode === "live") {
    return process.env.BANK_WEBHOOK_SECRET || "";
  }
  return process.env.BANK_SANDBOX_WEBHOOK_SECRET || process.env.BANK_WEBHOOK_SECRET || "";
}

function verifyBankWebhookSignature({ rawBody, signature, mode = "sandbox" }) {
  const secret = getWebhookSecret(mode);
  if (!secret || !signature || !rawBody) return false;

  const expectedHex = crypto
    .createHmac("sha256", secret)
    .update(Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody)))
    .digest("hex");

  const providedHex = String(signature).replace(/^sha256=/i, "").trim().toLowerCase();
  if (providedHex.length !== expectedHex.length || !/^[0-9a-f]+$/.test(providedHex)) {
    return false;
  }

  return crypto.timingSafeEqual(Buffer.from(providedHex, "utf8"), Buffer.from(expectedHex, "utf8"));
}

async function processBankWebhookEvent(payload) {
  const check = validateWebhookPayload(payload);
  if (!check.valid) {
    const err = new Error(check.errors.join(" "));
    err.statusCode = 400;
    throw err;
  }

  const { eventType, consentReference, externalReference, reason } = check.data;

  let consentRow = null;
  if (consentReference) {
    const [rows] = await db.query(
      `SELECT id, connection_id, user_id, consent_reference, status
       FROM bank_consents
       WHERE consent_reference = ?
       LIMIT 1`,
      [consentReference]
    );
    consentRow = rows[0] || null;
  }

  let connectionRow = null;
  if (consentRow) {
    const [connRows] = await db.query(
      `SELECT id, user_id, status FROM bank_connections WHERE id = ? LIMIT 1`,
      [consentRow.connection_id]
    );
    connectionRow = connRows[0] || null;
  } else if (externalReference) {
    const [connRows] = await db.query(
      `SELECT id, user_id, status FROM bank_connections WHERE external_reference = ? LIMIT 1`,
      [externalReference]
    );
    connectionRow = connRows[0] || null;
  }

  if (!connectionRow && !consentRow) {
    return { matched: false, updated: false, eventType };
  }

  const connId = connectionRow ? connectionRow.id : consentRow.connection_id;
  const userId = connectionRow ? connectionRow.user_id : consentRow.user_id;

  if (eventType === "CONSENT_REVOKED" || eventType === "CONSENT_REJECTED") {
    await db.query(
      `UPDATE bank_consents SET status = 'Revoked', revoked_at = NOW() WHERE connection_id = ? AND user_id = ?`,
      [connId, userId]
    );
    await db.query(
      `UPDATE bank_connections SET status = 'Revoked', revoked_at = NOW(), last_error = ? WHERE id = ? AND user_id = ?`,
      [reason || `Webhook ${eventType}`, connId, userId]
    );
    await db.query(
      `UPDATE bank_accounts SET status = 'Inactive', is_selected = 0 WHERE connection_id = ? AND user_id = ?`,
      [connId, userId]
    );
    return { matched: true, updated: true, eventType, newStatus: "Revoked", connectionId: connId };
  }

  if (eventType === "CONSENT_EXPIRED") {
    await db.query(
      `UPDATE bank_consents SET status = 'Expired' WHERE connection_id = ? AND user_id = ?`,
      [connId, userId]
    );
    await db.query(
      `UPDATE bank_connections SET status = 'Expired', last_error = ? WHERE id = ? AND user_id = ?`,
      [reason || "Consent expired via provider notification", connId, userId]
    );
    return { matched: true, updated: true, eventType, newStatus: "Expired", connectionId: connId };
  }

  if (eventType === "CONSENT_ACTIVE") {
    await db.query(
      `UPDATE bank_consents SET status = 'Active', revoked_at = NULL WHERE connection_id = ? AND user_id = ?`,
      [connId, userId]
    );
    await db.query(
      `UPDATE bank_connections SET status = 'Active', last_error = NULL, revoked_at = NULL WHERE id = ? AND user_id = ?`,
      [connId, userId]
    );
    return { matched: true, updated: true, eventType, newStatus: "Active", connectionId: connId };
  }

  return { matched: true, updated: false, eventType, connectionId: connId };
}

module.exports = {
  getWebhookSecret,
  verifyBankWebhookSignature,
  processBankWebhookEvent,
};
