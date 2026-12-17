const nodemailer = require("nodemailer");
const { pool: db } = require("../config/db");

/**
 * SubSense AI - Production Email Delivery Service
 * Supports Resend SMTP, custom SMTP providers, and local test transports.
 */

let customTransportInstance = null;
let configOverrideInstance = null;

function setConfigOverride(override) {
  configOverrideInstance = override;
}

function resetConfigOverride() {
  configOverrideInstance = null;
}

/**
 * Formats sender address into valid RFC 5322 format: "Display Name" <address@domain.com>
 */
function formatFromAddress(fromRaw, user) {
  if (!fromRaw) {
    return user ? `"SubSense AI" <${user}>` : '"SubSense AI" <notifications@subsense.ai>';
  }
  const trimmed = fromRaw.trim();
  // Strip surrounding quotes if the entire string was quoted in .env
  const unquoted = trimmed.replace(/^["']|["']$/g, "").trim();
  const match = unquoted.match(/^([^<]+)<([^>]+)>$/);
  if (match) {
    const displayName = match[1].trim().replace(/^["']|["']$/g, "");
    const email = match[2].trim().toLowerCase();
    return `"${displayName}" <${email}>`;
  }
  return unquoted;
}

/**
 * Extracts and normalizes SMTP & application configuration from environment variables.
 * Prioritizes standard SMTP_* variables with fallback to legacy EMAIL_* variables.
 */
function getEmailConfig() {
  if (configOverrideInstance) {
    return {
      host: "",
      port: 587,
      secure: false,
      user: "",
      pass: "",
      from: '"SubSense AI" <notifications@subsense.ai>',
      appBaseUrl: "http://localhost:5173",
      isConfigured: false,
      isProduction: false,
      connectionTimeout: 10000,
      greetingTimeout: 10000,
      socketTimeout: 15000,
      ...configOverrideInstance,
    };
  }
  if (process.env.NODE_ENV !== "test") {
    try {
      require("dotenv").config({ override: true });
    } catch {}
  }
  const host = process.env.SMTP_HOST || process.env.EMAIL_HOST || "";
  const port = Number(process.env.SMTP_PORT || process.env.EMAIL_PORT || 587);
  const secureRaw = process.env.SMTP_SECURE || process.env.EMAIL_SECURE;
  const secure = secureRaw === "true" || secureRaw === true || port === 465;
  const user = process.env.SMTP_USER || process.env.EMAIL_USER || "";
  const pass = process.env.SMTP_PASS || process.env.EMAIL_PASSWORD || "";
  const from = formatFromAddress(process.env.EMAIL_FROM, user);
  const appBaseUrl = (
    process.env.APP_BASE_URL ||
    process.env.FRONTEND_URL ||
    "http://localhost:5173"
  ).replace(/\/+$/, "");

  const isConfigured = Boolean(
    host &&
    user &&
    pass &&
    !host.includes("your_email") &&
    !pass.includes("your_email") &&
    !pass.includes("your_mysql")
  );

  return {
    host,
    port,
    secure,
    user,
    pass,
    from,
    appBaseUrl,
    isConfigured,
    isProduction: process.env.NODE_ENV === "production",
    connectionTimeout: Number(process.env.SMTP_CONNECTION_TIMEOUT_MS || 10000),
    greetingTimeout: Number(process.env.SMTP_GREETING_TIMEOUT_MS || 10000),
    socketTimeout: Number(process.env.SMTP_SOCKET_TIMEOUT_MS || 15000),
  };
}

/**
 * Masks an email address for safe logging (e.g. j***@example.com)
 */
function maskEmail(email) {
  if (!email || typeof email !== "string") return "[NOT SET]";
  const trimmed = email.trim();
  const parts = trimmed.split("@");
  if (parts.length !== 2) return "***";
  const [local, domain] = parts;
  const maskedLocal =
    local.length <= 2
      ? `${local[0]}*`
      : `${local.slice(0, 2)}***${local.slice(-1)}`;
  return `${maskedLocal}@${domain}`;
}

/**
 * Masks the sender 'From' address for safe logging
 */
function maskFrom(from) {
  if (!from || typeof from !== "string") return "[NOT SET]";
  return from.replace(/<([^>]+)>/, (match, addr) => `<${maskEmail(addr)}>`);
}

/**
 * Returns configuration metadata with all secret values masked
 */
function getMaskedConfig() {
  const config = getEmailConfig();
  return {
    host: config.host || "[NOT CONFIGURED]",
    port: config.port,
    secure: config.secure,
    user: maskEmail(config.user),
    pass: config.pass ? "********" : "[NOT SET]",
    from: maskFrom(config.from),
    appBaseUrl: config.appBaseUrl,
    isConfigured: config.isConfigured,
    isProduction: config.isProduction,
  };
}

/**
 * Validates whether email configuration is complete and healthy
 */
function validateEmailConfig({ strict = false } = {}) {
  const config = getEmailConfig();
  const errors = [];
  const warnings = [];

  if (!config.host) errors.push("SMTP_HOST (or EMAIL_HOST) is missing");
  if (!config.user) errors.push("SMTP_USER (or EMAIL_USER) is missing");
  if (!config.pass) errors.push("SMTP_PASS (or EMAIL_PASSWORD) is missing");
  if (!config.from) errors.push("EMAIL_FROM is missing");
  if (isNaN(config.port) || config.port <= 0 || config.port > 65535) {
    errors.push(`Invalid SMTP port: ${config.port}`);
  }

  if (config.isProduction && (config.appBaseUrl.includes("localhost") || config.appBaseUrl.includes("127.0.0.1"))) {
    warnings.push(`APP_BASE_URL/FRONTEND_URL (${config.appBaseUrl}) is pointing to localhost in production mode`);
  }

  const isValid = errors.length === 0;

  if (strict && !isValid) {
    throw new Error(`Email configuration error: ${errors.join(", ")}`);
  }

  return {
    valid: isValid,
    errors,
    warnings,
    isConfigured: config.isConfigured,
    maskedConfig: getMaskedConfig(),
  };
}

/**
 * Injects a custom transport instance (used by test suites)
 */
function setTestTransport(transport) {
  customTransportInstance = transport;
}

/**
 * Resets the transport instance back to default
 */
function resetTransport() {
  customTransportInstance = null;
}

/**
 * Creates or retrieves the active Nodemailer transporter
 */
function transporter() {
  if (customTransportInstance) {
    return customTransportInstance;
  }

  const config = getEmailConfig();
  if (!config.isConfigured) {
    return null;
  }

  return nodemailer.createTransport({
    host: config.host,
    port: config.port,
    secure: config.secure,
    auth: {
      user: config.user,
      pass: config.pass,
    },
    connectionTimeout: config.connectionTimeout,
    greetingTimeout: config.greetingTimeout,
    socketTimeout: config.socketTimeout,
  });
}

/**
 * Sanitizes errors to prevent exposing passwords, tokens, or raw credentials in logs
 */
function sanitizeError(err) {
  if (!err) return { message: "Unknown error", code: "UNKNOWN_ERROR" };

  let message = err.message || "Email delivery failed";
  const code = err.code || (err.responseCode ? `SMTP_${err.responseCode}` : "EMAIL_DELIVERY_ERROR");

  // Redact potential passwords or bearer tokens that might appear in raw strings
  message = message.replace(/(?:pass|password|auth|key|secret)[=:\s]+[^\s,;&]+/gi, "[REDACTED_CREDENTIAL]");
  message = message.replace(/re_[a-zA-Z0-9_\-]+/g, "[REDACTED_API_KEY]");
  message = message.replace(/[a-f0-9]{32,64}/gi, "[REDACTED_TOKEN_OR_HASH]");

  if (code === "EAUTH" || err.responseCode === 535) {
    message = "SMTP authentication failed. Verify your SMTP_USER and SMTP_PASS / Resend API key.";
  } else if (code === "ETIMEDOUT" || code === "ECONNECTION") {
    message = "SMTP connection timed out. Check network connectivity or firewall rules.";
  } else if (code === "ECONNREFUSED") {
    message = "SMTP connection refused. Verify SMTP_HOST and SMTP_PORT.";
  } else if (err.responseCode === 550 || code === "EMESSAGE") {
    const rawMsg = String(err.message || err.response || "");
    if (rawMsg.includes("only send testing emails to your own email address")) {
      message = "Resend Sandbox Restriction: when using onboarding@resend.dev without a verified domain, Resend only permits sending to your own signup email address. To send to any email address, add and verify your custom domain at resend.com/domains.";
    } else {
      message = "Sender or recipient rejected by SMTP provider. Check domain verification and recipient address.";
    }
  }

  return { message, code, responseCode: err.responseCode };
}

/**
 * Verifies connectivity and credentials with the SMTP provider
 */
async function verifyConnection() {
  const config = getEmailConfig();

  if (customTransportInstance && typeof customTransportInstance.verify === "function") {
    try {
      await customTransportInstance.verify();
      return { ok: true, message: "Custom test transport verified" };
    } catch (err) {
      const sanitized = sanitizeError(err);
      return { ok: false, reason: sanitized.code, message: sanitized.message };
    }
  }

  if (!config.isConfigured) {
    return {
      ok: false,
      reason: "SMTP_NOT_CONFIGURED",
      message: "SMTP host, user, or password is not configured in environment.",
      maskedConfig: getMaskedConfig(),
    };
  }

  try {
    const client = transporter();
    if (!client) {
      return {
        ok: false,
        reason: "TRANSPORTER_UNAVAILABLE",
        message: "Failed to initialize Nodemailer transporter.",
      };
    }
    await client.verify();
    return {
      ok: true,
      message: "SMTP provider connection and authentication successful",
      host: config.host,
      port: config.port,
      secure: config.secure,
    };
  } catch (err) {
    const sanitized = sanitizeError(err);
    return {
      ok: false,
      reason: sanitized.code,
      message: sanitized.message,
      responseCode: sanitized.responseCode,
    };
  }
}

/**
 * Generic mail dispatch function with strict delivery tracking and redaction
 */
async function sendMail({ to, subject, text, html, sensitive = false }) {
  const config = getEmailConfig();
  const client = transporter();

  if (!client) {
    if (config.isProduction) {
      const errorMsg = "Email delivery failed: SMTP is not configured in production environment.";
      console.error(`[EmailService] ${errorMsg}`);
      return {
        success: false,
        error: errorMsg,
        code: "SMTP_NOT_CONFIGURED_PRODUCTION",
      };
    }

    console.warn(
      `[EmailService] Notice: SMTP is not configured. Email to ${maskEmail(
        to
      )} was skipped (Development Mode).`
    );
    return {
      success: false,
      simulated: true,
      error: "SMTP not configured (development fallback)",
      code: "SMTP_NOT_CONFIGURED_DEV",
    };
  }

  try {
    const mailOptions = {
      from: config.from,
      to,
      subject,
      text,
      html,
    };

    const info = await client.sendMail(mailOptions);

    const accepted = Array.isArray(info.accepted) ? info.accepted : [];
    const rejected = Array.isArray(info.rejected) ? info.rejected : [];

    const isRejected = rejected.some((addr) => String(addr).toLowerCase() === String(to).toLowerCase());
    const isAccepted = accepted.some((addr) => String(addr).toLowerCase() === String(to).toLowerCase()) || Boolean(info.messageId);

    if (isRejected || !isAccepted) {
      if (sensitive) console.error(`[EmailService] Sensitive email submission failed for ${maskEmail(to)}.`);
      else console.error(`[EmailService] SMTP provider rejected email submission for ${maskEmail(to)}. Response: ${info.response || "No provider acceptance"}`);
      return {
        success: false,
        error: sensitive ? "Email delivery failed." : "SMTP provider rejected email recipient",
        code: sensitive ? "DELIVERY_FAILED" : "PROVIDER_REJECTED",
        ...(!sensitive ? { rejected, response: info.response } : {}),
      };
    }

    let extractedMessageId = info.messageId || null;
    if (info.response && typeof info.response === "string") {
      const queuedMatch = info.response.match(/queued as ([^\s]+)/i);
      if (queuedMatch) {
        extractedMessageId = queuedMatch[1];
      }
    }
    if (extractedMessageId && typeof extractedMessageId === "string") {
      extractedMessageId = extractedMessageId.replace(/^<|>$/g, "").trim();
    }

    console.log(
      `[EmailService] Email dispatched successfully to ${maskEmail(
        to
      )} [Message-ID: ${extractedMessageId || "accepted"}]`
    );

    return {
      success: true,
      messageId: extractedMessageId,
      accepted,
      response: info.response,
    };
  } catch (err) {
    const sanitized = sanitizeError(err);
    if (sensitive) console.error(`[EmailService] Sensitive email delivery failed for ${maskEmail(to)}.`);
    else console.error(`[EmailService] Failed to send email to ${maskEmail(to)}: [${sanitized.code}] ${sanitized.message}`);
    return {
      success: false,
      error: sensitive ? "Email delivery failed." : sanitized.message,
      code: sensitive ? "DELIVERY_FAILED" : sanitized.code,
      ...(!sensitive ? { responseCode: sanitized.responseCode } : {}),
    };
  }
}

/**
 * Builds standard action URL
 */
function buildActionUrl(path, token) {
  const config = getEmailConfig();
  const base = config.appBaseUrl;
  return `${base}${path}?token=${encodeURIComponent(token)}`;
}

/**
 * Escapes unsafe HTML characters to prevent XSS in email clients
 */
function escapeHtml(str) {
  if (!str || typeof str !== "string") return "";
  return str
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
}

/**
 * Generates responsive, high-contrast, modern HTML email layout for SubSense AI
 */
function renderEmailShell({ title, preheader, contentHtml }) {
  const safeTitle = escapeHtml(title);
  const safePreheader = escapeHtml(preheader || title);
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>${safeTitle}</title>
  <style>
    body {
      margin: 0;
      padding: 0;
      background-color: #0b0f19;
      font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif;
      color: #e2e8f0;
      -webkit-font-smoothing: antialiased;
    }
    .wrapper {
      width: 100%;
      table-layout: fixed;
      background-color: #0b0f19;
      padding: 40px 16px;
    }
    .main {
      background-color: #111827;
      margin: 0 auto;
      width: 100%;
      max-width: 580px;
      border-radius: 14px;
      border: 1px solid rgba(168, 85, 247, 0.25);
      box-shadow: 0 20px 40px -15px rgba(0, 0, 0, 0.6);
      overflow: hidden;
    }
    .header {
      padding: 32px 36px 20px;
      text-align: left;
      border-bottom: 1px solid rgba(255, 255, 255, 0.07);
    }
    .brand {
      font-size: 20px;
      font-weight: 700;
      letter-spacing: -0.02em;
      color: #ffffff;
      text-decoration: none;
    }
    .brand span {
      color: #a855f7;
    }
    .body-content {
      padding: 36px;
    }
    h1 {
      font-size: 22px;
      font-weight: 700;
      color: #f8fafc;
      margin: 0 0 16px 0;
      letter-spacing: -0.01em;
    }
    p {
      font-size: 15px;
      line-height: 1.6;
      color: #cbd5e1;
      margin: 0 0 20px 0;
    }
    .btn-container {
      margin: 30px 0;
      text-align: center;
    }
    .btn {
      display: inline-block;
      background: linear-gradient(135deg, #a855f7 0%, #7c3aed 100%);
      color: #ffffff !important;
      font-size: 15px;
      font-weight: 600;
      text-decoration: none;
      padding: 14px 34px;
      border-radius: 8px;
      box-shadow: 0 4px 14px rgba(124, 58, 237, 0.4);
    }
    .callout {
      background-color: rgba(168, 85, 247, 0.08);
      border-left: 3px solid #a855f7;
      padding: 14px 16px;
      border-radius: 0 6px 6px 0;
      margin: 24px 0;
      font-size: 13.5px;
      color: #cbd5e1;
    }
    .fallback-url {
      background: #0b0f19;
      border: 1px solid rgba(255, 255, 255, 0.08);
      padding: 12px 14px;
      border-radius: 6px;
      word-break: break-all;
      font-size: 12.5px;
      font-family: SFMono-Regular, Consolas, Monaco, monospace;
      color: #94a3b8;
      margin-top: 8px;
    }
    .footer {
      padding: 24px 36px;
      background-color: #0b0f19;
      border-top: 1px solid rgba(255, 255, 255, 0.06);
      text-align: center;
      font-size: 12.5px;
      color: #64748b;
      line-height: 1.5;
    }
  </style>
</head>
<body>
  <div style="display:none;font-size:1px;color:#0b0f19;line-height:1px;max-height:0px;max-width:0px;opacity:0;overflow:hidden;">
    ${safePreheader}
  </div>
  <table class="wrapper" role="presentation" cellspacing="0" cellpadding="0">
    <tr>
      <td align="center">
        <table class="main" role="presentation" cellspacing="0" cellpadding="0">
          <tr>
            <td class="header">
              <a href="#" class="brand">SubSense<span>.AI</span></a>
            </td>
          </tr>
          <tr>
            <td class="body-content">
              ${contentHtml}
            </td>
          </tr>
          <tr>
            <td class="footer">
              <p style="margin:0 0 6px 0; color:#64748b; font-size:12px;">
                SubSense AI &bull; AI-Powered Subscription & Recurring Payment Leak Detection
              </p>
              <p style="margin:0; color:#475569; font-size:11.5px;">
                This automated message was sent securely to your registered email address.
              </p>
            </td>
          </tr>
        </table>
      </td>
    </tr>
  </table>
</body>
</html>`;
}

/**
 * Normalizes email address for consistent suppression matching
 */
function normalizeEmail(email) {
  if (!email || typeof email !== "string") return "";
  return email.trim().toLowerCase();
}

/**
 * Checks whether an email address is listed in the suppression table
 */
async function isEmailSuppressed(email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return { suppressed: false };

  try {
    const [rows] = await db.query(
      "SELECT id, email, reason, bounce_code, source FROM email_suppressions WHERE email = ? LIMIT 1",
      [normalized]
    );
    if (rows && rows.length > 0) {
      return {
        suppressed: true,
        reason: rows[0].reason,
        bounceCode: rows[0].bounce_code,
        source: rows[0].source,
      };
    }
  } catch (err) {
    console.error("[EmailService] Failed to check suppression status:", err.message);
  }
  return { suppressed: false };
}

/**
 * Records an email address into the suppression table
 */
async function recordSuppression(email, reason = "bounce", bounceCode = null, source = "sendgrid") {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;

  try {
    const [result] = await db.query(
      `INSERT INTO email_suppressions (email, reason, bounce_code, source)
       VALUES (?, ?, ?, ?)
       ON DUPLICATE KEY UPDATE
         reason = VALUES(reason),
         bounce_code = VALUES(bounce_code),
         source = VALUES(source),
         updated_at = CURRENT_TIMESTAMP`,
      [normalized, String(reason || "bounce").slice(0, 100), bounceCode ? String(bounceCode).slice(0, 50) : null, String(source || "sendgrid").slice(0, 50)]
    );
    console.log(`[EmailService] Recorded email suppression for ${maskEmail(normalized)} (${reason})`);
    return result;
  } catch (err) {
    console.error(`[EmailService] Failed to record suppression for ${maskEmail(normalized)}:`, err.message);
    throw err;
  }
}

/**
 * Removes an email address from the suppression table
 */
async function removeSuppression(email) {
  const normalized = normalizeEmail(email);
  if (!normalized) return null;

  try {
    const [result] = await db.query(
      "DELETE FROM email_suppressions WHERE email = ?",
      [normalized]
    );
    return result;
  } catch (err) {
    console.error(`[EmailService] Failed to remove suppression for ${maskEmail(normalized)}:`, err.message);
    throw err;
  }
}

/**
 * Sends account verification email
 */
async function sendVerificationEmail(to, token) {
  const normalizedTo = normalizeEmail(to);
  const suppression = await isEmailSuppressed(normalizedTo);
  if (suppression.suppressed) {
    console.warn(`[EmailService] Suppressed email rejected: ${maskEmail(normalizedTo)} [Reason: ${suppression.reason}]`);
    return {
      success: false,
      suppressed: true,
      code: "EMAIL_SUPPRESSED",
      reason: suppression.reason,
      error: "Verification email cannot be sent because this address is invalid or bounced.",
    };
  }

  const url = buildActionUrl("/verify-email", token);

  const subject = "Verify your SubSense AI account";

  const text = `Welcome to SubSense AI!

Please verify your email address to activate your account and start detecting recurring subscription leaks.

Click this link to verify:
${url}

This link is valid for 24 hours and can only be used once.

If you did not sign up for a SubSense AI account, you can safely ignore this email.

— The SubSense AI Team`;

  const contentHtml = `
    <h1>Verify your email address</h1>
    <p>Welcome to SubSense AI! Please verify your email address to activate your account and unlock your subscription tracking dashboard.</p>
    
    <div class="btn-container">
      <a href="${url}" class="btn" target="_blank" rel="noopener noreferrer">Verify Email Address</a>
    </div>

    <div class="callout">
      <strong>Important:</strong> This verification link will expire in <strong>24 hours</strong> and can only be used once.
    </div>

    <p style="font-size: 13.5px; color: #94a3b8; margin-bottom: 6px;">
      If the button above doesn't work, copy and paste this URL into your browser:
    </p>
    <div class="fallback-url">
      <a href="${url}" style="color: #a855f7; text-decoration: none;">${url}</a>
    </div>

    <p style="font-size: 13px; color: #64748b; margin-top: 24px; margin-bottom: 0;">
      If you did not create an account with SubSense AI, no further action is required and you can safely disregard this message.
    </p>
  `;

  const html = renderEmailShell({
    title: subject,
    preheader: "Confirm your email to complete SubSense AI registration",
    contentHtml,
  });

  return sendMail({ to: normalizedTo, subject, text, html });
}

/**
 * Sends password reset email
 */
async function sendPasswordResetEmail(to, token) {
  const normalizedTo = normalizeEmail(to);
  const suppression = await isEmailSuppressed(normalizedTo);
  if (suppression.suppressed) {
    console.warn(`[EmailService] Suppressed email rejected for password reset: ${maskEmail(normalizedTo)} [Reason: ${suppression.reason}]`);
    return {
      success: false,
      suppressed: true,
      code: "EMAIL_SUPPRESSED",
      reason: suppression.reason,
      error: "Password reset email cannot be sent because this address is invalid or bounced.",
    };
  }

  const url = buildActionUrl("/reset-password", token);

  const subject = "Reset your SubSense AI password";

  const text = `We received a request to reset the password for your SubSense AI account.

Reset your password using the secure link below:
${url}

This link is valid for 30 minutes and can only be used once.

If you did not request a password reset, please ignore this email or review your account security.

— The SubSense AI Team`;

  const contentHtml = `
    <h1>Reset your password</h1>
    <p>We received a request to reset the password for your SubSense AI account. Click the button below to choose a secure new password.</p>
    
    <div class="btn-container">
      <a href="${url}" class="btn" target="_blank" rel="noopener noreferrer">Reset Password</a>
    </div>

    <div class="callout">
      <strong>Security notice:</strong> This link is valid for <strong>30 minutes</strong> and will be invalidated immediately after use.
    </div>

    <p style="font-size: 13.5px; color: #94a3b8; margin-bottom: 6px;">
      If the button above doesn't work, copy and paste this URL into your browser:
    </p>
    <div class="fallback-url">
      <a href="${url}" style="color: #a855f7; text-decoration: none;">${url}</a>
    </div>

    <p style="font-size: 13px; color: #64748b; margin-top: 24px; margin-bottom: 0;">
      If you did not request a password reset, your password has not been changed. You can safely ignore this email.
    </p>
  `;

  const html = renderEmailShell({
    title: subject,
    preheader: "Instructions for resetting your SubSense AI password",
    contentHtml,
  });

  return sendMail({ to: normalizedTo, subject, text, html });
}

async function sendSetPasswordEmail(to, token) {
  const normalizedTo = normalizeEmail(to);
  const suppression = await isEmailSuppressed(normalizedTo);
  if (suppression.suppressed) {
    return { success: false, suppressed: true, code: "EMAIL_SUPPRESSED", error: "Password setup email cannot be sent to this address." };
  }

  const url = buildActionUrl("/set-password", token);
  const subject = "Set a SubSense AI password";
  const text = `A request was made to add a SubSense AI password to your Google sign-in account.\n\nVerify your email and choose a password using this secure link:\n${url}\n\nThis link expires in 30 minutes and can only be used once. Your Google sign-in remains available.`;
  const contentHtml = `
    <h1>Set a SubSense AI password</h1>
    <p>Verify that you own this email address, then choose a password for signing in to SubSense AI. This does not change your Google Account password, and Google sign-in will remain available.</p>
    <div class="btn-container"><a href="${url}" class="btn" target="_blank" rel="noopener noreferrer">Verify email and set password</a></div>
    <div class="callout">This one-time link expires in 30 minutes. If you did not request it, you can ignore this email.</div>
    <p style="font-size:13px;color:#64748b">If the button does not work, copy this URL into your browser:</p>
    <div class="fallback-url"><a href="${url}" style="color:#a855f7;text-decoration:none">${url}</a></div>
  `;
  return sendMail({ to: normalizedTo, subject, text, html: renderEmailShell({ title: subject, preheader: "Verify your email to set a SubSense AI password", contentHtml }) });
}

/**
 * Sends Google Account notice when a password reset is requested for an OAuth user
 */
async function sendGoogleAccountNotification(to) {
  const normalizedTo = normalizeEmail(to);
  const config = getEmailConfig();
  const url = `${config.appBaseUrl}/login`;

  const subject = "SubSense AI Account Notice: Google Sign-In";

  const text = `Hello,

We received a request to reset the password for your SubSense AI account.

Your account was created using Google Sign-In and does not use a password. You can sign in directly by clicking "Continue with Google" at:
${url}

If you did not make this request, you can safely ignore this email.

— The SubSense AI Team`;

  const contentHtml = `
    <h1>Google Sign-In Account Notice</h1>
    <p>We received a password reset request for your SubSense AI account.</p>
    <p>Your account was created with <strong>Google Sign-In</strong> and does not use a traditional password. You can access your account directly via Google authentication.</p>
    
    <div class="btn-container">
      <a href="${url}" class="btn" target="_blank" rel="noopener noreferrer">Sign In with Google</a>
    </div>

    <p style="font-size: 13px; color: #64748b; margin-top: 24px; margin-bottom: 0;">
      If you did not make this request, you can safely ignore this message. Your account remains secure.
    </p>
  `;

  const html = renderEmailShell({
    title: subject,
    preheader: "Your SubSense AI account uses Google Sign-In",
    contentHtml,
  });

  return sendMail({ to: normalizedTo, subject, text, html });
}

async function sendTwoFactorOtpEmail(to, otp) {
  const normalizedTo = normalizeEmail(to);
  const subject = "Your SubSense AI sign-in code";
  const text = `Your SubSense AI verification code is ${otp}. It expires in 5 minutes. If you did not try to sign in or change your security settings, you can ignore this email.`;
  const contentHtml = `<h1>Verify it's you</h1><p>Enter this code to continue:</p><p style="font-size:28px;font-weight:700;letter-spacing:8px;color:#7c3aed">${escapeHtml(otp)}</p><p>This code expires in 5 minutes and can only be used once.</p><p>If you did not request this code, you can ignore this email.</p>`;
  return sendMail({ to: normalizedTo, subject, text, html: renderEmailShell({ title: subject, preheader: "Your SubSense AI verification code", contentHtml }), sensitive: true });
}

module.exports = {
  // Public service methods
  sendVerificationEmail,
  sendPasswordResetEmail,
  sendSetPasswordEmail,
  sendGoogleAccountNotification,
  sendTwoFactorOtpEmail,
  sendMail,

  // Email suppression management
  normalizeEmail,
  isEmailSuppressed,
  recordSuppression,
  removeSuppression,

  // Health and configuration utilities
  getEmailConfig,
  getMaskedConfig,
  validateEmailConfig,
  verifyConnection,
  maskEmail,
  maskFrom,
  sanitizeError,
  escapeHtml,

  // Test helpers
  setTestTransport,
  resetTransport,
  setConfigOverride,
  resetConfigOverride,
};
