const crypto = require("crypto");
const { pool: db } = require("../config/db");
const { randomToken, hashToken } = require("../utils/authSecurity");
const { sendTwoFactorOtpEmail } = require("./emailService");

const OTP_TTL_MINUTES = 5;
const RESEND_COOLDOWN_SECONDS = 60;
const MAX_RESENDS = 5;
const MAX_SENDS_PER_HOUR = 6;
const MAX_FAILED_ATTEMPTS_PER_HOUR = 5;

function otpHash(code) {
  const key = process.env.OTP_HASH_SECRET || process.env.JWT_SECRET;
  if (!key) throw new Error("OTP_HASH_SECRET or JWT_SECRET must be set to hash email OTPs");
  return crypto.createHmac("sha256", key).update(`subsense-email-otp-v1:${code}`).digest("hex");
}

function safeEqualHex(left, right) {
  if (!/^[a-f0-9]{64}$/i.test(left || "") || !/^[a-f0-9]{64}$/i.test(right || "")) return false;
  return crypto.timingSafeEqual(Buffer.from(left, "hex"), Buffer.from(right, "hex"));
}

function maskEmail(email) {
  const [name, domain] = String(email || "").split("@");
  if (!domain) return "your registered email";
  return `${name.slice(0, 1)}${"•".repeat(Math.min(Math.max(name.length - 1, 2), 6))}@${domain}`;
}

function freshWindow(startedAt) {
  return !startedAt || Date.now() - new Date(startedAt).getTime() >= 60 * 60 * 1000;
}

async function reserveSend(connection, user) {
  const reset = freshWindow(user.two_factor_otp_send_window_started_at);
  const count = reset ? 0 : Number(user.two_factor_otp_send_count || 0);
  if (count >= MAX_SENDS_PER_HOUR) return false;
  await connection.query(
    "UPDATE users SET two_factor_otp_send_count = ?, two_factor_otp_send_window_started_at = IF(?, UTC_TIMESTAMP(), two_factor_otp_send_window_started_at) WHERE id = ?",
    [count + 1, reset ? 1 : 0, user.id]
  );
  return true;
}

async function deliverOtp(email, code) {
  try {
    const result = await sendTwoFactorOtpEmail(email, code);
    return Boolean(result?.success);
  } catch (error) {
    // Do not log the mail payload or OTP. The mail service sanitizes provider errors.
    console.error("[EmailOTP] Verification email delivery failed.");
    return false;
  }
}

async function createOtpChallenge(userId, purpose, rememberMe = false) {
  const connection = await db.getConnection();
  const token = randomToken();
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  try {
    await connection.beginTransaction();
    const [[user]] = await connection.query(
      "SELECT id, email, email_verified, two_factor_enabled, two_factor_otp_send_count, two_factor_otp_send_window_started_at, two_factor_otp_failed_attempts, two_factor_otp_failed_window_started_at FROM users WHERE id = ? FOR UPDATE",
      [userId]
    );
    if (!user || !user.email_verified) throw Object.assign(new Error("Email verification is required."), { status: 403 });
    if (purpose === "login" && !user.two_factor_enabled) throw Object.assign(new Error("Email OTP two-factor authentication is not enabled."), { status: 409 });
    if ((purpose === "enable" && user.two_factor_enabled) || (purpose === "disable" && !user.two_factor_enabled)) {
      throw Object.assign(new Error("Two-factor settings have changed. Refresh and try again."), { status: 409 });
    }
    const failedReset = freshWindow(user.two_factor_otp_failed_window_started_at);
    const failedCount = failedReset ? 0 : Number(user.two_factor_otp_failed_attempts || 0);
    if (failedCount >= MAX_FAILED_ATTEMPTS_PER_HOUR) {
      throw Object.assign(new Error("Too many incorrect verification codes. Try again in an hour."), { status: 429 });
    }
    const [[active]] = await connection.query("SELECT resend_after, expires_at FROM email_otp_challenges WHERE user_id = ? AND purpose = ? FOR UPDATE", [user.id, purpose]);
    const cooldown = active && new Date(active.expires_at) > new Date() ? Math.ceil((new Date(active.resend_after).getTime() - Date.now()) / 1000) : 0;
    if (cooldown > 0) throw Object.assign(new Error("A verification code was just sent. Use that code or wait before requesting another."), { status: 429, retryAfter: cooldown });
    const allowed = await reserveSend(connection, user);
    if (!allowed) throw Object.assign(new Error("Too many verification emails. Try again in an hour."), { status: 429 });

    await connection.query(
      `INSERT INTO email_otp_challenges (id, user_id, purpose, token_hash, otp_hash, remember_me, attempts, resend_count, resend_after, expires_at)
       VALUES (?, ?, ?, ?, ?, ?, 0, 0, DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? SECOND), DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE))
       ON DUPLICATE KEY UPDATE id = VALUES(id), token_hash = VALUES(token_hash), otp_hash = VALUES(otp_hash), remember_me = VALUES(remember_me), attempts = 0, resend_count = 0, resend_after = VALUES(resend_after), expires_at = VALUES(expires_at), created_at = UTC_TIMESTAMP()`,
      [crypto.randomUUID(), user.id, purpose, hashToken(token), otpHash(code), rememberMe ? 1 : 0, RESEND_COOLDOWN_SECONDS, OTP_TTL_MINUTES]
    );
    await connection.commit();
    const delivered = await deliverOtp(user.email, code);
    return {
      challenge: token,
      delivered,
      email_hint: maskEmail(user.email),
      expires_in_minutes: OTP_TTL_MINUTES,
      resend_after_seconds: RESEND_COOLDOWN_SECONDS,
    };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

async function resendOtp(token) {
  const tokenDigest = hashToken(token);
  const [[lookup]] = await db.query("SELECT user_id FROM email_otp_challenges WHERE token_hash = ?", [tokenDigest]);
  if (!lookup) throw Object.assign(new Error("This verification request is invalid or expired. Sign in again."), { status: 410 });
  const connection = await db.getConnection();
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
  let email;
  try {
    await connection.beginTransaction();
    const [[user]] = await connection.query(
      "SELECT id, email, two_factor_otp_send_count, two_factor_otp_send_window_started_at, two_factor_otp_failed_attempts, two_factor_otp_failed_window_started_at FROM users WHERE id = ? FOR UPDATE",
      [lookup.user_id]
    );
    const [[challenge]] = await connection.query("SELECT id, purpose, attempts, resend_count, resend_after, expires_at FROM email_otp_challenges WHERE token_hash = ? FOR UPDATE", [tokenDigest]);
    if (!user || !challenge || new Date(challenge.expires_at) <= new Date()) throw Object.assign(new Error("This verification code has expired. Sign in again."), { status: 410 });
    const failedReset = freshWindow(user.two_factor_otp_failed_window_started_at);
    if (!failedReset && Number(user.two_factor_otp_failed_attempts || 0) >= MAX_FAILED_ATTEMPTS_PER_HOUR) throw Object.assign(new Error("Too many incorrect verification codes. Try again in an hour."), { status: 429 });
    if (Number(challenge.resend_count) >= MAX_RESENDS) throw Object.assign(new Error("You have reached the resend limit. Sign in again later."), { status: 429 });
    const waitMs = new Date(challenge.resend_after).getTime() - Date.now();
    if (waitMs > 0) throw Object.assign(new Error("Please wait before requesting another code."), { status: 429, retryAfter: Math.ceil(waitMs / 1000) });
    if (!await reserveSend(connection, user)) throw Object.assign(new Error("Too many verification emails. Try again in an hour."), { status: 429 });
    await connection.query(
      "UPDATE email_otp_challenges SET otp_hash = ?, attempts = 0, resend_count = resend_count + 1, resend_after = DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? SECOND), expires_at = DATE_ADD(UTC_TIMESTAMP(), INTERVAL ? MINUTE) WHERE id = ?",
      [otpHash(code), RESEND_COOLDOWN_SECONDS, OTP_TTL_MINUTES, challenge.id]
    );
    email = user.email;
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
  const delivered = await deliverOtp(email, code);
  return { delivered, email_hint: maskEmail(email), expires_in_minutes: OTP_TTL_MINUTES, resend_after_seconds: RESEND_COOLDOWN_SECONDS };
}

async function verifyOtp(token, suppliedCode, expectedPurpose) {
  const tokenDigest = hashToken(token);
  const [[lookup]] = await db.query("SELECT user_id FROM email_otp_challenges WHERE token_hash = ?", [tokenDigest]);
  if (!lookup) return { valid: false, expired: true };
  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [[user]] = await connection.query("SELECT id, email, name, email_verified, two_factor_enabled, two_factor_otp_failed_attempts, two_factor_otp_failed_window_started_at FROM users WHERE id = ? FOR UPDATE", [lookup.user_id]);
    const [[challenge]] = await connection.query("SELECT id, purpose, otp_hash, remember_me, attempts, expires_at FROM email_otp_challenges WHERE token_hash = ? FOR UPDATE", [tokenDigest]);
    if (!user || !challenge || challenge.purpose !== expectedPurpose || new Date(challenge.expires_at) <= new Date()) {
      if (challenge) await connection.query("DELETE FROM email_otp_challenges WHERE id = ?", [challenge.id]);
      await connection.commit();
      return { valid: false, expired: true };
    }
    if (expectedPurpose === "login" && (!user.two_factor_enabled || !user.email_verified)) {
      await connection.query("DELETE FROM email_otp_challenges WHERE id = ?", [challenge.id]);
      await connection.commit();
      return { valid: false, expired: true };
    }
    const failedReset = freshWindow(user.two_factor_otp_failed_window_started_at);
    const failedCount = failedReset ? 0 : Number(user.two_factor_otp_failed_attempts || 0);
    if (failedCount >= MAX_FAILED_ATTEMPTS_PER_HOUR || Number(challenge.attempts) >= MAX_FAILED_ATTEMPTS_PER_HOUR) {
      await connection.commit();
      return { valid: false, rateLimited: true };
    }
    const validFormat = typeof suppliedCode === "string" && /^\d{6}$/.test(suppliedCode);
    const validCode = validFormat && safeEqualHex(otpHash(suppliedCode), challenge.otp_hash);
    if (!validCode) {
      const attempts = Number(challenge.attempts) + 1;
      await connection.query(
        "UPDATE users SET two_factor_otp_failed_attempts = ?, two_factor_otp_failed_window_started_at = IF(?, UTC_TIMESTAMP(), two_factor_otp_failed_window_started_at) WHERE id = ?",
        [failedCount + 1, failedReset ? 1 : 0, user.id]
      );
      if (attempts >= MAX_FAILED_ATTEMPTS_PER_HOUR) await connection.query("DELETE FROM email_otp_challenges WHERE id = ?", [challenge.id]);
      else await connection.query("UPDATE email_otp_challenges SET attempts = ? WHERE id = ?", [attempts, challenge.id]);
      await connection.commit();
      return { valid: false, rateLimited: attempts >= MAX_FAILED_ATTEMPTS_PER_HOUR || failedCount + 1 >= MAX_FAILED_ATTEMPTS_PER_HOUR };
    }
    await connection.query("DELETE FROM email_otp_challenges WHERE id = ?", [challenge.id]);
    if (expectedPurpose === "enable") await connection.query("UPDATE users SET two_factor_enabled = 1, two_factor_enabled_at = UTC_TIMESTAMP(), two_factor_secret_encrypted = NULL, two_factor_pending_secret_encrypted = NULL, two_factor_pending_expires_at = NULL, two_factor_pending_attempts = 0, two_factor_last_step = NULL, two_factor_otp_failed_attempts = 0, two_factor_otp_failed_window_started_at = NULL WHERE id = ?", [user.id]);
    else if (expectedPurpose === "disable") await connection.query("UPDATE users SET two_factor_enabled = 0, two_factor_enabled_at = NULL, two_factor_secret_encrypted = NULL, two_factor_pending_secret_encrypted = NULL, two_factor_pending_expires_at = NULL, two_factor_pending_attempts = 0, two_factor_last_step = NULL, two_factor_otp_failed_attempts = 0, two_factor_otp_failed_window_started_at = NULL WHERE id = ?", [user.id]);
    else await connection.query("UPDATE users SET two_factor_otp_failed_attempts = 0, two_factor_otp_failed_window_started_at = NULL WHERE id = ?", [user.id]);
    await connection.commit();
    return { valid: true, user, rememberMe: Boolean(challenge.remember_me) };
  } catch (error) {
    await connection.rollback();
    throw error;
  } finally {
    connection.release();
  }
}

module.exports = { OTP_TTL_MINUTES, RESEND_COOLDOWN_SECONDS, MAX_RESENDS, MAX_FAILED_ATTEMPTS_PER_HOUR, otpHash, safeEqualHex, maskEmail, createOtpChallenge, resendOtp, verifyOtp };
