/**
 * SubSense AI - Email Service Unit & Transport Test Suite
 * Tests SMTP configuration, validation, mock transports, error sanitization, and templates.
 */

require("dotenv").config();
const {
  getEmailConfig,
  getMaskedConfig,
  validateEmailConfig,
  verifyConnection,
  sendMail,
  sendVerificationEmail,
  sendPasswordResetEmail,
  sendGoogleAccountNotification,
  maskEmail,
  maskFrom,
  sanitizeError,
  setTestTransport,
  resetTransport,
} = require("./src/services/emailService");

async function runEmailServiceTests() {
  console.log("=========================================================");
  console.log("    SUBSENSE AI: EMAIL SERVICE UNIT & TRANSPORT TESTS   ");
  console.log("=========================================================");

  let passed = 0;
  let failed = 0;

  function assert(condition, testName) {
    if (condition) {
      console.log(`  [PASS] ${testName}`);
      passed++;
    } else {
      console.error(`  [FAIL] ${testName}`);
      failed++;
    }
  }

  try {
    // -------------------------------------------------------------
    // Test 1: Configuration Masking & Privacy Safety
    // -------------------------------------------------------------
    console.log("\n--- Test 1: Privacy Masking & Redaction ---");
    assert(
      maskEmail("alex.rivera@example.com") === "al***a@example.com",
      "Email masking correctly obfuscates local part"
    );
    assert(
      maskEmail("a@b.com") === "a*@b.com",
      "Short email local part handled gracefully"
    );
    assert(
      maskFrom('"SubSense AI" <notifications@subsense.ai>').includes("<no***s@subsense.ai>"),
      "Sender from header masks internal email address"
    );

    const masked = getMaskedConfig();
    assert(
      masked.pass === "********" || masked.pass === "[NOT SET]",
      "getMaskedConfig never returns raw passwords or API keys"
    );

    // -------------------------------------------------------------
    // Test 2: Error Sanitization
    // -------------------------------------------------------------
    console.log("\n--- Test 2: Error Sanitization & Code Normalization ---");
    const rawAuthErr = new Error("535 5.7.8 Username and Password not accepted. password=secret_pw_123 key=re_test12345");
    rawAuthErr.code = "EAUTH";
    rawAuthErr.responseCode = 535;

    const sanitizedAuth = sanitizeError(rawAuthErr);
    assert(
      !sanitizedAuth.message.includes("secret_pw_123") && !sanitizedAuth.message.includes("re_test12345"),
      "Passwords and API keys are completely stripped from error messages"
    );
    assert(
      sanitizedAuth.message.includes("SMTP authentication failed"),
      "EAUTH error mapped to actionable operator message"
    );

    const rawTimeoutErr = new Error("Connection timed out after 10000ms");
    rawTimeoutErr.code = "ETIMEDOUT";
    const sanitizedTimeout = sanitizeError(rawTimeoutErr);
    assert(
      sanitizedTimeout.message.includes("SMTP connection timed out"),
      "ETIMEDOUT mapped to clear timeout message"
    );

    // -------------------------------------------------------------
    // Test 3: Configuration Validation
    // -------------------------------------------------------------
    console.log("\n--- Test 3: Configuration Validation ---");
    const currentValidation = validateEmailConfig();
    assert(
      typeof currentValidation.valid === "boolean" && Array.isArray(currentValidation.errors),
      "validateEmailConfig returns structured validation summary"
    );

    // -------------------------------------------------------------
    // Test 4: Custom Test Transport & Delivery Success
    // -------------------------------------------------------------
    console.log("\n--- Test 4: Custom Test Transport Delivery ---");
    const sentMessages = [];
    const mockTransport = {
      verify: async () => true,
      sendMail: async (mailOptions) => {
        sentMessages.push(mailOptions);
        return {
          messageId: `<mock-${Date.now()}@test.subsense.ai>`,
          accepted: [mailOptions.to],
          rejected: [],
          response: "250 2.0.0 OK: message queued",
        };
      },
    };

    setTestTransport(mockTransport);

    const verifyResult = await verifyConnection();
    assert(
      verifyResult.ok === true,
      "verifyConnection succeeds with verified custom transport"
    );

    const testRecipient = "developer@example.com";
    const testResult = await sendMail({
      to: testRecipient,
      subject: "Unit Test Email",
      text: "This is a unit test.",
      html: "<p>This is a unit test.</p>",
    });

    assert(
      testResult.success === true &&
        Boolean(testResult.messageId) &&
        testResult.accepted.includes(testRecipient),
      "sendMail reports success and returns messageId when accepted by provider"
    );
    assert(
      sentMessages.length === 1 && sentMessages[0].to === testRecipient,
      "Email delivered into mock transport buffer accurately"
    );

    // -------------------------------------------------------------
    // Test 5: Provider Rejection Handling
    // -------------------------------------------------------------
    console.log("\n--- Test 5: Provider Rejection Handling ---");
    const rejectingTransport = {
      verify: async () => true,
      sendMail: async (mailOptions) => {
        return {
          messageId: null,
          accepted: [],
          rejected: [mailOptions.to],
          response: "550 5.1.1 User unknown",
        };
      },
    };

    setTestTransport(rejectingTransport);

    const rejectResult = await sendMail({
      to: "bounced@example.com",
      subject: "Test Bounce",
      text: "Testing bounce handling",
      html: "<p>Testing bounce handling</p>",
    });

    assert(
      rejectResult.success === false && rejectResult.code === "PROVIDER_REJECTED",
      "Provider rejection correctly flagged as failure without falsely reporting success"
    );

    // -------------------------------------------------------------
    // Test 6: Network Timeout Simulation
    // -------------------------------------------------------------
    console.log("\n--- Test 6: Transport Timeout Simulation ---");
    const timingOutTransport = {
      verify: async () => {
        const err = new Error("Connection timeout");
        err.code = "ETIMEDOUT";
        throw err;
      },
      sendMail: async () => {
        const err = new Error("Greeting timeout");
        err.code = "ETIMEDOUT";
        throw err;
      },
    };

    setTestTransport(timingOutTransport);

    const timeoutVerify = await verifyConnection();
    assert(
      timeoutVerify.ok === false && timeoutVerify.reason === "ETIMEDOUT",
      "verifyConnection captures and sanitizes timeout"
    );

    const timeoutSend = await sendMail({
      to: "timeout@example.com",
      subject: "Timeout Test",
      text: "Testing timeout",
      html: "<p>Testing timeout</p>",
    });

    assert(
      timeoutSend.success === false && timeoutSend.code === "ETIMEDOUT",
      "sendMail cleanly catches and reports ETIMEDOUT error code"
    );

    // -------------------------------------------------------------
    // Test 7: Email Templates Verification
    // -------------------------------------------------------------
    console.log("\n--- Test 7: Template Structure & Accessibility ---");
    sentMessages.length = 0; // Clear messages
    setTestTransport(mockTransport);

    // 7.1 Verification Email Template
    const testVerificationToken = "test_verification_hex_token_12345678";
    await sendVerificationEmail("user@example.com", testVerificationToken);
    const verMsg = sentMessages[sentMessages.length - 1];

    assert(
      verMsg.subject === "Verify your SubSense AI account",
      "Verification email has descriptive, clear subject"
    );
    assert(
      verMsg.text.includes("/verify-email?token=") && verMsg.text.includes("24 hours"),
      "Verification plain text contains fallback URL and expiry duration"
    );
    assert(
      verMsg.html.includes("SubSense") &&
        verMsg.html.includes("verify-email?token=") &&
        verMsg.html.includes("Verify Email Address"),
      "Verification HTML contains brand header, CTA button, and accessible styling"
    );

    // 7.2 Password Reset Email Template
    const testResetToken = "test_reset_hex_token_87654321";
    await sendPasswordResetEmail("user@example.com", testResetToken);
    const resetMsg = sentMessages[sentMessages.length - 1];

    assert(
      resetMsg.subject === "Reset your SubSense AI password",
      "Password reset email has clear subject"
    );
    assert(
      resetMsg.text.includes("/reset-password?token=") && resetMsg.text.includes("30 minutes"),
      "Password reset text includes expiry duration"
    );
    assert(
      resetMsg.html.includes("Reset Password") &&
        resetMsg.html.includes("reset-password?token="),
      "Password reset HTML includes secure CTA button and fallback link"
    );

    // 7.3 Google Account Notice Template
    await sendGoogleAccountNotification("googleuser@gmail.com");
    const googleMsg = sentMessages[sentMessages.length - 1];

    assert(
      googleMsg.subject.includes("Google Sign-In"),
      "Google account notice has targeted subject"
    );
    assert(
      googleMsg.text.includes("Google Sign-In") &&
        googleMsg.html.includes("Sign In with Google"),
      "Google account notice guides user to continue with Google"
    );

    // Reset transport back to default
    resetTransport();

    // -------------------------------------------------------------
    // Test 8: HTML Escaping & XSS Defense
    // -------------------------------------------------------------
    console.log("\n--- Test 8: HTML Escaping & Injection Protection ---");
    const { escapeHtml } = require("./src/services/emailService");
    const xssPayload = '<script>alert("xss")</script>&"\'';
    const escaped = escapeHtml(xssPayload);
    assert(
      !escaped.includes("<script>") &&
        escaped.includes("&lt;script&gt;") &&
        escaped.includes("&quot;") &&
        escaped.includes("&#039;") &&
        escaped.includes("&amp;"),
      "escapeHtml properly sanitizes tags, quotes, and ampersands"
    );

    // -------------------------------------------------------------
    // Test 9: Production vs Development Fallback Behavior
    // -------------------------------------------------------------
    console.log("\n--- Test 9: Missing SMTP Credentials Handling ---");
    const { setConfigOverride, resetConfigOverride } = require("./src/services/emailService");
    try {
      // 9.1 Test production behavior when SMTP is not configured
      setConfigOverride({ isConfigured: false, isProduction: true });

      const prodResult = await sendMail({
        to: "prod_test@example.com",
        subject: "Prod Fail Test",
        text: "Should fail in prod without SMTP",
        html: "<p>Should fail</p>",
      });

      assert(
        prodResult.success === false && prodResult.code === "SMTP_NOT_CONFIGURED_PRODUCTION",
        "Production environment safely rejects sendMail when SMTP is not configured without falsely reporting success"
      );

      // 9.2 Test development behavior when SMTP is unconfigured
      setConfigOverride({ isConfigured: false, isProduction: false });

      const devResult = await sendMail({
        to: "dev_test@example.com",
        subject: "Dev Fallback Test",
        text: "Should simulate in dev without SMTP",
        html: "<p>Should simulate</p>",
      });

      assert(
        devResult.success === false && devResult.simulated === true && devResult.code === "SMTP_NOT_CONFIGURED_DEV",
        "Development environment triggers explicit simulated fallback when SMTP is unconfigured"
      );
    } finally {
      resetConfigOverride();
    }

  } catch (err) {
    console.error("Test execution exception:", err);
    failed++;
  }

  console.log("\n=========================================================");
  console.log(`EMAIL SERVICE TESTS: ${passed} PASSED, ${failed} FAILED`);
  console.log("=========================================================");

  if (failed > 0) process.exit(1);
}

runEmailServiceTests().then(() => process.exit(0)).catch((err) => {
  console.error(err);
  process.exit(1);
});
