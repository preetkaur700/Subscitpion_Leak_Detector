/**
 * gmailUrlHelper.js (Frontend)
 *
 * Centralized, RFC 3986-compliant Gmail deep-link builder for SubSense AI frontend.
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
export function isValidGmailMessageId(messageId) {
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
export function isValidGmailThreadId(threadId) {
  return isValidGmailMessageId(threadId);
}

/**
 * Validates an email address string.
 *
 * @param {any} email
 * @returns {boolean}
 */
export function isValidAccountEmail(email) {
  if (!email || typeof email !== "string") return false;
  const trimmed = email.trim();
  return trimmed.includes("@") && !trimmed.includes(" ") && trimmed.length >= 5;
}

/**
 * Constructs a privacy-safe, non-404 Gmail URL for messages, threads, or inboxes.
 *
 * @param {object} params
 * @param {string|null} [params.messageId] - Real Gmail API message ID
 * @param {string|null} [params.threadId] - Real Gmail API thread ID
 * @param {string|null} [params.accountEmail] - Connected Gmail account email
 * @returns {string} Fully formed, safe Gmail URL
 */
export function buildGmailUrl({ messageId = null, threadId = null, accountEmail = null } = {}) {
  const hasValidMsg = isValidGmailMessageId(messageId);
  const hasValidThread = !hasValidMsg && isValidGmailThreadId(threadId);
  const hasValidEmail = isValidAccountEmail(accountEmail);

  let fragment = "";
  if (hasValidMsg) {
    fragment = `#all/${encodeURIComponent(messageId.trim())}`;
  } else if (hasValidThread) {
    fragment = `#all/${encodeURIComponent(threadId.trim())}`;
  } else {
    fragment = "";
  }

  if (hasValidEmail) {
    const encodedEmail = encodeURIComponent(accountEmail.trim().toLowerCase());
    return fragment
      ? `https://mail.google.com/mail/u/0/?authuser=${encodedEmail}${fragment}`
      : `https://mail.google.com/mail/u/0/?authuser=${encodedEmail}`;
  }

  return fragment
    ? `https://mail.google.com/mail/u/0/${fragment}`
    : `https://mail.google.com/mail/u/0/`;
}

/**
 * Builds an inbox URL for a connected account.
 *
 * @param {string|null} accountEmail
 * @returns {string}
 */
export function buildGmailInboxUrl(accountEmail = null) {
  return buildGmailUrl({ accountEmail });
}

/**
 * Resolves the appropriate Gmail URL for a payment record.
 * Prioritizes backend-supplied original_email_url if valid and non-404,
 * otherwise dynamically builds the URL with graceful inbox fallback.
 *
 * @param {object} payment - Payment row
 * @param {string|null} fallbackEmail - User's active connected Gmail email
 * @returns {string|null} Safe Gmail URL or null if non-Gmail payment
 */
export function getOriginalGmailUrl(payment, fallbackEmail = null) {
  if (!payment) return null;

  // Non-Gmail payments (manual, play, apple) do not have Gmail URLs
  if (payment.source && payment.source !== "gmail") {
    return null;
  }

  const targetEmail = payment.gmail_account_email || fallbackEmail || null;

  // If backend provided an existing original_email_url, sanitize it if it has the defective /u/{email}/ format
  if (payment.original_email_url && typeof payment.original_email_url === "string") {
    // Detect and fix legacy defective pattern: https://mail.google.com/mail/u/{email}/#all/{id}
    const legacyPattern = /^https:\/\/mail\.google\.com\/mail\/u\/([^/?#]+)(\/)?(#all\/([a-zA-Z0-9_-]+))?/;
    const match = payment.original_email_url.match(legacyPattern);
    if (match) {
      const capturedUser = decodeURIComponent(match[1]);
      const capturedMsgId = match[4];
      if (capturedUser.includes("@")) {
        return buildGmailUrl({
          messageId: capturedMsgId || payment.email_id || payment.source_id,
          accountEmail: capturedUser,
        });
      }
    }
    return payment.original_email_url;
  }

  const rawId = payment.email_id || payment.source_id;
  const messageId = isValidGmailMessageId(rawId) ? rawId : null;

  // If message ID is unavailable or invalid, but payment is from Gmail, fall back to inbox
  return buildGmailUrl({
    messageId,
    accountEmail: targetEmail,
  });
}

/**
 * Detects if the current client is on a mobile phone or small screen size.
 * Evaluates viewport width (<= 768px), touch pointer matching, and mobile User Agents.
 *
 * @returns {boolean}
 */
export function isMobileOrSmallScreen() {
  if (typeof window === "undefined") return false;

  try {
    // 1. Viewport width check (<= 768px is the universal mobile/tablet threshold)
    const isSmallViewport =
      (typeof window.innerWidth === "number" && window.innerWidth <= 768) ||
      (window.screen && typeof window.screen.width === "number" && window.screen.width <= 768);

    // 2. Responsive media query check
    const matchesSmallMedia =
      typeof window.matchMedia === "function" &&
      (window.matchMedia("(max-width: 768px)").matches ||
        window.matchMedia("(pointer: coarse) and (max-width: 1024px)").matches);

    // 3. Mobile browser User Agent check (smartphones, iPhones, Androids, etc.)
    const isMobileUA =
      /Android|webOS|iPhone|iPod|BlackBerry|IEMobile|Opera Mini/i.test(
        navigator.userAgent || ""
      );

    return Boolean(isSmallViewport || matchesSmallMedia || isMobileUA);
  } catch {
    return false;
  }
}

/**
 * Safely and adaptively opens a Gmail URL:
 * - On desktop / regular screens: Opens ONLY in a new/next tab (_blank).
 *   Prevents navigating away from the current tab.
 * - On mobile phones / small screens (<= 768px): Opens in the own/current tab (_self),
 *   allowing clean handoff to the mobile Gmail app or browser view without tab stacking.
 * - Calling with a DOM click event automatically calls preventDefault() and stopPropagation()
 *   to eliminate duplicate opening caused by native anchor tag navigation.
 *
 * @param {string} url - Target Gmail URL
 * @param {Event|string|null} [eventOrFallback] - Optional DOM click event OR fallback URL
 * @param {string|null} [maybeFallback] - Optional inbox URL fallback if 2nd arg was event
 */
export function openGmailSafely(url, eventOrFallback = null, maybeFallback = null) {
  let event = null;
  let fallbackInboxUrl = null;

  if (eventOrFallback && typeof eventOrFallback.preventDefault === "function") {
    event = eventOrFallback;
    fallbackInboxUrl = typeof maybeFallback === "string" ? maybeFallback : null;
  } else if (typeof eventOrFallback === "string") {
    fallbackInboxUrl = eventOrFallback;
  }

  // Prevent default anchor / button action to avoid double-opening
  if (event) {
    try {
      event.preventDefault();
      event.stopPropagation();
    } catch {}
  }

  if (!url || typeof url !== "string") {
    console.warn("[gmailUrlHelper] Cannot open empty or invalid URL.");
    return;
  }

  const isMobile = isMobileOrSmallScreen();

  if (isMobile) {
    // Small screen / mobile phone: Open in OWN tab
    try {
      window.location.assign(url);
    } catch (err) {
      console.warn("[gmailUrlHelper] location.assign failed, using location.href fallback:", err);
      window.location.href = url;
    }
  } else {
    // Desktop / regular screen: Open ONLY in NEXT tab
    try {
      window.open(url, "_blank", "noopener,noreferrer");
    } catch (err) {
      console.error("[gmailUrlHelper] Error opening Gmail URL in new tab:", err);
      if (fallbackInboxUrl) {
        try {
          window.open(fallbackInboxUrl, "_blank", "noopener,noreferrer");
        } catch {}
      }
    }
  }
}
