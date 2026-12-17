const fs = require("fs");
const { google } = require("googleapis");
const BaseSourceAdapter = require("./BaseSourceAdapter");
const { normalizeMerchantName } = require("../../utils/merchantNormalizer");

/**
 * Google Play In-App Billing & Subscriptions Source Adapter (Production Integration)
 *
 * Connects to the official Google Play Developer Android Publisher API (v3)
 * via Service Account credentials (purchases.subscriptionsv2 / purchases.subscriptions).
 *
 * Follows the BaseSourceAdapter contract:
 * - getSourceName()
 * - isAvailable()
 * - normalize(rawData, context)
 * - validate(rawData)
 * - verifySubscription(purchaseToken, options)
 *
 * STRICT PRODUCTION RULES:
 * - NO FAKE DATA: Returns empty array / errors if not configured.
 * - ZERO hardcoded mock subscriptions.
 * - Never exposes service account private keys or secrets to frontend.
 */
class GooglePlaySourceAdapter extends BaseSourceAdapter {
  getSourceName() {
    return "google_play";
  }

  /**
   * Check if real Google Play Developer API service account credentials and package name are configured.
   * @returns {boolean}
   */
  isAvailable() {
    const hasServiceAccount = Boolean(
      process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY ||
      (process.env.GOOGLE_PLAY_CLIENT_EMAIL && process.env.GOOGLE_PLAY_PRIVATE_KEY)
    );
    const hasPackage = Boolean(process.env.GOOGLE_PLAY_PACKAGE_NAME);
    return hasServiceAccount && hasPackage;
  }

  /**
   * Constructs an authenticated GoogleAuth client for the Android Publisher API.
   * @private
   * @returns {google.auth.GoogleAuth|null}
   */
  getAuthClient() {
    try {
      if (process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY) {
        const raw = process.env.GOOGLE_PLAY_SERVICE_ACCOUNT_KEY.trim();
        // Check if raw is a file path
        if (fs.existsSync(raw)) {
          return new google.auth.GoogleAuth({
            keyFile: raw,
            scopes: ["https://www.googleapis.com/auth/androidpublisher"],
          });
        }
        // Otherwise parse JSON string
        const parsed = JSON.parse(raw);
        return new google.auth.GoogleAuth({
          credentials: {
            client_email: parsed.client_email,
            private_key: (parsed.private_key || "").replace(/\\n/g, "\n"),
          },
          scopes: ["https://www.googleapis.com/auth/androidpublisher"],
        });
      }

      if (process.env.GOOGLE_PLAY_CLIENT_EMAIL && process.env.GOOGLE_PLAY_PRIVATE_KEY) {
        return new google.auth.GoogleAuth({
          credentials: {
            client_email: process.env.GOOGLE_PLAY_CLIENT_EMAIL,
            private_key: process.env.GOOGLE_PLAY_PRIVATE_KEY.replace(/\\n/g, "\n"),
          },
          scopes: ["https://www.googleapis.com/auth/androidpublisher"],
        });
      }
    } catch (err) {
      console.error("[GooglePlaySourceAdapter] Failed to parse service account credentials:", err.message);
      return null;
    }

    return null;
  }

  /**
   * Calls the official Google Play Developer API to verify a subscription purchase.
   *
   * @param {string} purchaseToken - Official Google Play purchase token
   * @param {object} [options={}] - { packageName, subscriptionId }
   * @returns {Promise<object>} Normalized subscription record
   */
  async verifySubscription(purchaseToken, options = {}) {
    if (!this.isAvailable()) {
      throw new Error("Google Play integration is not configured. Service account credentials and package name are required.");
    }

    if (!purchaseToken || typeof purchaseToken !== "string" || !purchaseToken.trim()) {
      throw new Error("A valid Google Play purchase token is required.");
    }

    const auth = this.getAuthClient();
    if (!auth) {
      throw new Error("Failed to initialize Google Play API authentication credentials.");
    }

    const packageName = options.packageName || process.env.GOOGLE_PLAY_PACKAGE_NAME;
    const cleanToken = purchaseToken.trim();

    const androidpublisher = google.androidpublisher({ version: "v3", auth });

    let rawData = null;

    try {
      // 1. Try SubscriptionsV2 API (Google's latest recommended subscriptions endpoint)
      const res = await androidpublisher.purchases.subscriptionsv2.get({
        packageName,
        token: cleanToken,
      });
      rawData = res.data;
    } catch (v2Error) {
      // 2. If V2 fails or is unsupported for legacy subscription, attempt V1 endpoint if subscriptionId provided
      if (options.subscriptionId) {
        try {
          const v1Res = await androidpublisher.purchases.subscriptions.get({
            packageName,
            subscriptionId: options.subscriptionId,
            token: cleanToken,
          });
          rawData = v1Res.data;
        } catch (v1Error) {
          throw new Error(
            `Google Play API verification failed: ${v2Error.message || v1Error.message || "Invalid purchase token"}`
          );
        }
      } else {
        throw new Error(
          `Google Play API verification failed: ${v2Error.message || "Invalid purchase token or permission denied"}`
        );
      }
    }

    if (!rawData) {
      throw new Error("Google Play API returned an empty subscription response.");
    }

    return this.normalize(rawData, {
      packageName,
      purchaseToken: cleanToken,
      subscriptionId: options.subscriptionId,
    });
  }

  /**
   * Normalizes a real Google Play Subscriptions (v2 or v1) API purchase response into the unified subscription model.
   *
   * @param {object} playPurchase - Android Publisher API subscription resource
   * @param {object} context - { packageName, purchaseToken, subscriptionId, serviceName }
   * @returns {object|null} Unified subscription record
   */
  normalize(playPurchase, context = {}) {
    if (!playPurchase) return null;

    // 1. Extract raw product / service name
    const lineItem = playPurchase.lineItems?.[0];
    const rawProductId =
      lineItem?.productId ||
      playPurchase.productId ||
      playPurchase.service_name ||
      context.subscriptionId ||
      context.serviceName ||
      "Google Play Subscription";

    // Clean brand name token from product id (e.g., "com.netflix.premium_monthly" -> "Netflix")
    const cleaned = rawProductId.replace(/^(com|org|net|io|app|co)\./i, "");
    const parts = cleaned.split(/[./_]/).filter(Boolean);
    const planNoise = new Set(["premium", "plus", "pro", "vip", "tier", "sub", "subscription", "monthly", "yearly", "annual", "weekly"]);
    const brandTokens = parts.filter((p) => !planNoise.has(p.toLowerCase()) && !/^(tier\d+|tier_\d+)$/i.test(p));
    const cleanBrandCandidate = brandTokens.length > 0 ? brandTokens[0] : (parts[0] || rawProductId);

    const rawMerchant = cleanBrandCandidate || rawProductId;
    const normalizedMerchant = normalizeMerchantName(rawMerchant);

    // 2. Extract pricing
    let amount = 0;
    let currency = "INR";

    // SubscriptionsV2 pricing
    const pricingPhase = lineItem?.offerDetails?.pricingPhases?.[0];
    if (pricingPhase?.priceMicros) {
      amount = Number(pricingPhase.priceMicros) / 1000000;
      currency = pricingPhase.currencyCode || "INR";
    } else if (playPurchase.priceAmountMicros) {
      // Subscriptions V1 pricing
      amount = Number(playPurchase.priceAmountMicros) / 1000000;
      currency = playPurchase.priceCurrencyCode || "INR";
    } else if (playPurchase.amount !== undefined) {
      amount = Number(playPurchase.amount) || 0;
      currency = playPurchase.currency || "INR";
    }

    // 3. Billing cycle calculation
    let billingCycle = "monthly";
    const billingPeriod = pricingPhase?.billingPeriod; // ISO-8601 duration e.g. "P1M", "P1Y", "P1W"
    if (billingPeriod) {
      if (billingPeriod.includes("Y")) billingCycle = "yearly";
      else if (billingPeriod.includes("W")) billingCycle = "weekly";
      else billingCycle = "monthly";
    } else if (playPurchase.billing_cycle) {
      billingCycle = playPurchase.billing_cycle.toLowerCase();
    }

    // 4. Source ID (Stable Purchase Token)
    const sourceId = String(
      context.purchaseToken ||
      playPurchase.purchaseToken ||
      playPurchase.source_id ||
      context.subscriptionId ||
      ""
    ).trim();

    if (!sourceId) {
      throw new Error("Google Play subscription requires a valid purchaseToken or subscriptionId");
    }

    // 5. Subscription Status mapping
    // SubscriptionsV2: SUBSCRIPTION_STATE_ACTIVE, SUBSCRIPTION_STATE_CANCELED, SUBSCRIPTION_STATE_IN_GRACE_PERIOD, SUBSCRIPTION_STATE_EXPIRED
    // SubscriptionsV1: autoRenewing === true, paymentState === 1
    let status = "unknown";
    if (playPurchase.subscriptionState === "SUBSCRIPTION_STATE_ACTIVE") {
      status = "active";
    } else if (
      playPurchase.subscriptionState === "SUBSCRIPTION_STATE_CANCELED" ||
      playPurchase.subscriptionState === "SUBSCRIPTION_STATE_EXPIRED"
    ) {
      status = "cancelled";
    } else if (playPurchase.autoRenewing === true || playPurchase.paymentState === 1) {
      status = "active";
    } else if (playPurchase.subscription_status) {
      status = playPurchase.subscription_status;
    }

    // 6. Dates
    let nextBillingDate = null;
    const expiryRaw = lineItem?.expiryTime || playPurchase.expiryTimeMillis;
    if (expiryRaw) {
      const expDate = new Date(isNaN(Number(expiryRaw)) ? expiryRaw : Number(expiryRaw));
      if (!isNaN(expDate.getTime())) {
        nextBillingDate = expDate.toISOString().slice(0, 10);
      }
    }

    let paymentDate = new Date();
    const startRaw = playPurchase.startTime || playPurchase.startTimeMillis;
    if (startRaw) {
      const sDate = new Date(isNaN(Number(startRaw)) ? startRaw : Number(startRaw));
      if (!isNaN(sDate.getTime())) {
        paymentDate = sDate;
      }
    }

    const orderId = playPurchase.latestOrderId || playPurchase.orderId || null;
    const packageName = context.packageName || process.env.GOOGLE_PLAY_PACKAGE_NAME || null;

    return {
      service_name: rawMerchant,
      normalized_merchant: normalizedMerchant,
      amount: Math.round(amount * 100) / 100,
      currency: currency.toUpperCase(),
      billing_cycle: billingCycle,
      next_billing_date: nextBillingDate,
      payment_date: paymentDate,
      payment_type: "subscription",
      subscription_status: status,
      source: "google_play",
      source_id: sourceId,
      confidence: 95,
      category: "Digital Content",
      metadata: {
        raw_service_name: rawProductId,
        package_name: packageName,
        order_id: orderId,
        purchase_token: sourceId,
        subscription_state: playPurchase.subscriptionState || null,
        detected_via: "google_play_developer_api",
        ingested_at: new Date().toISOString(),
      },
    };
  }

  /**
   * Fetches subscriptions from Google Play.
   * If credentials are not configured or no verified tokens exist, returns empty array.
   * Strictly adheres to ZERO FAKE DATA rule.
   *
   * @param {number|string} userId
   * @returns {Promise<Array<object>>}
   */
  async fetchSubscriptions(userId) {
    if (!this.isAvailable()) {
      return [];
    }
    // Google Play Developer API verifies per-purchase tokens submitted by clients.
    // It does not support consumer-wide arbitrary OAuth browsing.
    // Returns empty array to prevent synthetic mock generation.
    return [];
  }
}

module.exports = GooglePlaySourceAdapter;
