const express = require("express");
const bcrypt = require("bcryptjs");
const rateLimit = require("express-rate-limit");
const authMiddleware = require("../middleware/middleware");
const { pool: db } = require("../config/db");
const { createSession } = require("../utils/sessionHelper");
const { createOtpChallenge, resendOtp, verifyOtp, RESEND_COOLDOWN_SECONDS } = require("../services/emailOtpService");

const router = express.Router();
const isTestEnv = () => process.env.NODE_ENV === "test";
const otpLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 10, standardHeaders: true, legacyHeaders: false, skip: isTestEnv, message: { success: false, message: "Too many verification attempts. Please wait and try again." } });
const emailOtpSendLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: 5, standardHeaders: true, legacyHeaders: false, skip: isTestEnv, message: { success: false, message: "Too many verification emails. Please try again later." } });

function handleError(res, error, fallback) {
  return res.status(error.status || 500).json({ success: false, message: error.status ? error.message : fallback, ...(error.retryAfter ? { retry_after_seconds: error.retryAfter } : {}) });
}

function challengeResponse(result) {
  return {
    success: true,
    challenge: result.challenge,
    email_hint: result.email_hint,
    expires_in_minutes: result.expires_in_minutes,
    resend_after_seconds: result.resend_after_seconds,
    delivery_failed: !result.delivered,
    ...(result.delivered ? {} : { message: "We couldn't deliver the verification email. Please try resending the code." }),
  };
}

router.get("/status", authMiddleware, async (req, res) => {
  try {
    const [[user]] = await db.query("SELECT two_factor_enabled FROM users WHERE id = ?", [req.user.id]);
    if (!user) return res.status(404).json({ success: false, message: "Account not found." });
    return res.json({ success: true, enabled: Boolean(user.two_factor_enabled), method: "email" });
  } catch (error) {
    console.error("[EmailOTP] Status lookup failed.");
    return res.status(500).json({ success: false, message: "Unable to load two-factor status." });
  }
});

router.post("/setup", authMiddleware, emailOtpSendLimit, async (req, res) => {
  try {
    const result = await createOtpChallenge(req.user.id, "enable");
    return res.status(result.delivered ? 200 : 202).json(challengeResponse(result));
  } catch (error) { return handleError(res, error, "Unable to send a verification code."); }
});

router.post("/verify-setup", authMiddleware, otpLimit, async (req, res) => {
  const challenge = typeof req.body?.challenge === "string" ? req.body.challenge : "";
  const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
  if (!/^[a-f0-9]{64}$/i.test(challenge) || !/^\d{6}$/.test(code)) return res.status(400).json({ success: false, message: "Enter the six-digit code sent to your email." });
  try {
    const result = await verifyOtp(challenge, code, "enable");
    if (!result.valid) return res.status(result.rateLimited ? 429 : result.expired ? 410 : 400).json({ success: false, expired: Boolean(result.expired), message: result.rateLimited ? "Too many incorrect codes. Try again in an hour." : result.expired ? "This verification code expired. Start setup again." : "That code is incorrect. Check your email and try again." });
    return res.json({ success: true, enabled: true, message: "Email OTP two-factor authentication is enabled." });
  } catch (error) { return handleError(res, error, "Unable to verify the email code."); }
});

router.post("/disable", authMiddleware, otpLimit, emailOtpSendLimit, async (req, res) => {
  try {
    const password = typeof req.body?.current_password === "string" ? req.body.current_password : "";
    const [[user]] = await db.query("SELECT password_hash, two_factor_enabled FROM users WHERE id = ?", [req.user.id]);
    if (!user?.two_factor_enabled) return res.status(409).json({ success: false, message: "Email OTP two-factor authentication is not enabled." });
    if (!user.password_hash) return res.status(400).json({ success: false, message: "This Google sign-in account has no password. Contact support to verify account ownership and change this setting." });
    if (!password || !(await bcrypt.compare(password, user.password_hash))) return res.status(401).json({ success: false, message: "Current password is incorrect." });
    const result = await createOtpChallenge(req.user.id, "disable");
    return res.status(result.delivered ? 200 : 202).json(challengeResponse(result));
  } catch (error) { return handleError(res, error, "Unable to send a verification code."); }
});

router.post("/verify-disable", authMiddleware, otpLimit, async (req, res) => {
  const challenge = typeof req.body?.challenge === "string" ? req.body.challenge : "";
  const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
  if (!/^[a-f0-9]{64}$/i.test(challenge) || !/^\d{6}$/.test(code)) return res.status(400).json({ success: false, message: "Enter the six-digit code sent to your email." });
  try {
    const result = await verifyOtp(challenge, code, "disable");
    if (!result.valid) return res.status(result.rateLimited ? 429 : result.expired ? 410 : 400).json({ success: false, expired: Boolean(result.expired), message: result.rateLimited ? "Too many incorrect codes. Try again in an hour." : result.expired ? "This verification code expired. Start again." : "That code is incorrect. Check your email and try again." });
    return res.json({ success: true, enabled: false, message: "Email OTP two-factor authentication is disabled." });
  } catch (error) { return handleError(res, error, "Unable to verify the email code."); }
});

router.post("/resend", otpLimit, emailOtpSendLimit, async (req, res) => {
  const challenge = typeof req.body?.challenge === "string" ? req.body.challenge : "";
  if (!/^[a-f0-9]{64}$/i.test(challenge)) return res.status(400).json({ success: false, message: "This verification request is invalid. Sign in again." });
  try {
    const result = await resendOtp(challenge);
    return res.status(result.delivered ? 200 : 202).json({ success: true, ...result, ...(result.delivered ? {} : { message: "We couldn't deliver the new verification email. Please try again later." }) });
  } catch (error) { return handleError(res, error, "Unable to resend the verification code."); }
});

router.post("/verify-login", otpLimit, async (req, res) => {
  const challenge = typeof req.body?.challenge === "string" ? req.body.challenge : "";
  const code = typeof req.body?.code === "string" ? req.body.code.trim() : "";
  if (!/^[a-f0-9]{64}$/i.test(challenge) || !/^\d{6}$/.test(code)) return res.status(400).json({ success: false, message: "Enter the six-digit code sent to your email." });
  try {
    const result = await verifyOtp(challenge, code, "login");
    if (!result.valid) return res.status(result.rateLimited ? 429 : result.expired ? 410 : 401).json({ success: false, expired: Boolean(result.expired), message: result.rateLimited ? "Too many incorrect codes. Try again in an hour." : result.expired ? "This verification code expired. Sign in again." : "That code is incorrect. Check your email and try again." });
    const user = result.user;
    const token = await createSession(req, res, user, result.rememberMe);
    const [connections] = await db.query("SELECT id FROM gmail_connections WHERE user_id = ? AND sync_status != 'disconnected' LIMIT 1", [user.id]);
    const [userRows] = await db.query("SELECT refresh_token_encrypted FROM users WHERE id = ?", [user.id]);
    return res.json({ success: true, message: "Login successful", token, user: { id: user.id, name: user.name, email: user.email, isGmailConnected: Boolean(connections.length || userRows[0]?.refresh_token_encrypted) } });
  } catch (error) {
    console.error("[EmailOTP] Login completion failed.");
    return handleError(res, error, "Unable to complete sign-in. Please try again.");
  }
});

module.exports = router;
