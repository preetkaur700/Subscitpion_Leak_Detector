const express = require("express");
const router = express.Router();
const { verifySendGridSignature, processSendGridEvents } = require("../services/sendgridWebhookService");

/**
 * POST /api/webhooks/sendgrid
 * Receives and processes SendGrid Event Webhook notifications:
 * delivered, bounce, dropped, deferred, blocked
 */
router.post("/sendgrid", async (req, res) => {
  try {
    const signature = req.headers["x-twilio-email-event-webhook-signature"];
    const timestamp = req.headers["x-twilio-email-event-webhook-timestamp"];
    const verificationKey = process.env.SENDGRID_WEBHOOK_VERIFICATION_KEY;

    // Strict signature verification when verification key is configured
    if (verificationKey) {
      if (!signature || !timestamp) {
        return res.status(401).json({
          success: false,
          error: "Missing required SendGrid signature headers",
        });
      }

      const rawBody = req.rawBody;
      const isValid = verifySendGridSignature({
        publicKey: verificationKey,
        rawBody,
        signature,
        timestamp,
      });

      if (!isValid) {
        return res.status(401).json({
          success: false,
          error: "Invalid webhook signature. Request rejected.",
        });
      }
    } else if (process.env.NODE_ENV === "production") {
      console.warn(
        "[WebhookRoutes] Warning: SENDGRID_WEBHOOK_VERIFICATION_KEY is not configured in production. Webhooks cannot be cryptographically verified."
      );
    }

    const payload = req.body;
    const events = Array.isArray(payload) ? payload : [payload];

    const processed = await processSendGridEvents(events);

    return res.status(200).json({
      success: true,
      message: "SendGrid events processed successfully",
      processed,
    });
  } catch (error) {
    console.error("[WebhookRoutes] SendGrid webhook error:", error.message);
    return res.status(500).json({
      success: false,
      error: "Failed to process SendGrid webhook",
    });
  }
});

module.exports = router;
