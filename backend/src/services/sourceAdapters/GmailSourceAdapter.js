const BaseSourceAdapter = require("./BaseSourceAdapter");
const { normalizeMerchantName } = require("../../utils/merchantNormalizer");

class GmailSourceAdapter extends BaseSourceAdapter {
  getSourceName() {
    return "gmail";
  }

  isAvailable() {
    return true;
  }

  /**
   * Normalizes a payment object extracted from Gmail into the unified subscription model.
   *
   * @param {object} payment - Output of detectPayment or email detection engine
   * @param {object} context - Additional metadata (e.g. gmail_account_email, gmail_connection_id)
   * @returns {object} Unified subscription record
   */
  normalize(payment, context = {}) {
    if (!payment) return null;

    const rawMerchant = String(payment.service_name || "Unknown").trim();
    const normalizedMerchant = normalizeMerchantName(rawMerchant);
    const amount = Number(payment.amount) || 0;
    const currency = String(payment.currency || "INR").toUpperCase();
    const sourceId = String(payment.source_email_id || payment.email_id || "").trim();

    return {
      service_name: rawMerchant,
      normalized_merchant: normalizedMerchant,
      plan_name: payment.plan_name || null,
      provider_subscription_id: payment.provider_subscription_id || null,
      amount,
      currency,
      billing_cycle: payment.billing_cycle || "unknown",
      next_billing_date: payment.next_billing_date || null,
      renewal_type: payment.renewal_type || "not_detected",
      payment_date: payment.payment_date || null,
      payment_type: payment.payment_type || "subscription",
      payment_status: payment.payment_status || "completed",
      subscription_status: payment.subscription_status || "needs_verification",
      source: "gmail",
      source_id: sourceId || null,
      confidence: Number(payment.confidence) || (amount > 0 && currency ? 94 : 70),
      category: payment.category || "General",
      gmail_account_email: context.gmail_account_email || payment.gmail_account_email || null,
      gmail_connection_id: context.gmail_connection_id || payment.gmail_connection_id || null,
      email_id: sourceId || null, // preserve backwards compatibility
      lifecycle_evidence: payment.lifecycle_evidence || null,
      metadata: {
        raw_service_name: rawMerchant,
        merchant_name: payment.merchant_name || rawMerchant,
        product_name: payment.product_name || null,
        plan_name: payment.plan_name || null,
        merchant_category: payment.merchant_category || null,
        payment_method: payment.payment_method || null,
        billing_provider: payment.billing_provider || null,
        provider_subscription_id: payment.provider_subscription_id || null,
        is_ai_service: Boolean(payment.is_ai_service),
        email_id: sourceId || null,
        payment_id: payment.payment_id || null,
        renewal_type: payment.renewal_type || "not_detected",
        has_recurring_signal: Boolean(payment.has_recurring_signal),
        has_mandate: Boolean(payment.has_mandate),
        has_explicit_activation: Boolean(payment.has_explicit_activation),
        detected_via: "gmail_receipt_scan",
        ingested_at: new Date().toISOString(),
      },
    };
  }
}

module.exports = GmailSourceAdapter;
