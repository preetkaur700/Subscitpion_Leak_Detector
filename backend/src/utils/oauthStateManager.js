// src/utils/oauthStateManager.js
const jwt = require("jsonwebtoken");
const crypto = require("crypto");

// In-memory cache for consumed nonces to prevent OAuth state replay attacks within the 10-minute validity window
const consumedNonces = new Map();

// Periodic prune every 5 minutes
setInterval(() => {
  const now = Date.now();
  for (const [nonce, expiresAt] of consumedNonces.entries()) {
    if (now > expiresAt) {
      consumedNonces.delete(nonce);
    }
  }
}, 5 * 60 * 1000).unref();

const COOKIE_NAME_SHARED = "subsense_oauth_nonce";
const STATE_TTL_SECONDS = 10 * 60; // 10 minutes

/**
 * Returns standard cookie options for OAuth state and anti-CSRF cookies.
 */
function getOAuthCookieOptions(maxAgeMs = STATE_TTL_SECONDS * 1000) {
  return {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
    path: "/api",
    maxAge: maxAgeMs,
  };
}

/**
 * Helper to safely extract and decode cookie value by name from request headers or req.cookies.
 * Handles URL decoding (%3A -> :) and strips any wrapping quotes.
 */
function extractCookie(req, name) {
  if (!req || !name) return null;

  if (req.cookies && typeof req.cookies[name] === "string") {
    return req.cookies[name];
  }

  const cookieHeader = req.headers?.cookie;
  if (!cookieHeader || typeof cookieHeader !== "string") return null;

  const prefix = `${name}=`;
  const items = cookieHeader.split(";");
  for (const item of items) {
    const trimmed = item.trim();
    if (trimmed.startsWith(prefix)) {
      let val = trimmed.slice(prefix.length);
      if (
        (val.startsWith('"') && val.endsWith('"')) ||
        (val.startsWith("'") && val.endsWith("'"))
      ) {
        val = val.slice(1, -1);
      }
      try {
        return decodeURIComponent(val);
      } catch {
        return val;
      }
    }
  }
  return null;
}

/**
 * Constant-time safe string comparison to prevent timing side-channel attacks.
 */
function safeCompare(a, b) {
  if (typeof a !== "string" || typeof b !== "string") return false;
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length === 0 || bufB.length === 0 || bufA.length !== bufB.length) {
    return false;
  }
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Helper to clear an OAuth cookie across all relevant path scopes.
 */
function clearCookieEverywhere(res, cookieName) {
  if (!res || typeof res.clearCookie !== "function" || !cookieName) return;
  const baseOpts = {
    httpOnly: true,
    secure: process.env.NODE_ENV === "production",
    sameSite: "lax",
  };
  res.clearCookie(cookieName, { ...baseOpts, path: "/api" });
  res.clearCookie(cookieName, { ...baseOpts, path: "/" });
  res.clearCookie(cookieName, { ...baseOpts, path: "/api/auth" });
  res.clearCookie(cookieName, { ...baseOpts, path: "/api/gmail" });
}

/**
 * Helper to clear all known state cookies (attempt-specific, shared, and legacy).
 */
function clearAllKnownStateCookies(res, attemptCookieName = null) {
  if (attemptCookieName) {
    clearCookieEverywhere(res, attemptCookieName);
  }
  clearCookieEverywhere(res, COOKIE_NAME_SHARED);
  clearCookieEverywhere(res, "subsense_oauth_state");
  clearCookieEverywhere(res, "subsense_gmail_oauth_state");
}

/**
 * Generates a fresh, short-lived, cryptographically secure OAuth state JWT
 * and sets anti-CSRF HTTP-only cookies.
 *
 * Uses a per-attempt state/nonce design so that concurrent tabs or different
 * flows (login, registration, Gmail connect) never overwrite one another.
 *
 * @param {object} res - Express response object
 * @param {object} payload - Custom claims { purpose, id, intent, ... }
 * @returns {string} Signed JWT state token
 */
function createOAuthState(res, payload = {}) {
  // Generate a distinct attempt ID (sid), cryptographic nonce, and correlation ID (cid)
  const attemptId = crypto.randomBytes(8).toString("hex");
  const nonce = crypto.randomBytes(16).toString("hex");
  const correlationId = crypto.randomBytes(4).toString("hex");
  const now = Date.now();

  const stateToken = jwt.sign(
    {
      ...payload,
      sid: attemptId,
      nonce,
      cid: correlationId,
      ts: now,
    },
    (process.env.JWT_SECRET || "").trim(),
    { expiresIn: `${STATE_TTL_SECONDS}s` }
  );

  // Store clean hex nonce in the anti-CSRF cookies
  const cookieOptions = getOAuthCookieOptions();

  // 1. Set attempt-specific cookie to isolate concurrent tabs/flows
  const attemptCookieName = `subsense_oauth_${attemptId}`;
  res.cookie(attemptCookieName, nonce, cookieOptions);

  // 2. Set shared fallback cookie for single-cookie backwards compatibility
  res.cookie(COOKIE_NAME_SHARED, nonce, cookieOptions);

  // Safe diagnostic log (never logs tokens, codes, or full nonce)
  const flowType = payload.purpose || "google_login";
  const intentStr = payload.intent ? ` (${payload.intent})` : "";
  console.log(
    `[OAuth Safe Diagnostic] Initiated flow: ${flowType}${intentStr}, CID: ${correlationId}, Sid: ${attemptId}, CookieSet: ${attemptCookieName}`
  );

  return stateToken;
}

/**
 * Validates the OAuth callback state, checks anti-CSRF cookies,
 * prevents replay attacks, and handles cancellation / errors safely.
 *
 * @param {object} req - Express request object
 * @param {object} res - Express response object
 * @param {string} defaultRedirectUrl - URL to redirect to on failure
 * @returns {Promise<{ valid: boolean, state?: object, code?: string, errorRedirectUrl?: string }>}
 */
function validateOAuthState(req, res, defaultRedirectUrl = "/login") {
  const FRONTEND_URL = (process.env.FRONTEND_URL || "http://localhost:5173").replace(/\/$/, "");
  const targetBaseDefault = `${FRONTEND_URL}${defaultRedirectUrl || "/login"}`;

  let { code, state: rawStateParam, error: oauthError } = req.query || {};

  // 1. Validate parameter uniqueness (prevent HTTP Parameter Pollution attacks)
  if (Array.isArray(rawStateParam)) {
    console.warn("[OAuth Security] Duplicate state parameter detected (HPP). Request rejected.");
    clearAllKnownStateCookies(res);
    return {
      valid: false,
      errorRedirectUrl: `${targetBaseDefault}?error=invalid_state`,
    };
  }

  if (Array.isArray(code)) {
    console.warn("[OAuth Security] Duplicate code parameter detected (HPP). Request rejected.");
    clearAllKnownStateCookies(res);
    return {
      valid: false,
      errorRedirectUrl: `${targetBaseDefault}?error=invalid_oauth_callback`,
    };
  }

  // 2. Sanitize single string state parameter
  let stateParam = rawStateParam;
  if (typeof stateParam === "string") {
    stateParam = stateParam.trim();
    if (
      (stateParam.startsWith('"') && stateParam.endsWith('"')) ||
      (stateParam.startsWith("'") && stateParam.endsWith("'"))
    ) {
      stateParam = stateParam.slice(1, -1).trim();
    }
    if (/%[0-9a-fA-F]{2}/.test(stateParam)) {
      try {
        stateParam = decodeURIComponent(stateParam).trim();
      } catch {}
    }
  }

  if (!stateParam || stateParam === "undefined" || stateParam === "null") {
    stateParam = null;
  }

  // 3. Handle Google's cancellation or error before attempting code exchange
  if (oauthError) {
    const errorStr = typeof oauthError === "string" ? oauthError : "unknown_error";
    let attemptCookieName = null;
    let decodedPurpose = null;
    let decodedIntent = null;
    let correlationId = "unknown";

    // Attempt to peek state claims for cookie cleanup and proper return routing, without trusting unverified claims for authorization
    try {
      const decoded = jwt.decode(stateParam);
      if (decoded?.sid && typeof decoded.sid === "string") {
        attemptCookieName = `subsense_oauth_${decoded.sid}`;
      }
      if (decoded?.purpose && typeof decoded.purpose === "string") {
        decodedPurpose = decoded.purpose;
      }
      if (decoded?.intent && typeof decoded.intent === "string") {
        decodedIntent = decoded.intent;
      }
      if (decoded?.cid && typeof decoded.cid === "string") {
        correlationId = decoded.cid;
      }
    } catch {}

    clearAllKnownStateCookies(res, attemptCookieName);

    const isGmail =
      decodedPurpose === "gmail_connect" ||
      defaultRedirectUrl === "/connect-gmail" ||
      Boolean(req.baseUrl && req.baseUrl.includes("/gmail"));
    const isRegister = decodedIntent === "register" || defaultRedirectUrl === "/register";

    let friendlyCode = errorStr;
    if (errorStr === "access_denied") {
      friendlyCode = isGmail ? "access_denied" : "google_auth_failed";
    }

    const redirectPath = isGmail
      ? "/connect-gmail"
      : isRegister
      ? "/register"
      : (defaultRedirectUrl || "/login");

    // Safe diagnostic log: distinguish user cancellation vs configuration error, route context, and flow purpose
    const isUserCancellation = errorStr === "access_denied";
    const diagnosticCategory = isUserCancellation ? "USER_CANCELLED_OR_DENIED" : "GOOGLE_OAUTH_ERROR";
    console.warn(
      `[OAuth Safe Diagnostic] ${diagnosticCategory}: Google returned error "${errorStr}" on route "${req.originalUrl || req.baseUrl}" (flow: ${decodedPurpose || "unknown"}, CID: ${correlationId}). Redirecting to: ${redirectPath}?error=${friendlyCode}`
    );

    return {
      valid: false,
      errorRedirectUrl: `${FRONTEND_URL}${redirectPath}?error=${encodeURIComponent(friendlyCode)}`,
    };
  }

  // 4. Validate state existence
  if (!stateParam) {
    console.warn("[OAuth Safe Diagnostic] Callback invoked with missing state parameter.");
    clearAllKnownStateCookies(res);
    return {
      valid: false,
      errorRedirectUrl: `${targetBaseDefault}?error=missing_state`,
    };
  }

  // 5. Verify JWT state cryptographically (Signature & Expiration)
  // Do NOT trust unverified tokens for security decisions
  let verifiedState;
  try {
    const jwtSecret = (process.env.JWT_SECRET || "").trim();
    verifiedState = jwt.verify(stateParam, jwtSecret);
  } catch (err) {
    const reason = err.name === "TokenExpiredError" ? "JWT_EXPIRED" : "JWT_VERIFY_FAILED";
    console.error(`[OAuth Safe Diagnostic] Invalid state token: ${reason} (${err.message})`);
    clearAllKnownStateCookies(res);
    return {
      valid: false,
      errorRedirectUrl: `${targetBaseDefault}?error=invalid_state`,
    };
  }

  // Determine flow context and redirect target from the VERIFIED state
  const flowType = verifiedState.purpose || "google_login";
  const correlationId = verifiedState.cid || "none";
  const isGmailConnect =
    flowType === "gmail_connect" ||
    defaultRedirectUrl === "/connect-gmail" ||
    Boolean(req.baseUrl && req.baseUrl.includes("/gmail"));
  const isRegister = verifiedState.intent === "register";
  const targetPath = isGmailConnect
    ? "/connect-gmail"
    : isRegister
    ? "/register"
    : (defaultRedirectUrl || "/login");
  const targetBase = `${FRONTEND_URL}${targetPath}`;

  // 6. Read anti-CSRF cookie: Check attempt-specific cookie first, then shared/legacy fallbacks
  const attemptCookieName = verifiedState.sid ? `subsense_oauth_${verifiedState.sid}` : null;
  let rawCookie = null;
  let matchedCookieSource = null;

  if (attemptCookieName) {
    rawCookie = extractCookie(req, attemptCookieName);
    if (rawCookie) {
      matchedCookieSource = attemptCookieName;
    }
  }

  if (!rawCookie) {
    rawCookie = extractCookie(req, COOKIE_NAME_SHARED);
    if (rawCookie) {
      matchedCookieSource = COOKIE_NAME_SHARED;
    }
  }

  if (!rawCookie) {
    rawCookie = extractCookie(req, "subsense_oauth_state") || extractCookie(req, "subsense_gmail_oauth_state");
    if (rawCookie) {
      matchedCookieSource = "legacy_cookie";
    }
  }

  // If no cookie was presented, reject potential CSRF
  if (!rawCookie) {
    console.error(
      `[OAuth Safe Diagnostic] Flow: ${flowType}, CID: ${correlationId}, CookiePresent: false, Result: REJECTED, Reason: COOKIE_MISSING`
    );
    clearAllKnownStateCookies(res, attemptCookieName);
    return {
      valid: false,
      errorRedirectUrl: `${targetBase}?error=invalid_state`,
    };
  }

  // 7. Extract cookie nonce and validate against verifiedState.nonce using constant-time comparison
  const parts = rawCookie.split(":");
  const cookieNonce = parts[0];

  const isNonceMatch = verifiedState.nonce && safeCompare(cookieNonce, verifiedState.nonce);
  if (!isNonceMatch) {
    console.error(
      `[OAuth Safe Diagnostic] Flow: ${flowType}, CID: ${correlationId}, CookiePresent: true (${matchedCookieSource}), Result: REJECTED, Reason: NONCE_MISMATCH`
    );
    clearAllKnownStateCookies(res, attemptCookieName);
    return {
      valid: false,
      errorRedirectUrl: `${targetBase}?error=invalid_state`,
    };
  }

  // 8. Replay attack prevention: Ensure nonce hasn't been consumed
  if (verifiedState.nonce) {
    if (consumedNonces.has(verifiedState.nonce)) {
      console.warn(
        `[OAuth Safe Diagnostic] Flow: ${flowType}, CID: ${correlationId}, CookiePresent: true, Result: REJECTED, Reason: REPLAY_DETECTED`
      );
      clearAllKnownStateCookies(res, attemptCookieName);
      return {
        valid: false,
        errorRedirectUrl: `${targetBase}?error=invalid_state`,
      };
    }
    // Mark nonce as consumed
    consumedNonces.set(verifiedState.nonce, Date.now() + STATE_TTL_SECONDS * 1000);
  }

  // 9. Successfully verified! Clear state cookies for this attempt
  clearAllKnownStateCookies(res, attemptCookieName);

  console.log(
    `[OAuth Safe Diagnostic] Flow: ${flowType}, CID: ${correlationId}, CookiePresent: true (${matchedCookieSource}), Result: VALID`
  );

  // 10. Verify authorization code existence
  if (!code || typeof code !== "string" || !code.trim()) {
    console.warn(
      `[OAuth Safe Diagnostic] Flow: ${flowType}, CID: ${correlationId}, Result: REJECTED, Reason: MISSING_CODE`
    );
    return {
      valid: false,
      errorRedirectUrl: `${targetBase}?error=invalid_oauth_callback`,
    };
  }

  return {
    valid: true,
    code: code.trim(),
    state: verifiedState,
  };
}

module.exports = {
  createOAuthState,
  validateOAuthState,
  consumedNonces,
  extractCookie,
  safeCompare,
  getOAuthCookieOptions,
  clearCookieEverywhere,
};
