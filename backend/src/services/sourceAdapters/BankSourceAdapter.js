const BaseSourceAdapter = require("./BaseSourceAdapter");
const { normalizeMerchantName } = require("../../utils/merchantNormalizer");
const { isSandboxEnabled } = require("../../modules/bankIntegration/bank.provider");

class BankSourceAdapter extends BaseSourceAdapter {
  getSourceName() {
    return "bank";
  }

  isAvailable() {
    return Boolean(
      (process.env.AA_PARTNER_CLIENT_ID && process.env.AA_PARTNER_CLIENT_SECRET) ||
      isSandboxEnabled()
    );
  }

  normalize(rawData = {}) {
    if (!rawData) return null;
    const rawMerchant = String(rawData.merchant || rawData.service_name || "Unknown").trim();
    const normalizedMerchant = normalizeMerchantName(rawMerchant) || rawMerchant;
    const amount = Number(rawData.amount) || 0;
    const currency = String(rawData.currency || "INR").toUpperCase();
    const paymentDate = rawData.transaction_date || rawData.transactionDate || null;

    return {
      service_name: normalizedMerchant,
      normalized_merchant: normalizedMerchant,
      amount,
      currency,
      billing_cycle: rawData.detectedFrequency || "unknown",
      next_billing_date: null,
      payment_date: paymentDate,
      payment_type: rawData.category === "Subscription" ? "subscription" : "payment",
      status: rawData.direction === "Credit" ? "refunded" : "completed",
      source: "bank",
      source_id: rawData.external_transaction_id || rawData.transaction_hash || null,
      confidence: Number(rawData.confidence || 75),
      category: rawData.category || "Other",
      metadata: {
        environment: rawData.environment || "sandbox",
        direction: rawData.direction || "Debit",
        bank_name: rawData.bank_name || null,
        masked_account_number: rawData.masked_account_number || null,
      },
    };
  }
}

module.exports = BankSourceAdapter;
