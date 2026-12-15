/**
 * gmailErrors.js
 *
 * Centralized error classification and backoff calculation for Google Gmail API.
 * Accurately differentiates:
 * 1. Permanent Authentication Failures (invalid_grant, revoked/expired token, credential corruption)
 * 2. Rate Limits & Quota Exceeded (Units per minute per user, Total Query Cost, 429, 403)
 * 3. Transient Network Errors (ECONNRESET, ETIMEDOUT, 502, 503, 504)
 */

/**
 * Determines whether an error is a Gmail API rate limit or quota exceeded error.
 * Handles HTTP 429 and Google Cloud HTTP 403 quota metric errors.
 *
 * @param {any} err
 * @returns {boolean}
 */
function isQuotaError(err) {
  if (!err) return false;
  const status = err.code || err.status || err.response?.status;
  const msg = String(err.message || "").toLowerCase();
  const resData = String(JSON.stringify(err.response?.data || "")).toLowerCase();

  if (status === 429) return true;

  if (status === 403) {
    if (
      msg.includes("quota") ||
      msg.includes("rate") ||
      msg.includes("limit") ||
      msg.includes("units per minute") ||
      msg.includes("total query cost") ||
      resData.includes("quotaexceeded") ||
      resData.includes("ratelimitexceeded") ||
      resData.includes("userratelimitexceeded") ||
      resData.includes("dailylimitexceeded")
    ) {
      return true;
    }
  }

  return (
    msg.includes("quota exceeded") ||
    msg.includes("rate limit") ||
    msg.includes("units per minute per user") ||
    msg.includes("total query cost") ||
    resData.includes("quotaexceeded") ||
    resData.includes("ratelimitexceeded") ||
    resData.includes("userratelimitexceeded")
  );
}

/**
 * Determines whether an error is a transient network or server unavailability issue.
 *
 * @param {any} err
 * @returns {boolean}
 */
function isNetworkError(err) {
  if (!err) return false;
  const code = err.code || "";
  const msg = String(err.message || "").toLowerCase();
  const status = err.status || err.response?.status;

  return (
    code === "ECONNRESET" ||
    code === "ETIMEDOUT" ||
    code === "ENOTFOUND" ||
    code === "EAI_AGAIN" ||
    code === "ERR_NETWORK" ||
    status === 502 ||
    status === 503 ||
    status === 504 ||
    msg.includes("network") ||
    msg.includes("timeout") ||
    msg.includes("econnreset") ||
    msg.includes("etimedout") ||
    msg.includes("fetch failed") ||
    msg.includes("failed to fetch") ||
    msg.includes("socket")
  );
}

/**
 * Determines whether an error is due to an expired, revoked, or unreadable OAuth refresh token.
 * Strictly separates permanent auth failures from quota, rate limit, or network errors.
 *
 * @param {any} err
 * @returns {boolean}
 */
function isAuthRevokedError(err) {
  if (!err) return false;

  // Never classify quota or network errors as auth revoked
  if (isQuotaError(err)) return false;
  if (isNetworkError(err)) return false;

  const msg = String(err.message || "").toLowerCase();
  const resData = String(JSON.stringify(err.response?.data || "")).toLowerCase();

  // Explicit Google OAuth invalid_grant / revoked token responses
  if (
    msg.includes("invalid_grant") ||
    resData.includes("invalid_grant") ||
    msg.includes("token has been expired or revoked") ||
    resData.includes("token has been expired or revoked") ||
    msg.includes("unauthorized_client") ||
    resData.includes("unauthorized_client")
  ) {
    return true;
  }

  // Cryptographic token storage / IV corruption errors
  if (
    msg.includes("invalid initialization vector") ||
    msg.includes("token decryption failed") ||
    msg.includes("bad decrypt") ||
    msg.includes("invalid ciphertext") ||
    msg.includes("token format must be") ||
    msg.includes("credentials corrupted") ||
    msg.includes("unreadable")
  ) {
    return true;
  }

  // HTTP 401 Unauthorized explicitly indicates invalid/rejected credentials
  const status = err.code || err.status || err.response?.status;
  if (status === 401) {
    return true;
  }

  // Note: We intentionally do NOT treat generic HTTP 400 as auth revoked!
  return false;
}

/**
 * Calculates retry-after delay in seconds based on Google API headers or exponential backoff with jitter.
 *
 * @param {any} err - Caught error
 * @param {number} [attempt=1] - Retry attempt count
 * @returns {number} Seconds to back off
 */
function getRetryAfterSeconds(err, attempt = 1) {
  const headers = err?.response?.headers || {};
  const retryHeader = headers["retry-after"] || headers["Retry-After"];

  if (retryHeader) {
    const parsed = parseInt(retryHeader, 10);
    if (Number.isFinite(parsed) && parsed > 0) {
      return Math.min(parsed, 1800); // Capped at 30 minutes
    }
    const dateParsed = new Date(retryHeader);
    if (!Number.isNaN(dateParsed.getTime())) {
      const diffSec = Math.ceil((dateParsed.getTime() - Date.now()) / 1000);
      if (diffSec > 0) return Math.min(diffSec, 1800);
    }
  }

  // Exponential backoff with jitter: 30s, 60s, 120s, 240s, capped at 900s (15 min)
  const base = Math.min(900, Math.pow(2, Math.max(0, attempt - 1)) * 30);
  const jitter = Math.floor(Math.random() * 15); // 0-14s jitter
  return base + jitter;
}

/**
 * Validates whether a history ID string is numeric.
 *
 * @param {any} val
 * @returns {boolean}
 */
function isNumericHistoryId(val) {
  if (val === null || val === undefined) return false;
  const s = String(val).trim();
  return /^\d+$/.test(s);
}

/**
 * Helper to pause execution for a given number of milliseconds.
 *
 * @param {number} ms
 * @returns {Promise<void>}
 */
const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

module.exports = {
  isQuotaError,
  isNetworkError,
  isAuthRevokedError,
  getRetryAfterSeconds,
  isNumericHistoryId,
  delay,
};
