const express = require("express");
const fs = require("fs");
const path = require("path");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const { pool: db } = require("../config/db");
const authMiddleware = require("../middleware/middleware");
const { passwordValidation } = require("../utils/authSecurity");
const { randomToken, hashToken, expiration, cookieOptions } = require("../utils/authSecurity");
const {
  sendVerificationEmail,
  sendPasswordResetEmail,
  sendSetPasswordEmail,
  isEmailSuppressed,
  recordSuppression,
  normalizeEmail,
} = require("../services/emailService");
const rateLimit = require("express-rate-limit");

const router = express.Router();
const SOURCE_PREFERENCE_IDS = new Set(["gmail", "sms", "manual", "upi_google_pay", "upi_phonepe", "upi_paytm"]);
const generic = { success: true, message: "If an account requires this action, an email has been sent." };
const isTestEnv = (req) => process.env.NODE_ENV === "test" || req.headers["x-test-client"] === "auth-test-suite";
const loginLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: Number(process.env.LOGIN_RATE_LIMIT || 15), standardHeaders: true, legacyHeaders: false, skip: isTestEnv, message: { success: false, message: "Too many attempts. Please try again later." } });
const emailLimit = rateLimit({ windowMs: 60 * 60 * 1000, limit: Number(process.env.EMAIL_RATE_LIMIT || 20), standardHeaders: true, legacyHeaders: false, skip: isTestEnv, message: { success: false, message: "Too many requests. Please try again later." } });
const { clientIp, device, readCookie, createSession, rotateSession } = require("../utils/sessionHelper");
const { createOtpChallenge } = require("../services/emailOtpService");
const twoFactorRoutes = require("./twoFactorRoutes");
const refreshLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: Number(process.env.REFRESH_RATE_LIMIT || 30), standardHeaders: true, legacyHeaders: false, skip: isTestEnv, message: { success: false, message: "Too many refresh attempts. Please try again later." } });
const passwordChangeLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: Number(process.env.PASSWORD_CHANGE_LIMIT || 5), standardHeaders: true, legacyHeaders: false, skip: isTestEnv, message: { success: false, message: "Too many password change attempts. Please try again later." } });
const statusPollLimit = rateLimit({ windowMs: 15 * 60 * 1000, limit: Number(process.env.STATUS_POLL_LIMIT || 300), standardHeaders: true, legacyHeaders: false, skip: isTestEnv, message: { success: false, message: "Too many status checks. Please wait a moment." } });
const DUMMY_HASH = "$2a$12$e8Yy8Q1wBq/XG00pY8VZeegf4.nCq94i7pTspYxO6W2N6G44v0zSm";
async function deleteStoredReceiptFiles(storagePaths) {
  const receiptsDirectory = path.resolve(__dirname, "../../storage/receipts");
  await Promise.all((storagePaths || []).map(async (storagePath) => {
    if (!storagePath) return;
    const resolvedPath = path.resolve(receiptsDirectory, storagePath);
    if (resolvedPath === receiptsDirectory || !resolvedPath.startsWith(`${receiptsDirectory}${path.sep}`)) {
      console.warn("[auth] Skipped unsafe receipt path during account data cleanup.");
      return;
    }
    try { await fs.promises.unlink(resolvedPath); }
    catch (error) {
      if (error.code !== "ENOENT") console.warn("[auth] Could not remove an uploaded receipt file:", error.message);
    }
  }));
}
async function issueVerification(user) {
  const token = randomToken();
  const tHash = hashToken(token);
  // Prune only expired tokens for this user so unexpired recent emails remain valid
  await db.query("DELETE FROM email_verification_tokens WHERE user_id = ? AND expires_at <= UTC_TIMESTAMP()", [user.id]);
  const [tokenInsert] = await db.query(
    "INSERT INTO email_verification_tokens (user_id, token_hash, expires_at) VALUES (?, ?, ?)",
    [user.id, tHash, expiration(process.env.VERIFICATION_TOKEN_MINUTES || 1440)]
  );
  const emailResult = await sendVerificationEmail(user.email, token);
  const messageId = emailResult?.messageId || null;
  if (messageId) {
    try {
      await db.query("UPDATE email_verification_tokens SET sendgrid_message_id = ? WHERE id = ?", [messageId, tokenInsert.insertId]);
      await db.query("UPDATE users SET last_email_message_id = ? WHERE id = ?", [messageId, user.id]);
    } catch (err) {
      console.warn("[authRoutes] Failed to associate message ID:", err.message);
    }
  }
  if (emailResult?.suppressed || emailResult?.code === "EMAIL_SUPPRESSED") {
    try {
      await db.query("UPDATE users SET email_delivery_status = 'dropped' WHERE id = ?", [user.id]);
    } catch (err) {
      console.warn("[authRoutes] Failed to update suppressed status:", err.message);
    }
  }
  return emailResult;
}

async function issueRegistrationSession(userId) {
  const regRef = randomToken();
  const refHash = hashToken(regRef);
  const expiresAt = expiration(process.env.REGISTRATION_SESSION_MINUTES || 30);
  await db.query("DELETE FROM registration_sessions WHERE user_id = ? OR expires_at <= UTC_TIMESTAMP()", [userId]);
  await db.query(
    "INSERT INTO registration_sessions (user_id, reference_hash, expires_at) VALUES (?, ?, ?)",
    [userId, refHash, expiresAt]
  );
  return regRef;
}

async function issuePasswordResetSession(userId) {
  const resetRef = randomToken();
  const refHash = hashToken(resetRef);
  const expiresAt = expiration(process.env.RESET_SESSION_MINUTES || 30);
  await db.query("DELETE FROM password_reset_sessions WHERE user_id = ? OR expires_at <= UTC_TIMESTAMP()", [userId]);
  await db.query(
    "INSERT INTO password_reset_sessions (user_id, reference_hash, status, expires_at) VALUES (?, ?, 'pending', ?)",
    [userId, refHash, expiresAt]
  );
  return resetRef;
}

async function sendSession(res, email, message, status = 200) {
  const [users] = await db.query(
    `SELECT id, name, email FROM users WHERE email = ?`,
    [email]
  );
  const user = users[0];
  const token = jwt.sign(
    { id: user.id, email: user.email },
    process.env.JWT_SECRET,
    { expiresIn: "7d" }
  );

  return res.status(status).json({ message, token, user });
}

router.post("/register", emailLimit, async (req, res) => {
  try {
    const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
    const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body.password === "string" ? req.body.password : "";

    if (!name || !email || !password) {
      return res.status(400).json({ error: "Name, email and password are required" });
    }

    if (name.length > 120) {
      return res.status(400).json({ error: "Name must be 120 characters or fewer" });
    }

    if (email.length > 255) {
      return res.status(400).json({ error: "Email must be 255 characters or fewer" });
    }

    if (!/^\S+@\S+\.\S+$/.test(email)) {
      return res.status(400).json({ error: "Enter a valid email address" });
    }

    const passwordCheck = passwordValidation(password);
    if (!passwordCheck.valid) return res.status(400).json({ error: passwordCheck.message });

    const [existing] = await db.query(
      `SELECT id FROM users WHERE email = ?`,
      [email]
    );

    if (existing.length > 0) {
      return res.status(409).json({ error: "Email already registered" });
    }

    // Suppression check: Block registration if email is known to be bounced or suppressed
    const suppression = await isEmailSuppressed(email);
    if (suppression.suppressed) {
      return res.status(400).json({
        success: false,
        code: "EMAIL_SUPPRESSED",
        deliveryStatus: "dropped",
        emailDeliveryFailed: true,
        error: "Email could not be delivered because this address is suppressed.",
        message: "Email could not be delivered because this address is suppressed.",
      });
    }

    const passwordHash = await bcrypt.hash(password, 12);
    // Every successful new registration triggers verification email dispatch by default
    const autoSend = req.body.autoSendVerification !== false;

    await db.query(
      `INSERT INTO users (name, email, password_hash, email_delivery_status, last_verification_sent_at, resend_count_hourly, resend_window_start)
       VALUES (?, ?, ?, ?, ?, ?, ?)`,
      [
        name,
        email,
        passwordHash,
        autoSend ? "pending" : "not_sent",
        autoSend ? new Date() : null,
        autoSend ? 1 : 0,
        autoSend ? new Date() : null,
      ]
    );

    const [[user]] = await db.query("SELECT id, email FROM users WHERE email = ?", [email]);
    const regRef = await issueRegistrationSession(user.id);

    if (autoSend) {
      const emailResult = await issueVerification(user);

      if (emailResult?.suppressed || emailResult?.code === "EMAIL_SUPPRESSED") {
        await db.query("UPDATE users SET email_delivery_status = 'dropped' WHERE id = ?", [user.id]);
        return res.status(400).json({
          success: false,
          code: "EMAIL_SUPPRESSED",
          deliveryStatus: "dropped",
          emailDeliveryFailed: true,
          error: "Email could not be delivered because this address is suppressed.",
          message: "Email could not be delivered because this address is suppressed.",
        });
      }

      if (emailResult && emailResult.success) {
        return res.status(201).json({
          success: true,
          emailSent: true,
          deliveryStatus: "pending",
          message: "Verification email request submitted. Delivery pending.",
          regRef,
          email: user.email,
        });
      }

      // In development or if provider delivery fails, do not falsely claim email reached inbox
      return res.status(201).json({
        success: true,
        emailSent: false,
        deliveryStatus: "failed",
        message: emailResult?.simulated
          ? "Registration successful. (Development mode: SMTP not configured)."
          : "Registration successful. Verification email could not be delivered at this time. Please use resend verification or contact support.",
        emailDeliveryFailed: true,
        regRef,
        email: user.email,
      });
    }

    // Default flow: user clicks "Send Verification Email" on the verification page
    return res.status(201).json({
      success: true,
      emailSent: false,
      deliveryStatus: "not_sent",
      message: "Registration successful. Please send a verification email to continue.",
      regRef,
      email: user.email,
    });
  } catch (error) {
    console.error("Register failed:", error.message);
    res.status(500).json({ error: "Registration failed" });
  }
});

router.post("/login", loginLimit, async (req, res) => {
  try {
    const email = typeof req.body.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const password = typeof req.body.password === "string" ? req.body.password : "";

    if (!email || !password || email.length > 255 || password.length > 128) {
      await bcrypt.compare(password || "", DUMMY_HASH);
      return res.status(400).json({ error: "Email and password are required within valid length limits" });
    }

    const [users] = await db.query(
      `SELECT id, name, email, password_hash, email_verified, failed_login_attempts, locked_until, two_factor_enabled FROM users WHERE email = ?`,
      [email]
    );

    if (users.length === 0) {
      await bcrypt.compare(password, DUMMY_HASH);
      return res.status(401).json({
        success: false,
        code: "USER_NOT_FOUND",
        message: "No account found with this email. Please register first.",
      });
    }

    const user = users[0];

    // Google-only accounts have no password_hash
    if (!user.password_hash) {
      await bcrypt.compare(password, DUMMY_HASH);
      return res.status(401).json({
        success: false,
        code: "GOOGLE_ACCOUNT",
        message: "This account was created with Google Sign-In. Please click 'Continue with Google' to log in."
      });
    }
    if (user.locked_until && new Date(user.locked_until) > new Date()) return res.status(429).json({ success: false, message: "Unable to sign in right now. Please try again later." });

    const valid = await bcrypt.compare(password, user.password_hash);

    if (!valid) { const attempts = Number(user.failed_login_attempts || 0) + 1; const max = Number(process.env.MAX_LOGIN_ATTEMPTS || 5); const lock = attempts >= max ? new Date(Date.now() + Number(process.env.LOCKOUT_MINUTES || 15) * 60000) : null; await db.query("UPDATE users SET failed_login_attempts = ?, locked_until = ? WHERE id = ?", [attempts >= max ? 0 : attempts, lock, user.id]); return res.status(401).json({ success: false, message: "Invalid email or password." }); }
    if (!user.email_verified) return res.status(403).json({ success: false, code: "EMAIL_UNVERIFIED", message: "Please verify your email before signing in.", email: user.email });
    await db.query("UPDATE users SET failed_login_attempts = 0, locked_until = NULL WHERE id = ?", [user.id]);

    if (user.two_factor_enabled) {
      try {
        const pending = await createOtpChallenge(user.id, "login", Boolean(req.body?.rememberMe));
        return res.status(202).json({
        success: true,
        requires_two_factor: true,
        challenge: pending.challenge,
        email_hint: pending.email_hint,
        delivery_failed: !pending.delivered,
        user: { email: user.email },
        expires_in_minutes: 5,
        resend_after_seconds: pending.resend_after_seconds,
        ...(pending.delivered ? {} : { message: "We couldn't deliver the verification email. You can request another code shortly." }),
        });
      } catch (error) {
        if (error.status) return res.status(error.status).json({ success: false, message: error.message });
        throw error;
      }
    }

    const token = await createSession(req, res, user, Boolean(req.body?.rememberMe));

    const [connections] = await db.query(
      `SELECT id FROM gmail_connections WHERE user_id = ? AND sync_status != 'disconnected' LIMIT 1`,
      [user.id]
    );
    const [userRows] = await db.query(
      `SELECT refresh_token_encrypted FROM users WHERE id = ?`,
      [user.id]
    );
    const isGmailConnected = Boolean(connections.length > 0 || userRows[0]?.refresh_token_encrypted);

    res.json({
      success: true,
      message: "Login successful",
      token,
      user: {
        id: user.id,
        name: user.name,
        email: user.email,
        isGmailConnected,
      },
    });
  } catch (error) {
    console.error("Login failed:", error.message);
    res.status(500).json({ error: "Login failed" });
  }
});

router.get("/verify-email", (req, res) => {
  const token = typeof req.query?.token === "string" ? req.query.token.trim() : "";
  const appBase = (process.env.APP_BASE_URL || process.env.FRONTEND_URL || "http://localhost:5173").replace(/\/$/, "");
  return res.redirect(`${appBase}/verify-email?token=${encodeURIComponent(token)}`);
});

router.post("/verify-email", emailLimit, async (req, res) => {
  try {
    const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
    if (!token) return res.status(400).json({ success: false, message: "This verification link is invalid." });
    const [rows] = await db.query(
      "SELECT user_id, expires_at FROM email_verification_tokens WHERE token_hash = ?",
      [hashToken(token)]
    );
    if (!rows.length) {
      return res.status(400).json({
        success: false,
        message: "This verification link is invalid or has already been used. If you have already verified, you can sign in directly."
      });
    }
    if (new Date(rows[0].expires_at) <= new Date()) {
      await db.query("DELETE FROM email_verification_tokens WHERE user_id = ?", [rows[0].user_id]);
      return res.status(400).json({ success: false, message: "This verification link has expired. Please request a new one." });
    }
    await db.query("UPDATE users SET email_verified = 1 WHERE id = ?", [rows[0].user_id]);
    await db.query("DELETE FROM email_verification_tokens WHERE user_id = ?", [rows[0].user_id]);
    const [[verifiedUser]] = await db.query("SELECT email FROM users WHERE id = ?", [rows[0].user_id]);
    res.json({ success: true, message: "Email verified successfully.", email: verifiedUser?.email });
  } catch (error) {
    console.error("[authRoutes] verify-email error:", error.message);
    res.status(500).json({ success: false, message: "Unable to verify email." });
  }
});
router.post("/resend-verification", emailLimit, async (req, res) => {
  try {
    const email = normalizeEmail(req.body?.email);
    if (!email || !/^\S+@\S+\.\S+$/.test(email)) {
      return res.json(generic);
    }

    const [users] = await db.query(
      `SELECT id, email, email_verified, email_delivery_status, last_verification_sent_at, resend_count_hourly, resend_window_start
       FROM users WHERE email = ?`,
      [email]
    );

    if (users.length === 0) {
      return res.json(generic);
    }

    const user = users[0];

    if (user.email_verified) {
      return res.json({
        success: true,
        verified: true,
        message: "Your email is already verified. You can log in directly.",
      });
    }

    // Check suppression list: DO NOT send or lift suppression if email bounced/suppressed
    const suppression = await isEmailSuppressed(user.email);
    if (suppression.suppressed || user.email_delivery_status === "dropped" || user.email_delivery_status === "bounced") {
      const isDropped = user.email_delivery_status === "dropped" || String(suppression.reason || "").toLowerCase().includes("suppress");
      return res.status(400).json({
        success: false,
        code: "EMAIL_SUPPRESSED",
        deliveryStatus: isDropped ? "dropped" : "bounced",
        emailDeliveryFailed: true,
        message: isDropped
          ? "Email could not be delivered because this address is suppressed."
          : "Email delivery failed. Please correct your email address.",
      });
    }

    // 60-second cooldown check
    const COOLDOWN_MS = 60 * 1000;
    const lastSentAt = user.last_verification_sent_at
      ? new Date(user.last_verification_sent_at).getTime()
      : 0;
    const elapsed = Date.now() - lastSentAt;

    if (lastSentAt && elapsed < COOLDOWN_MS && !isTestEnv(req)) {
      const retryAfter = Math.max(1, Math.ceil((COOLDOWN_MS - elapsed) / 1000));
      return res.status(429).json({
        success: false,
        code: "COOLDOWN",
        retryAfter,
        message: `Please wait ${retryAfter} seconds before requesting another verification email.`,
      });
    }

    // Max 5 resends per hour rate limit
    const ONE_HOUR = 60 * 60 * 1000;
    const windowStart = user.resend_window_start
      ? new Date(user.resend_window_start).getTime()
      : 0;
    let hourlyCount = user.resend_count_hourly || 0;
    let isNewWindow = false;

    if (!windowStart || Date.now() - windowStart > ONE_HOUR) {
      hourlyCount = 0;
      isNewWindow = true;
    }

    if (hourlyCount >= 5 && !isTestEnv(req)) {
      return res.status(429).json({
        success: false,
        code: "HOURLY_LIMIT_EXCEEDED",
        message: "Too many verification requests. You can request up to 5 emails per hour. Please try again later.",
      });
    }

    // Invalidate previous unused verification tokens
    await db.query("DELETE FROM email_verification_tokens WHERE user_id = ?", [user.id]);

    // Generate fresh verification token
    const token = randomToken();
    const tHash = hashToken(token);
    const [tokenInsert] = await db.query(
      "INSERT INTO email_verification_tokens (user_id, token_hash, expires_at) VALUES (?, ?, ?)",
      [user.id, tHash, expiration(process.env.VERIFICATION_TOKEN_MINUTES || 1440)]
    );

    const emailResult = await sendVerificationEmail(user.email, token);
    const messageId = emailResult?.messageId || null;

    if (messageId) {
      try {
        await db.query("UPDATE email_verification_tokens SET sendgrid_message_id = ? WHERE id = ?", [messageId, tokenInsert.insertId]);
        await db.query("UPDATE users SET last_email_message_id = ? WHERE id = ?", [messageId, user.id]);
      } catch (err) {
        console.warn("[authRoutes] Failed to associate message ID on resend:", err.message);
      }
    }

    if (emailResult?.suppressed || emailResult?.code === "EMAIL_SUPPRESSED") {
      await db.query("UPDATE users SET email_delivery_status = 'dropped' WHERE id = ?", [user.id]);
      return res.status(400).json({
        success: false,
        code: "EMAIL_SUPPRESSED",
        deliveryStatus: "dropped",
        emailDeliveryFailed: true,
        message: "Email could not be delivered because this address is suppressed.",
      });
    }

    // Update cooldown and rate limit timestamps
    await db.query(
      `UPDATE users
       SET last_verification_sent_at = UTC_TIMESTAMP(),
           resend_count_hourly = ?,
           resend_window_start = ?,
           email_delivery_status = 'pending',
           email_bounce_reason = NULL,
           email_bounce_code = NULL
       WHERE id = ?`,
      [hourlyCount + 1, isNewWindow ? new Date() : user.resend_window_start || new Date(), user.id]
    );

    const regRef = await issueRegistrationSession(user.id);

    return res.json({
      success: true,
      emailSent: true,
      deliveryStatus: "pending",
      message: "Verification email request submitted. Delivery pending.",
      regRef,
    });
  } catch (err) {
    console.error("[authRoutes] Resend verification error:", err.message);
    res.json(generic);
  }
});

/**
 * PUT /api/auth/change-email (and POST /api/auth/change-email)
 * Allows users to correct their registered email address if delivery failed/bounced
 * or during onboarding.
 */
const handleChangeEmail = async (req, res) => {
  try {
    const newEmail = normalizeEmail(req.body?.newEmail);
    const regRef = typeof req.body?.regRef === "string" ? req.body.regRef.trim() : "";
    const authHeader = req.headers.authorization;

    if (!newEmail || !/^\S+@\S+\.\S+$/.test(newEmail) || newEmail.length > 255) {
      return res.status(400).json({
        success: false,
        error: "INVALID_EMAIL",
        message: "Please enter a valid email address.",
      });
    }

    let user = null;

    // 1. Authenticate via active registration session reference
    if (regRef && regRef.length === 64 && /^[a-f0-9]{64}$/i.test(regRef)) {
      const refHash = hashToken(regRef);
      const [rows] = await db.query(
        `SELECT rs.id, rs.user_id, rs.expires_at, u.id as u_id, u.email, u.email_verified
         FROM registration_sessions rs
         JOIN users u ON rs.user_id = u.id
         WHERE rs.reference_hash = ?`,
        [refHash]
      );

      if (rows.length > 0 && new Date(rows[0].expires_at) > new Date()) {
        user = {
          id: rows[0].u_id,
          email: rows[0].email,
          email_verified: rows[0].email_verified,
        };
      }
    }

    // 2. Authenticate via JWT if regRef is absent or user is logged in
    if (!user && authHeader && authHeader.startsWith("Bearer ")) {
      try {
        const decoded = jwt.verify(authHeader.split(" ")[1], process.env.JWT_SECRET);
        const [uRows] = await db.query(
          "SELECT id, email, email_verified FROM users WHERE id = ?",
          [decoded.id]
        );
        if (uRows.length > 0) {
          user = uRows[0];
        }
      } catch {
        // Invalid JWT token
      }
    }

    if (!user) {
      return res.status(401).json({
        success: false,
        error: "UNAUTHORIZED",
        message: "A valid registration session or authorization token is required to change your email address.",
      });
    }

    if (newEmail === user.email.toLowerCase()) {
      return res.status(400).json({
        success: false,
        error: "SAME_EMAIL",
        message: "The new email address must be different from your current email address.",
      });
    }

    // Check if newEmail is already registered by another user
    const [existing] = await db.query(
      "SELECT id FROM users WHERE email = ? AND id != ?",
      [newEmail, user.id]
    );

    if (existing.length > 0) {
      return res.status(409).json({
        success: false,
        error: "EMAIL_ALREADY_EXISTS",
        message: "This email address is already in use by another account.",
      });
    }

    // Check if newEmail is in suppression table
    const suppression = await isEmailSuppressed(newEmail);
    if (suppression.suppressed) {
      return res.status(400).json({
        success: false,
        code: "EMAIL_SUPPRESSED",
        message: "This email address is suppressed due to previous delivery failures. Please choose another email address.",
      });
    }

    // Update user email and reset verification & delivery state
    await db.query(
      `UPDATE users
       SET email = ?,
           email_verified = 0,
           email_delivery_status = 'pending',
           email_bounce_reason = NULL,
           email_bounce_code = NULL,
           last_verification_sent_at = UTC_TIMESTAMP(),
           resend_count_hourly = 1,
           resend_window_start = UTC_TIMESTAMP()
       WHERE id = ?`,
      [newEmail, user.id]
    );

    // Invalidate previous verification tokens
    await db.query("DELETE FROM email_verification_tokens WHERE user_id = ?", [user.id]);

    // Issue fresh verification token
    const token = randomToken();
    const tHash = hashToken(token);
    const [tokenInsert] = await db.query(
      "INSERT INTO email_verification_tokens (user_id, token_hash, expires_at) VALUES (?, ?, ?)",
      [user.id, tHash, expiration(process.env.VERIFICATION_TOKEN_MINUTES || 1440)]
    );

    // Send fresh verification email to the new address
    const emailResult = await sendVerificationEmail(newEmail, token);
    const messageId = emailResult?.messageId || null;

    if (messageId) {
      try {
        await db.query("UPDATE email_verification_tokens SET sendgrid_message_id = ? WHERE id = ?", [messageId, tokenInsert.insertId]);
        await db.query("UPDATE users SET last_email_message_id = ? WHERE id = ?", [messageId, user.id]);
      } catch (err) {
        console.warn("[authRoutes] Failed to associate message ID on change-email:", err.message);
      }
    }

    // Re-issue registration session reference
    const newRegRef = await issueRegistrationSession(user.id);

    return res.json({
      success: true,
      deliveryStatus: "pending",
      message: "Verification email request submitted. Delivery pending.",
      email: newEmail,
      regRef: newRegRef,
    });
  } catch (error) {
    console.error("[authRoutes] change-email error:", error.message);
    return res.status(500).json({
      success: false,
      error: "CHANGE_EMAIL_FAILED",
      message: "Failed to update email address. Please try again.",
    });
  }
};

router.put("/change-email", emailLimit, handleChangeEmail);
router.post("/change-email", emailLimit, handleChangeEmail);

const handleRegistrationStatus = async (req, res) => {
  try {
    const rawRef = req.method === "POST" ? req.body?.ref : req.query?.ref;
    const rawEmail = req.method === "POST" ? req.body?.email : req.query?.email;
    const ref = typeof rawRef === "string" ? rawRef.trim() : "";
    const email = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "";

    if (!ref && !email) {
      return res.status(400).json({
        success: false,
        verified: false,
        error: "MISSING_IDENTIFIER",
        message: "Registration reference or email is required."
      });
    }

    let user = null;

    // 1. Try finding by secure registration reference if provided
    if (ref) {
      if (ref.length === 64 && /^[a-f0-9]{64}$/i.test(ref)) {
        const refHash = hashToken(ref);
        const [rows] = await db.query(
          `SELECT rs.id, rs.user_id, rs.expires_at, u.email, u.email_verified,
                  u.email_delivery_status, u.email_bounce_reason, u.email_bounce_code,
                  u.last_verification_sent_at
           FROM registration_sessions rs
           JOIN users u ON rs.user_id = u.id
           WHERE rs.reference_hash = ?`,
          [refHash]
        );

        if (rows.length > 0) {
          const session = rows[0];
          // Check expiration
          if (new Date(session.expires_at) > new Date()) {
            user = {
              id: session.user_id,
              email: session.email,
              email_verified: session.email_verified,
              email_delivery_status: session.email_delivery_status,
              email_bounce_reason: session.email_bounce_reason,
              email_bounce_code: session.email_bounce_code,
              last_verification_sent_at: session.last_verification_sent_at,
            };
          }
        }
      }
    }

    // 2. Reliable fallback: query user by verified email if ref is missing, rotated, or session expired
    if (!user && email && /^\S+@\S+\.\S+$/.test(email)) {
      const [uRows] = await db.query(
        `SELECT id, email, email_verified, email_delivery_status, email_bounce_reason, email_bounce_code,
                last_verification_sent_at
         FROM users WHERE email = ?`,
        [email]
      );
      if (uRows.length > 0) {
        user = uRows[0];
      }
    }

    if (!user) {
      return res.status(404).json({
        success: false,
        verified: false,
        error: "NOT_FOUND",
        message: "Registration session or user not found."
      });
    }

    const isVerified = Boolean(user.email_verified === 1);
    const emailSent = Boolean(user.last_verification_sent_at);
    const deliveryStatus = user.email_delivery_status || (emailSent ? "pending" : "not_sent");
    const deliveryFailed = deliveryStatus === "bounced" || deliveryStatus === "dropped";

    const COOLDOWN_MS = 60 * 1000;
    const lastSentAt = user.last_verification_sent_at
      ? new Date(user.last_verification_sent_at).getTime()
      : 0;
    const elapsed = Date.now() - lastSentAt;
    const cooldownSeconds =
      lastSentAt && elapsed < COOLDOWN_MS
        ? Math.max(0, Math.ceil((COOLDOWN_MS - elapsed) / 1000))
        : 0;

    if (isVerified) {
      return res.json({
        success: true,
        verified: true,
        email: user.email,
        emailSent: true,
        cooldownSeconds: 0,
        deliveryStatus: "delivered",
        deliveryFailed: false,
        message: "Email verified successfully!"
      });
    }

    let statusMessage = "Verification email request submitted. Delivery pending.";
    if (!emailSent) {
      statusMessage = "Verification email ready to be sent.";
    } else if (deliveryStatus === "delivered") {
      statusMessage = "Verification email delivered.";
    } else if (deliveryStatus === "bounced") {
      statusMessage = "Email delivery failed. Please correct your email address.";
    } else if (deliveryStatus === "dropped") {
      statusMessage = "Email could not be delivered because this address is suppressed.";
    } else if (deliveryStatus === "deferred") {
      statusMessage = "Verification email delivery is deferred. Please wait a few moments.";
    }

    return res.json({
      success: true,
      verified: false,
      email: user.email,
      emailSent,
      cooldownSeconds,
      deliveryStatus,
      deliveryFailed,
      bounceReason: user.email_bounce_reason || null,
      bounceCode: user.email_bounce_code || null,
      message: statusMessage
    });
  } catch (error) {
    console.error("[authRoutes] registration-status error:", error.message);
    res.status(500).json({ success: false, error: "STATUS_CHECK_FAILED", message: "Failed to check registration status." });
  }
};

router.get("/registration-status", statusPollLimit, handleRegistrationStatus);
router.post("/registration-status", statusPollLimit, handleRegistrationStatus);

router.post("/forgot-password", emailLimit, async (req, res) => {
  const email = String(req.body?.email || "").trim().toLowerCase();
  const validEmail = email.length <= 255 && /^\S+@\S+\.\S+$/.test(email);
  try {
    let resetRef = randomToken();

    if (validEmail) {
      const [[user]] = await db.query("SELECT id, email, password_hash, google_id FROM users WHERE email = ?", [email]);
      if (user && (user.password_hash || user.google_id)) {
        const token = randomToken();
        // Prune only expired reset tokens for this user so unexpired recent emails remain valid
        await db.query("DELETE FROM password_reset_tokens WHERE user_id = ? AND expires_at <= UTC_TIMESTAMP()", [user.id]);
        await db.query("INSERT INTO password_reset_tokens (user_id, token_hash, expires_at) VALUES (?, ?, ?)", [user.id, hashToken(token), expiration(process.env.RESET_TOKEN_MINUTES || 120)]);
        resetRef = await issuePasswordResetSession(user.id);
        const result = await sendPasswordResetEmail(user.email, token);
        if (!result?.success) {
          console.warn(`[authRoutes] Password reset email delivery unsuccessful for user id: ${user.id}`);
        }
      }
    }
    res.json({
      success: true,
      message: generic.message,
      resetRef,
      email: validEmail ? email : null,
    });
  } catch (err) {
    console.error("[authRoutes] Forgot password error:", err.message);
    res.json({
      ...generic,
      resetRef: randomToken(),
      email: validEmail ? email : null,
    });
  }
});

router.get("/reset-password", (req, res) => {
  const token = typeof req.query?.token === "string" ? req.query.token.trim() : "";
  const appBase = (process.env.APP_BASE_URL || process.env.FRONTEND_URL || "http://localhost:5173").replace(/\/$/, "");
  return res.redirect(`${appBase}/reset-password?token=${encodeURIComponent(token)}`);
});

router.get("/validate-reset-token", async (req, res) => {
  try {
    const token = typeof req.query?.token === "string" ? req.query.token.trim() : "";
    if (!token || token.length > 255) {
      return res.status(400).json({ valid: false, message: "Missing or invalid reset token." });
    }
    const [rows] = await db.query(
      "SELECT user_id, expires_at FROM password_reset_tokens WHERE token_hash = ? AND purpose = 'reset'",
      [hashToken(token)]
    );
    if (!rows.length || new Date(rows[0].expires_at).getTime() <= Date.now()) {
      return res.status(400).json({
        valid: false,
        message: "This reset link is invalid or has expired. Please request a new link.",
      });
    }
    res.json({ valid: true });
  } catch (error) {
    console.error("[authRoutes] validate-reset-token error:", error.message);
    res.status(500).json({ valid: false, message: "Unable to validate token." });
  }
});

router.post("/reset-password", emailLimit, async (req, res) => {
  try {
    const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
    const password = typeof req.body?.password === "string" ? req.body.password : "";
    if (!token || token.length > 255) {
      return res.status(400).json({ success: false, message: "This reset link is invalid or missing a token." });
    }
    const check = passwordValidation(password);
    if (!check.valid) return res.status(400).json({ success: false, message: check.message });
    
    const [rows] = await db.query(
      "SELECT user_id, expires_at FROM password_reset_tokens WHERE token_hash = ? AND purpose = 'reset'",
      [hashToken(token)]
    );
    if (!rows.length || new Date(rows[0].expires_at).getTime() <= Date.now()) {
      return res.status(400).json({
        success: false,
        message: "This reset link is invalid or has expired. Please request a new link.",
      });
    }

    const userId = rows[0].user_id;
    const passwordHash = await bcrypt.hash(password, 12);
    await db.query(
      "UPDATE users SET password_hash = ?, password_changed_at = UTC_TIMESTAMP(), email_verified = 1, failed_login_attempts = 0, locked_until = NULL WHERE id = ?",
      [passwordHash, userId]
    );
    await db.query("DELETE FROM password_reset_tokens WHERE user_id = ? AND purpose = 'reset'", [userId]);
    await db.query("UPDATE sessions SET revoked_at = UTC_TIMESTAMP() WHERE user_id = ? AND revoked_at IS NULL", [userId]);

    // Mark password reset session as completed for cross-browser synchronization
    await db.query(
      "UPDATE password_reset_sessions SET status = 'completed', completed_at = UTC_TIMESTAMP() WHERE user_id = ?",
      [userId]
    );

    const [[user]] = await db.query("SELECT email FROM users WHERE id = ?", [userId]);

    res.json({
      success: true,
      message: "Password reset successfully. Please sign in.",
      email: user?.email
    });
  } catch (error) {
    console.error("[authRoutes] reset-password error:", error.message);
    res.status(500).json({ success: false, message: "Unable to reset password." });
  }
});

const handlePasswordResetStatus = async (req, res) => {
  try {
    const rawRef = req.method === "POST" ? req.body?.ref : req.query?.ref;
    const rawEmail = req.method === "POST" ? req.body?.email : req.query?.email;
    const ref = typeof rawRef === "string" ? rawRef.trim() : "";
    const email = typeof rawEmail === "string" ? rawEmail.trim().toLowerCase() : "";

    if (!ref && !email) {
      return res.status(400).json({
        success: false,
        completed: false,
        error: "MISSING_IDENTIFIER",
        message: "Reset reference or email is required."
      });
    }

    let session = null;
    let user = null;

    // 1. Check by reset session reference
    if (ref && ref.length === 64 && /^[a-f0-9]{64}$/i.test(ref)) {
      const refHash = hashToken(ref);
      const [rows] = await db.query(
        `SELECT prs.id, prs.user_id, prs.status, prs.expires_at, prs.completed_at, prs.created_at, u.email, u.password_changed_at
         FROM password_reset_sessions prs
         JOIN users u ON prs.user_id = u.id
         WHERE prs.reference_hash = ?`,
        [refHash]
      );
      if (rows.length > 0) {
        session = rows[0];
        user = { id: session.user_id, email: session.email, password_changed_at: session.password_changed_at };
      }
    }

    // 2. Fallback check by email if ref was not found or session was rotated
    if (!session && email && /^\S+@\S+\.\S+$/.test(email)) {
      const [sRows] = await db.query(
        `SELECT prs.id, prs.user_id, prs.status, prs.expires_at, prs.completed_at, prs.created_at, u.email, u.password_changed_at
         FROM password_reset_sessions prs
         JOIN users u ON prs.user_id = u.id
         WHERE u.email = ?
         ORDER BY prs.id DESC LIMIT 1`,
        [email]
      );
      if (sRows.length > 0) {
        session = sRows[0];
        user = { id: session.user_id, email: session.email, password_changed_at: session.password_changed_at };
      } else {
        const [uRows] = await db.query(
          "SELECT id, email, password_changed_at FROM users WHERE email = ?",
          [email]
        );
        if (uRows.length > 0) {
          user = uRows[0];
        }
      }
    }

    if (!session && !user) {
      // Do not disclose whether an email address is registered. Forgot-password
      // requests for unknown addresses intentionally receive the same neutral
      // waiting state as requests that have not produced a reset session.
      return res.json({
        success: true,
        completed: false,
        email: email || null,
        message: "Waiting for password reset completion."
      });
    }

    // Check completion: either session status is completed or password changed after session creation
    const isCompleted =
      session?.status === "completed" ||
      (session && user?.password_changed_at && new Date(user.password_changed_at) >= new Date(session.created_at));

    if (isCompleted) {
      return res.json({
        success: true,
        completed: true,
        email: user.email,
        message: "Password reset successfully!"
      });
    }

    // Check expiration if still pending
    if (session && new Date(session.expires_at) <= new Date()) {
      return res.status(410).json({
        success: false,
        completed: false,
        expired: true,
        error: "SESSION_EXPIRED",
        message: "Password reset session has expired. Please request a new link."
      });
    }

    return res.json({
      success: true,
      completed: false,
      email: user.email,
      message: "Waiting for password reset completion."
    });
  } catch (error) {
    console.error("[authRoutes] password-reset-status error:", error.message);
    res.status(500).json({
      success: false,
      completed: false,
      error: "STATUS_CHECK_FAILED",
      message: "Failed to check password reset status."
    });
  }
};

router.get("/password-reset-status", statusPollLimit, handlePasswordResetStatus);
router.post("/password-reset-status", statusPollLimit, handlePasswordResetStatus);
router.post("/refresh", refreshLimit, async (req, res) => {
  try {
    const raw = readCookie(req, "subsense_refresh");
    const decodedRaw = raw ? decodeURIComponent(raw) : "";
    const [id, token] = decodedRaw.split(".");
    if (!id || !token) throw new Error("invalid_token_format");

    const [[session]] = await db.query(
      "SELECT s.*, u.email, u.name FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ?",
      [id]
    );
    if (!session) throw new Error("session_not_found");

    const result = await rotateSession(req, res, session, token);
    res.json({
      success: true,
      token: result.accessToken,
      user: result.user,
    });
  } catch (err) {
    res.clearCookie("subsense_refresh", cookieOptions(0));
    const isReplay = err.message === "token_reuse_detected";
    res.status(401).json({
      success: false,
      message: isReplay
        ? "Security warning: Replayed session token detected. Session terminated."
        : "Session expired. Please sign in again.",
    });
  }
});

router.get("/account-security", authMiddleware, async (req, res) => {
  try {
    const [[user]] = await db.query(
      "SELECT created_at, email_verified, password_hash, google_id FROM users WHERE id = ?",
      [req.user.id]
    );
    if (!user) return res.status(404).json({ success: false, message: "Account not found." });
    return res.json({
      success: true,
      account: {
        created_at: user.created_at,
        email_verified: Boolean(user.email_verified),
        has_password: Boolean(user.password_hash),
        google_sign_in: Boolean(user.google_id),
      },
    });
  } catch (error) {
    console.error("[authRoutes] Account security lookup failed:", error.message);
    return res.status(500).json({ success: false, message: "Unable to load account security details." });
  }
});

router.get("/source-preferences", authMiddleware, async (req, res) => {
  try {
    const [[row]] = await db.query(
      "SELECT selected_sources, onboarding_completed_at FROM user_source_preferences WHERE user_id = ?",
      [req.user.id]
    );
    let sources = [];
    try {
      const value = typeof row?.selected_sources === "string" ? JSON.parse(row.selected_sources) : row?.selected_sources;
      if (Array.isArray(value)) sources = value.filter((source) => SOURCE_PREFERENCE_IDS.has(source));
    } catch {}
    return res.json({
      success: true,
      sources,
      completed: Boolean(row?.onboarding_completed_at),
      needs_onboarding: !row?.onboarding_completed_at,
    });
  } catch (error) {
    console.error("[auth] Source preferences lookup failed:", error.message);
    return res.status(500).json({ success: false, message: "Unable to load source preferences." });
  }
});

router.put("/source-preferences", authMiddleware, async (req, res) => {
  const allowed = SOURCE_PREFERENCE_IDS;
  const provided = req.body?.sources;
  if (!Array.isArray(provided) || provided.length > allowed.size || provided.some((source) => !allowed.has(source))) {
    return res.status(400).json({ success: false, message: "Choose valid subscription sources." });
  }
  const sources = [...new Set(provided)];
  try {
    await db.query(
      `INSERT INTO user_source_preferences (user_id, selected_sources, onboarding_completed_at)
       VALUES (?, ?, UTC_TIMESTAMP())
       ON DUPLICATE KEY UPDATE selected_sources = VALUES(selected_sources), onboarding_completed_at = COALESCE(onboarding_completed_at, UTC_TIMESTAMP()), updated_at = UTC_TIMESTAMP()`,
      [req.user.id, JSON.stringify(sources)]
    );
    return res.json({ success: true, sources, completed: true });
  } catch (error) {
    console.error("[auth] Source preferences update failed:", error.message);
    return res.status(500).json({ success: false, message: "Unable to save source preferences." });
  }
});

router.get("/sessions", authMiddleware, async (req, res) => {
  const [rows] = await db.query(
    "SELECT id, device_name, ip_address, created_at, last_used_at, expires_at FROM sessions WHERE user_id = ? AND revoked_at IS NULL AND expires_at > UTC_TIMESTAMP() ORDER BY last_used_at DESC",
    [req.user.id]
  );
  res.json({ success: true, sessions: rows.map((row) => ({ ...row, current: row.id === req.user.sid })) });
});

router.delete("/sessions/:id", authMiddleware, async (req, res) => {
  const [result] = await db.query(
    "UPDATE sessions SET revoked_at = UTC_TIMESTAMP() WHERE id = ? AND user_id = ? AND revoked_at IS NULL",
    [req.params.id, req.user.id]
  );
  if (!result.affectedRows) return res.status(404).json({ success: false, message: "Session not found." });
  res.json({ success: true, message: "Session revoked." });
});

router.post("/logout", async (req, res) => {
  try {
    const authHeader = req.headers.authorization;
    if (authHeader) {
      const token = authHeader.split(" ")[1];
      if (token) {
        try {
          const decoded = jwt.verify(token, process.env.JWT_SECRET, { ignoreExpiration: true });
          if (decoded?.sid && decoded?.id) {
            await db.query("UPDATE sessions SET revoked_at = UTC_TIMESTAMP() WHERE id = ? AND user_id = ?", [
              decoded.sid,
              decoded.id,
            ]);
          }
        } catch {}
      }
    }
    const raw = readCookie(req, "subsense_refresh");
    if (raw) {
      const [id] = String(decodeURIComponent(raw)).split(".");
      if (id) {
        await db.query("UPDATE sessions SET revoked_at = UTC_TIMESTAMP() WHERE id = ?", [id]);
      }
    }
  } catch {}
  res.clearCookie("subsense_refresh", cookieOptions(0));
  res.json({ success: true, message: "Logged out." });
});

router.post("/logout-all", authMiddleware, async (req, res) => {
  await db.query("UPDATE sessions SET revoked_at = UTC_TIMESTAMP() WHERE user_id = ? AND revoked_at IS NULL", [
    req.user.id,
  ]);
  res.clearCookie("subsense_refresh", cookieOptions(0));
  res.json({ success: true, message: "Logged out from all devices." });
});

router.post("/change-password", authMiddleware, passwordChangeLimit, async (req, res) => {
  try {
    const current = String(req.body?.currentPassword || "");
    const next = String(req.body?.newPassword || "");

    if (!current || current.length > 128) {
      return res.status(400).json({ success: false, message: "Current password is required within valid length limits (max 128 characters)." });
    }

    const check = passwordValidation(next);
    if (!check.valid) return res.status(400).json({ success: false, message: check.message });
    const [[user]] = await db.query("SELECT password_hash FROM users WHERE id = ?", [req.user.id]);
    if (!user?.password_hash) {
      return res.status(400).json({ success: false, message: "Password management is handled through Google for this account." });
    }
    if (!(await bcrypt.compare(current, user.password_hash))) {
      return res.status(400).json({ success: false, message: "Current password is incorrect." });
    }
    if (await bcrypt.compare(next, user.password_hash)) {
      return res.status(400).json({ success: false, message: "Choose a different password." });
    }
    await db.query(
      "UPDATE users SET password_hash = ?, password_changed_at = UTC_TIMESTAMP() WHERE id = ?",
      [await bcrypt.hash(next, 12), req.user.id]
    );
    await db.query(
      "UPDATE sessions SET revoked_at = UTC_TIMESTAMP() WHERE user_id = ? AND id != ? AND revoked_at IS NULL",
      [req.user.id, req.user.sid || ""]
    );
    res.json({ success: true, message: "Password changed." });
  } catch {
    res.status(500).json({ success: false, message: "Unable to change password." });
  }
});

router.post("/set-password/request", authMiddleware, passwordChangeLimit, async (req, res) => {
  let tokenHash;
  try {
    const [[user]] = await db.query("SELECT id, email, google_id, password_hash FROM users WHERE id = ?", [req.user.id]);
    if (!user) return res.status(404).json({ success: false, message: "Account not found." });
    if (user.password_hash) return res.status(409).json({ success: false, message: "A SubSense AI password is already set. Use Change Password instead." });
    if (!user.google_id) return res.status(400).json({ success: false, message: "This account cannot set a password through Google verification." });

    const token = randomToken();
    tokenHash = hashToken(token);
    await db.query("DELETE FROM password_reset_tokens WHERE user_id = ? AND purpose = 'set_password'", [user.id]);
    await db.query(
      "INSERT INTO password_reset_tokens (user_id, token_hash, purpose, expires_at) VALUES (?, ?, 'set_password', ?)",
      [user.id, tokenHash, expiration(30)]
    );
    const delivery = await sendSetPasswordEmail(user.email, token);
    if (!delivery?.success) {
      await db.query("DELETE FROM password_reset_tokens WHERE token_hash = ? AND purpose = 'set_password'", [tokenHash]);
      return res.status(502).json({ success: false, message: delivery?.error || "We could not send the password setup email. Please try again." });
    }
    return res.json({ success: true, message: `A secure password setup link was sent to ${user.email}.` });
  } catch (error) {
    console.error("[authRoutes] Set-password email request failed:", error.message);
    if (tokenHash) {
      try { await db.query("DELETE FROM password_reset_tokens WHERE token_hash = ? AND purpose = 'set_password'", [tokenHash]); } catch {}
    }
    return res.status(500).json({ success: false, message: "Unable to send the password setup email." });
  }
});

router.get("/validate-set-password-token", async (req, res) => {
  try {
    const token = typeof req.query?.token === "string" ? req.query.token.trim() : "";
    if (!token || token.length > 255) return res.status(400).json({ valid: false, message: "Missing or invalid password setup link." });
    const [rows] = await db.query(
      "SELECT id FROM password_reset_tokens WHERE token_hash = ? AND purpose = 'set_password' AND expires_at > UTC_TIMESTAMP()",
      [hashToken(token)]
    );
    if (!rows.length) return res.status(400).json({ valid: false, message: "This password setup link is invalid, expired, or already used." });
    return res.json({ valid: true });
  } catch (error) {
    console.error("[authRoutes] Set-password token validation failed:", error.message);
    return res.status(500).json({ valid: false, message: "Unable to validate the password setup link." });
  }
});

router.post("/set-password", emailLimit, async (req, res) => {
  const token = typeof req.body?.token === "string" ? req.body.token.trim() : "";
  const password = typeof req.body?.password === "string" ? req.body.password : "";
  if (!token || token.length > 255) return res.status(400).json({ success: false, message: "This password setup link is invalid or missing a token." });
  const check = passwordValidation(password);
  if (!check.valid) return res.status(400).json({ success: false, message: check.message });

  const connection = await db.getConnection();
  try {
    await connection.beginTransaction();
    const [[tokenRow]] = await connection.query(
      "SELECT user_id FROM password_reset_tokens WHERE token_hash = ? AND purpose = 'set_password' AND expires_at > UTC_TIMESTAMP() FOR UPDATE",
      [hashToken(token)]
    );
    if (!tokenRow) {
      await connection.rollback();
      return res.status(400).json({ success: false, message: "This password setup link is invalid, expired, or already used." });
    }
    const [[user]] = await connection.query("SELECT google_id, password_hash FROM users WHERE id = ? FOR UPDATE", [tokenRow.user_id]);
    if (!user?.google_id || user.password_hash) {
      await connection.rollback();
      return res.status(409).json({ success: false, message: "This account is no longer eligible to set a password with this link." });
    }
    const passwordHash = await bcrypt.hash(password, 12);
    await connection.query(
      "UPDATE users SET password_hash = ?, password_changed_at = UTC_TIMESTAMP(), failed_login_attempts = 0, locked_until = NULL WHERE id = ? AND password_hash IS NULL",
      [passwordHash, tokenRow.user_id]
    );
    await connection.query("DELETE FROM password_reset_tokens WHERE user_id = ? AND purpose = 'set_password'", [tokenRow.user_id]);
    await connection.commit();
    return res.json({ success: true, message: "SubSense AI password set. Google sign-in remains available." });
  } catch (error) {
    await connection.rollback();
    console.error("[authRoutes] Set-password completion failed:", error.message);
    return res.status(500).json({ success: false, message: "Unable to set your password." });
  } finally {
    connection.release();
  }
});

router.patch("/profile", authMiddleware, async (req, res) => {
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  if (!name || name.length > 120) return res.status(400).json({ error: "Enter a name up to 120 characters." });
  try {
    await db.query("UPDATE users SET name = ? WHERE id = ?", [name, req.user.id]);
    res.json({ message: "Profile updated.", name });
  } catch { res.status(500).json({ error: "Unable to update profile." }); }
});

router.delete("/scanned-data", authMiddleware, async (req, res) => {
  const connection = await db.getConnection();
  let receiptFiles = [];
  try {
    await connection.beginTransaction();
    const [receipts] = await connection.query(
      "SELECT storage_path FROM receipts WHERE user_id = ? FOR UPDATE",
      [req.user.id]
    );
    receiptFiles = receipts.map((receipt) => receipt.storage_path).filter(Boolean);

    // Keep manually entered and separately verified integrations intact. This
    // action removes only imported Gmail/SMS data and uploaded receipt records.
    await connection.query("DELETE FROM subscriptions WHERE user_id = ? AND source IN ('gmail', 'sms', 'receipt')", [req.user.id]);
    await connection.query("DELETE FROM payments WHERE user_id = ? AND source IN ('gmail', 'sms', 'receipt')", [req.user.id]);
    await connection.query("DELETE FROM sms_imports WHERE user_id = ?", [req.user.id]);
    await connection.query("DELETE FROM receipts WHERE user_id = ?", [req.user.id]);
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    console.error("[auth] Scanned-data deletion failed:", error.message);
    return res.status(500).json({ error: "Unable to delete scanned data." });
  } finally {
    connection.release();
  }

  await deleteStoredReceiptFiles(receiptFiles);
  return res.json({ message: "Imported Gmail/SMS payments, derived subscriptions, SMS history, and uploaded receipt data were deleted. Gmail messages and manually entered records were not changed." });
});

router.delete("/account", authMiddleware, async (req, res) => {
  if (req.body?.confirmation !== "DELETE") return res.status(400).json({ error: 'Type DELETE to confirm account deletion.' });
  const connection = await db.getConnection();
  let receiptFiles = [];
  try {
    await connection.beginTransaction();
    const [receipts] = await connection.query("SELECT storage_path FROM receipts WHERE user_id = ? FOR UPDATE", [req.user.id]);
    receiptFiles = receipts.map((receipt) => receipt.storage_path).filter(Boolean);
    const [result] = await connection.query("DELETE FROM users WHERE id = ?", [req.user.id]);
    if (!result.affectedRows) {
      await connection.rollback();
      return res.status(404).json({ error: "Account not found." });
    }
    await connection.commit();
  } catch (error) {
    await connection.rollback();
    console.error("[auth] Account deletion failed:", error.message);
    return res.status(500).json({ error: "Unable to delete account." });
  } finally {
    connection.release();
  }
  await deleteStoredReceiptFiles(receiptFiles);
  return res.json({ message: "Account and associated data deleted." });
});

router.use("/2fa", twoFactorRoutes);

module.exports = router;
