const BaseSourceAdapter = require("./BaseSourceAdapter");
const { normalizeMerchantName } = require("../../utils/merchantNormalizer");
const {
  normalizeBillingCycle,
  calculateRenewalDate,
  buildTransactionFingerprint,
} = require("../subscriptionPipelineService");

class SmsSourceAdapter extends BaseSourceAdapter {
  getSourceName() {
    return "sms";
  }

  isAvailable() {
    return true;
  }

  normalize(rawData = {}, context = {}) {
    if (!rawData) return null;

    const rawMerchant = String(rawData.merchant_name || rawData.service_name || "Unknown").trim();
    const normalizedMerchant = normalizeMerchantName(rawMerchant);
    const amount = Number(rawData.amount) || 0;
    const currency = String(rawData.currency || "INR").toUpperCase();

    const rawType = String(rawData.transaction_type || rawData.payment_type || "").toLowerCase();
    const rawDirection = String(rawData.transaction_direction || "").toUpperCase();
    const statusMap = {
      successful: "completed",
      completed: "completed",
      failed: "failed",
      pending: "pending",
      refunded: "refunded",
      reversed: "refunded",
      unknown: "needs_review",
    };

    let direction = ["DEBIT", "CREDIT", "REFUND", "FAILED", "PENDING", "REVERSAL"].includes(rawDirection)
      ? rawDirection
      : null;

    if (!direction) {
      if (rawType.includes("reversal")) direction = "REVERSAL";
      else if (rawType.includes("refund")) direction = "REFUND";
      else if (rawType === "credit") direction = "CREDIT";
      else {
        const sLower = String(rawData.status || rawData.payment_status || "").toLowerCase();
        if (sLower === "failed") direction = "FAILED";
        else if (sLower === "pending") direction = "PENDING";
        else if (sLower === "refunded") direction = "REFUND";
        else if (sLower === "successful" || sLower === "completed") direction = "DEBIT";
        else direction = "UNKNOWN";
      }
    }

    const paymentStatus =
      direction === "REVERSAL" || direction === "REFUND"
        ? "refunded"
        : direction === "FAILED"
        ? "failed"
        : direction === "PENDING"
        ? "pending"
        : direction === "UNKNOWN"
        ? "needs_review"
        : statusMap[String(rawData.status || rawData.payment_status || "completed").toLowerCase()] || "needs_review";

    // A bare single DEBIT without recurring/mandate evidence or explicit create_subscription stays payment
    const isDebitEligible = direction === "DEBIT" && paymentStatus === "completed";
    const isSubscription =
      isDebitEligible &&
      (rawType.includes("subscription") ||
        rawType === "recurring" ||
        Boolean(rawData.create_subscription));

    const evidenceText = Array.isArray(rawData.evidence) ? rawData.evidence.join(" ") : "";
    const cycleRes = normalizeBillingCycle(rawData.billing_cycle, evidenceText);
    const billingCycle = isSubscription ? cycleRes.cycle : null;
    const rawDateStr = rawData.transaction_date || rawData.payment_date || null;
    const paymentDate = rawDateStr ? new Date(`${String(rawDateStr).slice(0, 10)}T12:00:00Z`) : null;
    const validPaymentDate = paymentDate && !Number.isNaN(paymentDate.getTime()) ? paymentDate : null;

    const renewalRes =
      isSubscription && paymentStatus === "completed" && validPaymentDate
        ? calculateRenewalDate({
            status: "active",
            explicitRenewalDate: rawData.next_renewal_date || rawData.next_billing_date || null,
            lastPaymentDate: rawDateStr,
            billingCycle: billingCycle || "unknown",
            customIntervalDays: cycleRes.customDays,
            hasRecurringEvidence: Boolean(rawData.create_subscription || (billingCycle && billingCycle !== "unknown")),
            source: "sms",
          })
        : { next_billing_date: null, renewal_type: "not_detected" };

    const sourceId = context.source_id || rawData.source_id || `sms_${context.content_hash || Date.now()}`;

    const category =
      direction === "CREDIT"
        ? "CREDIT"
        : direction === "REVERSAL"
        ? "REVERSAL"
        : direction === "REFUND"
        ? "REFUND"
        : paymentStatus === "failed"
        ? "FAILED"
        : paymentStatus === "pending"
        ? "PENDING"
        : paymentStatus === "needs_review"
        ? "NEEDS_REVIEW"
        : isSubscription
        ? "SUBSCRIPTION"
        : "PAYMENT";

    const fingerprint = context.user_id
      ? buildTransactionFingerprint({
          user_id: context.user_id,
          normalized_merchant: normalizedMerchant,
          amount,
          currency,
          transaction_date: rawDateStr,
          transaction_direction: direction,
          account_last4: rawData.account_last4 || null,
        })
      : null;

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
      payment_date: validPaymentDate,
      payment_type: isSubscription ? "subscription" : "payment",
      payment_status: paymentStatus,
      transaction_direction: direction,
      bank_name: rawData.bank_name || null,
      account_last4: rawData.account_last4 || null,
      upi_id: rawData.upi_id || null,
      transaction_fingerprint: fingerprint,
      subscription_status: isSubscription ? "active" : null,
      source: "sms",
      source_id: sourceId,
      confidence: Math.max(0, Math.min(100, Number(rawData.confidence) || 75)),
      category: rawData.category && isSubscription ? rawData.category : category,
      gmail_account_email: null,
      gmail_connection_id: null,
      email_id: null,
      lifecycle_evidence: evidenceText || "SMS transaction extraction",
      metadata: {
        raw_service_name: rawMerchant,
        sms_import_id: context.import_id || null,
        transaction_reference: rawData.transaction_id || null,
        transaction_type: rawData.transaction_type || null,
        transaction_direction: direction,
        bank_name: rawData.bank_name || null,
        account_last4: rawData.account_last4 || null,
        upi_id: rawData.upi_id || null,
        billing_processor: rawData.billing_processor || null,
        parsing_method: rawData.parsing_method || null,
        payment_method: rawData.payment_method || null,
        sender_info: rawData.sender_info || null,
        evidence: Array.isArray(rawData.evidence) ? rawData.evidence.slice(0, 5) : [],
        has_recurring_signal: isSubscription,
        has_explicit_activation: billingCycle && billingCycle !== "unknown",
      },
    };
  }
}

module.exports = SmsSourceAdapter;
