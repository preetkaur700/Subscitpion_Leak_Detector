/**
 * Dynamic Merchant Normalization Utility
 *
 * Dynamically normalizes merchant and service names obtained from real source data
 * (Gmail, manual entries, bank records, app stores) WITHOUT using hardcoded brand maps.
 *
 * Rules:
 * 1. Convert to lowercase and trim
 * 2. Strip subdomain prefixes (e.g. mailer., billing., notify.) and domain extensions (.com, .in, .org)
 * 3. Strip legal and corporate entity suffixes (e.g., Pvt Ltd, LLC, Inc, Corp, GMBH, LLP, India, Global)
 * 4. Strip common billing/transaction noise (e.g., Direct Debit, AutoPay, Invoice, Receipt, Debit, Credit)
 * 5. Remove unnecessary punctuation and collapse excessive whitespace
 * 6. Completely dynamic: handles ANY current or future merchant.
 */


// Corporate, regional entity and legal entity patterns
const LEGAL_ENTITY_REGEX = /\b(private\s+limited|pvt\.?\s*ltd\.?|limited|ltd\.?|llc|inc\.?|incorporated|corp\.?|corporation|gmbh|pbc|co\.?|l\.?l\.?p\.?|india|international|global)\b/gi;

// Common payment processor & banking transaction noise keywords
const BILLING_NOISE_REGEX = /\b(billdesk|razorpay|payu|paytm|ccavenue|direct\s+debit|autopay|auto-pay|standing\s+instruction|standing\s+order|e-mandate|mandate|recurring\s+payment|recurring|monthly\s+bill|yearly\s+bill|annual\s+bill|invoice|receipt|payment\s+to|payment|charge|pos\b|e-com|txn|fees?|debit|credit)\b/gi;

// Subdomain prefixes commonly seen in receipt emails (e.g., mailer.openai.com, billing.stripe.com)
const SUBDOMAIN_PREFIX_REGEX = /\b(mailer|mail|notifications?|billing|accounts?|support|no-?reply|orders?)\./gi;

// Web domain extensions commonly appended to merchant names in invoices
const DOMAIN_SUFFIX_REGEX = /(https?:\/\/)?(www\.)?([a-z0-9_-]+)\.(com|in|org|net|io|ai|co|app|tv|cloud|me|info)\b/gi;

/**
 * Normalizes a raw merchant/service string dynamically.
 *
 * @param {string} rawName
 * @returns {string} Normalized merchant string
 */
function normalizeMerchantName(rawName = "") {
  if (typeof rawName !== "string") {
    return "unknown";
  }

  let cleaned = rawName.trim().toLowerCase();
  if (!cleaned) return "unknown";

  // 1. Strip common email subdomains (e.g., mailer.openai.com -> openai.com)
  cleaned = cleaned.replace(SUBDOMAIN_PREFIX_REGEX, "");

  // 2. If merchant is formatted as a domain (e.g., openai.com or netflix.com), extract brand token
  cleaned = cleaned.replace(DOMAIN_SUFFIX_REGEX, (match, p1, p2, brand) => brand || "");

  // 3. Remove legal and regional entity suffixes (Pvt Ltd, LLC, India, etc.)
  cleaned = cleaned.replace(LEGAL_ENTITY_REGEX, " ");

  // 4. Remove billing transaction noise words (AutoPay, Debit, Invoice, etc.)
  cleaned = cleaned.replace(BILLING_NOISE_REGEX, " ");

  // 5. Replace punctuation & special characters with spaces (preserve alphanumeric)
  cleaned = cleaned.replace(/[^a-z0-9\s]/gi, " ");

  // 6. Collapse multiple whitespaces and trim
  cleaned = cleaned.replace(/\s+/g, " ").trim();

  return cleaned || "unknown";
}

module.exports = {
  normalizeMerchantName,
};

