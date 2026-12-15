const {
  classifyMerchantCategory,
  MERCHANT_CATEGORIES,
} = require("../config/merchantCatalog");

/**
 * Single Centralized SubSense AI Spending Category Taxonomy.
 * Kept strictly separate from transaction_type (PAYMENT, SUBSCRIPTION, RECURRING_PAYMENT).
 */
const SPENDING_CATEGORIES = {
  LOAN_EMI: "Loan & EMI",
  SHOPPING: "Shopping",
  UTILITIES: "Utilities",
  ENTERTAINMENT: "Entertainment",
  PRODUCTIVITY: "Productivity",
  INSURANCE: "Insurance",
  SOFTWARE_CLOUD: "Software & Cloud",
  EDUCATION: "Education",
  HEALTHCARE: "Healthcare",
  TRAVEL: "Travel",
  FOOD_DINING: "Food & Dining",
  OTHER: "Other",
};

const TRANSACTION_TYPES = {
  PAYMENT: "PAYMENT",
  SUBSCRIPTION: "SUBSCRIPTION",
  RECURRING_PAYMENT: "RECURRING_PAYMENT",
  REFUND: "REFUND",
  CREDIT: "CREDIT",
};

// Pipeline & billing labels that represent transaction types/statuses rather than spending categories
const NON_CATEGORY_LABELS = new Set([
  "",
  "other",
  "others",
  "general",
  "uncategorized",
  "unknown",
  "payment",
  "payments",
  "subscription",
  "subscriptions",
  "recurring",
  "recurring_payment",
  "needs_review",
  "unpaid",
  "failed",
  "pending",
  "refund",
  "refunded",
  "refund/reversal",
  "credit",
  "cancelled",
  "canceled",
  "trial",
]);

function parseMeta(raw) {
  if (!raw) return {};
  if (typeof raw === "object") return raw;
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}

/**
 * Maps legacy / granular labels (from DB metadata, bank exports, or merchantCatalog)
 * into the single canonical SubSense AI category taxonomy.
 */
function normalizeTaxonomyCategory(rawLabel) {
  const cleaned = String(rawLabel || "").trim();
  if (!cleaned) return null;
  const lower = cleaned.toLowerCase();

  if (NON_CATEGORY_LABELS.has(lower)) return null;

  if (lower.includes("loan") || lower.includes("emi") || lower === "finance") {
    return SPENDING_CATEGORIES.LOAN_EMI;
  }
  if (lower.includes("insur")) {
    return SPENDING_CATEGORIES.INSURANCE;
  }
  if (
    lower.includes("utilit") ||
    lower.includes("telecom") ||
    lower.includes("broadband") ||
    lower.includes("electricity") ||
    lower.includes("bill")
  ) {
    return SPENDING_CATEGORIES.UTILITIES;
  }
  if (
    lower.includes("entertain") ||
    lower.includes("stream") ||
    lower.includes("music") ||
    lower.includes("gaming") ||
    lower.includes("news") ||
    lower.includes("movie")
  ) {
    return SPENDING_CATEGORIES.ENTERTAINMENT;
  }
  if (lower.includes("productiv")) {
    return SPENDING_CATEGORIES.PRODUCTIVITY;
  }
  if (
    lower.includes("ai tool") ||
    lower.includes("software") ||
    lower.includes("cloud") ||
    lower.includes("design") ||
    lower.includes("developer")
  ) {
    return SPENDING_CATEGORIES.SOFTWARE_CLOUD;
  }
  if (lower.includes("educat") || lower.includes("learning")) {
    return SPENDING_CATEGORIES.EDUCATION;
  }
  if (lower.includes("health") || lower.includes("medical") || lower.includes("fitness")) {
    return SPENDING_CATEGORIES.HEALTHCARE;
  }
  if (lower.includes("travel") || lower.includes("flight") || lower.includes("transport")) {
    return SPENDING_CATEGORIES.TRAVEL;
  }
  if (
    lower.includes("food") ||
    lower.includes("dining") ||
    lower.includes("grocer") ||
    lower.includes("restaurant")
  ) {
    return SPENDING_CATEGORIES.FOOD_DINING;
  }
  if (lower.includes("shop") || lower.includes("retail")) {
    return SPENDING_CATEGORIES.SHOPPING;
  }

  return null;
}

/**
 * Classifies merchant names / descriptions consistently across Gmail, Bank, SMS, Receipts, and Manual entries.
 */
function inferCategoryFromMerchant(serviceName = "", meta = {}) {
  const combined = `${serviceName} ${meta.product_name || ""} ${meta.plan_name || ""} ${meta.subject || ""}`.toLowerCase();
  if (!combined.trim()) return SPENDING_CATEGORIES.OTHER;

  if (/\b(home\s+loan|car\s+loan|personal\s+loan|loan\s+emi|emi|bajaj\s+finserv|hdfc\s+loan|icici.*emi)\b/i.test(combined)) {
    return SPENDING_CATEGORIES.LOAN_EMI;
  }
  if (/\b(lic|insurance|ergo|icici\s+lombard|hdfc\s+life|sbi\s+life|max\s+life|policybazaar|star\s+health)\b/i.test(combined)) {
    return SPENDING_CATEGORIES.INSURANCE;
  }
  if (/\b(electricity|tata\s+power|adani\s+electricity|bescom|jiofiber|broadband|airtel|vodafone|jio\b|bsnl|water\s+bill|gas\s+bill|postpaid)\b/i.test(combined)) {
    return SPENDING_CATEGORIES.UTILITIES;
  }
  if (/\b(swiggy|zomato|blinkit|zepto|bigbasket|amazon\s+fresh|instamart|dominos|starbucks|mcdonald|restaurant|cafe|dining)\b/i.test(combined)) {
    return SPENDING_CATEGORIES.FOOD_DINING;
  }
  if (/\b(uber|ola|rapido|makemytrip|goibibo|cleartrip|irctc|indigo|air\s+india|flight|hotel|travel)\b/i.test(combined)) {
    return SPENDING_CATEGORIES.TRAVEL;
  }
  if (/\b(flipkart|amazon\s+shopping|myntra|ajio|nykaa|decathlon|ikea|meesho|croma|reliance\s+digital)\b/i.test(combined)) {
    return SPENDING_CATEGORIES.SHOPPING;
  }
  if (/\b(netflix|spotify|youtube|amazon\s+prime|prime\s+video|hotstar|jio\s*cinema|sonyliv|zee5|chaupal|bookmyshow|apple\s+tv|crunchyroll|audible)\b/i.test(combined)) {
    return SPENDING_CATEGORIES.ENTERTAINMENT;
  }
  if (/\b(microsoft\s+365|office\s+365|notion|slack|zoom|asana|trello|linear|monday\.com|evernote|todoist)\b/i.test(combined)) {
    return SPENDING_CATEGORIES.PRODUCTIVITY;
  }
  if (/\b(chatgpt|openai|claude|anthropic|gemini|google\s+ai|perplexity|cursor|midjourney|copilot|github|dropbox|google\s+one|icloud|aws|azure|adobe|canva|figma|apple\s+store|google\s+play)\b/i.test(combined)) {
    return SPENDING_CATEGORIES.SOFTWARE_CLOUD;
  }
  if (/\b(skillorbit|coursera|udemy|edx|duolingo|byju|unacademy|upgrad|masterclass|brilliant)\b/i.test(combined)) {
    return SPENDING_CATEGORIES.EDUCATION;
  }
  if (/\b(apollo|pharmeasy|1mg|netmeds|practo|hospital|clinic|medical|pharmacy|gym|cult\.fit|fitness|health)\b/i.test(combined)) {
    return SPENDING_CATEGORIES.HEALTHCARE;
  }

  // Delegate to universal catalog matcher as secondary lookup
  const catalogCat = classifyMerchantCategory(serviceName, {
    product_name: meta.product_name,
    plan_name: meta.plan_name,
    from: meta.from || meta.sender_email || "",
    subject: meta.subject || "",
  });

  if (catalogCat && catalogCat !== MERCHANT_CATEGORIES.OTHER) {
    return normalizeTaxonomyCategory(catalogCat) || SPENDING_CATEGORIES.OTHER;
  }

  return SPENDING_CATEGORIES.OTHER;
}

/**
 * Single centralized spending category resolver for Dashboard, Analytics, Payments & AI Insights.
 */
function resolveSpendingCategory(payment = {}) {
  const meta = parseMeta(payment.metadata);
  const serviceName = payment.service_name || payment.merchant || "";

  // 1. Check explicit stored categories first (mapped cleanly to centralized taxonomy)
  const explicitCandidates = [
    payment.spending_category,
    payment.merchant_category,
    meta.merchant_category,
    meta.product_category,
    meta.bank_category,
    meta.category,
    payment.category,
  ];

  for (const cand of explicitCandidates) {
    const mapped = normalizeTaxonomyCategory(cand);
    if (mapped) return mapped;
  }

  // 2. Infer deterministically from merchant / product context
  return inferCategoryFromMerchant(serviceName, meta);
}

/**
 * Resolves transaction_type independently of spending_category so billing nature
 * (PAYMENT, SUBSCRIPTION, RECURRING_PAYMENT) never leaks into spending category names.
 */
function resolveTransactionType(payment = {}) {
  const status = String(payment.payment_status || "").toLowerCase();
  const dir = String(payment.transaction_direction || "").toUpperCase();
  const rawCat = String(payment.category || "").toUpperCase();

  if (status === "refunded" || rawCat === "REFUND" || rawCat === "REFUNDED") {
    return TRANSACTION_TYPES.REFUND;
  }
  if (dir === "CREDIT" || rawCat === "CREDIT") {
    return TRANSACTION_TYPES.CREDIT;
  }

  const spendingCat = resolveSpendingCategory(payment);
  const rawPayType = String(payment.payment_type || "").toLowerCase();
  const meta = parseMeta(payment.metadata);
  const bankCat = String(meta.bank_category || payment.bank_category || "").toLowerCase();

  if (
    rawPayType === "subscription" ||
    rawCat === "SUBSCRIPTION" ||
    Boolean(payment.billing_cycle)
  ) {
    if (
      [SPENDING_CATEGORIES.LOAN_EMI, SPENDING_CATEGORIES.INSURANCE, SPENDING_CATEGORIES.UTILITIES].includes(spendingCat) ||
      bankCat.includes("loan") ||
      bankCat.includes("emi") ||
      bankCat.includes("insurance") ||
      bankCat.includes("utility")
    ) {
      return TRANSACTION_TYPES.RECURRING_PAYMENT;
    }
    return TRANSACTION_TYPES.SUBSCRIPTION;
  }

  if (
    [SPENDING_CATEGORIES.LOAN_EMI, SPENDING_CATEGORIES.INSURANCE].includes(spendingCat) ||
    bankCat.includes("loan") ||
    bankCat.includes("emi") ||
    bankCat.includes("insurance")
  ) {
    return TRANSACTION_TYPES.RECURRING_PAYMENT;
  }

  return TRANSACTION_TYPES.PAYMENT;
}

module.exports = {
  SPENDING_CATEGORIES,
  TRANSACTION_TYPES,
  resolveSpendingCategory,
  resolveTransactionType,
  normalizeTaxonomyCategory,
};
