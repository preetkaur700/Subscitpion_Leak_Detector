const BaseSourceAdapter = require("./BaseSourceAdapter");
const { normalizeMerchantName } = require("../../utils/merchantNormalizer");
const {
  normalizeBillingCycle,
  calculateRenewalDate,
} = require("../subscriptionPipelineService");

class ReceiptSourceAdapter extends BaseSourceAdapter {
  getSourceName() {
    return "receipt";
  }

  isAvailable() {
    return true;
  }

  normalize(rawData = {}, context = {}) {
    if (!rawData) return null;

    const rawMerchant = String(rawData.service_name || rawData.merchant_name || "Unknown").trim();
    const normalizedMerchant = normalizeMerchantName(rawMerchant);
    const amount = Number(rawData.amount) || 0;
    const currency = String(rawData.currency || "INR").toUpperCase();

    const saveAs = String(rawData.save_as || "both").toLowerCase();
    const isSubscription =
      saveAs === "subscription" ||
      saveAs === "both" ||
      String(rawData.payment_type || "").toLowerCase() === "subscription" ||
      Boolean(rawData.is_subscription);

    const cycleRes = normalizeBillingCycle(rawData.billing_cycle, rawData.notes || "");
    const billingCycle = isSubscription ? cycleRes.cycle : null;
    const paymentDate = rawData.payment_date || new Date().toISOString().slice(0, 10);

    const renewalRes = isSubscription
      ? calculateRenewalDate({
          status: "active",
          explicitRenewalDate: rawData.next_billing_date || rawData.next_renewal_date || null,
          lastPaymentDate: paymentDate,
          billingCycle: billingCycle || "unknown",
          customIntervalDays: cycleRes.customDays,
          hasRecurringEvidence: Boolean(saveAs !== "payment" && billingCycle && billingCycle !== "unknown"),
          source: "receipt",
        })
      : { next_billing_date: null, renewal_type: "not_detected" };

    const receiptId = context.receipt_id || rawData.receipt_id || Date.now();
    const sourceId = rawData.source_id || `receipt_${receiptId}`;

    return {
      service_name: rawMerchant,
      normalized_merchant: normalizedMerchant,
      plan_name: rawData.plan_name || null,
      provider_subscription_id: rawData.provider_subscription_id || null,
      amount,
      currency,
      billing_cycle: billingCycle,
      next_billing_date: renewalRes.next_billing_date,
      renewal_type: renewalRes.renewal_type,
      payment_date: new Date(`${String(paymentDate).slice(0, 10)}T12:00:00Z`),
      payment_type: isSubscription ? "subscription" : "payment",
      payment_status: "completed",
      subscription_status: isSubscription ? "active" : null,
      source: "receipt",
      source_id: sourceId,
      confidence: Number(rawData.confidence) || 85,
      category: rawData.category || (isSubscription ? "SUBSCRIPTION" : "PAYMENT"),
      gmail_account_email: null,
      gmail_connection_id: null,
      email_id: null,
      lifecycle_evidence: "Uploaded receipt/invoice document",
      metadata: {
        raw_service_name: rawMerchant,
        receipt_id: receiptId,
        original_filename: context.original_filename || rawData.original_filename || null,
        invoice_reference: rawData.invoice_reference || null,
        notes: rawData.notes || null,
        has_recurring_signal: isSubscription,
        has_explicit_activation: billingCycle !== "unknown",
      },
    };
  }
}

module.exports = ReceiptSourceAdapter;
