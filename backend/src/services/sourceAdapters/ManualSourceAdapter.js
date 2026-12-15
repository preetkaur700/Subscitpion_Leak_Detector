const crypto = require("crypto");
const BaseSourceAdapter = require("./BaseSourceAdapter");
const { normalizeMerchantName } = require("../../utils/merchantNormalizer");
const {
  normalizeBillingCycle,
  calculateRenewalDate,
  normalizeStatus,
} = require("../subscriptionPipelineService");

class ManualSourceAdapter extends BaseSourceAdapter {
  getSourceName() {
    return "manual";
  }

  isAvailable() {
    return true;
  }

  /**
   * Normalizes a user-submitted manual subscription payload into the unified subscription model.
   *
   * @param {object} input - User submitted form data
   * @param {object} context - Request context (e.g., user id)
   * @returns {object} Unified subscription record
   */
  normalize(input, context = {}) {
    if (!input) return null;

    const rawMerchant = String(input.service_name || input.merchant || "Unknown").trim();
    const normalizedMerchant = normalizeMerchantName(rawMerchant);
    const amount = Number(input.amount) || 0;
    const currency = String(input.currency || "INR").toUpperCase();
    const status = normalizeStatus(input.subscription_status || input.status || "active");
    const cycleRes = normalizeBillingCycle(input.billing_cycle || "monthly");
    const billingCycle = cycleRes.cycle;
    const paymentDate = input.payment_date ? new Date(input.payment_date) : new Date();
    const renewalRes = calculateRenewalDate({
      status,
      explicitRenewalDate: input.next_billing_date || null,
      lastPaymentDate: paymentDate,
      billingCycle,
      customIntervalDays: cycleRes.customDays,
      hasRecurringEvidence: true,
      source: "manual",
    });

    // Generate or preserve unique source_id for this manual record
    const sourceId = input.source_id
      ? String(input.source_id).trim()
      : `manual_${Date.now()}_${crypto.randomBytes(4).toString("hex")}`;

    return {
      service_name: rawMerchant,
      normalized_merchant: normalizedMerchant,
      plan_name: input.plan_name || null,
      provider_subscription_id: input.provider_subscription_id || null,
      amount,
      currency,
      billing_cycle: billingCycle,
      next_billing_date: renewalRes.next_billing_date,
      renewal_type: renewalRes.renewal_type,
      payment_date: paymentDate,
      payment_type: input.payment_type || "subscription",
      subscription_status: status,
      source: "manual",
      source_id: sourceId,
      confidence: 100, // Manual entries are user-confirmed, 100% confidence
      category: input.category || "General",
      gmail_account_email: null,
      gmail_connection_id: null,
      email_id: null,
      lifecycle_evidence: "User-entered manual subscription",
      metadata: {
        raw_service_name: rawMerchant,
        plan_name: input.plan_name || null,
        created_via: "manual_entry",
        category: input.category || "General",
        notes: input.notes || null,
        created_at: new Date().toISOString(),
        has_recurring_signal: true,
        has_explicit_activation: true,
      },
    };
  }
}

module.exports = ManualSourceAdapter;
