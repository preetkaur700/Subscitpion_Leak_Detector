/**
 * gmailUrlHelper.js
 *
 * Centralized, RFC 3986-compliant Gmail deep-link builder.
 *
 * Resolves the Google "Temporary Error (404) - Account temporarily unavailable"
 * defect caused by embedding percent-encoded email addresses in the URL path:
 *
 *   DEFECTIVE: https://mail.google.com/mail/u/user%40gmail.com/#all/{msgId} -> Triggers Google HTTP 404
 *   CORRECT:   https://mail.google.com/mail/u/0/?authuser=user%40gmail.com#all/{msgId}
 *   INBOX:     https://mail.google.com/mail/u/0/?authuser=user%40gmail.com
 *   FALLBACK:  https://mail.google.com/mail/u/0/#all/{msgId} (when email is unknown)
 *              https://mail.google.com/mail/u/0/ (when message ID is unavailable)
 */

/**
 * Validates that an identifier matches Gmail API message ID format.
 * Rejects nulls, empties, non-strings, numeric DB auto-increments, and mock/dummy prefixes.
 *
 * @param {any} messageId
 * @returns {boolean}
 */
function isValidGmailMessageId(messageId) {
  if (!messageId || typeof messageId !== "string") return false;
  const trimmed = messageId.trim();
  if (!trimmed) return false;

  // Reject dummy, placeholder, or synthetic test IDs
  if (
    trimmed.startsWith("legacy_") ||
    trimmed.startsWith("manual_") ||
    trimmed.startsWith("test_") ||
    trimmed.startsWith("dummy_") ||
    trimmed.startsWith("mock_")
  ) {
    return false;
  }

  // Reject database auto-increment integer IDs (e.g. "1", "283")
  if (/^\d{1,8}$/.test(trimmed)) {
    return false;
  }

  // Gmail API message IDs are typically 16 hex characters (e.g. "19c75bef64e4749f")
  // or base64/alphanumeric identifiers up to 40 characters
  return /^[a-fA-F0-9]{10,32}$/.test(trimmed) || /^[a-zA-Z0-9_-]{10,40}$/.test(trimmed);
}

/**
 * Validates a Gmail thread ID.
 *
 * @param {any} threadId
 * @returns {boolean}
 */
function isValidGmailThreadId(threadId) {
  return isValidGmailMessageId(threadId);
}

/**
 * Validates an email address string.
 *
 * @param {any} email
 * @returns {boolean}
 */
function isValidAccountEmail(email) {
  if (!email || typeof email !== "string") return false;
  const trimmed = email.trim();
  return /^[^\s@]+@[^\s@]+\.[a-zA-Z0-9-]{2,}$/.test(trimmed);
}

/**
 * Constructs a privacy-safe, non-404 Gmail URL for messages, threads, or inboxes.
 *
 * @param {object} params
 * @param {string|null} [params.messageId] - Real Gmail API message ID
 * @param {string|null} [params.threadId] - Real Gmail API thread ID
 * @param {string|null} [params.accountEmail] - Connected Gmail account email
 * @param {string|number|null} [params.connectionId] - Database connection ID for logging
 * @param {string|null} [params.urlType] - Optional override ("message", "thread", "inbox")
 * @returns {string} Fully formed, safe Gmail URL
 */
function buildGmailUrl({
  messageId = null,
  threadId = null,
  accountEmail = null,
  connectionId = null,
  urlType: requestedType = null,
} = {}) {
  const hasValidMsg = isValidGmailMessageId(messageId);
  const hasValidThread = isValidGmailThreadId(threadId);
  const hasValidEmail = isValidAccountEmail(accountEmail);

  let urlType = "inbox";
  let fragment = "";

  if (requestedType === "thread" && hasValidThread) {
    urlType = "thread";
    fragment = `#thread-f:${encodeURIComponent(threadId.trim())}`;
  } else if (hasValidMsg) {
    urlType = "message";
    fragment = `#all/${encodeURIComponent(messageId.trim())}`;
  } else if (hasValidThread) {
    urlType = "thread";
    fragment = `#thread-f:${encodeURIComponent(threadId.trim())}`;
  } else {
    urlType = "inbox";
    fragment = "";
  }

  let finalUrl;
  if (hasValidEmail) {
    const encodedEmail = encodeURIComponent(accountEmail.trim().toLowerCase());
    finalUrl = fragment
      ? `https://mail.google.com/mail/u/0/?authuser=${encodedEmail}${fragment}`
      : `https://mail.google.com/mail/u/0/?authuser=${encodedEmail}`;
  } else {
    finalUrl = fragment
      ? `https://mail.google.com/mail/u/0/${fragment}`
      : `https://mail.google.com/mail/u/0/`;
  }

  // Privacy-safe diagnostic logging (never log tokens or private contents)
  if (process.env.DEBUG_GMAIL_URL || process.env.NODE_ENV === "development") {
    console.log(
      `[gmailUrlHelper] Generated Gmail URL: type=${urlType}, hasMessageId=${hasValidMsg}, hasThreadId=${hasValidThread}, connectionId=${connectionId || "none"}, isValid=true`
    );
  }

  return finalUrl;
}

/**
 * Legacy-compatible helper for building message URLs.
 * If messageId is invalid or missing, safely falls back to the connected account's inbox.
 *
 * @param {string|null} messageId
 * @param {string|null} accountEmail
 * @param {string|number|null} connectionId
 * @returns {string|null}
 */
function buildGmailMessageUrl(messageId, accountEmail = null, connectionId = null) {
  if (!isValidGmailMessageId(messageId)) {
    // If an account email is provided, fall back to that account's inbox instead of returning null or broken link
    if (isValidAccountEmail(accountEmail)) {
      return buildGmailUrl({ accountEmail, connectionId });
    }
    return null;
  }
  return buildGmailUrl({ messageId, accountEmail, connectionId });
}

/**
 * Builds an inbox URL for a connected account.
 *
 * @param {string|null} accountEmail
 * @param {string|number|null} connectionId
 * @returns {string}
 */
function buildGmailInboxUrl(accountEmail = null, connectionId = null) {
  return buildGmailUrl({ accountEmail, connectionId });
}

module.exports = {
  isValidGmailMessageId,
  isValidGmailThreadId,
  isValidAccountEmail,
  buildGmailUrl,
  buildGmailMessageUrl,
  buildGmailInboxUrl,
};
