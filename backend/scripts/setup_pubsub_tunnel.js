// backend/scripts/setup_pubsub_tunnel.js
/**
 * SubSense AI: Google Cloud Pub/Sub Webhook & Tunnel Helper
 *
 * Usage:
 *   node scripts/setup_pubsub_tunnel.js
 *
 * This script checks your environment configuration and displays the exact
 * URLs and Google Cloud Console / gcloud CLI commands needed to route
 * real-time Gmail push notifications to your local development machine or production.
 */

require("dotenv").config();
const { getPubSubConfig, getGcloudSubscriptionCommands } = require("../src/utils/pubsubConfig");

function displayPubSubSetup() {
  const config = getPubSubConfig();
  const commands = getGcloudSubscriptionCommands();

  console.log("================================================================================");
  console.log("  SUBSENSE AI: GOOGLE CLOUD PUB/SUB PUSH WEBHOOK CONFIGURATION                  ");
  console.log("================================================================================");

  console.log("\n[1] Environment Status:");
  console.log(`  - Configured Topic : ${config.topic || "NOT CONFIGURED (set GOOGLE_PUBSUB_TOPIC)"}`);
  console.log(`  - Public Base URL  : ${config.publicBackendUrl || "NOT SET (set PUBLIC_BACKEND_URL)"}`);
  console.log(`  - Verification Token: ${config.hasVerificationToken ? "CONFIGURED (secure)" : "MISSING"}`);
  console.log(`  - Setup Status     : ${config.status}`);

  if (!config.publicBackendUrl) {
    console.log("\n[!] LOCAL NGROK WORKFLOW NEEDED:");
    console.log("    Google Cloud Pub/Sub cannot push to 'localhost:5000'.");
    console.log("    Follow these steps to establish a secure HTTPS tunnel:\n");
    console.log("    Step 1: Start your backend (if not already running):");
    console.log("            npm run dev (runs on port 5000)\n");
    console.log("    Step 2: In another terminal, start ngrok:");
    console.log("            ngrok http 5000\n");
    console.log("    Step 3: Copy the Forwarding URL (e.g. https://xyz.ngrok-free.app)");
    console.log("    Step 4: Add it to backend/.env:");
    console.log("            PUBLIC_BACKEND_URL=https://xyz.ngrok-free.app\n");
    console.log("    Step 5: Run this script again to get your gcloud commands.");
    console.log("================================================================================\n");
    return;
  }

  console.log("\n[2] Configured Push Webhook Endpoints:");
  console.log(`  - Base Webhook Endpoint:`);
  console.log(`    ${config.pushEndpointUrl}`);
  console.log(`  - Authenticated Push Endpoint (with verification token query param):`);
  console.log(`    ${config.pushEndpointWithToken}`);

  console.log("\n[3] Google Cloud Console Setup (Web UI):");
  console.log("    1. Open Google Cloud Console -> Pub/Sub -> Subscriptions");
  console.log("    2. Click 'Create Subscription'");
  console.log("    3. Subscription ID: subsense-gmail-push-sub");
  console.log(`    4. Select Cloud Pub/Sub topic: ${config.topic}`);
  console.log("    5. Delivery type: Push");
  console.log(`    6. Endpoint URL: ${config.pushEndpointWithToken || config.pushEndpointUrl}`);
  console.log("    7. Acknowledgment deadline: 30 seconds");
  console.log("    8. Click 'Create'");

  console.log("\n[4] gcloud CLI Commands (Quick setup via terminal):");
  console.log("  To create subscription:");
  console.log(`    ${commands.createCommand}`);
  console.log("\n  To update existing subscription (when ngrok URL changes):");
  console.log(`    ${commands.updateCommand}`);

  console.log("\n[5] Test Webhook Delivery (simulate a Gmail push notification):");
  console.log(`    ${commands.testCurlCommand}`);

  console.log("\n================================================================================\n");
}

displayPubSubSetup();
