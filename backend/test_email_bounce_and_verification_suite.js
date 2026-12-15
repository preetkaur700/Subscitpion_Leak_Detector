const path = require("path");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });
const crypto = require("crypto");
const { pool: db, initializeDatabase } = require("./src/config/db");
const app = require("./src/app");
const { hashToken } = require("./src/utils/authSecurity");
const {
  setTestTransport,
  resetTransport,
  isEmailSuppressed,
  recordSuppression,
  removeSuppression,
} = require("./src/services/emailService");
const {
  verifySendGridSignature,
  processSendGridEvents,
} = require("./src/services/sendgridWebhookService");

let API_AUTH = "";
let API_WEBHOOK = "";
let server = null;

async function runEmailBounceAndVerificationSuite() {
  console.log("==================================================================");
  console.log("  SUBSENSE AI: EMAIL VERIFICATION & BOUNCE HANDLING TEST SUITE   ");
  console.log("==================================================================");

  let passed = 0;
  let failed = 0;

  function assert(condition, testName, detail = "") {
    if (condition) {
      console.log(`  [PASS] ${testName}`);
      passed++;
    } else {
      console.error(`  [FAIL] ${testName}${detail ? " - " + detail : ""}`);
      failed++;
    }
  }

  // Intercept emails to capture raw verification tokens and mock Message IDs
  const capturedEmails = [];
  setTestTransport({
    verify: async () => true,
    sendMail: async (mailOptions) => {
      capturedEmails.push(mailOptions);
      const mockMsgId = `sg_mock_msg_${Date.now()}_${Math.random().toString(36).substring(2, 8)}`;
      return {
        messageId: mockMsgId,
        response: `250 Ok: queued as ${mockMsgId}`,
      };
    },
  });

  try {
    await initializeDatabase();

    // Start ephemeral test server
    await new Promise((resolve) => {
      server = app.listen(0, "127.0.0.1", () => {
        const port = server.address().port;
        API_AUTH = `http://127.0.0.1:${port}/api/auth`;
        API_WEBHOOK = `http://127.0.0.1:${port}/api/webhooks`;
        resolve();
      });
    });

    const timestamp = Date.now();
    const testEmail1 = `bounce_tester_${timestamp}@invalid-example.com`;
    const testEmailDelivered = `delivered_tester_${timestamp}@valid-example.com`;
    const testEmailDropped = `dropped_tester_${timestamp}@suppressed-example.com`;
    const testPassword = "Password123!";
    const testName = "Bounce Tester";

    // -------------------------------------------------------------
    // SCENARIO 1: Initial Registration & Pending Delivery State
    // -------------------------------------------------------------
    console.log("\n--- Scenario 1: Initial Registration & Pending Delivery State ---");
    const regRes = await fetch(`${API_AUTH}/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-test-client": "auth-test-suite",
      },
      body: JSON.stringify({
        name: testName,
        email: testEmail1,
        password: testPassword,
      }),
    });
    const regData = await regRes.json();
    assert(regRes.status === 201, "1.1 Registration status code is 201");
    assert(Boolean(regData.regRef), "1.2 Registration returns regRef session reference");
    assert(regData.email === testEmail1, "1.3 Registration returns registered email");
    assert(regData.deliveryStatus === "pending", "1.4 Registration response indicates deliveryStatus is 'pending'");
    assert(
      regData.message === "Verification email request submitted. Delivery pending.",
      "1.5 Registration response states 'Verification email request submitted. Delivery pending.'"
    );
    const regRef1 = regData.regRef;

    // Verify SendGrid Message ID was saved and associated with the verification request
    const [tokenCheck] = await db.query(
      `SELECT t.sendgrid_message_id, u.last_email_message_id
       FROM email_verification_tokens t
       JOIN users u ON t.user_id = u.id
       WHERE u.email = ?`,
      [testEmail1]
    );
    assert(Boolean(tokenCheck[0]?.sendgrid_message_id), "1.6 SendGrid Message ID associated in email_verification_tokens");
    assert(tokenCheck[0]?.sendgrid_message_id === tokenCheck[0]?.last_email_message_id, "1.7 Message ID matches users.last_email_message_id");

    // Verify initial poll status is pending (SMTP accepted, delivery pending)
    const statusRes1 = await fetch(`${API_AUTH}/registration-status?ref=${regRef1}`, {
      headers: { "x-test-client": "auth-test-suite" },
    });
    const statusData1 = await statusRes1.json();
    assert(statusData1.deliveryStatus === "pending", "1.8 Polling shows deliveryStatus is 'pending'");
    assert(statusData1.deliveryFailed === false, "1.9 Polling shows deliveryFailed is false");
    assert(
      statusData1.message === "Verification email request submitted. Delivery pending.",
      "1.10 Polling message shows 'Verification email request submitted. Delivery pending.'"
    );
    assert(statusData1.verified === false, "1.11 Polling shows verified is false");

    // -------------------------------------------------------------
    // SCENARIO 2: SendGrid Webhook Signature Cryptographic Verification
    // -------------------------------------------------------------
    console.log("\n--- Scenario 2: SendGrid Webhook Signature Cryptographic Verification ---");
    const { publicKey, privateKey } = crypto.generateKeyPairSync("ec", {
      namedCurve: "prime256v1",
    });
    const spkiDer = publicKey.export({ type: "spki", format: "der" });
    const b64PublicKey = spkiDer.toString("base64");

    const webhookBody = JSON.stringify([
      {
        email: testEmail1,
        event: "bounce",
        reason: "550 5.1.1: Recipient mailbox does not exist",
        status: "5.1.1",
        sg_event_id: `sg_evt_${timestamp}_1`,
        sg_message_id: tokenCheck[0]?.sendgrid_message_id || `sg_msg_${timestamp}_1`,
        timestamp: Math.floor(timestamp / 1000),
      },
    ]);

    const webhookTimestamp = String(Math.floor(Date.now() / 1000));
    const payloadToSign = Buffer.concat([
      Buffer.from(webhookTimestamp),
      Buffer.from(webhookBody),
    ]);
    const validSignature = crypto.sign("sha256", payloadToSign, privateKey).toString("base64");
    const invalidSignature = Buffer.from("invalid-signature-bytes").toString("base64");

    // 2.1 Native helper verification
    const sigCheckValid = verifySendGridSignature({
      publicKey: b64PublicKey,
      rawBody: Buffer.from(webhookBody),
      signature: validSignature,
      timestamp: webhookTimestamp,
    });
    assert(sigCheckValid === true, "2.1 verifySendGridSignature accepts authentic ECDSA signature");

    const sigCheckInvalid = verifySendGridSignature({
      publicKey: b64PublicKey,
      rawBody: Buffer.from(webhookBody),
      signature: invalidSignature,
      timestamp: webhookTimestamp,
    });
    assert(sigCheckInvalid === false, "2.2 verifySendGridSignature rejects forged ECDSA signature");

    // 2.2 HTTP Endpoint signature enforcement when key is configured
    process.env.SENDGRID_WEBHOOK_VERIFICATION_KEY = b64PublicKey;

    // Send unsigned request -> should be 401
    const unsignedRes = await fetch(`${API_WEBHOOK}/sendgrid`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: webhookBody,
    });
    assert(unsignedRes.status === 401, "2.3 Unsigned webhook rejected with HTTP 401");

    // Send forged signature request -> should be 401
    const forgedRes = await fetch(`${API_WEBHOOK}/sendgrid`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-twilio-email-event-webhook-signature": invalidSignature,
        "x-twilio-email-event-webhook-timestamp": webhookTimestamp,
      },
      body: webhookBody,
    });
    assert(forgedRes.status === 401, "2.4 Forged webhook signature rejected with HTTP 401");

    // Send authentically signed request -> should be 200
    const validWebhookRes = await fetch(`${API_WEBHOOK}/sendgrid`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-twilio-email-event-webhook-signature": validSignature,
        "x-twilio-email-event-webhook-timestamp": webhookTimestamp,
      },
      body: webhookBody,
    });
    assert(validWebhookRes.status === 200, "2.5 Authentic webhook signature accepted with HTTP 200");

    // -------------------------------------------------------------
    // SCENARIO 3: Bounce Webhook Processing & Delivery State Update
    // -------------------------------------------------------------
    console.log("\n--- Scenario 3: Bounce Webhook Processing & Delivery State Update ---");
    // Verify user was marked as bounced
    const [userRows] = await db.query(
      "SELECT email, email_delivery_status, email_bounce_reason, email_bounce_code FROM users WHERE email = ?",
      [testEmail1]
    );
    assert(userRows[0]?.email_delivery_status === "bounced", "3.1 User delivery status transitioned to 'bounced'");
    assert(userRows[0]?.email_bounce_code === "5.1.1", "3.2 User bounce code recorded accurately");

    // Verify address was placed in suppression table
    const suppressionCheck = await isEmailSuppressed(testEmail1);
    assert(suppressionCheck.suppressed === true, "3.3 Bounced email automatically added to email_suppressions");

    // Verify Browser A status check detects bounce with expected text
    const bouncePollRes = await fetch(`${API_AUTH}/registration-status?ref=${regRef1}`, {
      headers: { "x-test-client": "auth-test-suite" },
    });
    const bouncePollData = await bouncePollRes.json();
    assert(bouncePollData.deliveryFailed === true, "3.4 Browser A registration status returns deliveryFailed: true");
    assert(bouncePollData.deliveryStatus === "bounced", "3.5 Browser A registration status returns deliveryStatus: 'bounced'");
    assert(
      bouncePollData.message === "Email delivery failed. Please correct your email address.",
      "3.6 Bounce poll message shows 'Email delivery failed. Please correct your email address.'"
    );

    // -------------------------------------------------------------
    // SCENARIO 4: Delivered and Dropped Webhook Events
    // -------------------------------------------------------------
    console.log("\n--- Scenario 4: Delivered and Dropped Webhook Events ---");
    // Register second user for delivered test
    const regDeliveredRes = await fetch(`${API_AUTH}/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-test-client": "auth-test-suite",
      },
      body: JSON.stringify({
        name: "Delivered User",
        email: testEmailDelivered,
        password: testPassword,
      }),
    });
    const regDeliveredData = await regDeliveredRes.json();
    const regRefDelivered = regDeliveredData.regRef;

    // Send delivered webhook
    const deliveredPayload = JSON.stringify([
      {
        email: testEmailDelivered,
        event: "delivered",
        sg_event_id: `sg_evt_del_${timestamp}`,
        sg_message_id: `sg_msg_del_${timestamp}`,
        timestamp: Math.floor(timestamp / 1000),
      },
    ]);
    const delSig = crypto
      .sign("sha256", Buffer.concat([Buffer.from(webhookTimestamp), Buffer.from(deliveredPayload)]), privateKey)
      .toString("base64");

    await fetch(`${API_WEBHOOK}/sendgrid`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-twilio-email-event-webhook-signature": delSig,
        "x-twilio-email-event-webhook-timestamp": webhookTimestamp,
      },
      body: deliveredPayload,
    });

    const statusDeliveredRes = await fetch(`${API_AUTH}/registration-status?ref=${regRefDelivered}`, {
      headers: { "x-test-client": "auth-test-suite" },
    });
    const statusDeliveredData = await statusDeliveredRes.json();
    assert(statusDeliveredData.deliveryStatus === "delivered", "4.1 Webhook marks user deliveryStatus as 'delivered'");
    assert(
      statusDeliveredData.message === "Verification email delivered.",
      "4.2 Delivered status message shows 'Verification email delivered.'"
    );

    // Register third user for dropped webhook test
    const regDroppedRes = await fetch(`${API_AUTH}/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-test-client": "auth-test-suite",
      },
      body: JSON.stringify({
        name: "Dropped User",
        email: testEmailDropped,
        password: testPassword,
      }),
    });
    const regDroppedData = await regDroppedRes.json();
    const regRefDropped = regDroppedData.regRef;

    // Send dropped webhook
    const droppedPayload = JSON.stringify([
      {
        email: testEmailDropped,
        event: "dropped",
        reason: "SendGrid suppressed delivery",
        sg_event_id: `sg_evt_drop_${timestamp}`,
        sg_message_id: `sg_msg_drop_${timestamp}`,
        timestamp: Math.floor(timestamp / 1000),
      },
    ]);
    const dropSig = crypto
      .sign("sha256", Buffer.concat([Buffer.from(webhookTimestamp), Buffer.from(droppedPayload)]), privateKey)
      .toString("base64");

    await fetch(`${API_WEBHOOK}/sendgrid`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-twilio-email-event-webhook-signature": dropSig,
        "x-twilio-email-event-webhook-timestamp": webhookTimestamp,
      },
      body: droppedPayload,
    });

    const statusDroppedRes = await fetch(`${API_AUTH}/registration-status?ref=${regRefDropped}`, {
      headers: { "x-test-client": "auth-test-suite" },
    });
    const statusDroppedData = await statusDroppedRes.json();
    assert(statusDroppedData.deliveryStatus === "dropped", "4.3 Webhook marks user deliveryStatus as 'dropped'");
    assert(statusDroppedData.deliveryFailed === true, "4.4 Dropped status has deliveryFailed: true");
    assert(
      statusDroppedData.message === "Email could not be delivered because this address is suppressed.",
      "4.5 Dropped status message shows 'Email could not be delivered because this address is suppressed.'"
    );

    // -------------------------------------------------------------
    // SCENARIO 5: Webhook Event Deduplication
    // -------------------------------------------------------------
    console.log("\n--- Scenario 5: Webhook Event Deduplication ---");
    const duplicateRes = await fetch(`${API_WEBHOOK}/sendgrid`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-twilio-email-event-webhook-signature": validSignature,
        "x-twilio-email-event-webhook-timestamp": webhookTimestamp,
      },
      body: webhookBody,
    });
    const duplicateData = await duplicateRes.json();
    assert(duplicateRes.status === 200 && duplicateData.processed === 0, "5.1 Duplicate sg_event_id safely skipped (processed: 0)");

    // -------------------------------------------------------------
    // SCENARIO 6: Resend Verification Suppression Check & Cooldown
    // -------------------------------------------------------------
    console.log("\n--- Scenario 6: Resend Verification Suppression Protection & Cooldown ---");
    // Resend to testEmail1 (bounced/suppressed) must return HTTP 400 EMAIL_SUPPRESSED
    const resendSuppressedRes = await fetch(`${API_AUTH}/resend-verification`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-test-client": "auth-test-suite",
      },
      body: JSON.stringify({ email: testEmail1 }),
    });
    const resendSuppressedData = await resendSuppressedRes.json();
    assert(resendSuppressedRes.status === 400, "6.1 Resend to suppressed address blocked with HTTP 400");
    assert(resendSuppressedData.code === "EMAIL_SUPPRESSED", "6.2 Returns EMAIL_SUPPRESSED error code");
    assert(resendSuppressedData.emailDeliveryFailed === true, "6.3 Returns emailDeliveryFailed: true");

    // Resend to testEmailDropped must also return HTTP 400 with suppression message
    const resendDroppedRes = await fetch(`${API_AUTH}/resend-verification`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-test-client": "auth-test-suite",
      },
      body: JSON.stringify({ email: testEmailDropped }),
    });
    const resendDroppedData = await resendDroppedRes.json();
    assert(resendDroppedRes.status === 400, "6.4 Resend to dropped address blocked with HTTP 400");
    assert(
      resendDroppedData.message === "Email could not be delivered because this address is suppressed.",
      "6.5 Dropped resend returns exact message 'Email could not be delivered because this address is suppressed.'"
    );

    // Resend to valid unverified user returns deliveryStatus: 'pending' (NOT confirmed delivered)
    const validResendUser = `resend_valid_${timestamp}@example.com`;
    const regValidRes = await fetch(`${API_AUTH}/register`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-test-client": "auth-test-suite" },
      body: JSON.stringify({ name: "Valid Resend User", email: validResendUser, password: testPassword }),
    });
    assert(regValidRes.status === 201, "6.6 Valid user registered");

    const resendValidRes = await fetch(`${API_AUTH}/resend-verification`, {
      method: "POST",
      headers: { "Content-Type": "application/json", "x-test-client": "auth-test-suite" },
      body: JSON.stringify({ email: validResendUser }),
    });
    const resendValidData = await resendValidRes.json();
    assert(resendValidRes.status === 200, "6.7 Resend verification returns HTTP 200");
    assert(resendValidData.deliveryStatus === "pending", "6.8 Resend verification returns deliveryStatus: 'pending'");
    assert(
      resendValidData.message === "Verification email request submitted. Delivery pending.",
      "6.9 Resend message shows 'Verification email request submitted. Delivery pending.'"
    );
    assert(resendValidData.emailDeliveryFailed === undefined, "6.10 Does not falsely return emailDeliveryFailed: false");

    // Cooldown test: Calling resend immediately without test bypass triggers 429
    const cooldownRes = await fetch(`${API_AUTH}/resend-verification`, {
      method: "POST",
      headers: { "Content-Type": "application/json" }, // standard client without x-test-client
      body: JSON.stringify({ email: validResendUser }),
    });
    const cooldownData = await cooldownRes.json();
    assert(cooldownRes.status === 429, "6.11 Immediate resend triggers HTTP 429 Cooldown");
    assert(cooldownData.code === "COOLDOWN", "6.12 Returns COOLDOWN error code");
    assert(Boolean(cooldownData.retryAfter), "6.13 Returns retryAfter in seconds");

    // -------------------------------------------------------------
    // SCENARIO 7: Email Correction (PUT /api/auth/change-email)
    // -------------------------------------------------------------
    console.log("\n--- Scenario 7: Email Correction via PUT /api/auth/change-email ---");
    const correctedEmail = `corrected_valid_${timestamp}@example.com`;

    const changeRes = await fetch(`${API_AUTH}/change-email`, {
      method: "PUT",
      headers: {
        "Content-Type": "application/json",
        "x-test-client": "auth-test-suite",
      },
      body: JSON.stringify({
        newEmail: correctedEmail,
        regRef: regRef1,
      }),
    });
    const changeData = await changeRes.json();
    assert(changeRes.status === 200, "7.1 Change-email succeeds with valid regRef (HTTP 200)");
    assert(changeData.email === correctedEmail, "7.2 Returns updated email");
    assert(changeData.deliveryStatus === "pending", "7.3 Delivery status reset to 'pending'");
    assert(
      changeData.message === "Verification email request submitted. Delivery pending.",
      "7.4 Message confirms 'Verification email request submitted. Delivery pending.'"
    );
    const regRef2 = changeData.regRef;

    // Verify Message ID was updated for the new email verification
    const [tokenCheck2] = await db.query(
      `SELECT t.sendgrid_message_id, u.last_email_message_id
       FROM email_verification_tokens t
       JOIN users u ON t.user_id = u.id
       WHERE u.email = ?`,
      [correctedEmail]
    );
    assert(Boolean(tokenCheck2[0]?.sendgrid_message_id), "7.5 Fresh SendGrid Message ID associated for corrected email");

    // -------------------------------------------------------------
    // SCENARIO 8: Verification Link Redemption & State Synchronization
    // -------------------------------------------------------------
    console.log("\n--- Scenario 8: Token Verification & Cross-Browser Synchronization ---");
    const lastMail = capturedEmails.reverse().find((m) => m.to === correctedEmail);
    assert(Boolean(lastMail), "8.1 Verification email was dispatched to corrected address");

    const tokenMatch = lastMail.text.match(/token=([a-f0-9]+)/i) || lastMail.html.match(/token=([a-f0-9]+)/i);
    assert(Boolean(tokenMatch), "8.2 Action link extracted from email body");
    const rawVerificationToken = tokenMatch[1];

    // Redeem verification in Browser B
    const verifyRes = await fetch(`${API_AUTH}/verify-email`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-test-client": "auth-test-suite",
      },
      body: JSON.stringify({ token: rawVerificationToken }),
    });
    const verifyData = await verifyRes.json();
    assert(verifyRes.status === 200, "8.3 Email verification succeeds with HTTP 200");
    assert(verifyData.success === true, "8.4 Verification response success: true");

    // Browser A poll detects verified account
    const pollFinalRes = await fetch(`${API_AUTH}/registration-status?ref=${regRef2}`, {
      headers: { "x-test-client": "auth-test-suite" },
    });
    const pollFinalData = await pollFinalRes.json();
    assert(pollFinalData.verified === true, "8.5 Browser A polling detects verified: true");
    assert(pollFinalData.message === "Email verified successfully!", "8.6 Status message is 'Email verified successfully!'");

    // -------------------------------------------------------------
    // SCENARIO 9: Manual "Send Verification Email" Button Flow & Refresh Retain
    // -------------------------------------------------------------
    console.log("\n--- Scenario 9: Manual 'Send Verification Email' Button Flow & Refresh Retain ---");
    const testEmailManual = `manual_btn_${timestamp}@example.com`;

    // 9.1 Register user with autoSendVerification: false
    const regManualRes = await fetch(`${API_AUTH}/register`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-test-client": "auth-test-suite",
      },
      body: JSON.stringify({
        name: "Manual Button User",
        email: testEmailManual,
        password: "StrongPassword123!",
        autoSendVerification: false,
      }),
    });
    const regManualData = await regManualRes.json();
    assert(regManualRes.status === 201, "9.1 Registration succeeds with HTTP 201");
    assert(regManualData.emailSent === false, "9.2 Initial registration has emailSent: false");
    assert(regManualData.deliveryStatus === "not_sent", "9.3 Initial registration has deliveryStatus: 'not_sent'");
    assert(Boolean(regManualData.regRef), "9.4 Registration returns regRef for session continuity");

    // 9.5 Verify in DB: No email token was issued, last_verification_sent_at is null
    const [manualUserRows] = await db.query(
      "SELECT last_verification_sent_at, email_delivery_status FROM users WHERE email = ?",
      [testEmailManual]
    );
    assert(manualUserRows[0]?.last_verification_sent_at === null, "9.5 last_verification_sent_at is NULL in database");
    assert(manualUserRows[0]?.email_delivery_status === "not_sent", "9.6 email_delivery_status is 'not_sent' in database");

    const [manualTokens] = await db.query(
      "SELECT id FROM email_verification_tokens WHERE user_id = (SELECT id FROM users WHERE email = ?)",
      [testEmailManual]
    );
    assert(manualTokens.length === 0, "9.7 No verification token generated prior to user clicking button");

    // 9.8 Status polling before user click: reflects email ready to send, button displays 'Send Verification Email'
    const statusPreRes = await fetch(`${API_AUTH}/registration-status?ref=${regManualData.regRef}`);
    const statusPreData = await statusPreRes.json();
    assert(statusPreData.emailSent === false, "9.8 Polling reflects emailSent: false");
    assert(statusPreData.deliveryStatus === "not_sent", "9.9 Polling reflects deliveryStatus: 'not_sent'");
    assert(statusPreData.message === "Verification email ready to be sent.", "9.10 Polling message shows 'Verification email ready to be sent.'");
    assert(statusPreData.cooldownSeconds === 0, "9.11 Polling shows cooldownSeconds: 0 (send button available immediately)");

    // 9.12 User clicks 'Send Verification Email': calls resendVerification
    const sendFirstRes = await fetch(`${API_AUTH}/resend-verification`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ email: testEmailManual }),
    });
    const sendFirstData = await sendFirstRes.json();
    assert(sendFirstRes.status === 200, "9.12 First click triggers verification email dispatch (HTTP 200)");
    assert(sendFirstData.emailSent === true, "9.13 Response confirms emailSent: true");
    assert(sendFirstData.deliveryStatus === "pending", "9.14 Response confirms deliveryStatus: 'pending'");
    assert(sendFirstData.message === "Verification email request submitted. Delivery pending.", "9.15 Response states 'Verification email request submitted. Delivery pending.'");

    // 9.16 Verify DB state: token and last_verification_sent_at now exist
    const [manualUserPost] = await db.query(
      "SELECT last_verification_sent_at, email_delivery_status FROM users WHERE email = ?",
      [testEmailManual]
    );
    assert(manualUserPost[0]?.last_verification_sent_at !== null, "9.16 last_verification_sent_at is set in database");
    assert(manualUserPost[0]?.email_delivery_status === "pending", "9.17 email_delivery_status is 'pending' in database");

    // 9.18 Page Refresh Simulation: Status poll after send detects email was sent and retains state
    const statusPostRes = await fetch(`${API_AUTH}/registration-status?ref=${sendFirstData.regRef}&email=${encodeURIComponent(testEmailManual)}`);
    const statusPostData = await statusPostRes.json();
    assert(statusPostData.emailSent === true, "9.18 Post-send poll reflects emailSent: true (prevents duplicate sends on refresh)");
    assert(statusPostData.deliveryStatus === "pending", "9.19 Post-send poll reflects deliveryStatus: 'pending'");
    assert(statusPostData.cooldownSeconds > 0, "9.20 Post-send poll reflects active cooldown timer (> 0s)");

    // 9.21 Subsequent click within 60s enforces cooldown
    const sendCooldownRes = await fetch(`${API_AUTH}/resend-verification`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email: testEmailManual }),
    });
    const sendCooldownData = await sendCooldownRes.json();
    assert(sendCooldownRes.status === 429, "9.21 Subsequent click within cooldown window returns HTTP 429");
    assert(sendCooldownData.code === "COOLDOWN", "9.22 Subsequent click returns COOLDOWN code");

    // Cleanup test data
    await db.query("DELETE FROM users WHERE email IN (?, ?, ?, ?, ?, ?)", [
      testEmail1,
      testEmailDelivered,
      testEmailDropped,
      validResendUser,
      correctedEmail,
      testEmailManual,
    ]);
    await db.query("DELETE FROM email_suppressions WHERE email IN (?, ?, ?)", [
      testEmail1,
      testEmailDelivered,
      testEmailDropped,
    ]);
    delete process.env.SENDGRID_WEBHOOK_VERIFICATION_KEY;

    console.log("\n==================================================================");
    console.log(`  TOTAL TESTS: ${passed + failed} | PASSED: ${passed} | FAILED: ${failed}`);
    console.log("==================================================================");

    if (failed > 0) {
      process.exit(1);
    }
  } catch (err) {
    console.error("Test execution aborted with unhandled error:", err);
    process.exit(1);
  } finally {
    resetTransport();
    if (server) {
      server.close();
    }
    setTimeout(() => process.exit(failed > 0 ? 1 : 0), 500);
  }
}

runEmailBounceAndVerificationSuite();
