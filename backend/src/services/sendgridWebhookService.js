const crypto = require("crypto");
const { pool: db } = require("../config/db");
const { recordSuppression, normalizeEmail } = require("./emailService");

/**
 * Parses and converts an ECDSA P-256 public key from SendGrid format (base64 SPKI DER or PEM)
 * into a Node.js KeyObject.
 */
function parsePublicKey(rawKey) {
  if (!rawKey || typeof rawKey !== "string") {
    throw new Error("Missing public key");
  }

  const trimmed = rawKey.trim();

  // If already in PEM format
  if (trimmed.includes("-----BEGIN PUBLIC KEY-----")) {
    return crypto.createPublicKey(trimmed);
  }

  // Base64-encoded SPKI DER format (SendGrid default format)
  try {
    const derBuf = Buffer.from(trimmed, "base64");
    return crypto.createPublicKey({
      key: derBuf,
      format: "der",
      type: "spki",
    });
  } catch (err) {
    // Fallback: wrap in PEM block
    const pem = `-----BEGIN PUBLIC KEY-----\n${trimmed}\n-----END PUBLIC KEY-----`;
    return crypto.createPublicKey(pem);
  }
}

/**
 * Verifies the authenticity of incoming SendGrid webhook requests using ECDSA SHA-256
 *
 * @param {Object} options
 * @param {string} options.publicKey - The SendGrid verification key (base64 SPKI or PEM)
 * @param {Buffer|string} options.rawBody - The raw, unparsed request payload buffer
 * @param {string} options.signature - Base64 encoded ECDSA signature from header
 * @param {string|number} options.timestamp - Timestamp from header
 * @returns {boolean} True if signature is valid, false otherwise
 */
function verifySendGridSignature({ publicKey, rawBody, signature, timestamp }) {
  if (!publicKey || !signature || !timestamp || rawBody === undefined || rawBody === null) {
    return false;
  }

  try {
    const keyObject = parsePublicKey(publicKey);
    const timestampBuf = Buffer.isBuffer(timestamp) ? timestamp : Buffer.from(String(timestamp));
    const bodyBuf = Buffer.isBuffer(rawBody) ? rawBody : Buffer.from(String(rawBody));
    const payload = Buffer.concat([timestampBuf, bodyBuf]);
    const sigBuf = Buffer.from(String(signature).trim(), "base64");

    return crypto.verify("sha256", payload, keyObject, sigBuf);
  } catch (err) {
    console.warn("[SendGridWebhook] Signature verification exception:", err.message);
    return false;
  }
}

/**
 * Processes an array of SendGrid event objects:
 * - Deduplicates using `sg_event_id`
 * - Associates events with users via `sg_message_id` or recipient email
 * - Logs delivery audit records in `email_delivery_events`
 * - Manages automatic email suppressions on permanent bounces and drops
 * - Updates user delivery status in `users` asynchronously
 *
 * @param {Array<Object>} events - Array of SendGrid event objects
 * @returns {Promise<number>} Number of successfully processed events
 */
async function processSendGridEvents(events) {
  if (!Array.isArray(events) || events.length === 0) {
    return 0;
  }

  let processedCount = 0;

  for (const event of events) {
    if (!event || typeof event !== "object") continue;

    const email = normalizeEmail(event.email);
    const eventType = String(event.event || "").trim().toLowerCase();

    if (!email || !eventType) continue;

    const sgEventId = event.sg_event_id ? String(event.sg_event_id).trim() : null;
    const sgMessageId = event.sg_message_id ? String(event.sg_message_id).trim() : null;
    const reason = event.reason || event.response || null;
    const status = event.status ? String(event.status).slice(0, 50) : null;
    const bounceClassification = event.bounce_classification
      ? String(event.bounce_classification).slice(0, 100)
      : null;
    const responseText = event.response ? String(event.response).slice(0, 500) : null;
    const payloadJson = JSON.stringify(event);

    // 1. Deduplication check via email_delivery_events table
    if (sgEventId) {
      try {
        const [insertResult] = await db.query(
          `INSERT IGNORE INTO email_delivery_events
           (sg_event_id, sg_message_id, email, event, bounce_classification, reason, status, response, payload)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            sgEventId,
            sgMessageId,
            email,
            eventType,
            bounceClassification,
            reason ? String(reason).slice(0, 500) : null,
            status,
            responseText,
            payloadJson,
          ]
        );

        if (insertResult.affectedRows === 0) {
          // Event was already processed previously
          console.log(`[SendGridWebhook] Duplicate event skipped: ${sgEventId} (${eventType})`);
          continue;
        }
      } catch (dbErr) {
        console.error(`[SendGridWebhook] Failed to insert event log for ${sgEventId}:`, dbErr.message);
      }
    } else {
      // Event without sg_event_id: log record directly
      try {
        await db.query(
          `INSERT INTO email_delivery_events
           (sg_event_id, sg_message_id, email, event, bounce_classification, reason, status, response, payload)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
          [
            null,
            sgMessageId,
            email,
            eventType,
            bounceClassification,
            reason ? String(reason).slice(0, 500) : null,
            status,
            responseText,
            payloadJson,
          ]
        );
      } catch (dbErr) {
        console.error("[SendGridWebhook] Failed to insert event log:", dbErr.message);
      }
    }

    // 2. Locate associated user: match by sg_message_id first, then fallback to email
    let targetUserId = null;
    if (sgMessageId) {
      const cleanMsgId = sgMessageId.split(".")[0];
      try {
        const [tokenRows] = await db.query(
          `SELECT user_id FROM email_verification_tokens
           WHERE sendgrid_message_id = ? OR sendgrid_message_id LIKE ? LIMIT 1`,
          [sgMessageId, `%${cleanMsgId}%`]
        );
        if (tokenRows.length > 0) {
          targetUserId = tokenRows[0].user_id;
        } else {
          const [userRows] = await db.query(
            `SELECT id FROM users
             WHERE last_email_message_id = ? OR last_email_message_id LIKE ? LIMIT 1`,
            [sgMessageId, `%${cleanMsgId}%`]
          );
          if (userRows.length > 0) {
            targetUserId = userRows[0].id;
          }
        }
      } catch (lookupErr) {
        console.warn("[SendGridWebhook] User lookup by message ID failed:", lookupErr.message);
      }
    }

    // 3. Process event status transitions asynchronously
    try {
      if (eventType === "bounce") {
        const bounceCode = status || "550";
        const bounceReason = "Email delivery failed. Please correct your email address.";

        // Record permanent suppression
        await recordSuppression(email, bounceReason, bounceCode, "sendgrid");

        // Update user status
        await db.query(
          `UPDATE users
           SET email_delivery_status = 'bounced',
               email_bounce_reason = ?,
               email_bounce_code = ?
           WHERE ${targetUserId ? "id = ? OR " : ""}email = ?`,
          targetUserId ? [bounceReason, bounceCode, targetUserId, email] : [bounceReason, bounceCode, email]
        );

        console.warn(`[SendGridWebhook] Handled bounce for ${email}: ${bounceReason}`);
      } else if (eventType === "dropped") {
        const bounceCode = status || "dropped";
        const bounceReason = "Email could not be delivered because this address is suppressed.";

        // Record suppression
        await recordSuppression(email, bounceReason, bounceCode, "sendgrid");

        // Update user status to 'dropped'
        await db.query(
          `UPDATE users
           SET email_delivery_status = 'dropped',
               email_bounce_reason = ?,
               email_bounce_code = ?
           WHERE ${targetUserId ? "id = ? OR " : ""}email = ?`,
          targetUserId ? [bounceReason, bounceCode, targetUserId, email] : [bounceReason, bounceCode, email]
        );

        console.warn(`[SendGridWebhook] Handled dropped for ${email}: ${bounceReason}`);
      } else if (eventType === "delivered") {
        // Mark user as delivered (unless already hard bounced or dropped)
        await db.query(
          `UPDATE users
           SET email_delivery_status = 'delivered',
               email_bounce_reason = NULL,
               email_bounce_code = NULL
           WHERE (${targetUserId ? "id = ? OR " : ""}email = ?) AND email_delivery_status NOT IN ('bounced', 'dropped')`,
          targetUserId ? [targetUserId, email] : [email]
        );
        console.log(`[SendGridWebhook] Email delivered successfully to ${email}`);
      } else if (eventType === "deferred") {
        // Mark user as deferred (temporary delay)
        await db.query(
          `UPDATE users
           SET email_delivery_status = 'deferred',
               email_bounce_reason = 'Verification email delivery is deferred. Please wait a few moments.'
           WHERE (${targetUserId ? "id = ? OR " : ""}email = ?) AND email_delivery_status NOT IN ('delivered', 'bounced', 'dropped')`,
          targetUserId ? [targetUserId, email] : [email]
        );
      } else if (eventType === "blocked") {
        const blockReason = reason ? String(reason).slice(0, 255) : "Delivery blocked by recipient server";
        await db.query(
          `UPDATE users
           SET email_delivery_status = 'blocked',
               email_bounce_reason = ?
           WHERE (${targetUserId ? "id = ? OR " : ""}email = ?) AND email_delivery_status != 'delivered'`,
          targetUserId ? [blockReason, targetUserId, email] : [blockReason, email]
        );
      }

      processedCount++;
    } catch (eventErr) {
      console.error(`[SendGridWebhook] Error updating state for ${email}:`, eventErr.message);
    }
  }

  return processedCount;
}

module.exports = {
  verifySendGridSignature,
  processSendGridEvents,
  parsePublicKey,
};
