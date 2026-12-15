#!/usr/bin/env node
/**
 * SubSense AI - Safe Production Email Delivery Test CLI
 *
 * Usage:
 *   node scripts/test_email_delivery.js [recipient-email]
 *
 * Example:
 *   node scripts/test_email_delivery.js user@example.com
 */

require("dotenv").config();
const {
  validateEmailConfig,
  verifyConnection,
  sendMail,
  maskEmail,
} = require("../src/services/emailService");

async function runDeliveryTest() {
  console.log("=================================================================");
  console.log("     SUBSENSE AI — TRANSACTIONAL EMAIL DELIVERY TEST TOOL       ");
  console.log("=================================================================\n");

  const targetEmail = process.argv[2] || process.env.SMTP_TEST_RECIPIENT;

  // 1. Validate configuration
  console.log("1. Inspecting SMTP Environment Configuration...");
  const validation = validateEmailConfig();
  const masked = validation.maskedConfig;

  console.log(`   • Provider Host : ${masked.host}`);
  console.log(`   • Port          : ${masked.port} (SSL/TLS: ${masked.secure})`);
  console.log(`   • Username      : ${masked.user}`);
  console.log(`   • Password/Key  : ${masked.pass}`);
  console.log(`   • From Address  : ${masked.from}`);
  console.log(`   • App Base URL  : ${masked.appBaseUrl}`);
  console.log(`   • Environment   : ${masked.isProduction ? "production" : "development"}`);

  if (!validation.valid || !validation.isConfigured) {
    console.error("\n❌ SMTP Configuration Incomplete:");
    validation.errors.forEach((err) => console.error(`   - ${err}`));
    console.log("\nPlease configure your credentials in backend/.env according to EMAIL_SETUP.md.");
    process.exit(1);
  }

  // 2. Test SMTP Provider Connection
  console.log("\n2. Connecting to SMTP Provider & Authenticating...");
  const verifyResult = await verifyConnection();

  if (!verifyResult.ok) {
    console.error("\n❌ SMTP Connection / Authentication Failed:");
    console.error(`   • Error Code : ${verifyResult.reason}`);
    console.error(`   • Message    : ${verifyResult.message}`);
    if (verifyResult.responseCode) {
      console.error(`   • SMTP Code  : ${verifyResult.responseCode}`);
    }
    console.log("\nTroubleshooting tips:");
    console.log("   - Resend SMTP requires username 'resend' and password matching your Resend API Key (re_...)");
    console.log("   - Port 465 requires SMTP_SECURE=true. Port 587 requires SMTP_SECURE=false.");
    console.log("   - Verify that your network/firewall permits outbound connections to smtp.resend.com on port 465 or 587.");
    process.exit(1);
  }

  console.log(`   ✅ Successfully connected and authenticated with ${masked.host}!`);

  // 3. Send test email if recipient is supplied
  if (!targetEmail) {
    console.log("\nℹ️  SMTP connection verified. To send a real test email, pass your email address:");
    console.log("   node scripts/test_email_delivery.js your-email@domain.com\n");
    process.exit(0);
  }

  if (!/^\S+@\S+\.\S+$/.test(targetEmail)) {
    console.error(`\n❌ Invalid recipient email format: ${targetEmail}`);
    process.exit(1);
  }

  console.log(`\n3. Sending Test Verification Message to ${maskEmail(targetEmail)}...`);

  const timestamp = new Date().toISOString();
  const subject = `SubSense AI — SMTP Delivery Verification (${new Date().toLocaleTimeString()})`;

  const text = `SubSense AI Email Delivery Verification

This is a test message to verify that your transactional email provider (Resend SMTP) is correctly configured for SubSense AI.

Timestamp: ${timestamp}
Provider: ${masked.host}:${masked.port}
Sender: ${masked.from}
Recipient: ${targetEmail}

If you received this message, transactional email dispatch is functioning properly.

Please note: Provider acceptance confirms handoff to the mail server. Ensure your domain's SPF, DKIM, and DMARC DNS records are fully verified in your Resend dashboard for optimal inbox delivery.

— SubSense AI Operations`;

  const html = `<!DOCTYPE html>
<html>
<head>
  <style>
    body { font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, Helvetica, Arial, sans-serif; background: #0b0f19; color: #e2e8f0; margin: 0; padding: 30px; }
    .card { max-width: 560px; margin: 0 auto; background: #111827; border-radius: 12px; border: 1px solid rgba(168,85,247,0.3); padding: 32px; box-shadow: 0 10px 30px rgba(0,0,0,0.5); }
    h1 { color: #f8fafc; font-size: 20px; margin: 0 0 16px; }
    p { font-size: 14.5px; line-height: 1.6; color: #cbd5e1; }
    .badge { display: inline-block; background: rgba(16,185,129,0.15); border: 1px solid #10b981; color: #6ee7b7; padding: 4px 10px; border-radius: 20px; font-size: 12px; font-weight: 600; margin-bottom: 16px; }
    .meta { background: #0b0f19; border: 1px solid rgba(255,255,255,0.08); border-radius: 8px; padding: 14px; font-size: 12.5px; font-family: monospace; color: #94a3b8; margin: 20px 0; }
    .footer { font-size: 12px; color: #64748b; margin-top: 24px; text-align: center; }
  </style>
</head>
<body>
  <div class="card">
    <div class="badge">✓ SMTP Verified</div>
    <h1>SubSense AI Email Delivery Test</h1>
    <p>This automated message confirms that transactional email delivery via <strong>${masked.host}</strong> is functioning properly for SubSense AI.</p>
    
    <div class="meta">
      <div><strong>Timestamp :</strong> ${timestamp}</div>
      <div><strong>Host      :</strong> ${masked.host}:${masked.port} (secure: ${masked.secure})</div>
      <div><strong>Sender    :</strong> ${masked.from}</div>
      <div><strong>Recipient :</strong> ${maskEmail(targetEmail)}</div>
    </div>

    <p style="font-size: 13px; color: #94a3b8;">
      Provider acceptance confirms delivery to the email transport queue. For production delivery to user inboxes (avoiding spam folders), ensure SPF, DKIM, and DMARC DNS records are verified in your Resend dashboard.
    </p>

    <div class="footer">
      SubSense AI &bull; Proactive Subscription & Recurring Expense Intelligence
    </div>
  </div>
</body>
</html>`;

  const sendResult = await sendMail({
    to: targetEmail,
    subject,
    text,
    html,
  });

  if (sendResult.success) {
    console.log("\n🎉 TEST SUCCESSFUL!");
    console.log(`   • Status      : Accepted by SMTP provider`);
    console.log(`   • Message ID  : ${sendResult.messageId || "N/A"}`);
    console.log(`   • Accepted    : ${sendResult.accepted?.join(", ") || targetEmail}`);
    if (sendResult.response) {
      console.log(`   • Response    : ${sendResult.response}`);
    }
    console.log(`\nCheck the inbox (and spam folder) of ${targetEmail} for the test message.`);
  } else {
    console.error("\n❌ Delivery Submission Failed:");
    console.error(`   • Error Code : ${sendResult.code}`);
    console.error(`   • Message    : ${sendResult.error}`);
    process.exit(1);
  }
}

runDeliveryTest().catch((err) => {
  console.error("\n❌ Unexpected execution error:", err);
  process.exit(1);
});
