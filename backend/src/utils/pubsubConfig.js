// src/utils/pubsubConfig.js
/**
 * Utility for dynamically resolving, formatting, and verifying
 * Google Cloud Pub/Sub push webhook endpoints for SubSense AI.
 *
 * Supports local development tunnels (ngrok, cloudflared) and production domains.
 */

const WEBHOOK_PATH = "/api/gmail/push";
const ALTERNATIVE_WEBHOOK_PATH = "/api/gmail/webhook";

/**
 * Returns the configured public base URL (HTTPS) for webhook delivery.
 * Checks PUBLIC_BACKEND_URL, with fallbacks to BACKEND_URL or APP_BASE_URL.
 * Strips any trailing slashes.
 */
function getPublicBackendUrl() {
  const rawUrl =
    process.env.PUBLIC_BACKEND_URL ||
    process.env.BACKEND_URL ||
    "";

  const trimmed = rawUrl.trim().replace(/\/+$/, "");
  return trimmed || null;
}

/**
 * Constructs the full Pub/Sub push endpoint URL.
 *
 * @param {object} options
 * @param {boolean} options.includeToken - If true, appends ?token=<verification_token>
 * @param {string} options.path - Optional path override (defaults to /api/gmail/push)
 * @returns {string|null} Full HTTPS push endpoint URL, or null if no public base is configured.
 */
function getPubSubPushEndpoint(options = {}) {
  const baseUrl = getPublicBackendUrl();
  if (!baseUrl) return null;

  const path = options.path || WEBHOOK_PATH;
  const token = (
    process.env.PUBSUB_VERIFICATION_TOKEN ||
    process.env.GOOGLE_PUBSUB_VERIFICATION_TOKEN ||
    ""
  ).trim();

  let endpoint = `${baseUrl}${path}`;
  if (options.includeToken && token) {
    endpoint += `?token=${encodeURIComponent(token)}`;
  }

  return endpoint;
}

/**
 * Returns comprehensive Pub/Sub configuration details and instructions.
 */
function getPubSubConfig() {
  const publicBaseUrl = getPublicBackendUrl();
  const pushEndpointUrl = getPubSubPushEndpoint({ includeToken: false });
  const pushEndpointWithToken = getPubSubPushEndpoint({ includeToken: true });
  const topic = (process.env.GOOGLE_PUBSUB_TOPIC || "").trim();
  const token = (
    process.env.PUBSUB_VERIFICATION_TOKEN ||
    process.env.GOOGLE_PUBSUB_VERIFICATION_TOKEN ||
    ""
  ).trim();
  const audience = (process.env.PUBSUB_AUDIENCE || pushEndpointUrl || "").trim();

  const isHttps = publicBaseUrl ? publicBaseUrl.startsWith("https://") : false;
  const isTunnel = publicBaseUrl
    ? publicBaseUrl.includes("ngrok") ||
      publicBaseUrl.includes("loca.lt") ||
      publicBaseUrl.includes("trycloudflare")
    : false;

  return {
    topic: topic || null,
    publicBackendUrl: publicBaseUrl,
    webhookPath: WEBHOOK_PATH,
    alternativePath: ALTERNATIVE_WEBHOOK_PATH,
    pushEndpointUrl,
    pushEndpointWithToken,
    hasVerificationToken: Boolean(token),
    audience: audience || null,
    isHttps,
    isTunnel,
    isConfigured: Boolean(publicBaseUrl && isHttps && topic),
    status: !publicBaseUrl
      ? "MISSING_PUBLIC_URL"
      : !isHttps
      ? "HTTPS_REQUIRED"
      : !topic
      ? "MISSING_TOPIC"
      : "CONFIGURED",
  };
}

/**
 * Generates copy-pasteable gcloud CLI commands to create or update the Pub/Sub push subscription.
 */
function getGcloudSubscriptionCommands(subscriptionName = "subsense-gmail-push-sub") {
  const config = getPubSubConfig();
  const endpoint = config.pushEndpointWithToken || config.pushEndpointUrl || "https://<YOUR-NGROK-URL>/api/gmail/push";
  const topic = config.topic || "projects/<YOUR-PROJECT>/topics/gmail-notifications";

  return {
    createCommand: `gcloud pubsub subscriptions create ${subscriptionName} --topic=${topic} --push-endpoint="${endpoint}" --ack-deadline=30`,
    updateCommand: `gcloud pubsub subscriptions update ${subscriptionName} --push-endpoint="${endpoint}"`,
    testCurlCommand: `curl -X POST "${endpoint}" -H "Content-Type: application/json" -d "{\\"message\\":{\\"data\\":\\"${Buffer.from(JSON.stringify({ emailAddress: "test@example.com", historyId: "12345" })).toString("base64")}\\",\\"messageId\\":\\"test_msg_1\\"}}"`,
  };
}

module.exports = {
  WEBHOOK_PATH,
  ALTERNATIVE_WEBHOOK_PATH,
  getPublicBackendUrl,
  getPubSubPushEndpoint,
  getPubSubConfig,
  getGcloudSubscriptionCommands,
};
