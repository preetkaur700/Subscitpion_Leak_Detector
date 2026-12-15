const fs = require("fs");
const jwt = require("jsonwebtoken");
const BaseSourceAdapter = require("./BaseSourceAdapter");
const { normalizeMerchantName } = require("../../utils/merchantNormalizer");

/**
 * Apple App Store Subscriptions Source Adapter (Production Integration)
 *
 * Connects to the official Apple App Store Server API (v1 / v2)
 * using StoreKit Server API credentials and ES256 JWT authorization
 * (GET /inApps/v1/subscriptions/{originalTransactionId}).
 *
 * Follows the BaseSourceAdapter contract:
 * - getSourceName()
 * - isAvailable()
 * - normalize(rawData, context)
 * - validate(rawData)
 * - verifySubscription(originalTransactionId, options)
 *
 * STRICT PRODUCTION RULES:
 * - NO FAKE DATA: Returns empty array / errors if not configured.
 * - ZERO hardcoded mock subscriptions.
 * - Never exposes Apple private keys (.p8) or secrets to frontend.
 */
class AppleSourceAdapter extends BaseSourceAdapter {
  getSourceName() {
    return "apple_app_store";
  }

  /**
   * Check if official Apple StoreKit credentials and bundle identifier are configured.
   * @returns {boolean}
   */
  isAvailable() {
    return Boolean(
      process.env.APPLE_KEY_ID &&
      process.env.APPLE_ISSUER_ID &&
      process.env.APPLE_PRIVATE_KEY &&
      process.env.APPLE_BUNDLE_ID
    );
  }

  /**
   * Generates a short-lived ES256 JWT signed with the Apple App Store Connect private key (.p8).
   * @returns {string|null} Signed JWT bearer token
   */
  generateAuthToken() {
    const keyId = process.env.APPLE_KEY_ID;
    const issuerId = process.env.APPLE_ISSUER_ID;
    const bundleId = process.env.APPLE_BUNDLE_ID;
    let privateKey = process.env.APPLE_PRIVATE_KEY;

    if (!keyId || !issuerId || !bundleId || !privateKey) {
      return null;
    }

    try {
      // Check if APPLE_PRIVATE_KEY is a file path to .p8 key file
      if (fs.existsSync(privateKey)) {
        privateKey = fs.readFileSync(privateKey, "utf8");
      } else {
        // Replace literal \n with actual newlines if stored in .env
        privateKey = privateKey.replace(/\\n/g, "\n");
      }

      const now = Math.floor(Date.now() / 1000);
      const payload = {
        iss: issuerId,
        iat: now,
        exp: now + 3600, // 60 minutes max validity per Apple specification
        aud: "appstoreconnect-v1",
        bid: bundleId,
      };

      return jwt.sign(payload, privateKey, {
        algorithm: "ES256",
        header: {
          alg: "ES256",
          kid: keyId,
          typ: "JWT",
        },
      });
    } catch (err) {
      console.error("[AppleSourceAdapter] Failed to sign ES256 JWT for App Store API:", err.message);
      return null;
    }
  }

  /**
   * Safely decodes a JSON Web Signature (JWS) payload without verification
   * (e.g. signedTransactionInfo from Apple App Store Server API).
   *
   * @param {string} jwsString
   * @returns {object|null}
   */
  decodeJWS(jwsString) {
    if (!jwsString || typeof jwsString !== "string") return null;
    try {
      const parts = jwsString.split(".");
      if (parts.length < 2) return null;
      const jsonStr = Buffer.from(parts[1], "base64url").toString("utf8");
      return JSON.parse(jsonStr);
    } catch (err) {
      console.warn("[AppleSourceAdapter] Failed to decode StoreKit JWS token:", err.message);
      return null;
    }
  }

  /**
   * Calls the official Apple App Store Server API to verify an active subscription.
   *
   * @param {string} originalTransactionId - Apple original transaction identifier
   * @param {object} [options={}] - { environment: 'Sandbox' | 'Production' }
   * @returns {Promise<object>} Normalized subscription record
   */
  async verifySubscription(originalTransactionId, options = {}) {
    if (!this.isAvailable()) {
      throw new Error(
        "Apple App Store integration is not configured. Key ID, Issuer ID, Private Key, and Bundle ID are required."
      );
    }

    if (!originalTransactionId || typeof originalTransactionId !== "string" || !originalTransactionId.trim()) {
      throw new Error("A valid Apple Original Transaction ID is required.");
    }

    const token = this.generateAuthToken();
    if (!token) {
      throw new Error("Failed to generate Apple App Store Connect authorization token.");
    }

    const cleanTxId = originalTransactionId.trim();
    const isSandbox =
      (options.environment || process.env.APPLE_ENVIRONMENT || "").toLowerCase() === "sandbox";
    const host = isSandbox
      ? "https://api.storekit-sandbox.itunes.apple.com"
      : "https://api.storekit.itunes.apple.com";
    const url = `${host}/inApps/v1/subscriptions/${encodeURIComponent(cleanTxId)}`;

    let response = null;
    try {
      response = await fetch(url, {
        method: "GET",
        headers: {
          Authorization: `Bearer ${token}`,
          "Content-Type": "application/json",
          Accept: "application/json",
        },
      });
    } catch (networkErr) {
      throw new Error(`Failed to connect to Apple App Store Server API: ${networkErr.message}`);
    }

    if (!response.ok) {
      let errorBody = {};
      try {
        errorBody = await response.json();
      } catch {}

      if (response.status === 401) {
        throw new Error("Apple App Store API authentication failed: Invalid or expired credentials.");
      }
      if (response.status === 404) {
        throw new Error(`Apple subscription transaction "${cleanTxId}" not found in ${isSandbox ? "Sandbox" : "Production"}.`);
      }
      if (response.status === 429) {
        throw new Error("Apple App Store API rate limit exceeded. Please retry later.");
      }

      throw new Error(
        `Apple App Store API error (${response.status}): ${
          errorBody.errorMessage || errorBody.message || "Failed to retrieve subscription status."
        }`
      );
    }

    const data = await response.json();
    return this.normalize(data, {
      originalTransactionId: cleanTxId,
      environment: isSandbox ? "Sandbox" : "Production",
    });
  }

  /**
   * Normalizes an official Apple App Store Transaction or App Store Server API response
   * into the unified subscription model.
   *
   * @param {object} applePayload - Raw response or decoded StoreKit transaction
   * @param {object} context - { originalTransactionId, serviceName, environment }
   * @returns {object|null} Unified subscription record
   */
  normalize(applePayload, context = {}) {
    if (!applePayload) return null;

    let transaction = applePayload;
    let statusCode = applePayload.status;

    // Check if applePayload is the root App Store Server API response container
    if (applePayload.data && Array.isArray(applePayload.data) && applePayload.data.length > 0) {
      const group = applePayload.data[0];
      const lastTx = group?.lastTransactions?.[0];
      if (lastTx) {
        statusCode = lastTx.status;
        if (lastTx.signedTransactionInfo) {
          const decoded = this.decodeJWS(lastTx.signedTransactionInfo);
          if (decoded) {
            transaction = decoded;
          }
        }
      }
    } else if (applePayload.signedTransactionInfo) {
      const decoded = this.decodeJWS(applePayload.signedTransactionInfo);
      if (decoded) {
        transaction = decoded;
      }
    }

    // 1. Service Name & Brand derivation
    const rawProductId = String(
      transaction.productId ||
      applePayload.productId ||
      context.serviceName ||
      "Apple App Store Subscription"
    ).trim();

    // Clean brand name from reverse-DNS product IDs (e.g. "com.spotify.music.premium_monthly" -> "Spotify")
    const cleaned = rawProductId.replace(/^(com|org|net|io|app|co)\./i, "");
    const parts = cleaned.split(/[./_]/).filter(Boolean);
    const planNoise = new Set(["premium", "plus", "pro", "vip", "tier", "sub", "subscription", "monthly", "yearly", "annual", "weekly", "music", "app", "video"]);
    const brandTokens = parts.filter((p) => !planNoise.has(p.toLowerCase()) && !/^(tier\d+|tier_\d+)$/i.test(p));
    const cleanBrandCandidate = brandTokens.length > 0 ? brandTokens[0] : (parts[0] || rawProductId);

    const rawMerchant = cleanBrandCandidate || rawProductId;
    const normalizedMerchant = normalizeMerchantName(rawMerchant);

    // 2. Pricing
    // In StoreKit API, price can be in milliunits (e.g. 649000 for 649.00) or direct number
    let amount = 0;
    if (transaction.price !== undefined) {
      const p = Number(transaction.price);
      amount = p > 10000 ? p / 1000 : p;
    } else if (applePayload.amount !== undefined) {
      amount = Number(applePayload.amount) || 0;
    }

    const currency = String(transaction.currency || applePayload.currency || "INR").toUpperCase();

    // 3. Stable Source ID (Original Transaction ID)
    const sourceId = String(
      transaction.originalTransactionId ||
      applePayload.originalTransactionId ||
      context.originalTransactionId ||
      transaction.transactionId ||
      applePayload.source_id ||
      ""
    ).trim();

    if (!sourceId) {
      throw new Error("Apple App Store subscription requires a valid originalTransactionId");
    }

    // 4. Subscription Status
    // Apple App Store status codes:
    // 1 = Active (in good standing)
    // 2 = Expired
    // 3 = In billing retry
    // 4 = In grace period
    // 5 = Revoked
    let status = "unknown";
    if (statusCode === 1 || statusCode === 3 || statusCode === 4) {
      status = "active";
    } else if (statusCode === 2 || statusCode === 5) {
      status = "cancelled";
    } else if (transaction.status === 1 || transaction.status === "active") {
      status = "active";
    } else if (applePayload.subscription_status) {
      status = applePayload.subscription_status;
    }

    // 5. Dates
    let nextBillingDate = null;
    const expiresRaw = transaction.expiresDate || applePayload.expiresDate;
    if (expiresRaw) {
      const expDate = new Date(isNaN(Number(expiresRaw)) ? expiresRaw : Number(expiresRaw));
      if (!isNaN(expDate.getTime())) {
        nextBillingDate = expDate.toISOString().slice(0, 10);
      }
    }

    let paymentDate = new Date();
    const purchaseRaw = transaction.purchaseDate || applePayload.purchaseDate;
    if (purchaseRaw) {
      const pDate = new Date(isNaN(Number(purchaseRaw)) ? purchaseRaw : Number(purchaseRaw));
      if (!isNaN(pDate.getTime())) {
        paymentDate = pDate;
      }
    }

    // 6. Billing Cycle
    let billingCycle = "monthly";
    if (transaction.type === "Auto-Renewable Subscription" || transaction.productId) {
      const idLower = String(transaction.productId || "").toLowerCase();
      if (idLower.includes("year") || idLower.includes("annual")) {
        billingCycle = "yearly";
      } else if (idLower.includes("week")) {
        billingCycle = "weekly";
      }
    }
    if (applePayload.billing_cycle) {
      billingCycle = applePayload.billing_cycle.toLowerCase();
    }

    const bundleId = transaction.bundleId || applePayload.bundleId || process.env.APPLE_BUNDLE_ID || null;

    return {
      service_name: rawMerchant,
      normalized_merchant: normalizedMerchant,
      amount: Math.round(amount * 100) / 100,
      currency,
      billing_cycle: billingCycle,
      next_billing_date: nextBillingDate,
      payment_date: paymentDate,
      payment_type: "subscription",
      subscription_status: status,
      source: "apple_app_store",
      source_id: sourceId,
      confidence: 95,
      category: "Digital Content",
      metadata: {
        raw_service_name: rawProductId,
        bundle_id: bundleId,
        original_transaction_id: sourceId,
        transaction_id: transaction.transactionId || null,
        web_order_line_item_id: transaction.webOrderLineItemId || null,
        status_code: statusCode || null,
        detected_via: "apple_app_store_server_api",
        ingested_at: new Date().toISOString(),
      },
    };
  }

  /**
   * Fetches subscriptions from Apple App Store.
   * If credentials are not configured or no verified transactions exist, returns empty array.
   * Strictly adheres to ZERO FAKE DATA rule.
   *
   * @param {number|string} userId
   * @returns {Promise<Array<object>>}
   */
  async fetchSubscriptions(userId) {
    if (!this.isAvailable()) {
      return [];
    }
    // Apple App Store Server API requires originalTransactionId per subscription.
    // Consumer-wide arbitrary account crawling is technically impossible by Apple design.
    // Returns empty array to prevent synthetic mock generation.
    return [];
  }
}

module.exports = AppleSourceAdapter;
