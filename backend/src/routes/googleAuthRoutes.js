// src/routes/googleAuthRoutes.js
const express = require("express");
const crypto = require("crypto");
const { google } = require("googleapis");
const { pool: db } = require("../config/db");
const { encrypt } = require("../utils/encryption");
const { createOAuthClient } = require("../config/googleOAuth");
const { getConnectedGmailEmail, handleGmailOAuthConnection } = require("../services/gmailServices");
const { createSession } = require("../utils/sessionHelper");
const { createOtpChallenge } = require("../services/emailOtpService");
const jwt = require("jsonwebtoken");

const router = express.Router();

const { readCookie } = require("../utils/sessionHelper");

const SIGN_IN_SCOPES = [
  "openid",
  "https://www.googleapis.com/auth/userinfo.email",
  "https://www.googleapis.com/auth/userinfo.profile",
];

const FRONTEND_URL = process.env.FRONTEND_URL || "http://localhost:5173";

const { createOAuthState, validateOAuthState } = require("../utils/oauthStateManager");

router.get("/google", (req, res) => {
  const intent = req.query.intent === "register" ? "register" : "login";
  const prompt = req.query.prompt || (req.query.consent === "true" ? "consent select_account" : "select_account");
  const oauth2Client = createOAuthClient();
  const state = createOAuthState(res, { purpose: "google_login", intent, redirectUri: process.env.GOOGLE_CALLBACK_URL });

  const authUrl = oauth2Client.generateAuthUrl({
    access_type: "offline",
    scope: SIGN_IN_SCOPES,
    prompt,
    state,
  });
  res.redirect(authUrl);
});

// Callback route
router.get("/google/callback", async (req, res) => {
  const validation = validateOAuthState(req, res, "/login");
  if (!validation.valid) {
    return res.redirect(validation.errorRedirectUrl);
  }

  const { code, state } = validation;

  try {
    // Gmail connection flow
    if (state.purpose === "gmail_connect") {
      const redirectUri = state.redirectUri || process.env.GOOGLE_CALLBACK_URL;
      await handleGmailOAuthConnection(code, state.id, redirectUri);
      return res.redirect(`${FRONTEND_URL}/gmail-connected`);
    }

    if (state.purpose !== "google_login") {
      return res.redirect(`${FRONTEND_URL}/login?error=invalid_state_purpose`);
    }

    // 1. Create OAuth client
    const oauth2Client = createOAuthClient();

    // 2. Exchange code for Google tokens
    const { tokens } = await oauth2Client.getToken(code);

    // 3. Add tokens to OAuth client
    oauth2Client.setCredentials(tokens);

    // 4. Get Google user information
    const oauth2 = google.oauth2({
      version: "v2",
      auth: oauth2Client,
    });

    const { data: userInfo } = await oauth2.userinfo.get();
    if (userInfo.verified_email === false) {
      console.warn(`[Security] Google OAuth rejected: email ${userInfo.email} is not verified by Google.`);
      return res.redirect(`${FRONTEND_URL}/login?error=google_email_unverified`);
    }

    const email = userInfo.email.trim().toLowerCase();
    if (!tokens.refresh_token) {
      console.warn("No refresh_token returned for", userInfo.email);
    }

    // Sign-in establishes a SubSense account. Gmail access is requested
    // later from the explicit, authenticated Gmail connection step.
    const [existingUsers] = await db.query(
      `SELECT id, email, name, google_id, password_hash, email_verified, two_factor_enabled FROM users WHERE email = ? OR google_id = ?`,
      [email, userInfo.id]
    );

    // If registering via Continue with Google, but an account is already registered:
    if (state.intent === "register" && existingUsers.length > 0) {
      console.info(`Google registration blocked for ${email}: already registered.`);
      return res.redirect(
        `${FRONTEND_URL}/register?error=already_registered&email=${encodeURIComponent(email)}`
      );
    }

    let user;
    if (existingUsers.length > 0) {
      const existing = existingUsers[0];
      if (existing.google_id === userInfo.id) {
        // User already linked/authenticated with Google
        await db.query(
          `UPDATE users SET name = COALESCE(?, name), profile_picture = COALESCE(?, profile_picture), email_verified = 1 WHERE id = ?`,
          [userInfo.name, userInfo.picture || null, existing.id]
        );
        user = existing;
      } else if (!existing.google_id && existing.password_hash) {
        // Account exists with email and password, not linked to Google
        // Under requirement 9: Do not automatically link accounts solely because their email addresses match.
        console.warn(`Google login blocked for ${email}: Account exists with password.`);
        return res.redirect(
          `${FRONTEND_URL}/login?error=account_exists_with_password&email=${encodeURIComponent(email)}`
        );
      } else if (!existing.google_id) {
        // Account exists without a password -> link safely
        await db.query(
          `UPDATE users SET google_id = ?, name = COALESCE(?, name), profile_picture = COALESCE(?, profile_picture), email_verified = 1 WHERE id = ?`,
          [userInfo.id, userInfo.name, userInfo.picture || null, existing.id]
        );
        user = existing;
      } else {
        // Different google_id exists for this email
        return res.redirect(`${FRONTEND_URL}/login?error=google_auth_failed`);
      }
    } else {
      // New user registration via Google (no password required)
      const [insertResult] = await db.query(
        `INSERT INTO users (google_id, email, name, profile_picture, email_verified)
         VALUES (?, ?, ?, ?, 1)`,
        [userInfo.id, email, userInfo.name, userInfo.picture || null]
      );
      user = { id: insertResult.insertId, email, name: userInfo.name };
    }

    // Require the second factor after Google has authenticated the account,
    // before creating any SubSense session or access token.
    if (user.two_factor_enabled) {
      const pending = await createOtpChallenge(user.id, "login", true);
      res.setHeader("Referrer-Policy", "no-referrer");
      return res.redirect(`${FRONTEND_URL}/login#twoFactorChallenge=${encodeURIComponent(pending.challenge)}&deliveryFailed=${pending.delivered ? "0" : "1"}&emailHint=${encodeURIComponent(pending.email_hint)}`);
    }

    // 5. Create active session and issue token
    const jwtToken = await createSession(req, res, user, true);

    const [connections] = await db.query(
      `SELECT id FROM gmail_connections WHERE user_id = ? AND sync_status != 'disconnected' LIMIT 1`,
      [user.id]
    );
    const [userRows] = await db.query(
      `SELECT refresh_token_encrypted FROM users WHERE id = ?`,
      [user.id]
    );
    const isGmailConnected = Boolean(connections.length > 0 || userRows[0]?.refresh_token_encrypted);

    res.setHeader("Referrer-Policy", "no-referrer");
    res.redirect(`${FRONTEND_URL}/google-success?token=${jwtToken}&email=${encodeURIComponent(user.email)}&gmailConnected=${isGmailConnected ? "true" : "false"}`);
  } catch (error) {
    const errorDetails = error.response?.data?.error_description || error.message;
    console.error(`[OAuth Safe Diagnostic] Google callback processing failed: ${errorDetails} (code: ${error.code || error.response?.data?.error || "unknown"})`);
    res.setHeader("Referrer-Policy", "no-referrer");
    if (state?.purpose === "gmail_connect") {
      if (error.code === "CONSENT_REQUIRED") {
        return res.redirect(`${FRONTEND_URL}/connect-gmail?error=consent_required&reconnect=true`);
      }
      return res.redirect(`${FRONTEND_URL}/connect-gmail?error=gmail_connection_failed`);
    }
    return res.redirect(`${FRONTEND_URL}/login?error=google_auth_failed`);
  }
});

module.exports = router;
