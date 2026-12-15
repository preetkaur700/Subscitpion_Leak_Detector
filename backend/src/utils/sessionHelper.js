const crypto = require("crypto");
const jwt = require("jsonwebtoken");
const { pool: db } = require("../config/db");
const { randomToken, hashToken, cookieOptions } = require("./authSecurity");

function clientIp(req) {
  return String(req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "").split(",")[0].trim();
}

function device(req) {
  return String(req.headers["user-agent"] || "Unknown device").slice(0, 160);
}

function readCookie(req, name) {
  return (req.headers.cookie || "")
    .split(";")
    .map(v => v.trim())
    .find(v => v.startsWith(`${name}=`))
    ?.slice(name.length + 1) || null;
}

async function createSession(req, res, user, remember = false) {
  const id = crypto.randomUUID();
  const refresh = randomToken();
  const days = remember ? Number(process.env.REMEMBER_ME_DAYS || 30) : Number(process.env.SESSION_DAYS || 7);
  const expiresAt = new Date(Date.now() + days * 86400000);

  await db.query(
    "INSERT INTO sessions (id, user_id, refresh_token_hash, device_name, ip_address, user_agent, last_used_at, expires_at) VALUES (?, ?, ?, ?, ?, ?, UTC_TIMESTAMP(), ?)",
    [id, user.id, hashToken(refresh), device(req), clientIp(req), device(req), expiresAt]
  );

  res.cookie("subsense_refresh", `${id}.${refresh}`, cookieOptions(days * 86400000));
  return jwt.sign(
    { id: user.id, email: user.email, sid: id },
    process.env.JWT_SECRET,
    { expiresIn: process.env.ACCESS_TOKEN_TTL || "15m" }
  );
}

/**
 * Validates the refresh token, detects replay theft, rotates the refresh token,
 * issues a new short-lived access token, and sets the updated refresh cookie.
 *
 * @param {object} req - Express request
 * @param {object} res - Express response
 * @param {object} session - Session record from database
 * @param {string} presentedToken - Plaintext refresh token from cookie
 * @returns {Promise<{ accessToken: string, user: object }>}
 */
async function rotateSession(req, res, session, presentedToken) {
  if (!session || !presentedToken) {
    throw new Error("invalid_session");
  }

  // 1. Check if session was already revoked
  if (session.revoked_at) {
    throw new Error("session_revoked");
  }

  // 2. Check if session has expired
  if (new Date(session.expires_at) <= new Date()) {
    throw new Error("session_expired");
  }

  // 3. Verify presented refresh token hash
  const presentedHash = hashToken(presentedToken);
  if (presentedHash !== session.refresh_token_hash) {
    // Possible token theft or replay of an old rotated token!
    // Immediately invalidate the entire session family to contain the breach.
    console.warn(
      `[SecurityAlert] Replayed or invalid refresh token detected for session ${session.id} (user ${session.user_id}). Revoking session.`
    );
    await db.query("UPDATE sessions SET revoked_at = UTC_TIMESTAMP() WHERE id = ?", [session.id]);
    res.clearCookie("subsense_refresh", cookieOptions(0));
    const theftErr = new Error("token_reuse_detected");
    theftErr.status = 401;
    throw theftErr;
  }

  // 4. Token is valid -> ROTATE REFRESH TOKEN
  const newRefreshToken = randomToken();
  const newHash = hashToken(newRefreshToken);

  // Preserve remaining session lifespan
  const remainingMs = Math.max(0, new Date(session.expires_at).getTime() - Date.now());

  await db.query(
    "UPDATE sessions SET refresh_token_hash = ?, last_used_at = UTC_TIMESTAMP(), device_name = ?, ip_address = ?, user_agent = ? WHERE id = ?",
    [newHash, device(req), clientIp(req), device(req), session.id]
  );

  // Set rotated refresh cookie
  res.cookie("subsense_refresh", `${session.id}.${newRefreshToken}`, cookieOptions(remainingMs));

  // Issue new short-lived access token
  const accessToken = jwt.sign(
    { id: session.user_id, email: session.email, sid: session.id },
    process.env.JWT_SECRET,
    { expiresIn: process.env.ACCESS_TOKEN_TTL || "15m" }
  );

  return {
    accessToken,
    user: {
      id: session.user_id,
      email: session.email,
      name: session.name,
    },
  };
}

module.exports = {
  clientIp,
  device,
  readCookie,
  createSession,
  rotateSession,
};
